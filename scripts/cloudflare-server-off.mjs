// YL-032 and YL-039: what still opens at an address without a language when the Worker fails for every request.
// Used by cloudflare-ready-check.mjs on a real build; `ask` is its HTTP client, so a test can give answers of its own.
import { DEFAULT_LOCALE, ENGLISH_PREFIX_STATUS, localePath } from "../src/i18n/locales.ts";
import { OTHER_LOCALES } from "./cloudflare-root-address.mjs";

/** LINE_ID of src/i18n/language-line.ts, which plain Node cannot read; a test compares them. */
export const LINE_ID = "read-here";

/** Entry of a Worker that fails before any code of ours runs: no ready file of YL-032 can help here. */
export const DEAD_WORKER = "export default { fetch() { throw new Error('broken on purpose'); } };\n";

/** Old addresses of a `_redirects` file that lead to one of these pages: [{ from, to, status }]. Rules with a pattern are left out, and the former English addresses (`/en/x`), which checkServerOff() asks page by page. */
export function oldAddresses(redirects, own) {
  return redirects.split("\n").map((line) => line.trim().split(/\s+/)).filter(([from, to]) => from?.startsWith("/") && !/[*:]/.test(from) && !/^\/en(\/|$)/.test(from) && own.includes(to))
    .map(([from, to, status]) => ({ from, to, status: Number(status ?? 302) }));
}

const fromFile = (r) => r.status === 200 && "cf-cache-status" in r.headers && !r.headers["x-yula-ready-file"] && !r.headers["set-cookie"];

/**
 * @param {(url: string, headers?: Record<string, string>, method?: string) => Promise<{ status: number, headers: Record<string, any>, body: string }>} ask
 * @param {(ok: boolean, text: string) => void} check
 * @param {{ own: string[], stillWorker: string[], redirects: string, visitors: Record<string, Record<string, string>> }} options
 *   `own`: pages that are files; `stillWorker`: pages that are not, so they must fail here
 */
export async function checkServerOff(ask, check, { own, stillWorker, redirects, visitors }) {
  for (const page of own) {
    const bodies = new Set();
    for (const [visitor, headers] of Object.entries(visitors)) {
      for (const url of [page, `${page}?utm_source=x&lang=en`]) {
        const r = await ask(url, headers);
        check(fromFile(r) && r.body.includes(`<html lang="${DEFAULT_LOCALE}"`) && r.headers["cache-control"] === "public, max-age=0, must-revalidate", `server off: ${visitor} ${url} answers ${r.status}, not the English file`);
        bodies.add(r.body);
      }
    }
    check(bodies.size === 1, `server off: ${page} is not the same for everybody`);
    const [body] = bodies;
    // The line is filled in by script (tests/language-line.test.ts); these are its targets and the way without script.
    const links = [...body.matchAll(/<a href="([^"]*)" hreflang="([^"]*)"/gi)].map(([, url, l]) => [l, url]);
    const line = `id="${LINE_ID}"`;
    check(body.includes(line) && OTHER_LOCALES.every((l) => links.some(([to, url]) => to === l && url === localePath(l, page))), `server off: ${page} lacks a way to another language`);
    for (const l of OTHER_LOCALES) {
      const r = await ask(localePath(l, page));
      check(fromFile(r) && r.body.includes(`<html lang="${l}"`) && !r.body.includes(line), `server off: ${localePath(l, page)} answers ${r.status}`);
    }
    const head = await ask(page, {}, "HEAD");
    check(head.status === 200, `server off: HEAD ${page} answers ${head.status}`);
    const former = page === "/" ? "/en" : `/en${page}`;
    for (const url of [former, `${former}/`, ...(page === "/" ? [] : [`${page}/`])]) {
      const r = await ask(url);
      // Only the former English spellings are kept by a browser; a last slash alone stays temporary.
      const status = url.startsWith(`/${DEFAULT_LOCALE}`) && url.startsWith(former) ? ENGLISH_PREFIX_STATUS : 307;
      check(r.status === status && r.headers.location === page, `server off: ${url} answers ${r.status} ${r.headers.location ?? ""}`);
    }
  }
  const old = oldAddresses(redirects, own);
  check(!own.length || old.length > 0, "server off: no old address leads to these pages, so none was tried");
  for (const { from, to, status } of old) {
    for (const [visitor, headers] of Object.entries(visitors)) {
      const r = await ask(from, headers);
      check(r.status === status && r.headers.location === to, `server off: ${visitor} old address ${from} answers ${r.status} ${r.headers.location ?? ""}`);
    }
  }
  // The other half of the proof: the server really was off, and no address is a file that only the Worker can answer.
  for (const page of stillWorker) {
    const r = await ask(page);
    check(r.status >= 500, `server off: ${page} answers ${r.status}; it should still ask the Worker`);
  }
  return { pages: own.length, old: old.map((o) => o.from) };
}
