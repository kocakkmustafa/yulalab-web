// YL-110: the short-link site before and after its move to another host: does it still answer the same?
//   node scripts/verify-links-move.mjs read https://links.yulalab.com <list.json>      before the move, from the OLD host
//   node scripts/verify-links-move.mjs compare https://links.yulalab.com <list.json> [--release <folder>] [--wait-minutes <n>]      after it
// The list is what the old host really answers, not what we think it does. When the move also brings a newer version, name
// its checkout with --release: then its files and `_headers` say what those addresses must answer, byte for byte, the short
// links must lead where they led before, and every planned change is printed. Removed addresses are 404 either way. It lives here, beside verify-switch.mjs, because
// the checks of a move are run from one checkout, and it shares the rules for old answers, missing names and http.
// Only GET and HEAD, no redirect followed, no credentials, no dependency beyond Node. The bodies are kept as fingerprints.
// compare waits up to n minutes for answers of the old host and for a name without an answer (a resolver may keep "no such
// record" for half an hour). With that option runs count from the third minute after such answers end, as in verify-switch.
// Same: two runs in a row without a difference. Different: one address differs in two of the runs that count.
// Exit: 0 the same (or list written), 1 different or no answer, 3 the old host still answers (not decided, no way back), 64 usage or a file that cannot be read.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEAD_AFTER, SETTLE_SECONDS, isNameless, isOldHost, isOwnName, stepProblems } from "./verify-switch.mjs";

/** The short addresses, and the part of the first page each one leads to. */
export const SHORT = {
  "/yulalab": "holding", "/holding": "holding", "/braavolabs": "braavolabs", "/bl": "braavolabs", "/lifeos": "lifeos", "/lo": "lifeos",
  "/lissom": "lissom", "/li": "lissom", "/jablab": "jablab", "/jb": "jablab", "/gravita": "gravita", "/gr": "gravita",
  "/ostinato": "ostinato", "/os": "ostinato", "/choreia": "choreia", "/ch": "choreia",
};
/** Files; the two a phone reads may be switched off, then they are unknown addresses on both hosts. */
export const FILES = ["/", "/?lang=ar", "/index.html", "/robots.txt", "/sitemap.xml"];
export const APP_FILES = ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json", "/lifeos/auth/confirm"];
export const REMOVED = ["/burunfarki", "/burunfark", "/bf", "/no-such-address", "/README.md", "/_redirects"];
export const OVER_HTTP = ["/", "/lifeos?lang=en", "/.well-known/apple-app-site-association"];
const HEADERS = [
  "content-type", "cache-control", "location", "strict-transport-security", "content-security-policy", "x-content-type-options",
  "x-frame-options", "referrer-policy", "permissions-policy", "x-robots-tag", "access-control-allow-origin", "set-cookie",
];
/** What the new host says about our own files; the two app files have their type in `_headers`. */
const TYPES = { html: "text/html; charset=utf-8", txt: "text/plain; charset=utf-8", xml: "application/xml" };
const FRESH = "public, max-age=0, must-revalidate";
const PAUSE_SECONDS = 20;

/** @typedef {{ method: string, path: string, http?: boolean }} Ask */
/** @param {string} base @returns {Ask[]} */
export function addresses(base) {
  /** @type {(path: string) => Ask} */
  const get = (path) => ({ method: "GET", path });
  return [
    ...FILES.map(get),
    ...Object.keys(SHORT).map(get),
    ...["/lifeos/", "/lo?lang=en&utm_source=a%20b"].map(get),
    ...APP_FILES.map(get),
    ...REMOVED.map(get),
    ...["/", "/lifeos", "/bf", APP_FILES[0]].map((path) => ({ method: "HEAD", path })),
    ...(isOwnName(base) ? OVER_HTTP.map((path) => ({ method: "GET", path, http: true })) : []),
  ];
}
const nameOf = ({ method, path, http }) => `${method} ${http ? "http:" : ""}${path}`;

const fingerprint = (body) => ({ bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") });
const pathOf = (ask) => ask.path.split("?")[0];
const partOf = (ask) => SHORT[pathOf(ask).replace(/(.)\/$/, "$1")];

/**
 * One pass over all addresses. A Location of the host itself is kept without its origin.
 * @param {string} base @param {{ fetchImpl?: typeof fetch, resolve?: (host: string) => Promise<unknown> }} [options] @returns {Promise<Record<string, any>>}
 */
export async function readAll(base, { fetchImpl = fetch, resolve } = {}) {
  const origin = new URL(base).origin;
  const answers = {};
  let nameless = false;
  let dead = 0;
  for (const ask of addresses(origin)) {
    const url = new URL(ask.path, ask.http ? origin.replace("https:", "http:") : origin);
    const once = async () => {
      const res = await fetchImpl(url, { method: ask.method, redirect: "manual", headers: { accept: "text/html,*/*;q=0.8", "accept-language": "tr" }, signal: AbortSignal.timeout(20_000) });
      return { res, body: Buffer.from(await res.arrayBuffer()) };
    };
    try {
      if (nameless) throw Object.assign(new TypeError("not asked"), { code: "ENOTFOUND" });
      if (dead >= DEAD_AFTER) throw new Error("not asked");
      const { res, body } = await once().catch(once);
      dead = 0;
      const headers = {};
      for (const name of HEADERS) if (res.headers.has(name)) headers[name] = res.headers.get(name).replace(/\s*,\s*/g, ", ").trim();
      if (headers.location && !ask.http && URL.canParse(headers.location, url)) {
        const to = new URL(headers.location, url);
        headers.location = to.origin === origin ? to.pathname + to.search + to.hash : to.href;
      }
      if (headers["set-cookie"]) headers["set-cookie"] = "(a cookie)"; // Its value is nobody's business.
      answers[nameOf(ask)] = { status: res.status, headers, ...fingerprint(body), oldHost: isOldHost(res.headers) };
    } catch (error) {
      nameless = await isNameless(error, url.hostname, resolve);
      dead++;
      answers[nameOf(ask)] = { status: "ERR", noName: nameless, headers: {}, bytes: 0, sha256: "", oldHost: false };
    }
  }
  return answers;
}

const httpProblems = (base, ask, got) => stepProblems(got.status, got.headers.location, [new URL(ask.path, base).href]);

/** Why this is no list at all: an address without an answer, or answers of another host than the old one. */
export function notOld(base, answers) {
  return addresses(base).map(nameOf).filter((name) => !answers[name]?.oldHost).map((name) => `${name}: ${answers[name]?.status === "ERR" ? "no answer" : "not answered by the old host"}`);
}

/** What the old host does otherwise than the new version is meant to. To be read by a person; the list is good. */
export function listProblems(base, answers) {
  const problems = [];
  for (const ask of addresses(base)) {
    const name = nameOf(ask);
    const got = answers[name];
    const say = (text) => problems.push(`${name}: ${text}`);
    if (ask.http) { httpProblems(base, ask, got).forEach(say); continue; }
    const { search } = new URL(ask.path, base);
    const part = partOf(ask);
    const right = part ? [302] : FILES.includes(ask.path) ? [200] : APP_FILES.includes(ask.path) ? [200, 404] : [404];
    if (!right.includes(got.status)) say(`status ${got.status} != ${right.join(" or ")}`);
    if (part && got.headers.location !== `/${search}#${part}`) say(`Location ${got.headers.location ?? "(none)"} != /${search}#${part}`);
  }
  return problems;
}

/** The `_headers` rules that hold for a path: an exact address, or one `*` at the end. Later rules win. */
function headerRules(text, at) {
  const out = {};
  let holds = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) holds = line.trim().endsWith("*") ? at.startsWith(line.trim().slice(0, -1)) : at === line.trim();
    else if (line.trim() && holds) {
      const colon = line.indexOf(":");
      if (line.trim().startsWith("!")) delete out[line.trim().slice(1).trim().toLowerCase()];
      else out[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim().replace(/\s*,\s*/g, ", ");
    }
  }
  return out;
}

/**
 * What must be answered after the move: the list, changed by what the new version is known to change.
 * @param {string | undefined} folder checkout of the version that is served after the move
 */
export function planned(base, before, folder) {
  const answers = { ...before };
  const changes = [];
  const file = (name) => (folder && existsSync(path.join(folder, name)) ? readFileSync(path.join(folder, name)) : undefined);
  const rules = file("_headers")?.toString("utf8");
  if (folder && (!rules || !file("index.html") || !file("404.html"))) throw new Error("--release is not a checkout of the short-link site");
  for (const ask of addresses(base)) {
    const name = nameOf(ask);
    const was = before[name];
    if (!was || ask.http) continue;
    const at = pathOf(ask);
    let next = was;
    if (REMOVED.includes(ask.path)) next = { ...was, status: 404 };
    if (folder && !partOf(ask)) {
      const own = REMOVED.includes(ask.path) ? undefined : file(at === "/" ? "index.html" : at.slice(1)) ?? file(`${at.slice(1)}.html`);
      next = { ...was, status: own ? 200 : 404, ...fingerprint(own ?? file("404.html")) };
      next.headers = { ...was.headers, "content-type": TYPES[(own && /\.(txt|xml)$/.exec(at)?.[1]) || "html"] };
      delete next.headers.location;
    }
    else if (next.status !== was.status) next.headers = { "content-type": "text/html; charset=utf-8", "cache-control": FRESH };
    if (rules) next = { ...next, headers: { ...next.headers, ...(next.status === 302 ? {} : { "cache-control": FRESH }), ...headerRules(rules, at) } };
    answers[name] = next;
    if (next.status !== was.status) changes.push(`${name}: status ${was.status} -> ${next.status}`);
    else if (ask.method === "GET" && next.sha256 !== was.sha256) changes.push(`${name}: new content (${was.bytes} -> ${next.bytes} bytes)`);
  }
  return { answers, changes };
}

/** Differences between what is wanted and what is answered now; answers of the old host are not judged. */
export function differences(base, before, now) {
  const problems = [];
  for (const ask of addresses(base)) {
    const name = nameOf(ask);
    const [was, is] = [before[name], now[name]];
    const say = (text) => problems.push(`${name}: ${text}`);
    if (is.oldHost) continue;
    if (is.status === "ERR") { say(is.noName ? "the name has no answer" : "no answer"); continue; }
    if (ask.http) { httpProblems(base, ask, is).forEach(say); continue; } // 301 or 308: each host has its own habit.
    if (!was) { say("not in the list"); continue; }
    if (is.status !== was.status) say(`status ${was.status} -> ${is.status}`);
    const redirect = was.status === 302 && is.status === 302;
    for (const header of HEADERS) {
      const [old, fresh] = [was.headers[header], is.headers[header]];
      if (old === fresh) continue;
      // A redirect has no text of ours; a host may leave these two out there.
      if (redirect && fresh === undefined && ["content-type", "cache-control"].includes(header)) continue;
      if (header === "content-type" && old?.toLowerCase() === fresh?.toLowerCase()) continue;
      say(`${header}: ${old ?? "(none)"} -> ${fresh ?? "(none)"}`);
    }
    if (ask.method === "GET" && !redirect && was.sha256 && is.sha256 !== was.sha256) say(`other content (${was.bytes} -> ${is.bytes} bytes)`);
  }
  return problems;
}

/**
 * Reads until the new host is certain: two runs in a row without a difference, or one address that differs in two counted runs.
 * @param {string} base @param {Record<string, any>} before
 * @param {{ fetchImpl?: typeof fetch, resolve?: (host: string) => Promise<unknown>, waitSeconds?: number, now?: () => number, sleep?: (seconds: number) => Promise<unknown>, say?: (line: string) => void }} [options]
 */
export async function compareMove(base, before, { fetchImpl, resolve, waitSeconds = 0, now = () => performance.now() / 1000, sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), say = () => {} } = {}) {
  const start = now();
  let since = 0;
  /** @type {Map<string, number>} how often an address differed in the runs that count */
  const seen = new Map();
  for (let clean = 0; ;) {
    const at = Math.round(now() - start);
    const answers = await readAll(base, { fetchImpl, resolve });
    const all = Object.values(answers);
    const old = all.filter((a) => a.oldHost).length;
    const nameless = all.some((a) => a.noName);
    const problems = differences(base, before, answers);
    const names = [...new Set(problems.map((p) => p.split(": ")[0]))];
    if ((old || nameless) && at < waitSeconds) {
      const red = names.filter((name) => answers[name].status !== "ERR");
      say(`${at} s: wait, ${old ? `${old} of ${all.length} answers come from the old host` : "the name has no answer yet"}; asked for up to ${waitSeconds / 60} minutes${red.length ? `; different at the new one: ${red.join(", ")}` : ""}`);
      since = Math.round(now() - start);
      clean = 0;
    } else if (old) {
      return { result: "old host", problems };
    } else if (waitSeconds && !nameless && at - since < SETTLE_SECONDS) {
      say(`${at} s: ${names.length ? `different, not counted yet: ${names.join(", ")}` : "the same, not counted yet"}`);
    } else {
      clean = names.length ? 0 : clean + 1;
      for (const name of names) seen.set(name, (seen.get(name) ?? 0) + 1);
      if (clean === 2) return { result: "same", problems };
      if (names.some((name) => (seen.get(name) ?? 0) >= 2)) return { result: "different", problems };
      say(`${at} s: ${names.length ? `different: ${names.join(", ")}` : "the same"}; asked once more`);
    }
    await sleep(PAUSE_SECONDS);
  }
}

/** @param {string[]} argv @returns {{ error?: string, mode?: string, base?: string, file?: string, waitSeconds?: number, release?: string }} */
export function parseArgs(argv) {
  const [mode, base, file, ...rest] = argv;
  if (!["read", "compare"].includes(mode) || !/^https:\/\/[^/?#@]+\/?$/.test(base ?? "") || !file || file.startsWith("--")) return { error: "say read or compare, an origin like https://host, and a file" };
  const args = { mode, base: new URL(base).origin, file, waitSeconds: 0, release: undefined };
  for (let i = 0; i < rest.length; i++) {
    if (mode === "compare" && rest[i] === "--wait-minutes" && /^[1-9]\d{0,3}$/.test(rest[i + 1] ?? "")) args.waitSeconds = Number(rest[++i]) * 60;
    else if (mode === "compare" && rest[i] === "--release" && rest[i + 1] && !rest[i + 1].startsWith("--")) args.release = rest[++i];
    else return { error: `unknown or invalid argument: ${rest[i]}` };
  }
  return args;
}

export const EXIT = { same: 0, different: 1, "old host": 3 };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`${args.error}\nusage: node scripts/verify-links-move.mjs read <origin> <list.json> | compare <origin> <list.json> [--release <folder>] [--wait-minutes <n>]`);
    process.exit(64);
  }
  if (args.mode === "read") {
    if (existsSync(args.file)) {
      console.error(`${args.file} is there already; a list is not written over`);
      process.exit(64);
    }
    const answers = await readAll(args.base);
    const wrong = notOld(args.base, answers);
    if (wrong.length) {
      console.log([...wrong, "NO LIST WRITTEN"].join("\n"));
      process.exit(1);
    }
    writeFileSync(args.file, `${JSON.stringify({ base: args.base, readAt: new Date().toISOString(), answers }, null, 1)}\n`, { flag: "wx" });
    for (const line of listProblems(args.base, answers)) console.log(`NOTE ${line}`);
    console.log(`LIST WRITTEN: ${Object.keys(answers).length} answers of the old host`);
    return;
  }
  let list;
  let plan;
  try {
    list = JSON.parse(readFileSync(args.file, "utf8"));
    if (list.base !== args.base) console.log(`NOTE the list was read from ${list.base}`);
    plan = planned(args.base, list.answers, args.release);
  } catch (error) {
    console.error(`NOTHING ASKED, the list or the release folder cannot be read: ${error instanceof Error ? error.message : error}`);
    process.exit(64);
  }
  for (const line of plan.changes) console.log(`PLANNED ${line}`);
  const { result, problems } = await compareMove(args.base, plan.answers, { waitSeconds: args.waitSeconds, say: (line) => console.log(line) });
  for (const line of problems) console.log(`DIFFERENT ${line}`);
  console.log(result === "same" ? `THE SAME as the list of ${list.readAt}${plan.changes.length ? " with the planned changes" : ""}` : result === "old host" ? "NOT DECIDED: this network still gets the old host. No reason for a way back; ask from another network, or later. DIFFERENT rows above, if any, are findings about the new host." : `${problems.length} DIFFERENCES`);
  process.exit(EXIT[result]);
}

// The real path: started through a linked folder, the module is known by where it lies, not by the way it was named.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
