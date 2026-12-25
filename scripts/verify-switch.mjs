// WEB-007: post-switch verification of the critical URL matrix.
//   node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex> [--settle [--old-host-minutes <n>]]] [--turkish-root]
// --turkish-root: the version asked is from before YL-LANG (English at /en), as after a way back to the old site.
// --settle [--old-host-minutes <n>]: right after a deploy, a way back to an older version or an address change (YL-110); needs --expect-sha.
// For about two minutes single addresses may still answer from the old build. Until then such a row is "wait", not red;
// a 5xx of the new host, no answer (asked twice) or another site is red at once. Counted from the third minute: green is two runs in a
// row without a red row. After a move the OLD HOST can answer for as long as its DNS record is stored on the way: its
// answers are known by their headers, are never red and never green, and the two minutes begin when they end. n: the old
// record's time plus a margin; with it "no answer" is red in the second run in a row, because names and connections change
// hands then; once the count has begun, one such run is waited out and the next one is red, in a row or not. Old host still there after that: exit 3, not decided, no reason for a way back.
// One GET per path (redirects are NOT followed), read-only, no credentials, no
// dependency beyond Node's own fetch. Prints a table; exit 0 only when every row
// matches, 1 on any mismatch, 3 not decided (--settle only), 64 on a usage error.
//
// Every expectation below is copied from a test that already pins it (named on each
// constant); tests/verify-switch.test.ts fails when one of them drifts from its source.
import { pathToFileURL } from "node:url";

/** src/i18n/locales.ts SUPPORTED_LOCALES; English has no prefix (YL-LANG). */
export const LOCALES = ["tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];

/** e2e/core-routes.spec.ts PRODUCT_SLUGS (checked in tr and en, as that spec does). */
export const PRODUCT_SLUGS = ["braavolabs", "lifeos", "gravita", "lissom", "jablab", "ostinato", "choreia"];

/** tests/fixtures/url-matrix.ts REDIRECT_CASES (rows without a language). */
export const REDIRECTS = [
  { path: "/delete-account/braavolabs", status: 308, location: "https://www.braavolabs.com/legal/account-deletion" },
  { path: "/case-studies", status: 307, location: "/lab" },
  // e2e/burunfarki-removed.spec.ts: the Burun Farki showcase is gone; its old address is a permanent redirect.
  { path: "/projects/burunfarki", status: 308, location: "/projects" },
];

/** src/i18n/locales.ts ENGLISH_PREFIX_STATUS; tests/fixtures/url-matrix.ts. */
export const FORMER_ENGLISH = [
  { path: "/en", status: 307, location: "/" },
  { path: "/en/support", status: 307, location: "/support" },
];

/** tests/security-txt.test.ts */
export const SECURITY_TXT_CONTACT = "Contact: mailto:support@yulalab.com";

/** tests/headers.test.ts (values from next.config.mjs securityHeaders). */
export const SECURITY_HEADERS = {
  "strict-transport-security": { equals: "max-age=63072000; includeSubDomains; preload" },
  "x-content-type-options": { equals: "nosniff" },
  "referrer-policy": { equals: "strict-origin-when-cross-origin" },
  "permissions-policy": { includes: ["camera=()", "microphone=()", "geolocation=()"] },
  "content-security-policy": { includes: ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'"] },
};

const SHA = /^[0-9a-f]{40}$/;

/**
 * Where `Cross-Origin-Resource-Policy: same-origin` is expected (next.config.mjs YENI-32-B sources:
 * `/`, `/projects`, `/api/*`, every prefixed locale). Pages without a prefix other than those two
 * carry none by design, so they are not checked for it.
 */
// WEB-236: every path carries CORP except static files (next.config.mjs CORP source); the test
// below compares this with Next's own matcher on every secured path of the matrix.
const NO_CORP = /^\/(?:\.well-known\/|_next\/|_img\/|og\/|opengraph-image|brand\/|experience\/|rss(?:\/|\.xml$)|robots\.txt$|sitemap\.xml$|version\.json$|manifest|favicon|icon|apple-icon|portfolio-registry\.json$)/;
export function corpExpected(path) {
  return !NO_CORP.test(path);
}

const localePath = (locale, path, root) => (locale === root ? path : path === "/" ? `/${locale}` : `/${locale}${path}`);

/**
 * @typedef {{ path: string, status: number, kind: string, lang?: string, secure?: boolean,
 *   location?: string, contentType?: RegExp }} Check
 * @typedef {{ fetchImpl?: typeof fetch, expectSha?: string, askTwice?: boolean, turkishRoot?: boolean }} VerifyOptions
 */

/**
 * The rows, in print order. `kind` picks the body checks; `secure` adds the header checks. `turkishRoot`: a version from
 * before YL-LANG, for example after a way back; there `/` is Turkish for the Turkish browser this script plays.
 * @param {{ turkishRoot?: boolean }} [options]
 * @returns {Check[]}
 */
export function buildChecks({ turkishRoot = false } = {}) {
  const root = turkishRoot ? "tr" : "en";
  /** @type {Check[]} */
  const checks = [];
  for (const locale of LOCALES) {
    checks.push({ path: localePath(locale, "/", root), status: 200, kind: "page", lang: locale, secure: true });
  }
  for (const locale of ["tr", "en"]) {
    for (const slug of PRODUCT_SLUGS) {
      checks.push({ path: localePath(locale, `/projects/${slug}`, root), status: 200, kind: "page", lang: locale, secure: true });
    }
  }
  // e2e/accessibility-statement.spec.ts
  checks.push({ path: "/accessibility", status: 200, kind: "page", lang: root, secure: true });
  for (const r of REDIRECTS) checks.push({ ...r, kind: "redirect" });
  // The addresses English had before (YL-LANG): one step to the only English address, never kept by a browser.
  if (!turkishRoot) for (const r of FORMER_ENGLISH) checks.push({ ...r, kind: "redirect" });
  checks.push({ path: "/.well-known/security.txt", status: 200, kind: "security-txt", contentType: /text\/plain/ });
  // tests/fixtures/url-matrix.ts STATIC_FILES
  checks.push({ path: "/robots.txt", status: 200, kind: "file", contentType: /text\/plain/ });
  // e2e/burunfarki-removed.spec.ts: the sitemap lists no Burun Farki URL.
  checks.push({ path: "/sitemap.xml", status: 200, kind: "sitemap", contentType: /xml/ });
  // docs/operations/health-and-version.md, tests/health-routes.test.ts
  checks.push({ path: "/api/health", status: 200, kind: "health", contentType: /application\/json/, secure: true });
  checks.push({ path: "/version.json", status: 200, kind: "version", contentType: /application\/json/ });
  return checks;
}

/** Location as the static contract reads it: a path for this site, the full URL for another host. */
function locationOf(location, base) {
  if (!URL.canParse(location, base)) return location;
  const url = new URL(location, base);
  return url.origin === new URL(base).origin ? url.pathname + url.search : url.href;
}

function shaProblem(label, sha, expectSha) {
  if (expectSha) return sha === expectSha ? [] : [`${label} sha ${sha} != ${expectSha}`];
  return sha === null || (typeof sha === "string" && SHA.test(sha)) ? [] : [`${label} sha not 40-hex or null: ${sha}`];
}

/**
 * Compares one answer with its check. `res` is { status, headers: Headers, body: string }.
 * Returns the list of problems; empty means the row passes. Pure: no I/O.
 */
export function compare(check, res, { base, expectSha } = {}) {
  const problems = [];
  const h = (name) => res.headers.get(name);
  if (res.status !== check.status) problems.push(`status ${res.status} != ${check.status}`);

  if (check.kind === "redirect") {
    const got = h("location");
    if (!got) problems.push("no Location");
    else if (locationOf(got, base) !== check.location) problems.push(`Location ${locationOf(got, base)} != ${check.location}`);
  } else if (h("location")) {
    problems.push(`unexpected Location ${h("location")}`);
  }

  if (check.contentType && !check.contentType.test(h("content-type") ?? "")) {
    problems.push(`content-type ${h("content-type") ?? "(none)"}`);
  }
  if (check.kind === "page" && !res.body.includes(`<html lang="${check.lang}"`)) problems.push(`no <html lang="${check.lang}">`);
  if (check.kind === "security-txt" && !res.body.split(/\r?\n/).includes(SECURITY_TXT_CONTACT)) {
    problems.push(`no "${SECURITY_TXT_CONTACT}" line`);
  }
  if (check.kind === "sitemap" && /burunfarki/i.test(res.body)) problems.push("sitemap names burunfarki");
  if (check.kind === "health" || check.kind === "version") {
    let json;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = undefined;
    }
    if (!json || typeof json !== "object") problems.push("body is not JSON");
    else {
      if (check.kind === "health" && json.ok !== true) problems.push("ok is not true");
      problems.push(...shaProblem(check.kind, json.sha, expectSha));
    }
  }

  if (check.secure) {
    for (const [name, rule] of Object.entries(SECURITY_HEADERS)) {
      const value = h(name);
      if (value === null) problems.push(`missing ${name}`);
      else if (rule.equals && value !== rule.equals) problems.push(`${name}: ${value}`);
      else if (rule.includes && !rule.includes.every((part) => value.includes(part))) problems.push(`${name} lacks ${rule.includes.filter((p) => !value.includes(p)).join(", ")}`);
    }
    if (corpExpected(check.path) && h("cross-origin-resource-policy") !== "same-origin") {
      problems.push(`cross-origin-resource-policy: ${h("cross-origin-resource-policy") ?? "(none)"}`);
    }
  }
  return problems;
}

/**
 * Runs every check against `base` with exactly one GET per path. Returns the rows.
 * @param {string} base
 * @param {VerifyOptions} [options]
 */
export async function verify(base, { fetchImpl = fetch, expectSha, askTwice = false, turkishRoot = false } = {}) {
  const ask = async (check) => {
    const answer = await fetchImpl(new URL(check.path, base), {
      method: "GET",
      redirect: "manual",
      headers: { "accept-language": "tr" },
      signal: AbortSignal.timeout(20_000),
    });
    return { status: answer.status, headers: answer.headers, body: check.kind === "redirect" ? "" : await answer.text() };
  };
  const rows = [];
  /** @type {Record<string, unknown>} sha per kind ("health", "version"), when the body had one */
  const shas = {};
  for (const check of buildChecks({ turkishRoot })) {
    let res;
    try {
      res = await ask(check).catch((error) => {
        if (askTwice) return ask(check); // One broken connection is the network's, two are the site's.
        throw error;
      });
    } catch (error) {
      rows.push({ check, status: "ERR", location: "", oldHost: false, problems: [`request failed: ${error instanceof Error ? error.name : "unknown"}`] });
      continue;
    }
    rows.push({
      check,
      status: res.status,
      location: res.headers.get("location") ?? "",
      oldHost: isOldHost(res.headers),
      problems: compare(check, res, { base, expectSha }),
    });
    if (check.kind === "health" || check.kind === "version") {
      try {
        shas[check.kind] = JSON.parse(res.body)?.sha;
      } catch {
        // already reported by compare()
      }
    }
  }
  // The running Worker and the static build file must name the same commit when both name one.
  if (typeof shas.health === "string" && typeof shas.version === "string" && shas.health !== shas.version) {
    rows.find((r) => r.check.kind === "version")?.problems.push(`version sha ${shas.version} != health sha ${shas.health}`);
  }
  return rows;
}

/** Seconds after a change in which one address may still answer from the build before it. */
export const SETTLE_SECONDS = 120;
const PAUSE_SECONDS = 20;

/** Netlify marks its answers; Cloudflare in front of our Worker sends neither. */
export function isOldHost(headers) {
  return headers.has("x-nf-request-id") || /netlify/i.test(headers.get("server") ?? "");
}

/** The problems no older build of this site explains: a server error, no answer, or another site. They count from the first second. */
export function countsAtOnce({ check, status, location, problems, oldHost = false }, base) {
  if (!problems.length) return false;
  if (oldHost) return false; // Whatever it says, also a 5xx, is no word about the new host; the way back would lead to it.
  if (status === "ERR" || status >= 500) return true;
  if (location) {
    if (!URL.canParse(location, base)) return true;
    const to = new URL(location, base).origin;
    if (to !== new URL(base).origin && !(check.location ?? "").startsWith(`${to}/`)) return true;
  }
  return status === 200 && problems.some((p) => /^(no <html lang|no "Contact:|body is not JSON|ok is not true)/.test(p));
}

/**
 * Reads until the answer is certain. `green`: two clean runs in a row, both after SETTLE_SECONDS without an answer of the
 * old host. `red`: something that counts at once, most addresses missing, or a red row after that time
 * (with `oldHostSeconds` one run without an answer is waited out). `old host`: it
 * still answers after `oldHostSeconds`; nothing is known about the new one from here.
 * @param {string} base
 * @param {VerifyOptions & { oldHostSeconds?: number, now?: () => number, sleep?: (seconds: number) => Promise<unknown>, say?: (line: string) => void }} [options]
 */
export async function settle(base, { fetchImpl, expectSha, turkishRoot, oldHostSeconds, now = () => performance.now() / 1000, sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), say = () => {} } = {}) {
  if (!expectSha) throw new Error("settle needs the expected commit: without it an old build that is in order would be green");
  const start = now();
  let since = 0;
  let silent = false; // The run before had an address without an answer.
  let excused = false; // One silent run was waited out since the count began; without this end, silence in every other run would never be decided.
  for (let clean = 0; ;) {
    const at = Math.round(now() - start);
    const rows = await verify(base, { fetchImpl, expectSha, turkishRoot, askTwice: true });
    const old = rows.filter((r) => r.oldHost);
    const red = rows.filter((r) => r.problems.length && !r.oldHost);
    const patient = oldHostSeconds !== undefined && !silent && !excused;
    const severe = rows.filter((r) => countsAtOnce(r, base) && !(patient && r.status === "ERR"));
    silent = rows.some((r) => r.status === "ERR");
    // An old build lacks a page or two. Where most are missing, the new one is broken.
    const fresh = rows.length - old.length;
    const gone = fresh >= 10 && red.filter((r) => Number(r.status) >= 400).length > fresh / 2;
    const counted = !old.length && at - since >= SETTLE_SECONDS;
    const waits = patient && silent && red.every((r) => r.status === "ERR");
    if (severe.length || gone || (counted && red.length && !waits)) {
      say(`${at} s: RED, ${red.length} rows${severe.length ? `, ${severe.length} count at once` : gone ? ", most addresses are missing" : ""}`);
      return { result: "red", rows };
    }
    if (old.length) {
      since = Math.round(now() - start); // Its last answer, not the start of this run.
      clean = 0;
      excused = false;
      say(`${at} s: wait, ${old.length} of ${rows.length} answers come from the old host${red.length ? `; red at the new one: ${red.map((r) => r.check.path).join(" ")}` : ""}`);
      if (at >= (oldHostSeconds ?? SETTLE_SECONDS)) return { result: "old host", rows };
    } else {
      if (counted && red.length) [clean, excused] = [0, true];
      else if (counted) clean++;
      say(`${at} s: ${red.length ? `wait, ${waits ? "no answer" : "maybe still the old build"}: ${red.map((r) => r.check.path).join(" ")}` : counted ? `clean run ${clean} of 2` : "clean, not counted yet"}`);
      if (clean === 2) return { result: "green", rows };
    }
    await sleep(PAUSE_SECONDS);
  }
}

export function formatTable(rows) {
  const lines = rows.map((r) => [r.problems.length ? "FAIL" : "ok", r.check.path, String(r.check.status), String(r.status), r.location, r.problems.join("; ")]);
  const head = ["result", "path", "want", "got", "location", "problems"];
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)));
  const fmt = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]))).join("  ").trimEnd();
  const failed = rows.filter((r) => r.problems.length).length;
  return [fmt(head), ...lines.map(fmt), `${rows.length - failed}/${rows.length} rows match`].join("\n");
}

export function parseArgs(argv) {
  const [base, ...rest] = argv;
  if (!base || !/^https?:\/\/[^/?#]+\/?$/.test(base)) return { error: "base must be an origin like https://host" };
  let expectSha;
  let settling = false;
  let oldHostSeconds;
  let turkishRoot = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--expect-sha" && SHA.test(rest[i + 1] ?? "")) expectSha = rest[++i];
    else if (rest[i] === "--settle") settling = true;
    else if (rest[i] === "--turkish-root") turkishRoot = true;
    else if (rest[i] === "--old-host-minutes" && /^[1-9]\d{0,3}$/.test(rest[i + 1] ?? "")) oldHostSeconds = Number(rest[++i]) * 60;
    else return { error: `unknown or invalid argument: ${rest[i]}` };
  }
  if (settling && !expectSha) return { error: "--settle needs --expect-sha" };
  if (oldHostSeconds && !settling) return { error: "--old-host-minutes belongs to --settle" };
  return { base, expectSha, settling, oldHostSeconds, turkishRoot };
}

/** Red leads to a way back; "old host" must never look like it. */
export const EXIT = { green: 0, red: 1, "old host": 3 };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`${args.error}\nusage: node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex> [--settle [--old-host-minutes <n>]]] [--turkish-root]`);
    process.exit(64);
  }
  if (args.settling) {
    const { result, rows } = await settle(args.base, { expectSha: args.expectSha, turkishRoot: args.turkishRoot, oldHostSeconds: args.oldHostSeconds, say: (line) => console.log(line) });
    console.log(formatTable(rows));
    console.log(result === "old host" ? "NOT DECIDED: this network still gets the old host. No reason for a way back; ask from another network, or later. Red rows of the new host, if the table has any, stay a finding." : result.toUpperCase());
    process.exit(EXIT[result]);
  }
  const rows = await verify(args.base, { expectSha: args.expectSha, turkishRoot: args.turkishRoot });
  console.log(formatTable(rows));
  process.exit(rows.some((r) => r.problems.length) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
