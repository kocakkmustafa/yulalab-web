// WEB-007: post-switch verification of the critical URL matrix.
//   node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex> [--settle [--old-host-minutes <n>]]] [--turkish-root]
//   node scripts/verify-switch.mjs https://www.yulalab.com --leads-to-root   (only once the redirect rule of the zone stands)
// --turkish-root: the version asked is from before YL-LANG (English at /en), as after a way back to the old site. Red while
// this tree answers /en with a permanent redirect: that version and a browser that kept it send each other round without end.
// --settle [--old-host-minutes <n>]: right after a deploy, a way back to an older version or an address change (YL-110); needs --expect-sha.
// For about two minutes single addresses may still answer from the old build. Until then such a row is "wait", not red;
// a 5xx of the new host, no answer (asked twice) or another site is red at once. Counted from the third minute: green is two runs in a
// row without a red row. After a move the OLD HOST can answer for as long as its DNS record is stored on the way: its
// answers are known by their headers, are never red and never green, and the two minutes begin when they end. n: the old
// record's time plus a margin. With it a NAME that does not resolve is waited out for the same n minutes and is red only
// after them: while the record changes hands, a resolver may keep "no such record" for up to half an hour. A name that
// resolves but gives no answer (connection, certificate, time) is red in the second run in a row; once the count has begun,
// one such run is waited out and the next one is red, in a row or not. Old host still there after that: exit 3, not decided, no reason for a way back.
// On our own names only: http:// leads to https in one step. On every page and in robots.txt: nothing that a provider adds
// on the way. Both are settings of the zone, not faults of the build: they are put right there, not by a way back.
// One GET per path (redirects are NOT followed), read-only, no credentials, no
// dependency beyond Node's own fetch. Prints a table; exit 0 only when every row
// matches, 1 on any mismatch, 3 not decided (the old host answered, except with --turkish-root), 64 on a usage error.
//
// Every expectation below is copied from a test that already pins it (named on each
// constant); tests/verify-switch.test.ts fails when one of them drifts from its source.
import { lookup } from "node:dns/promises";
import { realpathSync } from "node:fs";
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
  { path: "/en", status: 308, location: "/" },
  { path: "/en/support", status: 308, location: "/support" },
];

/** tests/security-txt.test.ts */
export const SECURITY_TXT_CONTACT = "Contact: mailto:support@yulalab.com";

/** src/app/robots.ts through Next's own writer, for the published origin. The whole text: a provider can put lines of its own before it. */
export const ROBOTS_TXT = "User-Agent: *\nAllow: /\nDisallow: /api/\n\nHost: https://yulalab.com\nSitemap: https://yulalab.com/sitemap.xml\n";

/**
 * What a provider in front of a site can write into its pages by itself: a page counter, hidden mail addresses, a script
 * loader, a check of the browser. Our pages carry none of it, and nothing of ours is asked for under /cdn-cgi/.
 */
export const PROVIDER_MARKS = ["cloudflareinsights.com", "data-cf-beacon", "/cdn-cgi/", "data-cfemail", "__cf_email__", "rocket-loader", "data-cf-settings"];
const ADDED = "added on the way: ";
export function providerProblems(body) {
  const text = body.toLowerCase();
  return PROVIDER_MARKS.filter((mark) => text.includes(mark)).map((mark) => ADDED + mark);
}

/** Lines of a provider in the headers of a page (read ahead, reports of failed connections): said, not red; they put nothing into the page. */
export function addedHeaders(headers) {
  return ["speculation-rules", "nel", "report-to"].filter((name) => headers.has(name));
}

/** Only our own names have the switch "http to https"; a preview address or this computer has none of ours. */
export const isOwnName = (base) => /^https:\/\/(?:[a-z0-9-]+\.)?yulalab\.com\/?$/.test(base);
/** Asked over http: the first page, and a deep one whose query must arrive too. */
export const HTTP_PATHS = ["/", "/projects/lifeos?from=http&x=a%20b"];
const ROOT = "https://yulalab.com";

/** One step from `path` to one of `targets`, for good. Pure. */
export function stepProblems(status, location, targets) {
  const problems = [301, 308].includes(status) ? [] : [`status ${status} != 301 or 308`];
  if (!location) problems.push("no Location");
  else if (!targets.includes(URL.canParse(location) ? new URL(location).href : location)) problems.push(`Location ${location} != ${targets.join(" or ")}`);
  return problems;
}

/** tests/headers.test.ts (values from next.config.mjs securityHeaders). */
export const SECURITY_HEADERS = {
  "strict-transport-security": { equals: "max-age=63072000; includeSubDomains; preload" },
  "x-content-type-options": { equals: "nosniff" },
  "referrer-policy": { equals: "strict-origin-when-cross-origin" },
  "permissions-policy": { includes: ["camera=()", "microphone=()", "geolocation=()"] },
  "content-security-policy": { directives: ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'"] },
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
 *   location?: string, targets?: string[], contentType?: RegExp }} Check
 * @typedef {{ fetchImpl?: typeof fetch, expectSha?: string, askTwice?: boolean, turkishRoot?: boolean, leadsToRoot?: boolean, resolve?: (host: string) => Promise<unknown> }} VerifyOptions
 */

/**
 * The rows, in print order. `kind` picks the body checks; `secure` adds the header checks. `turkishRoot`: a version from
 * before YL-LANG, for example after a way back; there `/` is Turkish for the Turkish browser this script plays. `base`: on
 * one of our own names the http rows are added. `leadsToRoot`: a name that only sends on to the root, nothing else is asked.
 * @param {{ turkishRoot?: boolean, base?: string, leadsToRoot?: boolean }} [options]
 * @returns {Check[]}
 */
export function buildChecks({ turkishRoot = false, base = "", leadsToRoot = false } = {}) {
  const own = base.replace(/\/$/, "");
  /** @type {(from: string, to: string[]) => Check[]} */
  const steps = (from, to) => HTTP_PATHS.map((path) => ({ path: from + path, status: 301, kind: "step", targets: to.map((origin) => origin + path) }));
  const plain = own.replace("https:", "http:");
  // With the redirect rule http://www may go to the root in one step, or first to https on its own name; both are right.
  if (leadsToRoot) return [...steps(own, [ROOT]), ...steps(plain, [ROOT, own])];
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
  // A page that shows a mail address, and a legal one: where a provider would write something of its own.
  for (const path of ["/contact", "/privacy"]) checks.push({ path, status: 200, kind: "page", lang: root, secure: true });
  for (const r of REDIRECTS) checks.push({ ...r, kind: "redirect" });
  // The addresses English had before (YL-LANG): one step to the only English address, never kept by a browser.
  if (!turkishRoot) for (const r of FORMER_ENGLISH) checks.push({ ...r, kind: "redirect" });
  checks.push({ path: "/.well-known/security.txt", status: 200, kind: "security-txt", contentType: /text\/plain/ });
  // tests/fixtures/url-matrix.ts STATIC_FILES
  checks.push({ path: "/robots.txt", status: 200, kind: "robots", contentType: /text\/plain/ });
  // e2e/burunfarki-removed.spec.ts: the sitemap lists no Burun Farki URL.
  checks.push({ path: "/sitemap.xml", status: 200, kind: "sitemap", contentType: /xml/ });
  // docs/operations/health-and-version.md, tests/health-routes.test.ts
  checks.push({ path: "/api/health", status: 200, kind: "health", contentType: /application\/json/, secure: true });
  checks.push({ path: "/version.json", status: 200, kind: "version", contentType: /application\/json/ });
  if (isOwnName(base)) checks.push(...steps(plain, own === "https://www.yulalab.com" ? [own, ROOT] : [own]));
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
  if (check.kind === "step") return stepProblems(res.status, h("location"), check.targets);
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
  if (check.kind === "page") problems.push(...providerProblems(res.body));
  if (check.kind === "robots" && res.body !== ROBOTS_TXT) problems.push(res.body.includes(ROBOTS_TXT.trim()) ? `${ADDED}lines in robots.txt` : "robots.txt is not our text");
  if (check.kind === "security-txt" && !res.body.split(/\r?\n/).includes(SECURITY_TXT_CONTACT)) {
    problems.push(`no "${SECURITY_TXT_CONTACT}" line`);
  }
  if (check.kind === "sitemap" && /burunfarki/i.test(res.body)) problems.push("sitemap names burunfarki");
  if (check.kind === "sitemap" && !/<loc>https?:\/\/[^/<]+\/?<\/loc>/.test(res.body)) problems.push("sitemap does not list the first page");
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
      // A directive is compared whole: one that is there with more sources added is not the same.
      const lacking = (rule.directives ?? []).filter((part) => !value?.split(";").map((d) => d.trim()).includes(part));
      if (value === null) problems.push(`missing ${name}`);
      else if (lacking.length) problems.push(`${name} lacks ${lacking.join(", ")}`);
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
 * The name itself has no answer (yet): not a refused connection, a bad certificate or a slow host. Node gives up on a
 * connection after about ten seconds, a slow resolver included; then the name is asked for by itself.
 * @param {any} error @param {string} host @param {(host: string) => Promise<unknown>} [resolve]
 */
export async function isNameless(error, host, resolve = lookup) {
  const missing = (e) => ["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ENODATA"].includes(e?.cause?.code ?? e?.code);
  if (missing(error)) return true;
  if (error?.name !== "TimeoutError" && error?.cause?.code !== "UND_ERR_CONNECT_TIMEOUT") return false;
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => done(true), 10_000); });
  try {
    return await Promise.race([resolve(host).then(() => false, missing), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** So many addresses in a row without an answer: the others are not asked in this run, each would cost up to 40 seconds. */
export const DEAD_AFTER = 3;

export const CIRCLE =
  "this tree answers /en with a permanent redirect. A browser keeps it, and a version with English at /en sends an English reader back there, without end. " +
  "Set ENGLISH_PREFIX_STATUS back to 307 before going to such a version; a browser that has had the 308 keeps it all the same.";

/** The row that is red on the way back to a version from before YL-LANG while `/en` is permanent here; nothing is asked for it. */
export function circleRows(turkishRoot, former = FORMER_ENGLISH) {
  const kept = turkishRoot ? former.find((r) => [301, 308].includes(r.status)) : undefined;
  return kept ? [{ check: { path: kept.path, status: 307, kind: "circle" }, status: kept.status, location: "", oldHost: false, noName: false, problems: [CIRCLE] }] : [];
}

/**
 * Runs every check against `base` with exactly one GET per path. Returns the rows.
 * @param {string} base
 * @param {VerifyOptions} [options]
 */
export async function verify(base, { fetchImpl = fetch, expectSha, askTwice = false, turkishRoot = false, leadsToRoot = false, resolve } = {}) {
  const ask = async (check) => {
    const answer = await fetchImpl(new URL(check.path, base), {
      method: "GET",
      redirect: "manual",
      headers: { "accept-language": "tr", accept: check.kind === "page" ? "text/html,application/xhtml+xml,*/*;q=0.8" : "*/*" }, // A page is asked for as a browser does.
      signal: AbortSignal.timeout(20_000),
    });
    return { status: answer.status, headers: answer.headers, body: ["redirect", "step"].includes(check.kind) ? "" : await answer.text() };
  };
  /** @type {{ check: Check, status: number | string, location: string, oldHost: boolean, noName: boolean, added?: string[], problems: string[] }[]} */
  const rows = circleRows(turkishRoot);
  /** @type {Record<string, unknown>} sha per kind ("health", "version"), when the body had one */
  const shas = {};
  let nameless = false;
  let dead = 0;
  for (const check of buildChecks({ turkishRoot, base, leadsToRoot })) {
    let res;
    try {
      // All rows ask one name. Without these two a silent resolver or host would make one run last longer than the whole wait.
      if (nameless) throw Object.assign(new TypeError("not asked"), { code: "ENOTFOUND" });
      if (askTwice && dead >= DEAD_AFTER) throw Object.assign(new Error("not asked"), { name: "not asked, the host gives no answer" });
      res = await ask(check).catch((error) => {
        if (askTwice) return ask(check); // One broken connection is the network's, two are the site's.
        throw error;
      });
    } catch (error) {
      const noName = await isNameless(error, new URL(check.path, base).hostname, resolve);
      dead++;
      nameless = askTwice && noName;
      rows.push({ check, status: "ERR", location: "", oldHost: false, noName, problems: [noName ? "the name has no answer" : `request failed: ${error instanceof Error ? error.name : "unknown"}`] });
      continue;
    }
    dead = 0;
    rows.push({
      check,
      status: res.status,
      location: res.headers.get("location") ?? "",
      oldHost: isOldHost(res.headers),
      noName: false,
      added: check.kind === "page" && !isOldHost(res.headers) ? addedHeaders(res.headers) : [],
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

const paths = (rows) => rows.map((r) => r.check.path).join(" ");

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
  if (check.kind === "circle") return true; // No later run changes it.
  if (oldHost) return false; // Whatever it says, also a 5xx, is no word about the new host; the way back would lead to it.
  if (status === "ERR" || status >= 500) return true;
  if (location) {
    if (!URL.canParse(location, base)) return true;
    const to = new URL(location, base).origin;
    if (to !== new URL(base).origin && ![check.location ?? "", ...(check.targets ?? [])].some((right) => right.startsWith(`${to}/`))) return true;
  }
  return status === 200 && problems.some((p) => /^(no <html lang|no "Contact:|body is not JSON|ok is not true)/.test(p));
}

/**
 * Reads until the answer is certain. `green`: two clean runs in a row, both after SETTLE_SECONDS without an answer of the
 * old host. `red`: something that counts at once, most addresses missing, or a red row after that time
 * (with `oldHostSeconds` one run without an answer is waited out, and a name that does not resolve for all that time). `old host`: it
 * still answers after `oldHostSeconds`; nothing is known about the new one from here.
 * @param {string} base
 * @param {VerifyOptions & { oldHostSeconds?: number, now?: () => number, sleep?: (seconds: number) => Promise<unknown>, say?: (line: string) => void }} [options]
 */
export async function settle(base, { fetchImpl, expectSha, turkishRoot, resolve, oldHostSeconds, now = () => performance.now() / 1000, sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), say = () => {} } = {}) {
  if (!expectSha) throw new Error("settle needs the expected commit: without it an old build that is in order would be green");
  const start = now();
  let since = 0;
  let silent = false; // The run before had an address without an answer.
  let unnamed = false; // The run before did not find the name.
  let excused = false; // One silent run was waited out since the count began; without this end, silence in every other run would never be decided.
  for (let clean = 0; ;) {
    const at = Math.round(now() - start);
    const rows = await verify(base, { fetchImpl, expectSha, turkishRoot, resolve, askTwice: true });
    const old = rows.filter((r) => r.oldHost);
    const red = rows.filter((r) => r.problems.length && !r.oldHost);
    const naming = oldHostSeconds !== undefined && at < oldHostSeconds;
    const patient = oldHostSeconds !== undefined && !silent && !excused;
    const excuse = (r) => r.status === "ERR" && (r.noName ? naming || (oldHostSeconds !== undefined && old.length > 0) || (patient && !unnamed) : patient);
    const severe = rows.filter((r) => countsAtOnce(r, base) && !excuse(r));
    const waits = red.length > 0 && red.every(excuse);
    unnamed = rows.some((r) => r.noName);
    silent = rows.some((r) => r.status === "ERR" && !(r.noName && (naming || old.length)));
    // An old build lacks a page or two. Where most are missing, the new one is broken.
    const fresh = rows.length - old.length;
    const gone = fresh >= 10 && red.filter((r) => Number(r.status) >= 400).length > fresh / 2;
    const counted = !old.length && at - since >= SETTLE_SECONDS;
    if (severe.length || gone || (counted && red.length && !waits)) {
      say(`${at} s: RED, ${red.length} rows${severe.length ? `, ${severe.length} count at once` : gone ? ", most addresses are missing" : ""}`);
      return { result: "red", rows };
    }
    if (old.length) {
      since = Math.round(now() - start); // Its last answer, not the start of this run.
      clean = 0;
      excused = false;
      const answered = red.filter((r) => r.status !== "ERR");
      say(`${at} s: wait, ${old.length} of ${rows.length} answers come from the old host${answered.length ? `; red at the new one: ${paths(answered)}` : ""}${red.length > answered.length ? `; ${red.length - answered.length} without an answer` : ""}`);
      if (at >= (oldHostSeconds ?? SETTLE_SECONDS)) return { result: "old host", rows };
    } else {
      if (counted && red.length) [clean, excused] = [0, excused || silent];
      else if (counted) clean++;
      if (unnamed && naming) [since, clean, excused] = [Math.round(now() - start), 0, false]; // As after the old host: the two minutes begin when the name answers.
      const others = red.filter((r) => !r.noName);
      const words = [
        ...(unnamed ? [`the name has no answer yet${naming ? `; that is red only after ${oldHostSeconds / 60} minutes` : ""}`] : []),
        ...(others.length ? [`${others.every((r) => r.status === "ERR") ? "no answer" : "maybe still the old build"}: ${paths(others)}`] : []),
      ];
      say(`${at} s: ${words.length ? `wait, ${words.join("; ")}` : counted ? `clean run ${clean} of 2` : "clean, not counted yet"}`);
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
  const added = [...new Set(rows.flatMap((r) => r.added ?? []))];
  return [fmt(head), ...lines.map(fmt), ...(added.length ? [`NOTE headers that the provider adds to pages: ${added.join(", ")} (settings of the zone, not red)`] : []), `${rows.length - failed}/${rows.length} rows match`].join("\n");
}

/** Red rows that a setting of the zone explains, for the last line: the build is not at fault and going back mends nothing. */
export function onlyZoneSettings(rows) {
  const red = rows.filter((r) => r.problems.length && !r.oldHost);
  return red.length > 0 && red.every((r) => (r.check.kind === "step" ? Number(r.status) < 400 && (!URL.canParse(r.location) || isOwnName(new URL(r.location).origin.replace("http:", "https:"))) : r.problems.every((p) => p.startsWith(ADDED))));
}
const ZONE = "These red rows come from settings of the zone (http to https, or something added to our pages), not from the build: put the setting right and ask again. No reason for a way back.";

export function parseArgs(argv) {
  const [base, ...rest] = argv;
  if (!base || !/^https?:\/\/[^/?#]+\/?$/.test(base) || !URL.canParse(base)) return { error: "base must be an origin like https://host" };
  // Which rows are asked depends on the name, so another spelling of it would leave rows out without a word.
  const url = new URL(base);
  if (url.origin !== base.replace(/\/$/, "") || url.hostname.endsWith(".")) return { error: "write base plainly: lower case, no default port, no dot at the end of the name" };
  let expectSha;
  let settling = false;
  let oldHostSeconds;
  let turkishRoot = false;
  let leadsToRoot = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--expect-sha" && SHA.test(rest[i + 1] ?? "")) expectSha = rest[++i];
    else if (rest[i] === "--settle") settling = true;
    else if (rest[i] === "--turkish-root") turkishRoot = true;
    else if (rest[i] === "--leads-to-root") leadsToRoot = true;
    else if (rest[i] === "--old-host-minutes" && /^[1-9]\d{0,3}$/.test(rest[i + 1] ?? "")) oldHostSeconds = Number(rest[++i]) * 60;
    else return { error: `unknown or invalid argument: ${rest[i]}` };
  }
  if (settling && !expectSha) return { error: "--settle needs --expect-sha" };
  if (oldHostSeconds && !settling) return { error: "--old-host-minutes belongs to --settle" };
  if (leadsToRoot && (rest.length > 1 || !isOwnName(base) || base.replace(/\/$/, "") === ROOT)) return { error: "--leads-to-root stands alone, with a name of ours that sends on to the root" };
  return { base, expectSha, settling, oldHostSeconds, turkishRoot, leadsToRoot };
}

/** Red leads to a way back; "old host" must never look like it. */
export const EXIT = { green: 0, red: 1, "old host": 3 };
const NOT_DECIDED = "NOT DECIDED: this network still gets the old host. No reason for a way back; ask from another network, or later. Red rows of the new host, if the table has any, stay a finding.";

/**
 * How a run without --settle ends. An answer of the old host says nothing about the new one, however well its rows match;
 * with --turkish-root the old host is the one asked about.
 */
export function outcome(rows, { turkishRoot = false } = {}) {
  if (!turkishRoot && rows.some((r) => r.oldHost)) return "old host";
  return rows.some((r) => r.problems.length) ? "red" : "green";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`${args.error}\nusage: node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex> [--settle [--old-host-minutes <n>]]] [--turkish-root] | <www-origin> --leads-to-root`);
    process.exit(64);
  }
  if (args.settling) {
    const { result, rows } = await settle(args.base, { expectSha: args.expectSha, turkishRoot: args.turkishRoot, oldHostSeconds: args.oldHostSeconds, say: (line) => console.log(line) });
    console.log(formatTable(rows));
    console.log(result === "old host" ? NOT_DECIDED : result.toUpperCase());
    if (result === "red" && onlyZoneSettings(rows)) console.log(ZONE);
    process.exit(EXIT[result]);
  }
  const rows = await verify(args.base, { expectSha: args.expectSha, turkishRoot: args.turkishRoot, leadsToRoot: args.leadsToRoot });
  console.log(formatTable(rows));
  const result = outcome(rows, args);
  if (result === "old host") console.log(NOT_DECIDED);
  if (onlyZoneSettings(rows)) console.log(ZONE);
  process.exit(EXIT[result]);
}

// The real path: started through a linked folder, the module is known by where it lies, not by the way it was named.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
