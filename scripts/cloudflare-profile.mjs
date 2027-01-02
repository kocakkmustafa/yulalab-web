// YL-031: the two Cloudflare profiles and their guards. docs/operations/production-profile.md
//   node scripts/cloudflare-profile.mjs build-production   build the production artifact (no deploy)
//   node scripts/cloudflare-profile.mjs guard-production   run by wrangler (wrangler.production.jsonc `build`)
//   node scripts/cloudflare-profile.mjs guard-preview      run by wrangler (wrangler.jsonc `build`)
// Each guard lists every broken rule and exits 1; a missing file or an unreadable answer is a broken
// rule or a crash, never a pass. It prints variable names, never values. It never deploys.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { WRAPPED_WORKER } from "./cloudflare-answer-rules.mjs";
import { LATE_SETTINGS, lateServerProblems, NEW_MODULES_SINCE } from "./cloudflare-late-server.mjs";
import { PRIVATE_FROM_FILE, privatePageProblems } from "./cloudflare-private-pages.mjs";
import { STATIC_ANSWERS } from "./cloudflare-static-answers.mjs";
import { rootAddressProblems } from "./cloudflare-root-address.mjs";
import { READY_DIR, ROOT_STATIC_PAGES } from "./cloudflare-root-pages.mjs";
import { UNKNOWN_FROM_FILE, unknownAddressProblems } from "./cloudflare-unknown-address.mjs";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";
// The two files import each other: neither may use a name of the other before both are read, only inside functions.
import { checkSigned } from "./ops/release-list.mjs";
import { termsProblems } from "./ops/terms-in-force.mjs";

const ORIGIN = "https://yulalab.com";
// Written by `pnpm build` into public/, git-ignored, and never cleaned there.
const GENERATED = ["public/_img", "public/og", "public/opengraph-image"];
export const DEMO_FLAGS = ["BRAAVOLABS_DEMO_ENABLED", "LIFEOS_DEMO_ENABLED", "OSTINATO_DEMO_ENABLED"];
export const PROFILES = Object.freeze({
  production: { file: "wrangler.production.jsonc", name: "yulalab-web", workersDev: false, foreign: /PREVIEW/i },
  preview: { file: "wrangler.jsonc", name: "yulalab-web-preview", workersDev: true, foreign: /PRODUCTION/i },
});

/**
 * YL-045: the settings of the full candidate that are no secrets, with every value the production file may hold.
 * They live in the reviewed file, not in the panel: a deploy replaces the panel's variables by the file's, so a form
 * switched on in the panel would close with the next deploy. `build`: also read while the pages are made; the build gets
 * it from the same file, so pages and Worker cannot disagree. Absent = off. Which state belongs to the day of the move:
 * scripts/ops/cut-over-list.mjs. Automatic deletion has no "on" here; that takes a reviewed change of this list.
 */
export const CANDIDATE_VARS = Object.freeze({
  LEADS_ENABLED: { values: ["0", "1"], build: true },
  STUDIO_ENABLED: { values: ["false", "true"], build: true },
  ALTCHA_ENABLED: { values: ["0", "1"], build: true },
  REQUEST_GATE_ENABLED: { values: ["0", "1"], build: true },
  NEXT_PUBLIC_ATTRIBUTION_ENABLED: { values: ["0", "1"], build: true },
  NEXT_PUBLIC_FIELD_SPEED_ENABLED: { values: ["0", "1"], build: true },
  NEXT_PUBLIC_PRESS_PAGE_ENABLED: { values: ["0"], build: true },
  NEXT_PUBLIC_JOURNEY_PAGES: { values: ["0", "1"], build: true },
  NEXT_PUBLIC_JOURNEY_SCENE: { values: ["0"], build: true },
  EVENTS_V2_ENABLED: { values: ["0", "1"] },
  ERROR_REPORTS_ENABLED: { values: ["0", "1"] },
  MAIL_SITE_TEXT_ENABLED: { values: ["0", "1"] },
  MAIL_QUOTA_ENABLED: { values: ["0", "1"] },
  YULA_PURGE_ENABLED: { values: ["0"] },
  YULA_DATABASE_SCHEMA: { values: ["yulalab_private"] },
  YULA_MAIL_FROM: { values: ["yula@yulalab.com"] },
  YULA_FROM_NAME: { values: ["Yula Lab"] },
  YULA_REPLY_TO: { values: ["yula@yulalab.com"] },
  YULA_LEADS_INTERNAL_ADDRESS: { values: ["yula@yulalab.com"] },
});

/**
 * The 3D opening. On in every production build, unless the reviewed file says "0": that is the plainer version, the way back that lies
 * ready at the host beside the full one (docs/operations/plainer-version.md). Not in CANDIDATE_VARS on purpose: the file of the version
 * that is meant to serve does not name it. The command says so in its last line, so that the two are not taken for each other.
 */
export const OPENING = "NEXT_PUBLIC_W8_EXPERIENCE";
export const openingOf = (vars) => (vars?.[OPENING] === "0" ? "0" : "1");

/** YL-104: switches that `pnpm cf:build` sets for the closed preview, so that what is looked at is what will go out. */
export const PREVIEW_BUILD = Object.freeze({ NEXT_PUBLIC_JOURNEY_PAGES: "1" });

/**
 * YL-092: the ways to the database the production file may name, both or none: a form writes with one role and its mail
 * leaves with the other. The access that may delete has none. docs/operations/database-connections.md.
 * Counting has a way of its own, only next to these two, and the site works without it.
 */
export const DATABASE_BINDINGS = Object.freeze(["YULA_INTAKE_HYPERDRIVE", "YULA_MAIL_HYPERDRIVE"]);
export const COUNTING_BINDING = "YULA_TALLY_HYPERDRIVE";

function databaseBindingsRight(value) {
  if (!Array.isArray(value)) return false;
  const names = [...DATABASE_BINDINGS, ...(value.some((b) => b?.binding === COUNTING_BINDING) ? [COUNTING_BINDING] : [])];
  if (value.length !== names.length) return false;
  const shaped = value.every((b) => sameKeys(b, ["binding", "id"]) && /^[0-9a-f]{32}$/.test(b.id) && !/^0+$/.test(b.id));
  return shaped && names.every((name) => value.some((b) => b.binding === name)) && new Set(value.map((b) => b.id)).size === value.length;
}

/** YL-092: the Worker runs next to the database: one named region, no host and not Cloudflare's own choice. */
const placementRight = (value) => sameKeys(value, ["region"]) && typeof value.region === "string" && /^(aws|gcp|azure):[a-z0-9]+(-[a-z0-9]+)*$/.test(value.region);

/** Parsed profile file. Throws on a syntax error. */
export function readProfile(root, profile) {
  const file = path.join(root, PROFILES[profile].file);
  const { config, error } = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
  if (error) throw new Error(`${PROFILES[profile].file} is not valid JSONC`);
  return config;
}

const sameKeys = (value, keys) => JSON.stringify(Object.keys(value ?? {}).sort()) === JSON.stringify([...keys].sort());

/**
 * The whole file is an allowlist: a route, account id, env block, trigger or any binding besides the
 * static assets is refused until someone adds it here on purpose.
 */
export function checkConfig(profile, config) {
  const { name, workersDev, file } = PROFILES[profile];
  const out = [];
  const expected = { name, main: "scripts/cloudflare-worker.mjs", workers_dev: workersDev, preview_urls: false };
  for (const [key, value] of Object.entries(expected)) {
    if (config[key] !== value) out.push(`${file}: "${key}" must be ${JSON.stringify(value)}`);
  }
  if (!sameKeys(config.build, ["command"]) || config.build.command !== `node scripts/cloudflare-profile.mjs guard-${profile}`) {
    out.push(`${file}: "build" must run this guard and nothing else`);
  }
  // YL-093. An older date brings back the old way of loading modules: then the late server part is read at every start and fails.
  for (const [key, value] of Object.entries(LATE_SETTINGS)) {
    if (JSON.stringify(config[key]) !== JSON.stringify(value)) out.push(`${file}: "${key}" must be ${JSON.stringify(value)} (YL-093)`);
  }
  if (!(config.compatibility_date >= NEW_MODULES_SINCE) || config.compatibility_flags?.includes("legacy_module_registry")) out.push(`${file}: "compatibility_date" must be ${NEW_MODULES_SINCE} or later (YL-093)`);
  const allowed = [...Object.keys(expected), ...Object.keys(LATE_SETTINGS), "$schema", "build", "compatibility_date", "compatibility_flags", "assets", "vars",
    ...(profile === "production" ? ["hyperdrive", "placement"] : [])];
  for (const key of Object.keys(config)) {
    if (!allowed.includes(key)) out.push(`${file}: "${key}" is not allowed in this profile`);
  }
  if (!sameKeys(config.assets, ["directory", "binding", "html_handling", "not_found_handling"])
    || config.assets.binding !== "ASSETS" || config.assets.directory !== ".open-next/assets") {
    out.push(`${file}: "assets" must be the ASSETS binding on .open-next/assets only`);
  }
  if (profile === "production" && "hyperdrive" in config && !databaseBindingsRight(config.hyperdrive)) {
    out.push(`${file}: "hyperdrive" must be exactly ${DATABASE_BINDINGS.join(" and ")}, with or without ${COUNTING_BINDING}, each with its own id and nothing else`);
  }
  if (profile === "production" && "placement" in config && !placementRight(config.placement)) {
    out.push(`${file}: "placement" must be exactly { "region": "<aws, gcp or azure>:<region of the database>" }`);
  }
  const extra = profile === "production" ? { ...CANDIDATE_VARS, [OPENING]: { values: ["0"] } } : {};
  const names = Object.keys(config.vars ?? {});
  if (DEMO_FLAGS.some((k) => config.vars?.[k] !== "1") || names.some((k) => !DEMO_FLAGS.includes(k) && !Object.hasOwn(extra, k))) {
    out.push(`${file}: "vars" must be the three demo flags${profile === "production" ? ` and names of CANDIDATE_VARS (or ${OPENING} for the plainer version)` : ""} only`);
  }
  for (const k of names.filter((n) => Object.hasOwn(extra, n) && !extra[n].values.includes(config.vars[n]))) {
    out.push(`${file}: ${k} holds a value this profile does not allow`);
  }
  return out;
}

/** Environment of the command. Wrangler reads these variables itself, so they can redirect a deploy. */
export function checkEnv(profile, env) {
  const { name, foreign } = PROFILES[profile];
  const out = [];
  const set = Object.keys(env).filter((k) => env[k]);
  for (const k of set) {
    if (/^(CLOUDFLARE|CF|WRANGLER|YULA)_/.test(k) && foreign.test(k)) out.push(`environment: ${k} belongs to the other profile`);
  }
  if (env.WRANGLER_CI_OVERRIDE_NAME && env.WRANGLER_CI_OVERRIDE_NAME !== name) {
    out.push("environment: WRANGLER_CI_OVERRIDE_NAME names another Worker");
  }
  if (env.CLOUDFLARE_ENV) out.push("environment: CLOUDFLARE_ENV must be unset (the profiles have no env blocks)");
  if (profile === "production") {
    for (const k of AUTOMATIC) {
      if (set.includes(k)) out.push(`environment: ${k} is set; production is never deployed by an automatic job`);
    }
    for (const k of ["CLOUDFLARE_API_KEY", "CLOUDFLARE_EMAIL", "CF_API_KEY", "CF_EMAIL", "CF_API_TOKEN"]) {
      if (set.includes(k)) out.push(`environment: ${k} is an old or account-wide credential`);
    }
  }
  return out;
}

/** The token must have been taken from the production variable; no token means wrangler would use a broad login. */
export function checkToken(env) {
  const token = env.CLOUDFLARE_PRODUCTION_API_TOKEN;
  return token && env.CLOUDFLARE_API_TOKEN === token
    ? []
    : ["environment: CLOUDFLARE_API_TOKEN must be set from CLOUDFLARE_PRODUCTION_API_TOKEN"];
}

const AUTOMATIC = ["CI", "WORKERS_CI", "GITHUB_ACTIONS", "NETLIFY"];
export const NOT_ON_MAIN = "source: HEAD is not a commit of main";

/** Clean checkout of a commit on main's own line (first parents of the local origin/main). */
export function checkSource(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, env, encoding: "utf8", maxBuffer: 1 << 28 });
    return r.status === 0 ? r.stdout : null;
  };
  const out = [];
  const head = git("rev-parse", "HEAD")?.trim() ?? "";
  if (!/^[0-9a-f]{40}$/.test(head)) out.push("source: no commit to build from");
  if (git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none") !== "") out.push("source: the checkout is not clean");
  // `git update-index --assume-unchanged / --skip-worktree` hides an edit from `git status`.
  if (/^([a-z]|S) /m.test(git("ls-files", "-v") ?? "S ")) out.push("source: git is told to ignore changes in a tracked file");
  const main = git("rev-list", "--first-parent", "refs/remotes/origin/main")?.split("\n") ?? [];
  if (!head || !main.includes(head)) out.push(NOT_ON_MAIN);
  // Git-ignored files inside the shipped folders, except what `pnpm build` generates there.
  const ignored = git("status", "--porcelain", "--ignored=matching", "--", "src", "public", "messages") ?? "!! unknown";
  if (ignored.split("\n").some((l) => l.startsWith("!! ") && !/^!! public\/(_img|og|opengraph-image)\/$|\.DS_Store$/.test(l))) {
    out.push("source: a git-ignored file lies in src, public or messages");
  }
  // pnpm keeps a copy of the lockfile it installed from: old packages must not be bundled as this commit.
  const [wanted, installed] = ["pnpm-lock.yaml", "node_modules/.pnpm/lock.yaml"].map((f) => path.join(root, f))
    .map((f) => (existsSync(f) ? readFileSync(f, "utf8") : null));
  if (!wanted || wanted !== installed) out.push("source: installed packages differ from pnpm-lock.yaml; run `pnpm install --frozen-lockfile`");
  // Git-ignored, so invisible above; Next and OpenNext would bake their values into the Worker.
  const envFiles = readdirSync(root).filter((f) => /^\.(env|dev\.vars)/.test(f) && f !== ".env.example");
  if (envFiles.length) out.push(`source: local environment file present: ${envFiles.join(", ")}`);
  return { problems: out, head };
}

/** Prerendered cache entries: `<build id>/route-cache/<kind>/<hash>/$/<name>`. */
const cacheEntries = (folder, name) => (existsSync(folder) ? readdirSync(folder, { recursive: true }) : [])
  .filter((f) => f.endsWith(`/$/${name}`)).map((f) => path.join(folder, f));

export const NOINDEX_META = /<meta\s+name="(?:robots|googlebot)"\s+content="[^"]*(?:noindex|none)/i;

/** What was really built, read from the folder wrangler uploads (never from the current environment). */
export function checkArtifact(profile, root, head) {
  const dir = path.join(root, ".open-next");
  const next = path.join(dir, "server-functions/default/.next");
  const need = [path.join(next, "required-server-files.json"), path.join(next, "routes-manifest.json"),
    path.join(next, "BUILD_ID"), path.join(dir, "assets/_headers"), path.join(dir, "assets/index.html"),
    path.join(dir, "cloudflare/next-env.mjs"), path.join(dir, "worker.js"), path.join(dir, "site-worker.js"),
    path.join(dir, "answer-rules.mjs")];
  const missing = need.filter((f) => !existsSync(f)).map((f) => path.relative(root, f));
  if (missing.length) return [`build: missing ${missing.join(", ")}`];
  const [server, routes, buildId, headersFile, english, dotEnv, worker] = need.map((f) => readFileSync(f, "utf8"));
  const pages = [english];
  for (const f of ["tr.cache", "robots.txt.cache"]) {
    const files = cacheEntries(path.join(dir, "cache", buildId.trim()), f);
    if (files.length !== 1) return [`build: missing prerendered ${f}`];
    const entry = JSON.parse(readFileSync(files[0], "utf8"));
    pages.push(String(entry.html ?? entry.body ?? ""));
  }
  const robotsTxt = pages.pop();
  const env = JSON.parse(server).config?.env ?? {};
  const configHeaders = (JSON.parse(routes).headers ?? []).flatMap((r) => r.headers.map((h) => ({ source: r.source, ...h })))
    .filter((h) => h.key.toLowerCase() === "x-robots-tag");
  // OpenNext bundles every value of the `.env*` files it finds and gives them to the Worker at run time.
  const out = /^(\s*export const \w+ = \{\};)+\s*$/.test(dotEnv) ? [] : ["build: values of a local .env file are inside the Worker"];
  const rules = readFileSync(new URL("./cloudflare-answer-rules.mjs", import.meta.url), "utf8");
  const siteWide = (JSON.parse(routes).headers ?? []).filter((r) => r.source.startsWith("/:path")).flatMap((r) => r.headers)
    .filter((h) => h.key.toLowerCase() !== "x-robots-tag"); // checked per profile below
  if (!worker.startsWith(WRAPPED_WORKER) || readFileSync(path.join(dir, "answer-rules.mjs"), "utf8") !== rules
    || !siteWide.every((h) => worker.includes(`${JSON.stringify(h.key)}: ${JSON.stringify(h.value)}`))) {
    out.push("build: the Worker answers without the header, cookie and cache rules (YL-033)");
  }
  // YL-104: the look the pages were really made with, against what this profile asks for. The scene has no "on" in either.
  const look = (profile === "preview" ? PREVIEW_BUILD : readProfile(root, profile).vars)?.NEXT_PUBLIC_JOURNEY_PAGES ?? "0";
  const made = env.NEXT_PUBLIC_JOURNEY_PAGES ?? "0";
  if (made !== look) out.push(`build: NEXT_PUBLIC_JOURNEY_PAGES is ${made}, must be ${look} (look of the products list and the text pages)`);
  if ((env.NEXT_PUBLIC_JOURNEY_SCENE ?? "0") !== "0") out.push("build: the scroll scene is on (NEXT_PUBLIC_JOURNEY_SCENE)");
  out.push(...lateServerProblems(dir));
  out.push(...privatePageProblems(dir, { locales: SUPPORTED_LOCALES, on: PRIVATE_FROM_FILE[profile] }));
  // YL-039: these are the same for everybody and finished at build time. Without its file each would call the Worker again.
  const answers = STATIC_ANSWERS.filter((url) => !existsSync(path.join(dir, `assets${url}`)));
  if (answers.length) out.push(`build: no ready file for ${answers.join(", ")}, so the Worker would answer (YL-039)`);
  const untyped = STATIC_ANSWERS.filter((url) => !headersFile.includes(`\n${url}\n  Content-Type: `));
  if (untyped.length) out.push(`build: _headers gives ${untyped.join(", ")} no type, so the file would get one from its name (YL-039)`);
  // YL-039: a file at an address without a language must be the English page the Worker has, letter for letter.
  const cache = path.join(dir, "cache", buildId.trim());
  const all = existsSync(cache) ? readdirSync(cache, { recursive: true }) : [];
  const cached = (url) => {
    const [file, ...more] = all.filter((f) => f.endsWith(`/$${url}.cache`)).map((f) => path.join(cache, f));
    return file && !more.length ? JSON.parse(readFileSync(file, "utf8")).html : null;
  };
  out.push(...rootAddressProblems(path.join(dir, "assets"), (url) => cached(`/${DEFAULT_LOCALE}${url === "/" ? "" : url}`)));
  const urls = all.map((f) => f.split("/$")[1]?.replace(/\.cache$/, "")).filter((url) => url !== undefined);
  out.push(...unknownAddressProblems(dir, cached, { locales: SUPPORTED_LOCALES, on: UNKNOWN_FROM_FILE[profile], urls }));
  // The entry scripts/cloudflare-worker.mjs (required by checkConfig) needs one file per listed page: without it a
  // failing page has nothing to fall back on. Nothing else may lie in that folder.
  const ready = path.join(dir, "assets", READY_DIR);
  const wanted = Object.keys(ROOT_STATIC_PAGES).map((url) => `${url.slice(1)}.html`);
  const found = existsSync(ready)
    ? readdirSync(ready, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.relative(ready, path.join(e.parentPath, e.name)))
    : [];
  const lacking = wanted.filter((f) => !found.includes(f));
  if (lacking.length) out.push(`build: ready files are missing: ${lacking.join(", ")} (YL-032)`);
  const unlisted = found.filter((f) => !wanted.includes(f));
  if (unlisted.length) out.push(`build: the ready folder holds files that are not on the list: ${unlisted.join(", ")} (YL-032)`);
  if (profile === "preview") {
    if (!/"X-Robots-Tag": "noindex/.test(worker) || !configHeaders.some((h) => h.source === "/:path*" && /noindex/.test(h.value))) out.push("build: Worker pages carry no noindex header");
    if (!/^\/\*\n {2}X-Robots-Tag: noindex, nofollow$/m.test(headersFile)) out.push("build: static files carry no noindex header");
    if (!pages.every((html) => NOINDEX_META.test(html))) out.push("build: pages carry no noindex robots tag");
    return out;
  }
  const opening = openingOf(readProfile(root, profile).vars);
  if (env.NEXT_PUBLIC_W8_EXPERIENCE !== opening) out.push(`build: the 3D opening is ${opening === "1" ? "off" : "not off, as the file says"} (${OPENING})`);
  if (!head || env.YULA_BUILD_SHA !== head) out.push("build: not made from the checked-out commit by build-production");
  if (configHeaders.length || /X-Robots-Tag/i.test(headersFile + worker) || pages.some((html) => NOINDEX_META.test(html))) {
    out.push("build: marked noindex");
  }
  // The terms in force stay on the page until new ones have their first day, whatever the switch of the next texts says.
  out.push(...termsProblems((locale) => cached(`/${locale}/terms`), SUPPORTED_LOCALES).map((problem) => `build: ${problem}`));
  // The file is what a search engine reads; the copy in the page cache is what the Worker would say.
  const said = [robotsTxt, ...(answers.includes("/robots.txt") ? [] : [readFileSync(path.join(dir, "assets/robots.txt"), "utf8")])];
  if (said.some((t) => /^Disallow:\s*\/\s*$/im.test(t) || !t.includes(`Sitemap: ${ORIGIN}/sitemap.xml`))) {
    out.push(`build: robots.txt closes the site or names another host than ${ORIGIN}`);
  }
  return out;
}

/** Written by build-production and by the copy that clean-builds.mjs makes the same way. A build made by hand could hold other switches, and nothing in it would show that. */
export const RECORD = ".open-next/build-record.json";
export const buildRecord = (root, head) => {
  const id = readFileSync(path.join(root, ".open-next/server-functions/default/.next/BUILD_ID"), "utf8").trim();
  const { YULA_BUILD_SHA, ...settings } = productionBuildEnv({}, head, readProfile(root, "production").vars);
  return `${JSON.stringify({ commit: YULA_BUILD_SHA, build: id, settings }, null, 1)}\n`;
};

/** Were the pages made with the settings that stand in the profile file now? */
export function checkBuildRecord(root, head) {
  const file = path.join(root, RECORD);
  if (!existsSync(file)) return ["build: no record of its settings; only build-production writes one"];
  return readFileSync(file, "utf8") === buildRecord(root, head) ? [] : ["build: made with other settings than the profile file holds"];
}

/** Copied by `opennextjs-cloudflare deploy` just before it calls wrangler; a bare `wrangler deploy` skips it, and the Worker would render every page. */
export function checkCacheFilled(root) {
  const id = path.join(root, ".open-next/server-functions/default/.next/BUILD_ID");
  return existsSync(id) && cacheEntries(path.join(root, ".open-next/assets/cdn-cgi/_next_cache", readFileSync(id, "utf8").trim()), "tr.cache").length
    ? []
    : ["build: page cache not filled; use `opennextjs-cloudflare deploy`, not `wrangler deploy`"];
}

/** YL-084: where the signed file list lies. Read by the production guard; there is no switch that leaves the question out. */
export const SIGNED_LIST = Object.freeze({ list: "YULA_RELEASE_LIST", signature: "YULA_RELEASE_SIGNATURE" });

/** Is what lies here exactly the list that the founder signed? The same question as `release-list.mjs check … --signature`. */
export function checkSignedList(root, env, head) {
  const unnamed = Object.values(SIGNED_LIST).filter((k) => !env[k]);
  if (unnamed.length) return [`release: ${unnamed.join(" and ")} must name the file list of this output and the founder's signature over it`];
  return checkSigned(root, path.resolve(root, env[SIGNED_LIST.list]), path.resolve(root, env[SIGNED_LIST.signature]), head).map((p) => `release: ${p}`);
}

/**
 * Every rule of a guard, as one list of problems (empty = allowed). The signed list is asked last and only when nothing else is
 * wrong: it names every file that differs, and that would bury the reason.
 */
export function guard(profile, root, env) {
  const out = [...checkConfig(profile, readProfile(root, profile)), ...checkEnv(profile, env)];
  if (profile === "preview") return [...out, ...checkArtifact("preview", root)];
  const source = checkSource(root);
  out.push(...checkToken(env), ...source.problems, ...checkArtifact("production", root, source.head), ...checkCacheFilled(root));
  return out.length ? out : checkSignedList(root, env, source.head);
}

/**
 * Build environment: a fixed list, so no flag, secret or preview switch of the shell reaches the build. Switches the
 * pages are made with come from `vars` of the production file, the same place the Worker gets them from.
 */
export function productionBuildEnv(env, head, vars = {}) {
  const keep = ["PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG", "NODE_EXTRA_CA_CERTS"];
  return {
    ...Object.fromEntries(keep.filter((k) => env[k]).map((k) => [k, env[k]])),
    ...Object.fromEntries(DEMO_FLAGS.map((k) => [k, "1"])),
    ...Object.fromEntries(Object.keys(CANDIDATE_VARS).filter((k) => CANDIDATE_VARS[k].build && k in vars).map((k) => [k, vars[k]])),
    [OPENING]: openingOf(vars),
    YULA_BUILD_SHA: head,
  };
}

/** Removes earlier output, so nothing built from another branch is shipped again. */
export function clearBuildOutput(root) {
  for (const f of [".open-next", ...GENERATED]) rmSync(path.join(root, f), { recursive: true, force: true });
}

/**
 * `copy` (YL-084, scripts/ops/clean-builds.mjs): the same build, made to be compared and never to be deployed. It may run in
 * an automatic job and on a commit that is not on main yet; both are asked again by `guard` before every deploy.
 */
export function buildProduction(root, { copy = false } = {}) {
  const asked = (problems) => (copy ? problems.filter((p) => p !== NOT_ON_MAIN) : problems);
  const shell = copy ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !AUTOMATIC.includes(k))) : process.env;
  const before = checkSource(root);
  const early = [...checkConfig("production", readProfile(root, "production")), ...checkEnv("production", shell), ...asked(before.problems)];
  if (early.length) return early;
  const env = productionBuildEnv(process.env, before.head, readProfile(root, "production").vars);
  clearBuildOutput(root);
  for (const command of [
    ["pnpm", "exec", "opennextjs-cloudflare", "build", "--config", PROFILES.production.file],
    [process.execPath, "scripts/cloudflare-static-config.mjs", "--out", ".open-next/assets", "--static-pages", ".next/server/app", "--root-pages"],
    [process.execPath, "scripts/cloudflare-late-server.mjs", "split", "production"],
  ]) {
    const r = spawnSync(command[0], command.slice(1), { cwd: root, env, stdio: "inherit" });
    if (r.status !== 0) return [`build: ${command.slice(0, 4).join(" ")} failed`];
  }
  const after = checkSource(root);
  if (after.head !== before.head) return ["source: HEAD moved during the build"];
  writeFileSync(path.join(root, RECORD), buildRecord(root, after.head));
  return [...asked(after.problems), ...checkArtifact("production", root, after.head)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const run = {
    "build-production": () => {
      const refused = buildProduction(root);
      // A refused build must not become deployable later, when the checkout looks clean again.
      if (refused.length) rmSync(path.join(root, ".open-next"), { recursive: true, force: true });
      return refused;
    },
    "guard-production": () => guard("production", root, process.env),
    "guard-preview": () => guard("preview", root, process.env),
  }[process.argv[2]];
  if (!run || process.argv.length !== 3) {
    console.error("usage: node scripts/cloudflare-profile.mjs build-production | guard-production | guard-preview");
    process.exit(2);
  }
  const problems = run();
  for (const p of problems) console.error(`  x ${p}`);
  const plainer = process.argv[2] !== "guard-preview" && openingOf(readProfile(root, "production").vars) === "0";
  console.log(`cloudflare-profile ${process.argv[2]}: ${problems.length ? `REFUSED (${problems.length})` : "OK"}${plainer ? " · PLAINER VERSION, 3D opening off: the way back, not the version that serves" : ""}`);
  process.exit(problems.length ? 1 : 0);
}
