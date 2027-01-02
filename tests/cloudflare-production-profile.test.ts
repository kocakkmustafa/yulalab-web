import { localConfig } from "../scripts/cloudflare-local.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { previewRobots } from "@/lib/preview-robots";
import { rootAddresses } from "../scripts/cloudflare-root-address.mjs";
import { sampleTermsPage } from "../scripts/ops/terms-in-force.mjs";
import { READY_DIR, ROOT_STATIC_PAGES } from "../scripts/cloudflare-root-pages.mjs";
import { WRAPPED_WORKER } from "../scripts/cloudflare-answer-rules.mjs";
import { writeSampleServer } from "../scripts/cloudflare-late-server.mjs";
import { STATIC_ANSWERS } from "../scripts/cloudflare-static-answers.mjs";
import { buildRecord, CANDIDATE_VARS, checkConfig, clearBuildOutput, guard, productionBuildEnv, PROFILES, readProfile, RECORD, SIGNED_LIST } from "../scripts/cloudflare-profile.mjs";
import { makePrivatePages, PRIVATE_CALL, writePrivatePages } from "../scripts/cloudflare-private-pages.mjs";
import { makeList, PURPOSE, SIGNER, SIGNERS } from "../scripts/ops/release-list.mjs";
import { asFullVersion, asPlainerVersion } from "./helpers/production-file";
import { writeUnknownBuild } from "./helpers/unknown-pages";

// YL-031: production and preview profiles. Every guard test starts from a synthetic checkout and build
// that pass every rule, changes one thing, and expects exactly that rule to refuse.

type Profile = "production" | "preview";
const root = path.resolve(__dirname, "..");
const TOKEN = "synthetic-production-token";
const goodEnv = { CLOUDFLARE_PRODUCTION_API_TOKEN: TOKEN, CLOUDFLARE_API_TOKEN: TOKEN };
/** YL-084: the guard asks for the signed list last, so this one line means that every other rule let the build through. */
const UNSIGNED = [expect.stringMatching(/^release: YULA_RELEASE_LIST and YULA_RELEASE_SIGNATURE must name/)];
const NOINDEX = '<meta name="robots" content="noindex, nofollow"/>';

let dir: string;
const git = (...args: string[]) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) as NodeJS.ProcessEnv;
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
  return execFileSync("git", [...id, ...args], { cwd: dir, encoding: "utf8", env }).trim();
};
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const edit = (file: string, change: (text: string) => string) => {
  const before = readFileSync(path.join(dir, file), "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(path.join(dir, file), after);
};
const NEXT = ".open-next/server-functions/default/.next";
// Paths as OpenNext 1.21.1 writes them for this site (read from a real build, 2026-12-22).
const HOME = ".open-next/cache/b1/route-cache/APP_PAGE/h1/$/tr.cache";
const ENGLISH = ".open-next/cache/b1/route-cache/APP_PAGE/h0/$/en.cache";
const INDEX = ".open-next/assets/index.html";
const ROBOTS = ".open-next/cache/b1/route-cache/APP_ROUTE/h2/$/robots.txt.cache";
const WORKER = ".open-next/worker.js";
const DOTENV = ".open-next/cloudflare/next-env.mjs";
const PRIVATE = await makePrivatePages(SUPPORTED_LOCALES);
const READY = `.open-next/assets/${READY_DIR}`;

const termsFile = (locale: string) => `.open-next/cache/b1/route-cache/APP_PAGE/t/$/${locale}/terms.cache`;

/** The files of a finished build that the guards read, for one profile. */
function writeBuild(profile: Profile) {
  const noindex = profile === "preview";
  const html = `<html><head>${noindex ? NOINDEX : ""}</head></html>`;
  const robotsHeader = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
  write(`${NEXT}/BUILD_ID`, "b1");
  write(`${NEXT}/required-server-files.json`, JSON.stringify({
    config: { env: { NEXT_PUBLIC_W8_EXPERIENCE: noindex ? "0" : "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_JOURNEY_SCENE: "0", YULA_BUILD_SHA: noindex ? "" : git("rev-parse", "HEAD") } },
  }));
  write(`${NEXT}/routes-manifest.json`, JSON.stringify({
    headers: [...(noindex ? [{ source: "/:path*", headers: robotsHeader }] : []), { source: "/:path*", headers: [{ key: "X-A", value: "1" }] }],
  }));
  write(".open-next/assets/_headers", `/*\n  X-A: 1\n${STATIC_ANSWERS.map((url) => `${url}\n  Content-Type: x\n`).join("")}${noindex ? "/*\n  X-Robots-Tag: noindex, nofollow\n" : ""}`);
  write(INDEX, html);
  write(ENGLISH, JSON.stringify({ type: "app", html }));
  for (const url of Object.keys(ROOT_STATIC_PAGES)) write(`${READY}${url}.html`, html);
  write(HOME, JSON.stringify({ type: "app", html }));
  // YL-039: the pages that are files at their own address, the page the Worker holds.
  const legal = `${html.replace("</html>", "<body></body></html>")}`;
  for (const [i, url] of rootAddresses().entries()) {
    const page = url === "/terms" ? legal.replace("<body>", () => `<body>${sampleTermsPage("en")}`) : legal;
    write(`.open-next/cache/b1/route-cache/APP_PAGE/l${i}/$/en${url}.cache`, JSON.stringify({ type: "app", html: page }));
    write(`.open-next/assets${url}.html`, page);
  }
  for (const locale of SUPPORTED_LOCALES) if (locale !== "en") write(termsFile(locale), JSON.stringify({ type: "app", html: legal.replace("<body>", () => `<body>${sampleTermsPage(locale)}`) }));
  write(WORKER, `${WRAPPED_WORKER}\n{ "X-A": "1"${noindex ? ', "X-Robots-Tag": "noindex, nofollow"' : ""} }\n${PRIVATE_CALL}\n`);
  writePrivatePages(path.join(dir, ".open-next"), path.join(dir, ".open-next/assets"), PRIVATE, SUPPORTED_LOCALES);
  write(".open-next/site-worker.js", "export default {};\n");
  writeSampleServer(dir);
  writeUnknownBuild(path.join(dir, ".open-next"), html.replace("</head>", "<title>x</title></head><body></body>"), rootAddresses().map((url) => `/en${url}`));
  write(".open-next/answer-rules.mjs", readFileSync(path.join(root, "scripts/cloudflare-answer-rules.mjs"), "utf8"));
  write(DOTENV, "export const production = {};\nexport const development = {};\nexport const test = {};\n");
  const robots = "User-Agent: *\nAllow: /\nDisallow: /api/\n\nHost: https://yulalab.com\nSitemap: https://yulalab.com/sitemap.xml\n";
  write(ROBOTS, JSON.stringify({ type: "route", body: robots }));
  for (const url of STATIC_ANSWERS) write(`.open-next/assets${url}`, url === "/robots.txt" ? robots : "x");
  write(".open-next/assets/cdn-cgi/_next_cache/b1/route-cache/APP_PAGE/h1/$/tr.cache", "{}");
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "yl031-"));
  git("init", "-q", "-b", "main");
  copyFileSync(path.join(root, PROFILES.preview.file), path.join(dir, PROFILES.preview.file));
  write(PROFILES.production.file, asFullVersion(readFileSync(path.join(root, PROFILES.production.file), "utf8")));
  write(".gitignore", ".open-next/\n/node_modules/\n/public/_img/\n.env*\n.dev.vars*\n");
  write("pnpm-lock.yaml", "next: 2\n");
  write("node_modules/.pnpm/lock.yaml", "next: 2\n");
  git("add", ".");
  git("commit", "-q", "-m", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("production guard", () => {
  const run = (env: Record<string, string> = goodEnv) => guard("production", dir, env);
  beforeEach(() => writeBuild("production"));

  it("allows a clean commit of main built open, with the 3D opening on, but for the signed list", () => {
    expect(run()).toEqual(UNSIGNED);
  });

  it("refuses when nothing was built", () => {
    rmSync(path.join(dir, ".open-next"), { recursive: true });
    expect(run().join("\n")).toMatch(/build: missing/);
  });

  it.each([HOME, ROBOTS])("refuses when the prerendered page %s is missing", (file) => {
    rmSync(path.join(dir, file));
    expect(run()).toEqual([expect.stringMatching(/missing prerendered/)]);
  });

  it.each(["0", ""])("refuses a build with NEXT_PUBLIC_W8_EXPERIENCE %j", (value) => {
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('EXPERIENCE":"1"', `EXPERIENCE":"${value}"`));
    expect(run()).toEqual([expect.stringMatching(/3D opening is off/)]);
  });

  it("lets the plainer version through only when the reviewed file says so: opening off in the file and in the build", () => {
    const off = (s: string) => s.replace('EXPERIENCE":"1"', 'EXPERIENCE":"0"');
    edit(PROFILES.production.file, asPlainerVersion);
    git("commit", "-qam", "plainer");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeBuild("production");
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('JOURNEY_PAGES":"1"', 'JOURNEY_PAGES":"0"'));
    expect(run()).toEqual([expect.stringMatching(/^build: the 3D opening is not off, as the file says/)]);
    edit(`${NEXT}/required-server-files.json`, off);
    expect(run()).toEqual(UNSIGNED);
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('"NEXT_PUBLIC_W8_EXPERIENCE":"0",', ""));
    expect(run()).toEqual([expect.stringMatching(/^build: the 3D opening is not off/)]);
  });

  it("refuses today's look while the file asks for the new one, and the new one while it does not (YL-104)", () => {
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('JOURNEY_PAGES":"1"', 'JOURNEY_PAGES":"0"'));
    expect(run()).toEqual([expect.stringMatching(/^build: NEXT_PUBLIC_JOURNEY_PAGES is 0, must be 1/)]);
    // The way back: "0" in the file and a new build.
    edit(PROFILES.production.file, (s) => s.replace('"NEXT_PUBLIC_JOURNEY_PAGES": "1"', '"NEXT_PUBLIC_JOURNEY_PAGES": "0"'));
    git("commit", "-qam", "back");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeBuild("production");
    expect(run()).toEqual([expect.stringMatching(/^build: NEXT_PUBLIC_JOURNEY_PAGES is 1, must be 0/)]);
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('JOURNEY_PAGES":"1"', 'JOURNEY_PAGES":"0"'));
    expect(run()).toEqual(UNSIGNED);
  });

  it.each([
    ["the Worker header", `${NEXT}/routes-manifest.json`, (s: string) => s.replace('"X-A"', '"x-robots-tag"')],
    ["the static file header", ".open-next/assets/_headers", (s: string) => `${s}/*\n  X-Robots-Tag: noindex\n`],
    ["the robots tag of a static page", INDEX, () => NOINDEX],
    ["the robots tag of the Turkish home", HOME, () => JSON.stringify({ html: NOINDEX })],
    ["a googlebot tag", HOME, () => JSON.stringify({ html: '<meta name="googlebot" content="none"/>' })],
  ])("refuses a build marked noindex by %s", (_name, file, change) => {
    edit(file, change);
    if (file === INDEX) edit(ENGLISH, () => JSON.stringify({ html: readFileSync(path.join(dir, INDEX), "utf8") })); // The file is the page of the Worker.
    expect(run()).toEqual(["build: marked noindex"]);
  });

  it.each([
    ["closes the site", (s: string) => s.replace("Disallow: /api/", "Disallow: /")],
    ["names another host", (s: string) => s.replaceAll("https://yulalab.com", "https://staging.example.test")],
  ])("refuses a robots.txt that %s", (_name, change) => {
    edit(ROBOTS, change);
    expect(run()).toEqual([expect.stringMatching(/robots\.txt/)]);
    writeBuild("production");
    edit(".open-next/assets/robots.txt", change); // the file a search engine reads (YL-039)
    expect(run()).toEqual([expect.stringMatching(/robots\.txt/)]);
  });

  it.each(STATIC_ANSWERS)("refuses a build in which the Worker would have to answer %s (YL-039)", (url) => {
    rmSync(path.join(dir, `.open-next/assets${url}`));
    expect(run()).toEqual([`build: no ready file for ${url}, so the Worker would answer (YL-039)`]);
    writeBuild("production");
    edit(".open-next/assets/_headers", (s) => s.replace(`\n${url}\n  Content-Type: x`, ""));
    expect(run()).toEqual([expect.stringContaining(`_headers gives ${url} no type`)]);
    writeBuild("preview");
    rmSync(path.join(dir, `.open-next/assets${url}`));
    expect(guard("preview", dir, {})).toEqual([`build: no ready file for ${url}, so the Worker would answer (YL-039)`]);
  });

  it("refuses a Worker without the answer rules (YL-033), and one that adds noindex", () => {
    edit(WORKER, (s) => `${s}// X-Robots-Tag\n`);
    expect(run()).toEqual(["build: marked noindex"]);
    const refused = [expect.stringMatching(/without the header, cookie and cache rules/)];
    write(WORKER, `export default {};\n${PRIVATE_CALL}\n`);
    expect(run()).toEqual(refused);
    write(WORKER, `${WRAPPED_WORKER}\n{}\n${PRIVATE_CALL}\n`); // rules without the header values
    expect(run()).toEqual(refused);
    writeBuild("production");
    write(".open-next/answer-rules.mjs", "// of an older build\n");
    expect(run()).toEqual(refused);
  });

  it("refuses terms that differ from the ones in force and have no first day, and a language without its page", () => {
    edit(termsFile("de"), (s) => s.replace("Motion+", "Motion"));
    rmSync(path.join(dir, termsFile("fr")));
    const refused = [
      expect.stringMatching(/^build: terms \(de\): differs from the terms in force and has no first day: /),
      "build: terms (fr): no finished page",
    ];
    expect(run()).toEqual(refused);
  });

  it("refuses an edited or an untracked file", () => {
    write("new.txt", "x");
    expect(run()).toEqual(["source: the checkout is not clean"]);
    rmSync(path.join(dir, "new.txt"));
    edit(".gitignore", (s) => `${s}x\n`);
    expect(run()).toEqual(["source: the checkout is not clean"]);
  });

  it.each(["--assume-unchanged", "--skip-worktree"])("refuses an edit hidden with %s", (flag) => {
    git("update-index", flag, ".gitignore");
    edit(".gitignore", (s) => `${s}x\n`);
    expect(run()).toEqual([expect.stringMatching(/told to ignore changes/)]);
  });

  it("refuses a commit that is not on main, also when it came in through a merge", () => {
    git("checkout", "-q", "-b", "side");
    git("commit", "-q", "--allow-empty", "-m", "side");
    writeBuild("production");
    expect(run()).toEqual(["source: HEAD is not a commit of main"]);
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merge", "side");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "side");
    expect(run()).toEqual(["source: HEAD is not a commit of main"]);
  });

  it("refuses when main is unknown, or the folder is not a repository", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(run()).toEqual(["source: HEAD is not a commit of main"]);
    rmSync(path.join(dir, ".git"), { recursive: true });
    expect(run().join("\n")).toMatch(/no commit to build from[\s\S]*not clean/);
  });

  it("refuses a build of another commit, or one without a commit", () => {
    git("commit", "-q", "--allow-empty", "-m", "next");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(run()).toEqual([expect.stringMatching(/not made from the checked-out commit/)]);
  });

  it.each([".env", ".env.local", ".env.production", ".dev.vars"])("refuses a git-ignored %s next to the build", (file) => {
    write(file, "X=1\n");
    expect(run()).toEqual([`source: local environment file present: ${file}`]);
  });

  it("refuses a git-ignored file inside a shipped folder", () => {
    write("public/_img/a.webp", "generated");
    write("public/.env.txt", "x");
    expect(run()).toEqual([expect.stringMatching(/git-ignored file lies in/)]);
  });

  it("refuses packages installed from another lockfile, or none installed", () => {
    write("node_modules/.pnpm/lock.yaml", "next: 1\n");
    expect(run()).toEqual([expect.stringMatching(/installed packages differ/)]);
    rmSync(path.join(dir, "node_modules"), { recursive: true });
    expect(run()).toEqual([expect.stringMatching(/installed packages differ/)]);
  });

  it("clears the generated images of an earlier branch before building, and nothing else", () => {
    write("public/_img/unreleased.webp", "x");
    write("public/og/unreleased.png", "x");
    write("public/opengraph-image/unreleased.png", "x");
    write("public/logo.svg", "x");
    clearBuildOutput(dir);
    expect(readdirSync(path.join(dir, "public"))).toEqual(["logo.svg"]);
    expect(existsSync(path.join(dir, ".open-next"))).toBe(false);
  });

  it("refuses a Worker that carries values of a local .env file, without printing them", () => {
    edit(DOTENV, (s) => s.replace("{}", '{"X":"other-secret"}'));
    expect(run()).toEqual(["build: values of a local .env file are inside the Worker"]);
  });

  it("refuses a bare wrangler deploy (page cache not filled)", () => {
    rmSync(path.join(dir, ".open-next/assets/cdn-cgi/_next_cache"), { recursive: true });
    expect(run()).toEqual([expect.stringMatching(/page cache not filled/)]);
  });

  it.each<[string, Record<string, string>]>([
    ["the preview token variable", { CLOUDFLARE_PREVIEW_API_TOKEN: "x" }],
    ["the preview switch", { YULA_PREVIEW_NOINDEX: "1" }],
    ["the preview Worker name", { WRANGLER_CI_OVERRIDE_NAME: "yulalab-web-preview" }],
    ["an env block", { CLOUDFLARE_ENV: "preview" }],
    ...["CI", "WORKERS_CI", "GITHUB_ACTIONS", "NETLIFY"].map((k) => [`an automatic job (${k})`, { [k]: "1" }] as [string, Record<string, string>]),
    ...["CLOUDFLARE_API_KEY", "CLOUDFLARE_EMAIL", "CF_API_KEY", "CF_EMAIL", "CF_API_TOKEN"].map((k) => [`an old credential (${k})`, { [k]: "x" }] as [string, Record<string, string>]),
  ])("refuses %s in the environment", (_name, extra) => {
    const problems = run({ ...goodEnv, ...extra });
    expect(problems).toEqual([expect.stringContaining(Object.keys(extra)[0])]);
  });

  it("refuses a token that did not come from the production variable, and no token at all; never prints it", () => {
    for (const env of [{}, { CLOUDFLARE_API_TOKEN: "other-secret" }, { ...goodEnv, CLOUDFLARE_API_TOKEN: "other-secret" }]) {
      const problems = run(env as Record<string, string>);
      expect(problems).toEqual([expect.stringMatching(/must be set from CLOUDFLARE_PRODUCTION_API_TOKEN/)]);
      expect(problems.join()).not.toMatch(/other-secret|synthetic/);
    }
  });

  it("build-production hands the build a fixed environment", () => {
    const env = productionBuildEnv({ PATH: "/bin", LEADS_ENABLED: "1", YULA_PREVIEW_NOINDEX: "1", NEXT_PUBLIC_SITE_URL: "x", CLOUDFLARE_API_TOKEN: "x" }, "a".repeat(40));
    expect(env).toEqual({
      PATH: "/bin", NEXT_PUBLIC_W8_EXPERIENCE: "1", YULA_BUILD_SHA: "a".repeat(40),
      LIFEOS_DEMO_ENABLED: "1", OSTINATO_DEMO_ENABLED: "1", BRAAVOLABS_DEMO_ENABLED: "1",
    });
  });
});

describe("production guard: the signed list (YL-084)", { timeout: 30_000 }, () => {
  // Made-up keys, thrown away with the folder. The list and its signature lie outside the checkout, as on the day.
  let outside: string;
  let list: string;
  let env: Record<string, string>;
  const run = (change: Record<string, string> = {}) => guard("production", dir, { ...env, ...change });
  const keygen = (...args: string[]) => execFileSync("ssh-keygen", ["-q", ...args], { cwd: outside, stdio: "pipe" });
  const sign = (key = "good", file = list) => {
    rmSync(`${file}.sig`, { force: true });
    keygen("-Y", "sign", "-f", key, "-n", PURPOSE, file);
  };
  const nameKey = (text: string) => {
    write(SIGNERS, text);
    git("add", ".");
    git("commit", "-q", "-m", "key");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    build();
  };
  /** build-production, then `release-list.mjs make`, then the page cache of the deploy command. */
  const build = () => {
    rmSync(path.join(dir, ".open-next"), { recursive: true, force: true });
    writeBuild("production");
    rmSync(path.join(dir, ".open-next/assets/cdn-cgi/_next_cache"), { recursive: true });
    write(RECORD, buildRecord(dir, git("rev-parse", "HEAD")));
    const { text, problems } = makeList(dir);
    expect(problems).toEqual([]);
    writeFileSync(list, text!);
    cpSync(path.join(dir, ".open-next/cache"), path.join(dir, ".open-next/assets/cdn-cgi/_next_cache"), { recursive: true });
  };
  const line = (key: string) => `${SIGNER} namespaces="${PURPOSE}" ${readFileSync(path.join(outside, `${key}.pub`), "utf8").split(" ").slice(0, 2).join(" ").trim()}\n`;

  beforeEach(() => {
    outside = mkdtempSync(path.join(tmpdir(), "yl084-guard-"));
    list = path.join(outside, "release.json");
    env = { ...goodEnv, [SIGNED_LIST.list]: list, [SIGNED_LIST.signature]: `${list}.sig` };
    for (const key of ["good", "other"]) keygen("-t", "ed25519", "-N", "", "-C", "", "-f", key);
    nameKey(line("good"));
    sign();
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  it("lets exactly the signed output through, also by a path from the root of the checkout", () => {
    expect(run()).toEqual([]);
    expect(run({ [SIGNED_LIST.list]: path.relative(dir, list), [SIGNED_LIST.signature]: path.relative(dir, `${list}.sig`) })).toEqual([]);
  });

  it.each([[SIGNED_LIST.list], [SIGNED_LIST.signature]])("refuses without %s, and when it names nothing that can be read", (name) => {
    expect(run({ [name]: "" })).toEqual([expect.stringMatching(new RegExp(`^release: ${name} must name`))]);
    expect(run({ [name]: path.join(outside, "none") })).toEqual([expect.stringMatching(/^release: (list: the file could not be read|signature: the file is missing)$/)]);
    expect(run({ [name]: outside })).toHaveLength(1); // a folder
  });

  it("refuses while no key is named", () => {
    nameKey("# no key\n");
    sign();
    expect(run()).toEqual(["release: signature: no key is named yet, so nobody can have signed"]);
  });

  it("refuses another key, and a list that was changed after the signature", () => {
    sign("other");
    expect(run()).toEqual(["release: signature: not made with the named key over exactly this list"]);
    sign();
    const text = readFileSync(list, "utf8");
    writeFileSync(list, text.replace('"build": "b1"', '"build": "b2"'));
    expect(run()).toEqual(["release: signature: not made with the named key over exactly this list"]);
  });

  it("refuses an output that is not the signed one, with every file by name", () => {
    write(".open-next/site-worker.js", "export default 1;\n");
    write(".open-next/assets/more.js", "x");
    expect(run()).toEqual(["release: extra: assets/more.js", "release: changed: site-worker.js"]);
  });

  it("refuses the signed list of another commit, and a signed rehearsal", () => {
    const old = path.join(outside, "old.json");
    copyFileSync(list, old);
    sign("good", old);
    git("commit", "-q", "--allow-empty", "-m", "next");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    build();
    expect(run({ [SIGNED_LIST.list]: old, [SIGNED_LIST.signature]: `${old}.sig` })).toEqual(expect.arrayContaining([expect.stringMatching(/^release: list: made for another commit/)]));
    rmSync(path.join(dir, ".open-next/assets/cdn-cgi/_next_cache"), { recursive: true });
    writeFileSync(list, makeList(dir, { rehearsal: true }).text!);
    cpSync(path.join(dir, ".open-next/cache"), path.join(dir, ".open-next/assets/cdn-cgi/_next_cache"), { recursive: true });
    sign();
    expect(run()).toEqual(["release: list: made as a rehearsal, not for the candidate"]);
  });

  it("no variable or word on the command line leaves the question out, and the preview is not asked", () => {
    const code = readFileSync(path.join(root, "scripts/cloudflare-profile.mjs"), "utf8");
    // Every variable the guards read by name. A new one is a reviewed change of this list.
    expect([...new Set([...code.matchAll(/\benv\.([A-Z]\w+)/g)].map((m) => m[1]))].sort()).toEqual(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ENV", "CLOUDFLARE_PRODUCTION_API_TOKEN", "NEXT_PUBLIC_JOURNEY_PAGES", "NEXT_PUBLIC_JOURNEY_SCENE", "NEXT_PUBLIC_W8_EXPERIENCE", "WRANGLER_CI_OVERRIDE_NAME", "YULA_BUILD_SHA"]);
    expect(run({ [SIGNED_LIST.list]: "", YULA_RELEASE_UNSIGNED: "1", FORCE: "1" })).toHaveLength(1);
    writeBuild("preview");
    expect(guard("preview", dir, {})).toEqual([]);
  });
});

// YL-092: the two private pages.
it.each(["production", "preview"] as const)("%s guard requires every ready private page, with the policy of its own script", (profile) => {
  const run = () => guard(profile, dir, profile === "production" ? goodEnv : {});
  writeBuild(profile);
  edit(".open-next/assets/cdn-cgi/_yula_private/consent/de.html", (s) => s.replace("location.hash", "location.hasH"));
  expect(run()).toEqual([expect.stringMatching(/do not belong together: consent\/de /)]);
  rmSync(path.join(dir, ".open-next/assets/cdn-cgi/_yula_private/consent/de.html"));
  expect(run()).toEqual([expect.stringMatching(/private pages are not exactly one per page and language/)]);
});

// YL-032: the ready files and their entry are required. YL-039: at its own address only a page that is switched on, and only as the Worker has it.
it.each(["production", "preview"] as const)("%s guard requires the ready files and the entry that serves them", (profile) => {
  const run = () => guard(profile, dir, profile === "production" ? goodEnv : {});
  writeBuild(profile);
  expect(run()).toEqual(profile === "production" ? UNSIGNED : []);
  edit(INDEX, (s) => `${s}x`); // YL-LANG: the home page is a file too, and only as the Worker has it.
  expect(run()).toEqual([expect.stringMatching(/file \/ is not the page of the Worker/)]);
  rmSync(path.join(dir, INDEX));
  expect(run()).toEqual([expect.stringMatching(/^build: missing .*assets\/index\.html/)]);
  writeBuild(profile);
  for (const url of ["/privacy/lifeos", "/projects", "/projects/lifeos"]) {
    const file = `.open-next/assets${url}.html`;
    edit(file, (s) => `${s}x`);
    expect(run()).toEqual([expect.stringMatching(new RegExp(`${url} is not the page of the Worker`))]);
    rmSync(path.join(dir, file));
    expect(run()).toEqual([expect.stringMatching(new RegExp(`${url} is switched on.*missing`))]);
    writeBuild(profile);
  }
  writeBuild(profile);
  rmSync(path.join(dir, `${READY}/terms.html`));
  expect(run()).toEqual([expect.stringMatching(/ready files are missing: terms\.html/)]);
  rmSync(path.join(dir, READY), { recursive: true });
  expect(run()).toEqual([expect.stringMatching(/ready files are missing: accessibility\.html, /)]);
  writeBuild(profile);
  write(`${READY}/contact.html`, "x");
  expect(run()).toEqual([expect.stringMatching(/not on the list: contact\.html/)]);
  const config = { ...readProfile(root, profile), main: ".open-next/worker.js" };
  expect(checkConfig(profile, config)).toEqual([expect.stringMatching(/"main" must be "scripts\/cloudflare-worker\.mjs"/)]);
}, 30_000);

// YL-104: the founder opened the new look for the finished site on 2026-12-25; the scene behind the list has no "on" yet.
describe("the new look", () => {
  it.each(["production", "preview"] as const)("%s refuses a build with the scroll scene", (profile) => {
    writeBuild(profile);
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('JOURNEY_SCENE":"0"', 'JOURNEY_SCENE":"1"'));
    expect(guard(profile, dir, profile === "production" ? goodEnv : {})).toEqual(["build: the scroll scene is on (NEXT_PUBLIC_JOURNEY_SCENE)"]);
  });

  it("is on in the production file, which may take it back but may not name the scene", () => {
    const config = readProfile(dir, "production");
    const look = (name: string, value: string) => checkConfig("production", { ...config, vars: { ...config.vars, [name]: value } });
    expect(config.vars).toMatchObject({ LIFEOS_DEMO_ENABLED: "1", OSTINATO_DEMO_ENABLED: "1", BRAAVOLABS_DEMO_ENABLED: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1" });
    expect(look("NEXT_PUBLIC_JOURNEY_PAGES", "0")).toEqual([]);
    expect(look("NEXT_PUBLIC_JOURNEY_PAGES", "yes")).toHaveLength(1);
    expect(look("NEXT_PUBLIC_JOURNEY_SCENE", "1")).toEqual([expect.stringContaining("NEXT_PUBLIC_JOURNEY_SCENE holds a value this profile does not allow")]);
    expect(productionBuildEnv({}, "a", config.vars)).toMatchObject({ NEXT_PUBLIC_JOURNEY_PAGES: "1" });
  });

  it("is on in the closed preview, and a preview build without it is refused", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(scripts["cf:build"]).toMatch(/^YULA_PREVIEW_NOINDEX=1 NEXT_PUBLIC_JOURNEY_PAGES=1 opennextjs-cloudflare build && /);
    writeBuild("preview");
    edit(`${NEXT}/required-server-files.json`, (s) => s.replace('JOURNEY_PAGES":"1"', 'JOURNEY_PAGES":"0"'));
    expect(guard("preview", dir, {})).toEqual([expect.stringMatching(/^build: NEXT_PUBLIC_JOURNEY_PAGES is 0, must be 1/)]);
  });

  it("does not reach the live site: its build command and settings name no switch of the look", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const netlify = readFileSync(path.join(root, "netlify.toml"), "utf8");
    expect(netlify).toMatch(/^\[build\]\n {2}command = "pnpm build"$/m);
    expect(netlify + scripts.build).not.toContain("JOURNEY");
  });
});

describe("preview guard", () => {
  const run = (env: Record<string, string> = {}) => guard("preview", dir, env);
  beforeEach(() => writeBuild("preview"));

  it("allows a noindex build, also in Workers Builds", () => {
    expect(run({ CI: "true", WORKERS_CI: "1", WRANGLER_CI_OVERRIDE_NAME: "yulalab-web-preview" })).toEqual([]);
  });

  it.each([
    ["the Worker header", `${NEXT}/routes-manifest.json`, (s: string) => s.replace("noindex", "all"), /Worker pages/],
    ["the Worker header on every path", `${NEXT}/routes-manifest.json`, (s: string) => s.replace("/:path*", "/en"), /Worker pages/],
    ["the static file header", ".open-next/assets/_headers", (s: string) => s.replace("noindex", "all"), /static files/],
    ["the robots tag of a static page", INDEX, () => "<html></html>", /robots tag/],
    ["the robots tag of the Turkish home", HOME, () => '{"html":""}', /robots tag/],
  ])("refuses a build without %s", (_name, file, change, message) => {
    edit(file, change);
    if (file === INDEX) edit(ENGLISH, () => JSON.stringify({ html: readFileSync(path.join(dir, INDEX), "utf8") }));
    expect(run()).toEqual([expect.stringMatching(message)]);
  });

  it.each([
    ["production token variable", { CLOUDFLARE_PRODUCTION_API_TOKEN: "x" }],
    ["production Worker name", { WRANGLER_CI_OVERRIDE_NAME: "yulalab-web" }],
  ])("refuses the %s", (_name, extra) => {
    expect(run(extra as Record<string, string>)).toEqual([expect.stringContaining(Object.keys(extra)[0])]);
  });

  it("refuses a Worker that carries values of a local .env file (a production database address, for example)", () => {
    edit(DOTENV, (s) => s.replace("{}", '{"X":"other-secret"}'));
    expect(run()).toEqual(["build: values of a local .env file are inside the Worker"]);
  });

  it("refuses the production artifact", () => {
    writeBuild("production");
    expect(run()).toHaveLength(3);
  });
});

describe.each(["production", "preview"] as const)("%s profile file", (profile) => {
  const config = readProfile(root, profile);
  const other = PROFILES[profile === "production" ? "preview" : "production"].name;

  it("passes as committed", () => {
    expect(checkConfig(profile, config)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["the other Worker's name", { name: other }],
    ["a flipped workers_dev", { workers_dev: profile === "production" }],
    ["public version addresses", { preview_urls: true }],
    ["no guard", { build: undefined }],
    ["a guard that cannot fail", { build: { command: `node scripts/cloudflare-profile.mjs guard-${profile} || true` } }],
    ["a route", { routes: [{ pattern: "yulalab.com", custom_domain: true }] }],
    ["an account id", { account_id: "0" }],
    ["a cron trigger", { triggers: { crons: ["* * * * *"] } }],
    ["an env block", { env: { x: {} } }],
    ["a database binding", { hyperdrive: [{ binding: "DB", id: "0" }] }],
    ["a service binding to the other Worker", { services: [{ binding: "S", service: other }] }],
    ["an unknown variable", { vars: { ...(config.vars as object), LEADS_ENABLE: "1" } }],
    ["a secret", { vars: { ...(config.vars as object), SENDGRID_API_KEY: "x" } }],
    ["automatic deletion", { vars: { ...(config.vars as object), YULA_PURGE_ENABLED: "1" } }],
    ["no variables", { vars: undefined }],
    ["a closed demo flag", { vars: { ...(config.vars as object), LIFEOS_DEMO_ENABLED: "0" } }],
    ["another asset folder", { assets: { ...(config.assets as object), directory: "public" } }],
    ["another asset binding", { assets: { ...(config.assets as object), binding: "PREVIEW_ASSETS" } }],
  ])("refuses %s", (_name, change) => {
    expect(checkConfig(profile, { ...config, ...change })).not.toEqual([]);
  });
});

// YL-092: the way through Hyperdrive is prepared, not used.
describe("database bindings", () => {
  const production = readProfile(root, "production");
  const intake = { binding: "YULA_INTAKE_HYPERDRIVE", id: "a".repeat(32) };
  const mail = { binding: "YULA_MAIL_HYPERDRIVE", id: "b".repeat(32) };
  const tally = { binding: "YULA_TALLY_HYPERDRIVE", id: "d".repeat(32) };
  const problems = (hyperdrive: unknown) => checkConfig("production", { ...production, hyperdrive });

  it("only the production file may get them; the committed file is judged as it is, with or without", () => {
    expect(checkConfig("production", production)).toEqual([]);
    expect("hyperdrive" in readProfile(root, "preview")).toBe(false);
    expect(problems([intake, mail])).toEqual([]);
    expect(problems([tally, mail, intake])).toEqual([]);
    expect(checkConfig("preview", { ...readProfile(root, "preview"), hyperdrive: [intake, mail] })).toEqual([expect.stringMatching(/"hyperdrive" is not allowed/)]);
  });

  it.each<[string, unknown]>([
    ["one role alone", [intake]],
    ["the access that may delete", [intake, mail, { binding: "YULA_PURGE_HYPERDRIVE", id: "c".repeat(32) }]],
    ["the deleting access in place of the mail", [intake, { ...mail, binding: "YULA_PURGE_HYPERDRIVE" }]],
    ["counting without the mail", [intake, tally]],
    ["counting alone", [tally]],
    ["counting twice", [intake, mail, tally, { ...tally, id: "e".repeat(32) }]],
    ["counting on the configuration of the forms", [intake, mail, { ...tally, id: intake.id }]],
    ["one role twice", [intake, { ...intake, id: mail.id }]],
    ["both roles on one configuration", [intake, { ...mail, id: intake.id }]],
    ["a made-up id", [intake, { ...mail, id: "0".repeat(32) }]],
    ["an access written into the file", [intake, { ...mail, localConnectionString: "postgres://x" }]],
    ["no list", {}],
    ["an empty list", []],
  ])("refuse %s", (_name, value) => {
    expect(problems(value)).toEqual([expect.stringMatching(/"hyperdrive" must be exactly/)]);
  });
});

// YL-092: `wrangler dev` does not start with such a binding unless it is told a database on this computer.
describe("the local copy of a build with database bindings", () => {
  const hyperdrive = ["YULA_INTAKE_HYPERDRIVE", "YULA_MAIL_HYPERDRIVE"].map((binding, i) => ({ binding, id: String(i + 1).repeat(32) }));
  const production = readProfile(root, "production");

  it("starts, and no address in it leads to a database", () => {
    const local = localConfig({ ...production, hyperdrive });
    expect(local.hyperdrive.map((b: { binding: string }) => b.binding)).toEqual(hyperdrive.map((b) => b.binding));
    for (const b of local.hyperdrive) expect(new URL(b.localConnectionString)).toMatchObject({ protocol: "postgres:", hostname: "127.0.0.1", port: "1" });
    expect(hyperdrive[0]).not.toHaveProperty("localConnectionString");
    expect(local).toMatchObject({ name: "local-check-only", main: production.main });
    expect(local.build).toBeUndefined();
  });

  it("stays without them when the file has none", () => {
    const without = { ...production };
    delete without.hyperdrive;
    expect("hyperdrive" in localConfig(without, "entry.mjs")).toBe(false);
    expect(localConfig(without, "entry.mjs").main).toBe("entry.mjs");
  });
});

// YL-092: with the way through Hyperdrive the Worker has to run next to the database; the line comes with the ids.
describe("the place next to the database", () => {
  const production = readProfile(root, "production");

  it("only the production file may name it", () => {
    expect("placement" in readProfile(root, "preview")).toBe(false);
    for (const region of ["aws:eu-central-1", "gcp:europe-west3", "azure:westeurope"]) {
      expect(checkConfig("production", { ...production, placement: { region } }), region).toEqual([]);
    }
    expect(checkConfig("preview", { ...readProfile(root, "preview"), placement: { region: "aws:eu-central-1" } }))
      .toEqual([expect.stringMatching(/"placement" is not allowed/)]);
  });

  it.each<[string, unknown]>([
    ["Cloudflare's own choice", { mode: "smart" }],
    ["a region without its cloud", { region: "eu-central-1" }],
    ["an address of a host", { host: "db.example.test:5432" }],
    ["a region and something else", { region: "aws:eu-central-1", mode: "targeted" }],
    ["a region with a space", { region: "aws:eu central 1" }],
    ["a list", [{ region: "aws:eu-central-1" }]],
    ["a list in place of the region", { region: ["aws:eu-central-1"] }],
    ["a region that is no text", { region: { toString: "x" } }],
    ["a number", { region: 1 }],
    ["no region", {}],
    ["nothing", null],
  ])("refuses %s", (_name, placement) => {
    expect(checkConfig("production", { ...production, placement })).toEqual([expect.stringMatching(/"placement" must be exactly/)]);
  });
});

// YL-045: the settings of the full candidate live in the reviewed production file, and only there.
describe("settings of the candidate", () => {
  const withVar = (profile: Profile, name: string, value: string) => {
    const config = readProfile(root, profile);
    return checkConfig(profile, { ...config, vars: { ...config.vars, [name]: value } });
  };

  it("production may hold each of them with a value the code knows; the preview none", () => {
    for (const [name, { values }] of Object.entries(CANDIDATE_VARS as Record<string, { values: string[] }>)) {
      for (const value of values) {
        expect(withVar("production", name, value), `${name}=${value}`).toEqual([]);
        expect(withVar("preview", name, value), name).toEqual([expect.stringMatching(/three demo flags only/)]);
      }
      expect(withVar("production", name, "yes"), name).toEqual([expect.stringMatching(new RegExp(`${name} holds a value`))]);
    }
  });

  it("the file may name the 3D opening only to switch it off, and the preview not at all", () => {
    expect(withVar("production", "NEXT_PUBLIC_W8_EXPERIENCE", "0")).toEqual([]);
    for (const value of ["1", "", "off"]) expect(withVar("production", "NEXT_PUBLIC_W8_EXPERIENCE", value), value).toEqual([expect.stringMatching(/holds a value/)]);
    expect(withVar("preview", "NEXT_PUBLIC_W8_EXPERIENCE", "0")).toEqual([expect.stringMatching(/three demo flags only/)]);
  });

  it("the committed file holds only what the founder has opened so far, or on the day of the move every one, and nothing else", () => {
    const demos = ["BRAAVOLABS_DEMO_ENABLED", "LIFEOS_DEMO_ENABLED", "OSTINATO_DEMO_ENABLED"];
    const names = Object.keys(readProfile(root, "production").vars).sort();
    const vars = readProfile(root, "production").vars;
    // The commit of the plainer version (docs/operations/plainer-version.md): the opening named, both looks off.
    const plainer = "NEXT_PUBLIC_W8_EXPERIENCE" in vars;
    if (plainer) expect(vars.NEXT_PUBLIC_JOURNEY_PAGES).toBe("0");
    const text = readFileSync(path.join(root, PROFILES.production.file), "utf8");
    expect(text).toBe((plainer ? asPlainerVersion : asFullVersion)(text)); // the made-up builds above stand on these two forms
    const opened = ["NEXT_PUBLIC_JOURNEY_PAGES", ...(plainer ? ["NEXT_PUBLIC_W8_EXPERIENCE"] : [])]; // YL-104, 2026-12-25
    if (names.length > demos.length + opened.length) expect(names).toEqual([...demos, ...Object.keys(CANDIDATE_VARS)].sort());
    else expect(names).toEqual([...demos, ...opened].sort());
  });

  it("the build gets the switches the pages are made with from the file, never from the shell, and nothing else", () => {
    const env = productionBuildEnv({ LEADS_ENABLED: "0", STUDIO_ENABLED: "false", NEXT_PUBLIC_W8_EXPERIENCE: "0" }, "a".repeat(40),
      { LEADS_ENABLED: "1", ALTCHA_ENABLED: "1", YULA_FROM_NAME: "Yula Lab", SOMETHING: "1" });
    expect(env).toEqual({
      LEADS_ENABLED: "1", ALTCHA_ENABLED: "1", NEXT_PUBLIC_W8_EXPERIENCE: "1", YULA_BUILD_SHA: "a".repeat(40),
      LIFEOS_DEMO_ENABLED: "1", OSTINATO_DEMO_ENABLED: "1", BRAAVOLABS_DEMO_ENABLED: "1",
    });
    // The opening goes off by the file alone, and by nothing else in it.
    expect(productionBuildEnv({}, "", { NEXT_PUBLIC_W8_EXPERIENCE: "0" }).NEXT_PUBLIC_W8_EXPERIENCE).toBe("0");
    for (const vars of [{}, undefined, { NEXT_PUBLIC_W8_EXPERIENCE: "" }]) expect(productionBuildEnv({}, "", vars).NEXT_PUBLIC_W8_EXPERIENCE).toBe("1");
  });
});

describe("nothing deploys production by itself", () => {
  it("no workflow, package script or Netlify file names the production profile or deploys a Worker", () => {
    const workflows = path.join(root, ".github/workflows");
    const files = [...readdirSync(workflows).map((f) => path.join(workflows, f)), path.join(root, "package.json"), path.join(root, "netlify.toml")];
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/wrangler\.production|cloudflare-profile|(wrangler|opennextjs-cloudflare)\s+(deploy|upload|versions)/);
    }
  });

  it("a refused build-production leaves no artifact that could be deployed later", () => {
    mkdirSync(path.join(dir, "scripts"));
    mkdirSync(path.join(dir, "scripts/ops"));
    for (const f of ["cloudflare-profile", "cloudflare-root-address", "cloudflare-root-pages", "cloudflare-answer-rules", "cloudflare-late-server", "cloudflare-static-answers", "cloudflare-private-pages", "cloudflare-private-answer", "cloudflare-unknown-address", "cloudflare-unknown-answer", "ops/release-list", "ops/output-files", "ops/terms-in-force"].map((n) => `scripts/${n}.mjs`).concat("scripts/ops/terms-in-force-texts.json")) copyFileSync(path.join(root, f), path.join(dir, f));
    for (const f of ["src/i18n/locales.ts", "src/data/motion-consent-config.ts"]) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      copyFileSync(path.join(root, f), path.join(dir, f));
    }
    rmSync(path.join(dir, "node_modules"), { recursive: true });
    symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
    writeBuild("production");
    const r = spawnSync(process.execPath, [path.join(dir, "scripts/cloudflare-profile.mjs"), "build-production"], { encoding: "utf8" });
    // `dir` is itself behind a symlink on macOS: the command must still run, and refuse (untracked files here).
    expect([r.status, r.stderr]).toEqual([1, expect.stringMatching(/not clean/)]);
    expect(readdirSync(dir)).not.toContain(".open-next");
    // The last line of the command tells the plainer version from the one that serves.
    const last = () => spawnSync(process.execPath, [path.join(dir, "scripts/cloudflare-profile.mjs"), "guard-production"], { encoding: "utf8" }).stdout;
    expect(last()).not.toContain("PLAINER VERSION");
    edit(PROFILES.production.file, asPlainerVersion);
    expect(last()).toMatch(/PLAINER VERSION, 3D opening off/);
  }, 60_000);

  it("the command exits 1 on a refusal and 2 on a wrong mode", () => {
    const script = path.join(root, "scripts/cloudflare-profile.mjs");
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1" } as unknown as NodeJS.ProcessEnv;
    const refused = spawnSync(process.execPath, [script, "guard-production"], { encoding: "utf8", env });
    expect([refused.status, refused.stdout]).toEqual([1, expect.stringMatching(/REFUSED/)]);
    expect(spawnSync(process.execPath, [script, "deploy"], { env }).status).toBe(2);
  }, 60_000);
});

describe("robots tag of a preview build", () => {
  it("is noindex only for the exact preview switch, and never on Netlify", () => {
    expect(previewRobots({ YULA_PREVIEW_NOINDEX: "1" })).toEqual({ index: false, follow: false });
    for (const env of [{}, { YULA_PREVIEW_NOINDEX: "0" }, { YULA_PREVIEW_NOINDEX: "1", NETLIFY: "true" }]) {
      expect(previewRobots(env as Record<string, string>)).toBeUndefined();
    }
  });
});
