// YL-031b: one command that proves a FINISHED Worker build, not only its settings. No login, no deploy.
//   node scripts/cloudflare-proof.mjs preview       after `YULA_BUILD_SHA=$(git rev-parse HEAD) pnpm cf:build`
//   node scripts/cloudflare-proof.mjs production    after `cloudflare-profile.mjs build-production`
// It serves a copy in local `wrangler dev`, asks for every address, reads the bundle wrangler would upload
// (`--dry-run`) and breaks copies on purpose: each rule must refuse its own fault.
// Prints one line per row; exit 0 = every row passed. docs/operations/production-profile.md, "The proof".
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyBuild, get, PORT, serve } from "./cloudflare-local.mjs";
import { uploadSize } from "./cloudflare-late-server.mjs";
import { CANDIDATE_VARS, checkSource, COUNTING_BINDING, DATABASE_BINDINGS, DEMO_FLAGS, NOINDEX_META, OPENING, PREVIEW_BUILD, PROFILES, readProfile, SIGNED_LIST } from "./cloudflare-profile.mjs";
import { SOURCE_PAGE } from "./cloudflare-unknown-address.mjs";
import { localePath, SUPPORTED_LOCALES } from "../src/i18n/locales.ts";

/** Secrets of the live site, by name. None may have a value in any build. */
export const SECRET_NAMES = ["YULA_HEALTH_SECRET", "YULA_INTAKE_DATABASE_URL", "YULA_MAIL_DATABASE_URL", "YULA_PURGE_DATABASE_URL", "YULA_COUNT_DATABASE_URL", "YULA_TALLY_DATABASE_URL",
  "MAIL_CRON_SECRET", "CRON_SECRET", "SENDGRID_API_KEY", "MAIL_GOOGLE_KEY", "MAIL_SES_SECRET_KEY", "ALTCHA_HMAC_KEY", "ALTCHA_HMAC_KEY_PREVIOUS", "DATA_REQUEST_TOKEN_CURRENT_SECRET",
  "DATA_REQUEST_TOKEN_PREVIOUS_SECRET", "DATA_REQUEST_COMPLETION_SECRET", "ATTRIBUTION_SECRET"];
const ANY_SECRET = SECRET_NAMES.join("|");
// As code or JSON (also escaped JSON), and as a line of an environment file.
const SECRET_VALUE = new RegExp(`\\b(${ANY_SECRET})\\b\\\\*["']?\\s*[:=]\\s*\\\\*(["'\`])(?!\\\\*\\2)|(?:^|\\s|\\\\n)(${ANY_SECRET})=[^\\s"']`, "gm");
const CONNECTION = /\b(?:postgres(?:ql)?|mysql|rediss?):\/\/[^\s"'`/@$]+:[^\s"'`/@$]+@/g;
const PRODUCTION_ONLY = [/\byulalab-web(?!-preview|[\w-])/g, /CLOUDFLARE_PRODUCTION\w*/g, /wrangler\.production/g];
const PREVIEW_ONLY = [/yulalab-web-preview/g, /CLOUDFLARE_PREVIEW\w*/g, /YULA_PREVIEW_NOINDEX["']?\s*[:=]\s*["']1/g];

/** Names of the other profile, secret values and database addresses in one built file. Never returns a value. */
export function foreignNames(profile, text) {
  const names = (profile === "preview" ? PRODUCTION_ONLY : PREVIEW_ONLY).flatMap((r) => text.match(r) ?? []);
  return [...new Set([...names, ...[...text.matchAll(SECRET_VALUE)].map((m) => `a value for ${m[1] ?? m[3]}`), ...(text.match(CONNECTION) ? ["a database address"] : [])])];
}

const LOOKS_SECRET = /SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|(^|_)KEY($|_)|HMAC|DATABASE_URL|DSN|CONNECTION/;
/** Every name the profile file gives the Worker: the files, the settings and, with YL-092, the ways to the database. */
export const namesOfFile = (config) => ["ASSETS", ...Object.keys(config.vars ?? {}), ...(config.hyperdrive ?? []).map((b) => b.binding)];

/**
 * YL-045: the settings of the upload against the profile file. `given` and `file` are names. Only names of the fixed list may be there
 * at all (CANDIDATE_VARS and the demo flags; the preview gets the flags alone), and the file may not widen that list by itself.
 */
export function judgeNames(profile, given, file) {
  const open = [...DEMO_FLAGS, ...(profile === "production" ? [...Object.keys(CANDIDATE_VARS), ...DATABASE_BINDINGS, COUNTING_BINDING, OPENING] : [])];
  return [...new Set([...given, ...file])].sort().flatMap((name) => {
    if (name === "ASSETS") return given.includes(name) ? [] : ["ASSETS is missing in the Worker"];
    return [
      ...(SECRET_NAMES.includes(name) || LOOKS_SECRET.test(name) ? [`${name} looks like a secret or a database address`] : []),
      ...(open.includes(name) ? [] : [`${name} is not on the list of open settings`]),
      ...(file.includes(name) ? [] : [`${name} is in the Worker but not in the profile file`]),
      ...(given.includes(name) ? [] : [`${name} is in the profile file but not in the Worker`]),
    ];
  });
}

/**
 * Names in the build itself. The switches of the count, the speed measurement and the new look (YL-104) are always written into it: they must say "0", or
 * in the production build what the profile file says, in the preview what its build command sets. Any other name does not belong there.
 */
const BUILT = ["NEXT_PUBLIC_W8_EXPERIENCE", "YULA_IMG_VARIANTS", "YULA_BUILD_SHA", ...DEMO_FLAGS];
const BUILT_SWITCHES = ["NEXT_PUBLIC_ATTRIBUTION_ENABLED", "NEXT_PUBLIC_FIELD_SPEED_ENABLED", "NEXT_PUBLIC_JOURNEY_PAGES", "NEXT_PUBLIC_JOURNEY_SCENE"];
export function judgeBuilt(profile, env, vars = {}) {
  return Object.entries(env).flatMap(([name, value]) => {
    if (BUILT.includes(name)) return [];
    if (!BUILT_SWITCHES.includes(name)) return [`build value ${name} is not on the list`];
    const wanted = (profile === "production" ? vars : PREVIEW_BUILD)[name] === "1" ? "1" : "0";
    return value === wanted ? [] : [`build value ${name} must be ${wanted}`];
  });
}

/** The press page is prerendered but answers 404 until its switch is on (src/data/press.ts). null: another address. */
export function pressProblem(url, status, vars = {}) {
  if (!/^(?:\/[A-Za-z0-9-]+)?\/press$/.test(url)) return null;
  const wanted = vars.NEXT_PUBLIC_PRESS_PAGE_ENABLED === "1" ? 200 : 404;
  return status === wanted ? [] : [`${url}: answers ${status}, the switch of the press page asks for ${wanted}`];
}

/** What is wrong with one answer. `closed`: it must stay out of search in every build. */
export function judgeSearch(profile, { status, headers, body = "" }, { closed = false } = {}) {
  const header = headers["x-robots-tag"] ?? "";
  const page = /text\/html/.test(headers["content-type"] ?? "") && body !== "" && !(status >= 300 && status < 400);
  const tag = NOINDEX_META.test(body);
  if (profile === "preview") return [...(/noindex/.test(header) ? [] : ["no noindex header"]), ...(page && !tag ? ["no noindex tag in the page"] : [])];
  if (closed || (status >= 400 && page)) return /noindex/.test(header) || tag ? [] : ["open for search"];
  return header || (page && tag) ? ["closed for search"] : [];
}

const COMMENT = /^\s*(?:\/\/|\*|\/\*|#)/;
const TOOL = "(?:\\bwrangler|opennextjs-cloudflare|@opennextjs\\/cloudflare)";
const NAMES_TOOL = new RegExp(`${TOOL}|cloudflare\\/(?:wrangler|pages)-action|api\\.cloudflare\\.com`);
const PUBLISH = new RegExp(`${TOOL}[^;]{0,200}?["'\`,\\s[](?:deploy|versions|upload|rollback|triggers|publish|delete|secret)(?![\\w-])|cloudflare\\/(?:wrangler|pages)-action|api\\.cloudflare\\.com`);
// The only three lines of code that name such a command without publishing: two dry runs and the guard's message.
const DRY_RUN = /, \["deploy", "--dry-run", /;
const KNOWN = { "scripts/cloudflare-proof.mjs": DRY_RUN, "scripts/cloudflare-late-server.mjs": DRY_RUN, "scripts/cloudflare-profile.mjs": /"build: page cache not filled; / };
/** Lines of code that would publish or change a Worker. The command may go on in the next three lines. */
export function publishers(files) {
  return Object.entries(files).flatMap(([file, text]) => {
    const lines = text.split("\n").map((line) => (COMMENT.test(line) ? "" : line));
    return lines.flatMap((line, i) => {
      if (!NAMES_TOOL.test(line) || KNOWN[file]?.test(line)) return [];
      // Later lines count only for a command begun on this one.
      const here = line.slice(line.search(NAMES_TOOL));
      return PUBLISH.test([here, ...lines.slice(i + 1, i + 4)].join(" ")) ? [`${file}:${i + 1}`] : [];
    });
  });
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, ".wrangler/proof");
const bench = path.join(work, "checkout");
const VERIFY = ["/data-request/verify", "/motion/consent"].flatMap((p) => [p, `/tr${p}`]);
// Answers made at run time: every kind that is neither a file nor a prerendered page.
const RUN_TIME = [...VERIFY, "/yok-boyle", "/en/yok-boyle", "/tr/yok-boyle", ...SUPPORTED_LOCALES.map((l) => localePath(l, `/${SOURCE_PAGE}`)), "/sv/privacy", "/x.txt", "/_next/static/none.js", "/_next/data/x/index.json", "/en/", "/EN/privacy", "/links", "/studio", "/en/studio", "/tr/studio",
  "/privacy/", "/projects/burunfarki", "/%ff", "/api/health", "/api/health/deep", "/api/health/jobs", "/api/challenge?purpose=lead", "/api/leads", "/api/events", "/api/mail", "/api/purge", "/api/data-request", "/api/field-speed", "/api/none"];

function run(command, args, options = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT|CLOUDFLARE|CF|WRANGLER|YULA)_|^(CI|WORKERS_CI|GITHUB_ACTIONS|NETLIFY)$/.test(k)));
  const r = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options, env: { ...env, ...options.env } });
  return { ok: r.status === 0, text: `${r.stdout}${r.stderr}` };
}
const must = (r) => { if (!r.ok) throw new Error(r.text.slice(-2000)); return r.text; };
const filesOf = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));

/** A second checkout of the same commit with a copy of the finished build: faults go in there, never in the real one. */
function makeBench() {
  must(run("git", ["clone", "-q", "--shared", root, bench]));
  must(run("git", ["update-ref", "refs/remotes/origin/main", must(run("git", ["rev-parse", "refs/remotes/origin/main"], { cwd: root })).trim()], { cwd: bench }));
  copyBuild(bench);
  rmSync(path.join(bench, "wrangler.json"));
  mkdirSync(path.join(bench, "node_modules/.pnpm"), { recursive: true });
  cpSync(path.join(root, "node_modules/.pnpm/lock.yaml"), path.join(bench, "node_modules/.pnpm/lock.yaml"));
}

/** wrangler's own deploy command, stopped before its upload; it runs the real guard first. Empty home and a made-up token: it could not log in. */
function dryRun(profile) {
  const out = path.join(work, "bundle");
  rmSync(out, { recursive: true, force: true });
  const token = "made-up-for-the-proof";
  const r = run(path.join(root, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--config", PROFILES[profile].file, "--outdir", out], {
    cwd: bench, env: { HOME: path.join(work, "home"), XDG_CONFIG_HOME: path.join(work, "home"), WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true",
      ...(profile === "production" ? { CLOUDFLARE_PRODUCTION_API_TOKEN: token, CLOUDFLARE_API_TOKEN: token } : {}) },
  });
  return { ...r, bundled: existsSync(out) && filesOf(out).length > 0, out };
}

/**
 * YL-084: the proof runs before the founder signs, so nobody signs what was not proven. The production guard must then refuse for the
 * missing signature and for nothing else; it asks for it last, so every other rule has passed. What wrangler would upload is then read
 * from a dry run of the same copy without the guard's line. The copy has no account, no token and no address.
 */
export function onlyUnsigned(text) {
  const reasons = text.split("\n").filter((l) => /^\[custom build\]\s+x /.test(l)); // the form in which wrangler shows the guard's lines
  return reasons.length === 1 && reasons[0].includes(`release: ${Object.values(SIGNED_LIST).join(" and ")} must name`);
}
function firstDryRun(profile) {
  const asked = dryRun(profile);
  if (profile === "preview") return { ...asked, problems: asked.ok && asked.bundled ? [] : [asked.text.slice(-1500)] };
  const problems = !asked.ok && !asked.bundled && onlyUnsigned(asked.text) ? [] : [`expected only the refusal for the missing signature: ${asked.text.slice(-1500)}`];
  const at = path.join(bench, PROFILES[profile].file);
  const before = readFileSync(at, "utf8");
  writeFileSync(at, JSON.stringify({ ...readProfile(root, profile), build: undefined }));
  const read = dryRun(profile);
  writeFileSync(at, before);
  return { ...read, problems: [...problems, ...(read.ok && read.bundled ? [] : [read.text.slice(-1500)])] };
}

const settings = (change) => (profile) => [PROFILES[profile].file, () => JSON.stringify({ ...readProfile(root, profile), ...change })];
const NEXT = ".open-next/server-functions/default/.next";
const swap = (file, from, to) => () => [file, (text) => text.replace(from, to)];
const threeD = (to) => swap(`${NEXT}/required-server-files.json`, /"NEXT_PUBLIC_W8_EXPERIENCE":\s*"([01])",?/, to);
// fault -> [the change, what the guard must say]
const FAULTS = {
  preview: {
    "production Worker name": [settings({ name: "yulalab-web" }), /"name" must be/],
    "binding to the production Worker": [settings({ services: [{ binding: "LIVE", service: "yulalab-web" }] }), /"services" is not allowed/],
    "a production variable": [settings({ vars: { ...Object.fromEntries(DEMO_FLAGS.map((k) => [k, "1"])), YULA_MAIL_DATABASE_URL: "x" } }), /"vars" must be the three demo flags/],
    "a route of the live address": [settings({ routes: ["yulalab.com/*"] }), /"routes" is not allowed/],
    "no noindex on files": [swap(".open-next/assets/_headers", /noindex/g, "all"), /static files carry no noindex/],
    "no noindex on Worker answers": [swap(".open-next/worker.js", /noindex/g, "all"), /Worker pages carry no noindex/],
  },
  production: {
    "3D opening other than the file says": [threeD((_, is) => `"NEXT_PUBLIC_W8_EXPERIENCE":"${is === "1" ? "0" : "1"}",`), /3D opening is (?:not )?off/],
    "3D opening not stated": [threeD(""), /3D opening is (?:not )?off/],
    "closed for search": [swap(".open-next/assets/_headers", /^/, "/*\n  X-Robots-Tag: noindex\n"), /marked noindex/],
    "an automatic route": [settings({ routes: ["yulalab.com/*"] }), /"routes" is not allowed/],
    "a timer": [settings({ triggers: { crons: ["* * * * *"] } }), /"triggers" is not allowed/],
    "the preview Worker name": [settings({ name: "yulalab-web-preview" }), /"name" must be/],
  },
};

/** Every address of the build: files, prerendered pages (English without prefix) and the run-time kinds. */
function addresses(out) {
  const files = filesOf(path.join(out, "assets")).filter((f) => !/^(_headers|_redirects|cdn-cgi\/.*)$/.test(f)).map((f) => `/${f.replace(/(^index)?\.html$/, "").split("/").map(encodeURIComponent).join("/")}`);
  const pages = Object.keys(JSON.parse(readFileSync(path.join(out, "server-functions/default/.next/prerender-manifest.json"), "utf8")).routes)
    .filter((r) => !r.startsWith("/_")).map((r) => r.replace(/^\/en(?=\/|$)/, "") || "/");
  return [...new Set([...files, ...pages, ...RUN_TIME])];
}

async function searchRows(profile, out, row, vars) {
  const all = addresses(out);
  const problems = [];
  const kinds = {};
  for (const url of all) {
    const r = await get(url, { "accept-language": "tr" });
    const kind = r.status >= 400 ? "error" : r.status >= 300 ? "redirect" : /html/.test(r.headers["content-type"] ?? "") ? "page" : "file";
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    const press = pressProblem(url, r.status, vars);
    if (press) problems.push(...press);
    else if (r.status >= (RUN_TIME.includes(url) ? 500 : 400) && !(r.status === 503 && url.startsWith("/api/"))) problems.push(`${url}: answers ${r.status}`);
    problems.push(...judgeSearch(profile, r, { closed: VERIFY.includes(url) }).map((p) => `${url} (${r.status}): ${p}`));
    if (/^\/api\/(leads|events|mail|purge|data-request|health\/(deep|jobs))$/.test(url) && r.status < 400) problems.push(`${url}: open (${r.status})`);
  }
  row(profile === "preview" ? "not indexed" : "open for search, only where it should be", `${all.length} addresses ${JSON.stringify(kinds)}`, problems);
  if (profile === "preview") return;
  const listed = [...(await get("/sitemap.xml")).body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const wrong = listed.length ? [] : ["the sitemap is empty"];
  for (const loc of listed) {
    const r = loc.startsWith("https://yulalab.com") ? await get(new URL(loc).pathname, { "accept-language": "tr" }) : { status: "another host", headers: {} };
    if (r.status !== 200 || judgeSearch(profile, r).length) wrong.push(`${loc}: ${r.status}, or closed`);
  }
  row("sitemap pages answer and are open", `${listed.length} addresses`, wrong);
}

// Local wrangler answers /cdn-cgi/image/ itself, before the Worker, so this entry hands the address straight to it.
const DIRECT = `export default { fetch(request, env, ctx) {
  return app.fetch(new Request(new URL(request.url).origin + request.headers.get("x-proof-address"), request), env, ctx);
} };\n`;

/** Can a visitor make the Worker fetch a picture of a foreign site? A local server counts what really arrives. */
async function imageRow(profile, row) {
  let hits = 0;
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64)]);
  const foreign = http.createServer((_, res) => { hits += 1; res.writeHead(200, { "content-type": "image/png" }).end(png); });
  await new Promise((r) => { foreign.listen(0, "127.0.0.1", r); });
  const host = `127.0.0.1:${foreign.address().port}`;
  const first = `/cdn-cgi/image/width=64/http://${host}/a.png`;
  const tries = [first, `//cdn-cgi/image/width=64/http://${host}/a.png`, `/x/../cdn-cgi/image/w=1/http://${host}/a.png`, `/cdn-cgi\\image/w=1/http://${host}/a.png`, `/CDN-CGI/image/w=1/http://${host}/a.png`,
    `/cdn-cgi%2Fimage/w=1/http://${host}/a.png`, `/en/cdn-cgi/image/w=1/http://${host}/a.png`,
    ...[`http://${host}/a.png`, `//${host}/a.png`, `/\\${host}/a.png`, `/cdn-cgi/image/w=1/http://${host}/a.png`].map((u) => `/_next/image?url=${encodeURIComponent(u)}&w=640&q=75`)];
  const problems = [];
  let bare = 0;
  try {
    for (const entry of [".open-next/site-worker.js", ".open-next/worker.js"]) {
      const dir = path.join(work, "image");
      rmSync(dir, { recursive: true, force: true });
      copyBuild(dir, { entry: "direct.mjs", profile });
      writeFileSync(path.join(dir, "direct.mjs"), `import app from "./${entry}";\n${DIRECT}`);
      const ask = (url, headers = {}, method = "GET") => get("/proof", { ...headers, "x-proof-address": url }, method);
      hits = 0;
      await serve(dir, async () => {
        if (entry.endsWith("site-worker.js")) {
          await ask(first);
          bare = hits;
          return;
        }
        for (const url of tries) for (const [headers, method] of [[{}, "GET"], [{ "x-prerender-revalidate": "x" }, "GET"], [{}, "POST"]]) {
          const before = hits;
          const r = await ask(url, headers, method);
          if (hits !== before || r.body.includes("PNG")) problems.push(`${method} ${url}: the foreign picture was fetched`);
          if (/^\/+cdn-cgi/i.test(url) ? r.status !== 404 : url.startsWith("/_next/image") && r.status !== 400) problems.push(`${method} ${url}: answers ${r.status}`);
        }
      });
    }
  } finally { foreign.close(); }
  if (!bare) problems.push("control: past our rule nothing was fetched either, so this row proves nothing");
  row("no picture of a foreign site", `${tries.length * 3} tries; the control fetched ${bare}`, problems);
}

/** YL-037: version and health name the commit of this build, and the deep answer opens only for its own secret. */
async function healthRows(profile, head, row) {
  const secret = "made-up-health-secret-".repeat(2);
  const dir = path.join(work, "health");
  copyBuild(dir, { profile });
  const deep = (headers, method, query = "") => get(`/api/health/deep${query}`, headers, method);
  const refused = [];
  await serve(dir, async () => {
    const said = [];
    for (const url of ["/version.json", "/api/health"]) said.push(JSON.parse((await get(url)).body).sha);
    row("version and health name this commit", said.join(" "), said.every((sha) => sha === head) ? [] : [`HEAD is ${head}`]);
    const r = await deep({ authorization: `Bearer ${secret}` });
    if (r.status !== 503 || JSON.parse(r.body).status !== "disabled") refused.push(`no secret set: answers ${r.status}`);
  });
  writeFileSync(path.join(dir, ".dev.vars"), `YULA_HEALTH_SECRET=${secret}\nCRON_SECRET=${secret}purge\nMAIL_CRON_SECRET=${secret}mail\n`);
  const seen = [];
  const log = await serve(dir, async () => {
    const wrong = [[{}], [{ authorization: "Bearer " }], [{ authorization: `Bearer ${"x".repeat(secret.length)}` }], [{ authorization: secret }], [{ authorization: `Basic ${secret}` }],
      [{ authorization: `Bearer ${secret}x` }], [{ "x-health-secret": secret, cookie: `YULA_HEALTH_SECRET=${secret}` }], [{}, "GET", `?secret=${secret}&authorization=Bearer%20${secret}`], [{}, "HEAD"]];
    for (const [i, args] of wrong.entries()) {
      const r = await deep(...args);
      seen.push(r);
      if (r.status !== 401 || (args[1] !== "HEAD" && r.body !== '{"ok":false,"status":"unauthorized"}')) refused.push(`wrong key ${i}: answers ${r.status}`);
    }
    // No database here: the right key gets past the door and the answer is the fixed word for that.
    const right = await deep({ authorization: `Bearer ${secret}` });
    seen.push(right);
    if (right.status !== 503 || right.body !== '{"ok":false,"status":"db_unavailable"}') refused.push(`control: the right key answers ${right.status}`);
    // Their own keys pass the door (503: no database), so a 401 for the health key means something.
    for (const job of ["purge", "mail"]) {
      for (const [key, status] of [[secret, 401], [`${secret}${job}`, 503]]) {
        const r = await get(`/api/${job}`, { authorization: `Bearer ${key}` });
        seen.push(r);
        if (r.status !== status) refused.push(`/api/${job} answers ${r.status} to ${status === 401 ? "the health key" : "its own key (control)"}`);
      }
    }
  });
  if ([log, JSON.stringify(seen)].some((t) => t.includes(secret))) refused.push("the key is in an answer or in the log");
  row("deep health only with its own key", "9 wrong keys refused, the right one passes", refused);
}

async function main(profile) {
  let [count, failed] = [0, 0];
  const row = (name, detail, problems) => {
    count += 1;
    failed += problems.length ? 1 : 0;
    console.log(`${problems.length ? "FAIL" : "ok  "}  ${name.padEnd(50)}  ${detail}`);
    for (const p of problems.slice(0, 15)) console.log(`        x ${p}`);
  };
  const end = () => { console.log(`${count} rows, ${failed} failed`); return failed ? 1 : 0; };
  if (await get("/").then(() => true, () => false)) throw new Error(`port ${PORT} is in use: stop the other local check first`);
  if (!existsSync(path.join(root, NEXT, "required-server-files.json"))) throw new Error("no finished build in .open-next");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(path.join(work, "home"), { recursive: true });

  const env = JSON.parse(readFileSync(path.join(root, NEXT, "required-server-files.json"), "utf8")).config.env;
  const { problems, head } = checkSource(root);
  console.log(`cloudflare-proof ${profile} · ${head}`);
  // A preview may show a commit that is not on main yet; everything else about the source counts for both.
  const source = problems.filter((p) => profile === "production" || p !== "source: HEAD is not a commit of main");
  row("source", "clean checkout, and the build names this commit", [...source, ...(env.YULA_BUILD_SHA === head ? [] : [`the build names ${env.YULA_BUILD_SHA || "no commit"}`])]);
  makeBench();
  const good = firstDryRun(profile);
  const names = [...good.text.matchAll(/^\s*env\.(\w+)/gm)].map((m) => m[1]).sort();
  row(profile === "preview" ? "guard lets this build through" : "guard misses nothing but the signature", "real guard, local dry run", good.problems);
  if (failed) return end(); // the rows below read what this one makes
  row("the Worker gets only these names", names.join(" "), [...judgeNames(profile, names, namesOfFile(readProfile(root, profile))), ...(good.text.match(CONNECTION) ? ["a database address is among the values"] : [])]);

  const size = uploadSize(good.out);
  row("small enough to start in time", `${size.start} bytes at every start, ${size.all} in all`, size.problems);

  const other = profile === "preview" ? "production" : "preview";
  const parts = [[path.join(bench, ".open-next/assets"), "assets"], ...(good.bundled ? [[good.out, "Worker"]] : [])];
  const texts = parts.flatMap(([dir, label]) => filesOf(dir).map((f) => [`${label}/${f}`, readFileSync(path.join(dir, f), "latin1")]));
  row(`nothing of ${other} and no secret in the upload`, `${texts.length} files; ${SECRET_NAMES.length} secret names, none with a value`,
    [...texts.flatMap(([f, text]) => foreignNames(profile, text).map((n) => `${f}: ${n}`)), ...judgeBuilt(profile, env, readProfile(root, profile).vars)]);

  for (const [name, [change, message]] of Object.entries(FAULTS[profile])) {
    const [file, edit] = change(profile);
    const at = path.join(bench, file);
    const before = readFileSync(at, "utf8");
    const after = edit(before);
    writeFileSync(at, after);
    const r = dryRun(profile);
    writeFileSync(at, before);
    row(`refused: ${name}`, "nothing bundled", [...(after === before ? ["the fault changed nothing"] : []), ...(r.ok || r.bundled ? ["NOT refused"] : []), ...(message.test(r.text) ? [] : [`other reason: ${r.text.slice(-600)}`])]);
  }

  const code = must(run("git", ["ls-files", "-z"], { cwd: root })).split("\0").filter((f) => f && !/^(docs|tests|\.github\/ci\/reviewed)\/|\.md$|^pnpm-lock/.test(f) && /\.(ya?ml|json|jsonc|toml|[cm]?[jt]sx?|sh|py)$|(^|\/)[^.]+$/.test(f));
  row("no command or job publishes by itself", `${code.length} files read`, [...publishers(Object.fromEntries(code.map((f) => [f, readFileSync(path.join(root, f), "utf8")]))),
    ...(existsSync(path.join(root, ".wrangler/deploy/config.json")) ? [".wrangler/deploy/config.json sends wrangler to another profile"] : [])]);

  const live = path.join(work, "live");
  const out = copyBuild(live, { profile });
  await serve(live, () => searchRows(profile, out, row, readProfile(root, profile).vars));
  await imageRow(profile, row);
  await healthRows(profile, head, row);
  return end();
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (!Object.hasOwn(PROFILES, process.argv[2] ?? "")) {
    console.error("usage: node scripts/cloudflare-proof.mjs preview | production [--keep]");
    process.exit(2);
  }
  let code = 1;
  try {
    code = await main(process.argv[2]);
  } catch (e) {
    console.error(`stopped: ${e.message}`);
  } finally {
    if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
  }
  process.exit(code);
}
