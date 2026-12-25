/**
 * The way through Cloudflare Hyperdrive, for a database whose certificate no public authority signed: a direct connection from
 * a Worker is refused there, and the check is never switched off. Off unless the address names this host, which exists nowhere:
 * `postgres://<purge login>@hyperdrive.invalid/<database>`. It holds no password; it says who has to stand at the other end.
 *
 * The binding is this Worker's own. The site Worker never gets it (docs/operations/purge-timer.md, "Through Hyperdrive").
 */
import { Client } from "pg";

const HOST = "hyperdrive.invalid";
export type Binding = { connectionString?: unknown };
export type Said = { login?: string; database?: string; path?: string; encrypted?: boolean | null };

/** Asks the database itself, before anything may delete: who, where, which schema, and whether the way behind Hyperdrive is encrypted. */
async function askDatabase(address: string): Promise<Said> {
  const client = new Client({ connectionString: address, connectionTimeoutMillis: 5_000, query_timeout: 5_000 });
  client.on("error", () => {});
  await client.connect();
  try {
    const { rows } = await client.query<Said>(`
      SELECT current_user::text AS login, current_database()::text AS database, current_setting('search_path') AS path,
             (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS encrypted`);
    return rows[0] ?? {};
  } finally {
    await client.end();
  }
}

function read(address: string): URL | undefined {
  try {
    return new URL(address);
  } catch {
    return undefined;
  }
}

/**
 * The address the purge route uses. An ordinary one comes back unchanged, or is refused when it asks for less than a checked way. For the host above: the binding's own, once the
 * database has given the expected login, name, schema path and encryption. Two databases with the same names look alike here:
 * which host the configuration points at is read in the panel. Anything else throws with a word that names the fault and never the address.
 */
export async function purgeAddress(address: string | undefined, schema: string | undefined, binding: Binding | undefined, ask = askDatabase): Promise<string | undefined> {
  const wanted = address === undefined ? undefined : read(address);
  if (wanted?.hostname !== HOST) {
    // An ordinary address may not switch the check of the server off: what it says wins over the pool's own setting (src/server/db.ts).
    if (wanted && (["ssl", "uselibpqcompat", "host"].some((name) => wanted.searchParams.has(name)) || wanted.searchParams.getAll("sslmode").some((mode) => !["require", "verify-ca", "verify-full"].includes(mode)))) {
      throw new Error("purge refused: the address turns the check of the server off");
    }
    return address;
  }
  const refused = (why: string) => new Error(`purge behind Hyperdrive refused: ${why}`);
  if (!wanted.username || wanted.password || wanted.search || wanted.pathname.length < 2) throw refused("address");
  const given = typeof binding?.connectionString === "string" ? read(binding.connectionString) : undefined;
  if (!given) throw refused("binding");
  // From the Worker to Hyperdrive there is no TLS of PostgreSQL to speak; the way behind it is what `encrypted` asks for.
  given.searchParams.set("sslmode", "disable");
  const way = given.toString();
  let said: Said;
  try {
    said = await ask(way);
  } catch {
    throw refused("no answer");
  }
  if (said.login !== decodeURIComponent(wanted.username)) throw refused("login");
  if (said.database !== decodeURIComponent(wanted.pathname.slice(1))) throw refused("database");
  if (said.path !== schema) throw refused("schema");
  if (said.encrypted !== true) throw refused("encryption");
  return way;
}
