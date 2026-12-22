// YL-032 slice b: a listed Turkish page is answered from its ready file only when the site's own
// answer failed. The Worker still runs first, so the language choice (cookie, then browser) stays
// exactly as it is while the server works. Runs inside the Worker: no Node imports here.
// What this covers and what it cannot: docs/cloudflare-preview.md, "Turkish pages".
import { READY_DIR, TURKISH_STATIC_PAGES } from "./cloudflare-turkish-pages.mjs";

// OpenNext can leave an answer open for ever when its server code fails outside Next. These pages are
// prerendered and take milliseconds, so ten seconds is a failure, not a slow answer.
export const LATE_MS = 10_000;

/** The listed page a request asks for, or null: every other address and method is none of our business. */
export function readyPage(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const { pathname } = new URL(request.url);
  const page = pathname.replace(/\/$/, "");
  return Object.hasOwn(TURKISH_STATIC_PAGES, page) ? page : null;
}

async function readyFile(request, env, page) {
  // A new request: nothing of the visitor's (cookie, If-None-Match, Range) reaches the file lookup.
  const lookup = new Request(new URL(`/${READY_DIR}${page}`, request.url), { method: request.method });
  const file = await env.ASSETS.fetch(lookup, { redirect: "manual" });
  if (file.status !== 200) return null;
  // The security headers (and a preview's noindex) come with the file, from `_headers`.
  const headers = new Headers(file.headers);
  headers.delete("ETag");
  headers.set("Cache-Control", "no-store"); // the next visit must ask the server again
  headers.set("X-Yula-Ready-File", "1"); // tells a monitor that the site itself failed
  return new Response(file.body, { status: 200, headers });
}

/** Wraps the site's Worker. A page that is not listed, and any answer below 500, passes untouched. */
export function withReadyFiles(app) {
  return {
    async fetch(request, env, ctx) {
      const page = readyPage(request);
      if (!page) return app.fetch(request, env, ctx);
      const own = (async () => app.fetch(request, env, ctx))();
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, LATE_MS, "no answer in time"); });
      let failure;
      try {
        const answer = await Promise.race([own, late]);
        if (answer instanceof Response && answer.status < 500) return answer;
        failure = answer instanceof Response ? `status ${answer.status}` : String(answer);
      } catch (error) {
        // Kind and place, never the message: it may hold something of the visitor, even a line that looks
        // like a place. So the message is cut off first; a stack that does not start with it is not logged.
        const [head, stack] = [`${error?.name}: ${error?.message}`, String(error?.stack)];
        const place = stack.startsWith(head) ? stack.slice(head.length).split("\n").slice(1, 6) : [];
        failure = [error?.name ?? "error", ...place].join("\n");
      } finally {
        clearTimeout(timer);
      }
      console.error(`ready file for ${page}: ${failure}`);
      const ready = await readyFile(request, env, page).catch(() => null);
      if (!ready) return own; // the site's own failure, as without this wrapper
      own.then((answer) => answer.body?.cancel()).catch(() => {});
      return ready;
    },
  };
}
