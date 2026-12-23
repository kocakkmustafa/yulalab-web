// YL-039: loads the server part while the Worker starts, so that the first visitor does not wait for it.
// OpenNext loads it inside the first request that needs it. Runs inside the Worker: no Node imports here.
// What this may not break and what to look at after an OpenNext update: docs/cloudflare-preview.md, "Start".

/**
 * Not awaited by the entry on purpose. A server part that fails or never finishes loading must not stop the
 * Worker from starting: the ready Turkish files (YL-032) and the redirects still have to answer then. The
 * request that needs the server part fails then, as without this step; a failed load is never tried again.
 * `prepare` is OpenNext's own runWithCloudflareRequestContext: the server part takes Request, fetch and the
 * settings as it finds them while loading, so they have to be in place before.
 */
export function startServer({ env, prepare, load }) {
  // The control error (docs/operations/error-reports.md) compares a time when the server part starts. A Worker
  // has no clock before its first request, so during that test the server part loads as OpenNext does it.
  if (env.ERROR_REPORTS_CONTROL_UNTIL) return null;
  return (async () => { await prepare(new Request("https://yulalab.com/"), env, {}, load); })()
    // The kind only, never the message.
    .catch((error) => { console.error(`server part did not load at the start: ${error?.name ?? "error"}`); });
}
