import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { foreignNames, judgeSearch, publishers, SECRET_NAMES } from "../scripts/cloudflare-proof.mjs";

// YL-031b: the judgements of the proof command. The proof itself runs on a finished build:
// node scripts/cloudflare-proof.mjs preview | production
const root = path.resolve(__dirname, "..");
const html = { "content-type": "text/html; charset=utf-8" };
const robots = { "x-robots-tag": "noindex, nofollow" };
const TAG = '<meta name="robots" content="noindex, nofollow"/>';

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
