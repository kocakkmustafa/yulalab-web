/**
 * YL-045: the daily deletion timer. A Cloudflare scheduled Worker of its own that runs the site's retention purge once a
 * day, so that the access that may delete never lies in the public site Worker. No request handler, no route, no
 * public address (wrangler.jsonc): nothing on the internet can start it.
 *
 * It does not call the site. It runs the route's own code (`src/app/api/purge/route.ts`) in here: the same steps, the
 * same switch, the same answer, and a step added to the route is part of the next deploy of this Worker. The route wants a
 * bearer secret because it can be reached from outside; in here a random one per run is enough, so none is stored.
 *
 * Closed by default: without YULA_PURGE_ENABLED = "1" it opens no connection and deletes nothing. Automatic deletion
 * starts only on the founder's word. docs/operations/purge-timer.md; tests/purge-worker.test.ts pins all of this.
 */
import { randomUUID } from "node:crypto";
import { GET } from "../../../src/app/api/purge/route";
import { purgeEnabled } from "../../../src/server/purge-switch";
import { purgeAddress, type Binding } from "./hyperdrive";

/** Everything it reads. The mail and form accesses are not among them. */
const NAMES = ["YULA_PURGE_ENABLED", "YULA_PURGE_DATABASE_URL", "YULA_DATABASE_SCHEMA"] as const;
export type PurgeEnv = Partial<Record<(typeof NAMES)[number], string>> & { YULA_PURGE_HYPERDRIVE?: Binding };

export type PurgeOutcome = "purge_disabled" | number;

export async function runPurge(env: PurgeEnv, route: typeof GET = GET): Promise<PurgeOutcome> {
  if (!purgeEnabled({ YULA_PURGE_ENABLED: env.YULA_PURGE_ENABLED })) return "purge_disabled";
  // The site's modules read process.env. Only the three names above are handed over.
  // Off the ordinary way only when the address says so; a wrong database behind it stops the run before any step.
  const values = { ...env, YULA_PURGE_DATABASE_URL: await purgeAddress(env.YULA_PURGE_DATABASE_URL, env.YULA_DATABASE_SCHEMA, env.YULA_PURGE_HYPERDRIVE) };
  for (const name of NAMES) {
    if (values[name]) process.env[name] = values[name];
    else delete process.env[name];
  }
  const secret = randomUUID();
  process.env.CRON_SECRET = secret;
  try {
    const answer = await route(new Request("https://purge.invalid/api/purge", { headers: { authorization: `Bearer ${secret}` } }));
    // The route has already logged the class of each error; its answer holds counts and step names only.
    await answer.body?.cancel();
    return answer.status;
  } finally {
    delete process.env.CRON_SECRET;
  }
}

const worker = {
  async scheduled(_controller: unknown, env: PurgeEnv): Promise<void> {
    const outcome = await runPurge(env);
    if (outcome === "purge_disabled") {
      console.log("purge skipped: purge disabled");
      return;
    }
    console.log(`purge: ${outcome}`);
    // 503: a step failed, or the access or the schema is missing. The invocation then shows as an error in the cron events.
    // Cloudflare does not repeat it; the next day's run deletes whatever is still due.
    if (outcome !== 200) throw new Error(`purge answered ${outcome}`);
  },
};

export default worker;
