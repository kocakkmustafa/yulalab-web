/**
 * YL-092: runs inside the Worker, before the site, only when worker-site.mjs starts it for a rehearsal or a load run. The
 * same rule as local-only.cjs under Node: the addresses of the mail providers are answered by the pretended ones of the
 * run, and one that is not there is refused, never asked for real.
 */
import { env } from "cloudflare:workers";

/** worker-site.mjs counts these lines and keeps them out of the site's log. */
const BLOCKED = "stage: an address outside this computer was refused";
const PRETENDED = new Map([
  ["api.sendgrid.com", env.LOAD_PROVIDER_URL], ["gmail.googleapis.com", env.LOAD_GOOGLE_URL], ["oauth2.googleapis.com", env.LOAD_GOOGLE_URL],
  ["email.eu-central-1.amazonaws.com", env.LOAD_SES_URL],
]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const address = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (LOOPBACK.has(address.hostname)) return realFetch(input, init);
  const pretended = PRETENDED.get(address.hostname);
  if (pretended) {
    const there = new URL(address.pathname, pretended);
    return realFetch(input instanceof Request ? new Request(there, input) : there, init);
  }
  console.log(BLOCKED);
  return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
};
