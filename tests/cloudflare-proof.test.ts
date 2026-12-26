import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CANDIDATE_VARS, COUNTING_BINDING, DATABASE_BINDINGS, DEMO_FLAGS, OPENING } from "../scripts/cloudflare-profile.mjs";
import { foreignNames, judgeBuilt, judgeNames, judgeSearch, namesOfFile, pressProblem, publishers, SECRET_NAMES, onlyUnsigned } from "../scripts/cloudflare-proof.mjs";

// YL-031b: the judgements of the proof command. The proof itself runs on a finished build:
// node scripts/cloudflare-proof.mjs preview | production
const root = path.resolve(__dirname, "..");
const html = { "content-type": "text/html; charset=utf-8" };
const robots = { "x-robots-tag": "noindex, nofollow" };
const TAG = '<meta name="robots" content="noindex, nofollow"/>';

describe("onlyUnsigned", () => {
  // As wrangler 4.173.1 prints a refused guard (read from a dry run, 2026-12-23).
  const said = (...reasons: string[]) => ["[custom build] Running: node guard", ...reasons.map((r) => `[custom build]   x ${r}`), "[custom build] ", "    output: {", "      stderr: '  x release: again'"].join("\n");
  const unsigned = "release: YULA_RELEASE_LIST and YULA_RELEASE_SIGNATURE must name the file list of this output and the founder's signature over it";
  it("the production guard may refuse for the missing signature, and for nothing else", () => {
    expect(onlyUnsigned(said(unsigned))).toBe(true);
    for (const text of [said(unsigned, "build: marked noindex"), said("build: marked noindex"), said("release: signature: no key is named yet, so nobody can have signed"), said(), ""]) expect(onlyUnsigned(text), text).toBe(false);
  });
});

describe("judgeSearch", () => {
  it("preview: every answer needs the header, every page also the tag", () => {
    expect(judgeSearch("preview", { status: 200, headers: { ...html, ...robots }, body: TAG })).toEqual([]);
    expect(judgeSearch("preview", { status: 307, headers: robots })).toEqual([]);
    expect(judgeSearch("preview", { status: 200, headers: { ...html, ...robots }, body: "<html>" })).toEqual(["no noindex tag in the page"]);
    expect(judgeSearch("preview", { status: 404, headers: { ...html, ...robots }, body: "<html>" })).toEqual(["no noindex tag in the page"]);
    expect(judgeSearch("preview", { status: 200, headers: { "content-type": "image/png" } })).toEqual(["no noindex header"]);
  });

  it("production: open, except private pages and error pages", () => {
    const page = { status: 200, headers: html, body: "<html>" };
    expect(judgeSearch("production", page)).toEqual([]);
    expect(judgeSearch("production", { ...page, body: TAG })).toEqual(["closed for search"]);
    expect(judgeSearch("production", { status: 200, headers: robots })).toEqual(["closed for search"]);
    expect(judgeSearch("production", page, { closed: true })).toEqual(["open for search"]);
    expect(judgeSearch("production", { ...page, status: 404 })).toEqual(["open for search"]);
    expect(judgeSearch("production", { ...page, status: 404, body: TAG })).toEqual([]);
  });
});

describe("judgeNames", () => {
  it("knows the two ways to the database in the production build, only with their line in the file, and never in the preview", () => {
    const file = ["ASSETS", ...DEMO_FLAGS];
    const WAYS = [...DATABASE_BINDINGS, COUNTING_BINDING];
    const both = [...file, ...WAYS];
    expect(judgeNames("production", both, both)).toEqual([]);
    expect(judgeNames("production", both, file)).toEqual(WAYS.map((n: string) => `${n} is in the Worker but not in the profile file`).sort());
    expect(judgeNames("preview", both, both)).toEqual(WAYS.map((n: string) => `${n} is not on the list of open settings`).sort());
    const purge = [...both, "YULA_PURGE_HYPERDRIVE"];
    expect(judgeNames("production", purge, purge)).toEqual(["YULA_PURGE_HYPERDRIVE is not on the list of open settings"]);
  });
  it("reads the names of the file from its settings and its ways to the database", () => {
    expect(namesOfFile({ vars: { A: "1" }, hyperdrive: [{ binding: "B", id: "x" }] })).toEqual(["ASSETS", "A", "B"]);
    expect(namesOfFile({ vars: { A: "1" } })).toEqual(["ASSETS", "A"]);
  });

  const file = ["ASSETS", "BRAAVOLABS_DEMO_ENABLED", "LIFEOS_DEMO_ENABLED", "OSTINATO_DEMO_ENABLED"];
  it("takes what the profile file says, also with every open setting of the day in it", () => {
    expect(judgeNames("preview", file, file)).toEqual([]);
    const all = [...file, ...Object.keys(CANDIDATE_VARS), OPENING]; // OPENING: the plainer version
    expect(judgeNames("production", all, all)).toEqual([]);
  });
  it.each<[string, "preview" | "production", string[], string[], RegExp]>([
    ["a name outside the fixed list, also when the file has it", "production", ["NEW_SWITCH"], ["NEW_SWITCH"], /^NEW_SWITCH is not on the list/],
    ["a form setting in the preview", "preview", ["LEADS_ENABLED"], ["LEADS_ENABLED"], /^LEADS_ENABLED is not on the list/],
    ["the opening of the plainer version in the preview", "preview", [OPENING], [OPENING], /^NEXT_PUBLIC_W8_EXPERIENCE is not on the list/],
    ["a known secret", "production", ["SENDGRID_API_KEY"], ["SENDGRID_API_KEY"], /^SENDGRID_API_KEY looks like a secret/],
    ["an unknown secret", "production", ["NEW_TOKEN"], ["NEW_TOKEN"], /^NEW_TOKEN looks like a secret/],
    ["a database address", "production", ["OTHER_DATABASE_URL"], ["OTHER_DATABASE_URL"], /^OTHER_DATABASE_URL looks like a secret or a database/],
    ["a name the file does not have", "production", ["LEADS_ENABLED"], [], /^LEADS_ENABLED is in the Worker but not in the profile/],
    ["a name that did not arrive", "production", [], ["LEADS_ENABLED"], /^LEADS_ENABLED is in the profile file but not in the Worker/],
  ])("red: %s", (_name, profile, given, inFile, message) => {
    expect(judgeNames(profile, [...file, ...given], [...file, ...inFile])).toContainEqual(expect.stringMatching(message));
  });
});

describe("judgeBuilt", () => {
  const off = { YULA_BUILD_SHA: "a", LIFEOS_DEMO_ENABLED: "1", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "0", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "0" };
  const LOOK = "NEXT_PUBLIC_JOURNEY_PAGES";
  const on = { ...off, NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1" };
  it("the count and the speed measurement are off, or as the production profile says", () => {
    expect(judgeBuilt("preview", off)).toEqual([]);
    expect(judgeBuilt("production", on, { NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1" })).toEqual([]);
  });
  it("knows every name next.config.mjs writes into a build: a new switch belongs on the list in the same change", async () => {
    const written = (await import("../next.config.mjs")).default.env as Record<string, string>;
    const names = Object.keys(written);
    expect(names).toContain(LOOK);
    const built = Object.fromEntries(names.map((name) => [name, "0"]));
    expect(judgeBuilt("production", built)).toEqual([]);
    expect(judgeBuilt("preview", { ...built, [LOOK]: "1" })).toEqual([]);
  });
  it("the new look: on in the preview, in the production build as its file says; the scene nowhere (YL-104)", () => {
    expect(judgeBuilt("preview", { [LOOK]: "0" })).toEqual([`build value ${LOOK} must be 1`]);
    expect(judgeBuilt("production", { [LOOK]: "1" }, { [LOOK]: "1" })).toEqual([]);
    expect(judgeBuilt("production", { [LOOK]: "0" }, { [LOOK]: "1" })).toEqual([`build value ${LOOK} must be 1`]);
    expect(judgeBuilt("production", { [LOOK]: "1" })).toEqual([`build value ${LOOK} must be 0`]);
    for (const profile of ["preview", "production"]) expect(judgeBuilt(profile, { NEXT_PUBLIC_JOURNEY_SCENE: "1" })).toEqual(["build value NEXT_PUBLIC_JOURNEY_SCENE must be 0"]);
  });
  it.each<[string, "preview" | "production", Record<string, string>, Record<string, string>, string]>([
    ["on in the preview, also when its file says so", "preview", on, { NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1" }, "build value NEXT_PUBLIC_ATTRIBUTION_ENABLED must be 0"],
    ["on although the production profile does not say so", "production", on, {}, "build value NEXT_PUBLIC_ATTRIBUTION_ENABLED must be 0"],
    ["off although the production profile says on", "production", off, { NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1" }, "build value NEXT_PUBLIC_ATTRIBUTION_ENABLED must be 1"],
    ["a name outside the list", "preview", { ...off, NEW_VALUE: "0" }, {}, "build value NEW_VALUE is not on the list"],
  ])("red: %s", (_name, profile, env, vars, message) => {
    expect(judgeBuilt(profile, env, vars)).toEqual([message]);
  });
});

describe("pressProblem", () => {
  it("404 while the switch is off, 200 when it is on, and nothing else; other addresses are not its business", () => {
    for (const url of ["/press", "/en/press", "/pt-BR/press", "/es-419/press", "/zh-Hans/press"]) {
      expect(pressProblem(url, 404)).toEqual([]);
      expect(pressProblem(url, 200, { NEXT_PUBLIC_PRESS_PAGE_ENABLED: "1" })).toEqual([]);
      for (const status of [200, 307, 500]) expect(pressProblem(url, status)).toEqual([`${url}: answers ${status}, the switch of the press page asks for 404`]);
      expect(pressProblem(url, 404, { NEXT_PUBLIC_PRESS_PAGE_ENABLED: "1" })).toHaveLength(1);
    }
    for (const url of ["/", "/en/projects", "/brand/press/a.png", "/press/x"]) expect(pressProblem(url, 404)).toBeNull();
  });
});

describe("foreignNames", () => {
  it.each([
    ["the production Worker", 'service:"yulalab-web"', "yulalab-web"],
    ["the production token variable", "CLOUDFLARE_PRODUCTION_API_TOKEN", "CLOUDFLARE_PRODUCTION_API_TOKEN"],
    ["the production profile", "wrangler.production.jsonc", "wrangler.production"],
    ["a secret with a value", 'YULA_HEALTH_SECRET:"other-secret"', "a value for YULA_HEALTH_SECRET"],
    ["a secret in escaped JSON", '\\"SENDGRID_API_KEY\\":\\"other-secret\\"', "a value for SENDGRID_API_KEY"],
    ["a line of an environment file", "A=1\nCRON_SECRET=other-secret", "a value for CRON_SECRET"],
    ["an exported variable", "  export CRON_SECRET=other-secret", "a value for CRON_SECRET"],
    ["an environment file inside a text", '"A=1\\nCRON_SECRET=other-secret"', "a value for CRON_SECRET"],
    ["a database address", 'x="postgresql://user:other-secret@db.example.test/x"', "a database address"],
  ])("preview: finds %s and never prints a value", (_name, text, found) => {
    // Twice: a remembered regex position must not hide the second file.
    for (let i = 0; i < 2; i += 1) expect(foreignNames("preview", text)).toEqual([found]);
    expect(foreignNames("preview", text).join()).not.toContain("other-secret");
  });

  it("leaves the build's own name and a lookup without a value alone", () => {
    expect(foreignNames("preview", 'name:"yulalab-web-preview";process.env.YULA_HEALTH_SECRET;SENDGRID_API_KEY:""')).toEqual([]);
    expect(foreignNames("production", 'name:"yulalab-web"')).toEqual([]);
    expect(foreignNames("production", 'name:"yulalab-web-preview"')).toEqual(["yulalab-web-preview"]);
  });

  it("knows every secret the server code reads", () => {
    const code = execFileSync("git", ["grep", "-hE", "env", "--", "src"], { cwd: root, encoding: "utf8" });
    const read = [...code.matchAll(/env(?:\.|\[")([A-Z_]+(?:SECRET|KEY|DATABASE_URL|PREVIOUS))\b/g)].map((m) => m[1]);
    expect(read.length).toBeGreaterThan(5);
    expect(read.filter((k) => !SECRET_NAMES.includes(k))).toEqual([]);
  });
});

describe("publishers", () => {
  it.each([
    "    run: npx wrangler deploy",
    '    "postbuild": "opennextjs-cloudflare deploy"',
    "  run: pnpm exec wrangler versions upload",
    'spawnSync("wrangler", ["deploy"])',
    "  run: npx wrangler --config wrangler.production.jsonc deploy",
    "  uses: cloudflare/wrangler-action@v3",
    "curl https://api.cloudflare.com/client/v4",
    "  run: npx wrangler@4 deploy",
    "  run: npx opennextjs-cloudflare@latest deploy",
    "  run: pnpm dlx @opennextjs/cloudflare deploy",
    "  run: wrangler --name=x deploy",
    "  run: npx wrangler \\\n    deploy",
    "  run: wrangler delete",
    "  run: wrangler --config=$(pwd)/w.jsonc deploy",
    "  run: >\n    npx wrangler\n    deploy",
    'run(path.join(root, "node_modules/.bin/wrangler"), ["deploy"])',
    'spawnSync(bin("wrangler"), [\n  "--config", file,\n  "deploy",\n])',
    '["deploy", "--dry-run"]; run("wrangler", ["deploy"])',
  ])("finds %j", (line) => {
    const at = 2 + line.split("\n").findIndex((l) => /wrangler|opennextjs|api\.cloudflare/.test(l));
    expect(publishers({ "a.yml": `x: 1\n${line}\n` })).toEqual([`a.yml:${at}`]);
  });

  it("does not take a build, a local server or a comment for one", () => {
    const text = '"cf:build": "opennextjs-cloudflare build"\n"wrangler dev --local"\n// wrangler deploy\n"wrangler": "4.173.1"\n';
    expect(publishers({ "a.mjs": text })).toEqual([]);
  });

  it("knows the dry run of the late server part, and nothing else in that file", () => {
    const file = "scripts/cloudflare-late-server.mjs";
    const line = (args: string) => `const r = spawnSync(path.join(root, "node_modules/.bin/wrangler"), [${args}], {`;
    expect(publishers({ [file]: line('"deploy", "--dry-run", "--outdir", out') })).toEqual([]);
    expect(publishers({ [file]: line('"deploy", "--outdir", out') })).toEqual([`${file}:1`]);
  });

  it("reads a very long line quickly", () => {
    const started = Date.now();
    expect(publishers({ "a.js": "wrangler ".repeat(40_000) })).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("finds none in the workflows, package scripts, Netlify file and scripts", () => {
    const files = execFileSync("git", ["ls-files", ".github/workflows", "package.json", "netlify.toml", "scripts"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    expect(publishers(Object.fromEntries(files.map((f) => [f, readFileSync(path.join(root, f), "utf8")])))).toEqual([]);
  });
});
