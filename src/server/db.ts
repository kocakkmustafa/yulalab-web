import type { Pool, PoolClient } from "pg";
import { connectionsEndWithRequest, currentDatabaseScope } from "@/server/database-scope";
import { errorName, reportError } from "@/server/error-report";

/**
 * Attribution/lead database access.
 *
 * This is NOT a product database. It holds pseudonymous funnel rows and
 * (from Y-P1-002) leads and consents; it is never joined against LifeOS,
 * Burun Farkı or Braavolabs data.
 *
 * Serverless note: `max: 1`. Each Vercel lambda instance keeps at most one
 * connection, because dozens of warm instances each holding a 10-connection
 * pool is how a small Postgres runs out of connections under mild traffic.
 * Throughput comes from instance count, not from per-instance pool size.
 */
/**
 * Pools keyed by connection string, not one bare singleton.
 *
 * A single cached pool served whichever DATABASE_URL happened to be set when
 * it was first created, so two test files driving routes against different
 * schemas raced: 2, 4, 7 and 9 failures across four consecutive full runs
 * while each file passed alone. Serialising the files would have hidden that
 * rather than removed it — the same call the schema isolation faced earlier.
 *
 * It is also more correct in production: a configuration change should never
 * be served by a pool built for the previous one. In practice exactly one
 * entry exists, because the URL never changes there.
 */
/** `tally` counts visits and page speeds, with few connections of its own (migration 0027), so that it never takes one of a form. */
export type DatabaseRole = "intake" | "mail" | "purge" | "tally";

const ROLE_ENV: Record<DatabaseRole, string> = {
  intake: "YULA_INTAKE_DATABASE_URL",
  mail: "YULA_MAIL_DATABASE_URL",
  purge: "YULA_PURGE_DATABASE_URL",
  tally: "YULA_TALLY_DATABASE_URL",
};
/** Without `tally`: a missing or wrong address of it closes the counting and nothing else. */
const DATABASE_ROLES: readonly DatabaseRole[] = ["intake", "mail", "purge"];
const pools = new Map<string, Pool>();
/**
 * How long a form waits for ONE answer of the database. A silent connection ends after at most twice this: the statement
 * fails, the ROLLBACK behind it fails the same way, and the connection is thrown away instead of reused.
 * Only `intake` and `tally`: the mail run has its own limits, and the purge may take long.
 */
export const INTAKE_ANSWER_TIMEOUT_MS = 3_000;

function isLocalHost(connectionString: string): boolean {
  try {
    const { hostname } = new URL(connectionString);
    // URL.hostname returns an IPv6 literal WITH its brackets, so a bare
    // "::1" comparison never matched and that branch was dead.
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname);
  } catch {
    // Unparseable connection string: assume remote and keep TLS on. Failing
    // towards encryption is the safe direction.
    return false;
  }
}

export function databaseUrl(role: DatabaseRole): string | undefined {
  return process.env[ROLE_ENV[role]] || undefined;
}

/**
 * YL-092: the way through Cloudflare Hyperdrive, off unless a role's address names this host, which exists nowhere:
 * `postgres://<role>@hyperdrive.invalid/<database>`. The address then holds no password; it says who the role is, so every
 * rule below stays as it is, and the binding holds the access. docs/operations/database-connections.md.
 * The purge has no binding: its access never lies on the site.
 */
const HYPERDRIVE_HOST = "hyperdrive.invalid";
const ROLE_BINDING: Partial<Record<DatabaseRole, string>> = {
  intake: "YULA_INTAKE_HYPERDRIVE", mail: "YULA_MAIL_HYPERDRIVE", tally: "YULA_TALLY_HYPERDRIVE",
};

const throughHyperdrive = (connectionString: string) => new URL(connectionString).hostname === HYPERDRIVE_HOST;

/** What the binding of a role says, or nothing. OpenNext keeps the bindings of a request under this symbol. */
function hyperdriveAddress(role: DatabaseRole): string | undefined {
  const name = ROLE_BINDING[role];
  const context = (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] as { env?: Record<string, unknown> } | undefined;
  const address = name && (context?.env?.[name] as { connectionString?: unknown } | undefined)?.connectionString;
  return typeof address === "string" && address ? address : undefined;
}

type DatabaseRoleConfiguration =
  | { ready: true }
  | {
      ready: false;
      reason:
        | "missing_role_database_url"
        | "invalid_role_database_url"
        | "shared_role_database_identity"
        | "missing_database_binding"
        | "missing_database_schema"
        | "unsafe_database_schema"
        | "connection_schema_override";
    };

function credentialIdentity(connectionString: string): string | undefined {
  try {
    const url = new URL(connectionString);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return undefined;
    if (!url.username || !url.hostname || !url.pathname || url.pathname === "/") return undefined;
    return decodeURIComponent(url.username).toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * WEB-178: with `role`, only THAT role's URL is required; the other roles are
 * checked only when they are defined (a Worker that has `intake` and `mail`
 * but no `purge` must work). Every defined role still has to parse, carry a
 * distinct PG user name and avoid schema overrides, so two defined roles
 * sharing a login is still refused. Without `role` all roles are required
 * (previous behaviour).
 * YL-092: `tally` is looked at only when it is asked for, next to all the others: it may share a login with none of them,
 * and whatever is wrong with it never closes a form.
 */
export function validateDatabaseRoleConfiguration(role?: DatabaseRole): DatabaseRoleConfiguration {
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!schema) return { ready: false, reason: "missing_database_schema" };
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || ["public", "pg_catalog", "information_schema"].includes(schema)) {
    return { ready: false, reason: "unsafe_database_schema" };
  }
  const required = role ? [role] : DATABASE_ROLES;
  const looked = role === "tally" ? [...DATABASE_ROLES, role] : DATABASE_ROLES;
  if (required.some((r) => !databaseUrl(r))) return { ready: false, reason: "missing_role_database_url" };
  const urls = looked.map((r) => databaseUrl(r)).filter((url): url is string => Boolean(url));
  const identities = urls.map((url) => credentialIdentity(url));
  if (identities.some((identity) => !identity)) {
    return { ready: false, reason: "invalid_role_database_url" };
  }
  if (new Set(identities).size !== urls.length) {
    return { ready: false, reason: "shared_role_database_identity" };
  }
  for (const one of looked) {
    const connectionString = databaseUrl(one);
    if (!connectionString) continue;
    const url = new URL(connectionString);
    if (throughHyperdrive(connectionString)) {
      if (url.password || url.search || url.pathname.length < 2) return { ready: false, reason: "invalid_role_database_url" };
      if (!hyperdriveAddress(one)) return { ready: false, reason: "missing_database_binding" };
    }
    if (url.searchParams.has("search_path")) {
      return { ready: false, reason: "connection_schema_override" };
    }
    const options = url.searchParams.get("options");
    if (options !== null && options.trim() !== `-c search_path=${schema}`) {
      return { ready: false, reason: "connection_schema_override" };
    }
  }
  return { ready: true };
}

export function isDatabaseConfigured(role: DatabaseRole): boolean {
  return Boolean(databaseUrl(role)) && validateDatabaseRoleConfiguration(role).ready;
}

/**
 * The database package is loaded here, with the first pool, and not with the route file: a request that is
 * refused, or whose form is closed, never pays for it (YL-039). After the `await` everything runs in one
 * piece, so two requests at the same moment still share one pool.
 *
 * On a Cloudflare Worker nothing is shared: the pool belongs to the request, and a caller outside `withDatabase` is
 * refused instead of getting a connection that nobody closes (database-scope.ts, YL-092).
 */
export async function getPool(role: DatabaseRole): Promise<Pool> {
  requireConfiguration(role);
  const { Pool } = await import("pg");
  return poolFor(role, Pool);
}

function requireConfiguration(role: DatabaseRole): string {
  const configuration = validateDatabaseRoleConfiguration(role);
  const url = databaseUrl(role);
  if (!configuration.ready || !url) {
    throw new Error("database role configuration is unavailable");
  }
  return url;
}

function poolFor(role: DatabaseRole, PoolOfPackage: typeof Pool): Pool {
  const url = requireConfiguration(role);
  const schema = process.env.YULA_DATABASE_SCHEMA as string;
  const cacheKey = `${role}\u0000${schema}\u0000${url}`;
  const make = () => makePool(role, schema, url, PoolOfPackage);
  if (connectionsEndWithRequest()) {
    const scope = currentDatabaseScope();
    if (!scope) throw new Error("database used outside withDatabase");
    return scope.pool(cacheKey, make);
  }
  let pool = pools.get(cacheKey);
  if (!pool) pools.set(cacheKey, pool = make());
  return pool;
}

/**
 * Hyperdrive's documents do not say that a startup option reaches the database, nor can this side see how the way behind it
 * is encrypted, and a configuration can change while a Worker runs. So the database itself is asked on every new connection,
 * before any statement of ours: the right login and database, exactly our schema (set on the role, `ALTER ROLE ... SET
 * search_path`) and an encrypted connection. Anything else gets no statement at all.
 */
function proveFirst(role: DatabaseRole, schema: string, address: string) {
  const { username, pathname } = new URL(address);
  const [login, database] = [username, pathname.slice(1)].map(decodeURIComponent);
  return (client: PoolClient, done: (error?: Error) => void) => {
    client.query<{ login: string; database: string; path: string; encrypted: boolean | null }>(`
      SELECT current_user::text AS login, current_database()::text AS database, current_setting('search_path') AS path,
             (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS encrypted`).then(({ rows: [said] }) => {
      const wrong = said?.login !== login ? "login" : said.database !== database ? "database" : said.path !== schema ? "schema" : said.encrypted !== true ? "encryption" : null;
      if (wrong) {
        console.error("database behind Hyperdrive refused:", role === "mail" ? "mail" : role === "tally" ? "tally" : "intake",
          wrong === "login" ? "login" : wrong === "database" ? "database" : wrong === "schema" ? "schema" : "encryption");
        return done(new Error(`database behind Hyperdrive refused: ${wrong}`));
      }
      done();
    }, done);
  };
}

/**
 * YL-092: pg sends one question as five messages and holds them together with `cork`, which the socket of the Workers
 * runtime does not have. Each then leaves alone, and on many ways the second waits for the receipt of the first (Nagle and
 * delayed acknowledgement, 40 ms): for every question, also while the lock is held that all forms wait for. So here all that
 * is written in one turn leaves as one piece: a whole question, and the several of one trip (together.ts) too. What waits for
 * its own going out (the goodbye, the closing) takes along what was held. A socket of Node stays as it is.
 */
type Socket = { destroyed?: boolean; cork?: () => void; write(data: Uint8Array, ...rest: unknown[]): unknown };
function sendTogether(client: PoolClient): void {
  const socket = (client as unknown as { connection?: { stream?: Socket } }).connection?.stream;
  if (!socket || socket.cork) return;
  const write = socket.write.bind(socket);
  let held: Uint8Array[] = [];
  const leaving = () => {
    const all = socket.destroyed ? [] : held; // Nobody waits for the answers any more.
    held = [];
    return all;
  };
  socket.write = (data, ...rest) => {
    if (rest.length) return write(Buffer.concat([...leaving(), data]), ...rest);
    if (held.push(data) === 1) {
      const leave = () => {
        const all = leaving();
        if (all.length) write(Buffer.concat(all));
      };
      if (process.env.LOAD_TURN === "micro") queueMicrotask(leave); // Measuring only.
      else setTimeout(leave, 0);
    }
    return true;
  };
}

/**
 * YL-092: a connection that is thrown away while questions are open. With `pipeline` pg would wait for all their answers and
 * only then say goodbye; until then a form that gave up can hold the lock of all forms. So the line is cut, as pg does without it.
 */
type Piped = { pipeline?: boolean; _getActiveQuery(): unknown; _sentQueryQueue: unknown[]; connection: { stream: { destroy(): void } }; end(...args: unknown[]): unknown };
function cutWhenThrownAway(client: PoolClient): void {
  const piped = client as unknown as Piped;
  if (!piped.pipeline) return;
  const end = piped.end.bind(piped);
  piped.end = (...args) => {
    if (piped._getActiveQuery() || piped._sentQueryQueue.length) piped.connection.stream.destroy();
    return end(...args);
  };
}

function makePool(role: DatabaseRole, schema: string, url: string, PoolOfPackage: typeof Pool): Pool {
  const hyperdrive = throughHyperdrive(url);
  const pool = new PoolOfPackage({
    connectionString: hyperdrive ? hyperdriveAddress(role) : url,
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ...(role === "tally" ? { query_timeout: INTAKE_ANSWER_TIMEOUT_MS } : {}),
    ...(role === "intake" ? {
      query_timeout: INTAKE_ANSWER_TIMEOUT_MS,
      // YL-092: several questions in one trip (together.ts). Cloudflare's documents do not say whether Hyperdrive passes them
      // on so; until that is tried, each question waits for the last one there.
      pipeline: !hyperdrive && process.env.LOAD_ONE_BY_ONE !== "1", // Measuring only.
    } : {}),
    // Managed Postgres (Neon/Supabase/RDS) terminates plaintext; local
    // development does not speak TLS at all. Decided by the URL rather
    // than by NODE_ENV so a production-pointing local run still uses TLS.
    //
    // Matched against the parsed HOSTNAME, not the whole string: testing
    // the connection string meant a production URL whose password or
    // database name happened to contain "localhost" silently dropped TLS
    // and sent those very credentials in the clear.
    ...(hyperdrive ? { verify: proveFirst(role, schema, url) } : {
      ssl: isLocalHost(url) ? undefined : { rejectUnauthorized: true },
      options: `-c search_path=${schema}`,
    }),
  });
  // YL-078: a connection that breaks while idle is reported on the pool. Without a listener it
  // becomes an uncaught exception that is printed whole, the connection object included. pg has
  // already dropped the connection; the next query opens a new one.
  // YL-092: a connection we ended ourselves (the pool closes, a client is thrown away, idle too long) is not lost. pg passes
  // over that by the error codes of Node; the Workers runtime has none.
  const endedByUs = new WeakSet<object>();
  pool.on("error", (error, client) => {
    if (endedByUs.has(client)) return;
    console.error("idle database connection lost", errorName(error));
    reportError(error, null);
  });
  // The same for a connection in use: its statement already fails and is reported by its caller.
  // Here, not above, it can still be seen who ended it: pg-pool's own listener comes after this one and ends the client before
  // it tells the pool.
  pool.on("connect", (client) => {
    sendTogether(client);
    cutWhenThrownAway(client);
    client.prependListener("error", () => { if ((client as { _ending?: boolean })._ending) endedByUs.add(client); });
  });
  return pool;
}

/** Test-only: drop the cached pool so a suite can point at another database. */
/**
 * Test-only: drop the cached pool for the CURRENT DATABASE_URL so a suite
 * can point at another database.
 *
 * Scoped to one URL on purpose. Closing every pool would tear down a pool
 * another test file is mid-query on — the cross-file destruction this map
 * was introduced to prevent, reintroduced by the cleanup.
 */
export async function resetPool(role: DatabaseRole): Promise<void> {
  const url = databaseUrl(role);
  if (!url) return;
  const schema = process.env.YULA_DATABASE_SCHEMA;
  if (!schema) return;
  const cacheKey = `${role}\u0000${schema}\u0000${url}`;
  const pool = pools.get(cacheKey);
  if (!pool) return;
  pools.delete(cacheKey);
  await pool.end();
}

/** Test-only export of the TLS host decision. */
export const isLocalHostForTest = isLocalHost;
