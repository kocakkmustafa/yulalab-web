/**
 * The connection of the three reports in this folder (visits, speed, rows past their period): the read-only count login of
 * YULA_COUNT_DATABASE_URL, in the schema of YULA_DATABASE_SCHEMA. Nothing is sent before every rule below holds, and the errors
 * name no address. The schema is set by a statement of its own: a pooler may leave a startup option out, and every table would
 * then look missing.
 */
import { Client } from "pg";

/** Connected and in its schema. */
export async function openCounts(client: Client): Promise<void> {
  await client.connect();
  await client.query("SELECT set_config('search_path', quote_ident($1::text), false)", [process.env.YULA_DATABASE_SCHEMA]);
}

export function countClient(): Client {
  const connectionString = process.env.YULA_COUNT_DATABASE_URL;
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!connectionString || !schema || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new TypeError("address or schema missing");
  const address = new URL(connectionString);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
  // What the address says about encryption wins over the option below: only the values that keep the check of the server.
  if (address.searchParams.has("host")) throw new RangeError("the address names a second server");
  const weaker = ["ssl", "uselibpqcompat"].some((name) => address.searchParams.has(name))
    || address.searchParams.getAll("sslmode").some((mode) => !["require", "verify-ca", "verify-full"].includes(mode));
  if (!local && weaker) throw new RangeError("the address turns the check of the server off");
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, ssl: local ? undefined : { rejectUnauthorized: true } });
  client.on("error", () => {}); // a lost connection fails the query, which every report says itself
  return client;
}
