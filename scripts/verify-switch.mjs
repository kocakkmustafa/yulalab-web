// WEB-007: post-switch verification of the critical URL matrix.
//   node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex>]
// One GET per path (redirects are NOT followed), read-only, no credentials, no
// dependency beyond Node's own fetch. Prints a table; exit 0 only when every row
// matches, 1 on any mismatch, 64 on a usage error.
//
// Every expectation below is copied from a test that already pins it (named on each
// constant); tests/verify-switch.test.ts fails when one of them drifts from its source.
import { pathToFileURL } from "node:url";

/** src/i18n/locales.ts SUPPORTED_LOCALES; `tr` is unprefixed. */
export const LOCALES = ["tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];

/** e2e/core-routes.spec.ts PRODUCT_SLUGS (checked in tr and en, as that spec does). */
export const PRODUCT_SLUGS = ["braavolabs", "lifeos", "gravita", "lissom", "jablab", "ostinato", "choreia"];

/** tests/fixtures/url-matrix.ts REDIRECT_CASES (tr rows). */
export const REDIRECTS = [
  { path: "/delete-account/braavolabs", status: 308, location: "https://www.braavolabs.com/legal/account-deletion" },
  { path: "/case-studies", status: 307, location: "/lab" },
  // e2e/burunfarki-removed.spec.ts: the Burun Farki showcase is gone; its old address is a permanent redirect.
  { path: "/projects/burunfarki", status: 308, location: "/projects" },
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
 * `/`, `/projects`, `/api/*`, every prefixed locale). Unprefixed Turkish pages other than those two
 * carry none by design, so they are not checked for it.
 */
// WEB-236: every path carries CORP except static files (next.config.mjs CORP source); the test
// below compares this with Next's own matcher on every secured path of the matrix.
const NO_CORP = /^\/(?:\.well-known\/|_next\/|_img\/|og\/|opengraph-image|brand\/|experience\/|rss(?:\/|\.xml$)|robots\.txt$|sitemap\.xml$|version\.json$|manifest|favicon|icon|apple-icon|portfolio-registry\.json$)/;
export function corpExpected(path) {
  return !NO_CORP.test(path);
}

const localePath = (locale, path) => (locale === "tr" ? path : path === "/" ? `/${locale}` : `/${locale}${path}`);

/**
 * @typedef {{ path: string, status: number, kind: string, lang?: string, secure?: boolean,
 *   location?: string, contentType?: RegExp }} Check
 * @typedef {{ fetchImpl?: typeof fetch, expectSha?: string }} VerifyOptions
 */

/**
 * The rows, in print order. `kind` picks the body checks; `secure` adds the header checks.
 * @returns {Check[]}
 */
export function buildChecks() {
  /** @type {Check[]} */
  const checks = [];
  for (const locale of LOCALES) {
    checks.push({ path: localePath(locale, "/"), status: 200, kind: "page", lang: locale, secure: true });
  }
  for (const locale of ["tr", "en"]) {
    for (const slug of PRODUCT_SLUGS) {
      checks.push({ path: localePath(locale, `/projects/${slug}`), status: 200, kind: "page", lang: locale, secure: true });
    }
  }
  // e2e/accessibility-statement.spec.ts
  checks.push({ path: "/accessibility", status: 200, kind: "page", lang: "tr", secure: true });
  for (const r of REDIRECTS) checks.push({ ...r, kind: "redirect" });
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
export async function verify(base, { fetchImpl = fetch, expectSha } = {}) {
  const rows = [];
  /** @type {Record<string, unknown>} sha per kind ("health", "version"), when the body had one */
  const shas = {};
  for (const check of buildChecks()) {
    let res;
    try {
      const answer = await fetchImpl(new URL(check.path, base), {
        method: "GET",
        redirect: "manual",
        headers: { "accept-language": "tr" },
        signal: AbortSignal.timeout(20_000),
      });
      res = { status: answer.status, headers: answer.headers, body: check.kind === "redirect" ? "" : await answer.text() };
    } catch (error) {
      rows.push({ check, status: "ERR", location: "", problems: [`request failed: ${error instanceof Error ? error.name : "unknown"}`] });
      continue;
    }
    rows.push({
      check,
      status: res.status,
      location: res.headers.get("location") ?? "",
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
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--expect-sha" && SHA.test(rest[i + 1] ?? "")) expectSha = rest[++i];
    else return { error: `unknown or invalid argument: ${rest[i]}` };
  }
  return { base, expectSha };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`${args.error}\nusage: node scripts/verify-switch.mjs <base-url> [--expect-sha <40-hex>]`);
    process.exit(64);
  }
  const rows = await verify(args.base, { expectSha: args.expectSha });
  console.log(formatTable(rows));
  process.exit(rows.some((r) => r.problems.length) ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
