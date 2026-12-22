import type { Pool, PoolClient } from "pg";
import type { completeDataRequest } from "@/server/data-requests";

/**
 * YL-063: what stays of a handled data request (migration 0025, docs/operations/data-request-proof.md): its number, the day
 * it was closed and one of these words. The database writes the row in the transaction that closes the request.
 */
export const REQUEST_RESULTS = ["fulfilled", "partly_fulfilled", "nothing_held", "refused"] as const;
export type RequestResult = (typeof REQUEST_RESULTS)[number];

export function isRequestResult(value: unknown): value is RequestResult {
  return (REQUEST_RESULTS as readonly unknown[]).includes(value);
}

/** From the day of closing, to the day. The database refuses to delete a younger row, whatever stands here. */
export const REQUEST_PROOF_YEARS = 3;

type Queryable = Parameters<typeof completeDataRequest>[0];

/**
 * Runs `close` in one transaction that carries the result to the database. The connection is taken at the first query, so
 * a call refused before that (wrong credential, wrong form) costs none. Each query has a savepoint of its own: `close` may
 * catch the error of one and go on with another. `proof` is false where the table does not exist yet.
 */
export async function closeWithResult(
  pool: Pick<Pool, "connect">,
  result: RequestResult,
  close: (db: Queryable) => Promise<boolean>,
): Promise<{ completed: boolean; proof: boolean }> {
  const held: { client?: PoolClient } = {};
  let proof = false;
  let broken = true;
  const start = async () => {
    const client = await pool.connect();
    held.client = client;
    await client.query("BEGIN");
    const { rows } = await client.query<{ found: boolean }>(
      "SELECT to_regclass('data_request_proofs') IS NOT NULL AS found, set_config('yulalab.request_result', $1, true)", [result]);
    proof = rows[0]?.found === true;
    return client;
  };
  const query = async (text: string, values?: unknown[]) => {
    const client = held.client ?? (await start());
    await client.query("SAVEPOINT one_query");
    try {
      return await client.query(text, values);
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT one_query");
      throw error;
    }
  };
  try {
    const completed = await close({ query } as unknown as Queryable);
    await held.client?.query("COMMIT");
    broken = false;
    return { completed, proof: completed && proof };
  } finally {
    // A connection whose transaction did not end cleanly is closed, not reused: the server then rolls it back.
    held.client?.release(broken);
  }
}

/** For the purge role. Null: the table does not exist (migration 0025), so there is nothing to delete. */
export async function purgeRequestProofs(db: Pick<Pool, "query">, now: Date): Promise<number | null> {
  const { rows } = await db.query<{ found: boolean }>("SELECT to_regclass('data_request_proofs') IS NOT NULL AS found");
  if (!rows[0]?.found) return null;
  const deleted = await db.query(
    "DELETE FROM data_request_proofs WHERE closed_on + make_interval(years => $2::integer) <= (least($1::timestamptz, now()) AT TIME ZONE 'UTC')::date",
    [now, REQUEST_PROOF_YEARS]);
  return deleted.rowCount ?? 0;
}
