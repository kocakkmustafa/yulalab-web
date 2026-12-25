import "./helpers/sender-sendgrid";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http, { type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDriver } from "../scripts/ops/load/driver";
import type { RawReport } from "../scripts/ops/load/evaluate";
import type { Scenario } from "../scripts/ops/load/scenarios";
import { judgeTrial, report, runTrial, spoken, TRIAL, type TrialReport } from "../scripts/ops/load/trial";
import { openTrialDatabase, TRIAL_DATABASE, TRIAL_MARK, TrialRefusedError, withoutAddress } from "../scripts/ops/load/trial-database";
import { trialConfig } from "../scripts/ops/load/trial-worker";
import { startBoxes } from "../scripts/ops/rehearsal/mailbox";
import { localePath, SUPPORTED_LOCALES } from "@/i18n/locales";
import { resetRateLimit } from "@/server/rate-limit";
import { resetRequestGateCache } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-092: a trial on the host, played on this computer: the site's real form handlers with the settings of the trial's Worker,
 * on a throwaway database with every migration, which the tool did not start and only reads. One test for each guard.
 */
/** Of the schema as well, whose name says that this is a trial. */
const PREFIX = "load_trial_t";
const OTHER = "load_trial_tb";
const COMMIT = "0123456789".repeat(4);
const READER = `${PREFIX}_reader`;
let database: RoleDatabase;
let other: RoleDatabase;
let server: http.Server;
let address: string;
let settings: Record<string, string>;
/** Of every request the pretended Worker got. */
const got: { method: string; url: string; headers: IncomingHttpHeaders }[] = [];
const forms = () => got.filter(({ method, url }) => method === "POST" && ["/api/leads", "/api/data-request"].includes(url)).length;
let onForm: () => Promise<unknown> = async () => {};
const site = { form: 0, sha: COMMIT as string | null };

const wayTo = (prefix: string, user: string) => {
  const url = new URL(testDatabaseUrl(prefix));
  return Object.assign(url, { search: "", pathname: `/${prefix}_db`, username: user, password: "" }).toString();
};
const open = (prefix = PREFIX, user = READER) => openTrialDatabase(wayTo(prefix, user));
const calm = () => ({ load: 1, freePercent: 80, swapUsedMb: 0 });
const SMALL: Scenario = {
  ...TRIAL, visitors: { stages: [{ sessions: 12, rampSeconds: 0.2, holdSeconds: 1 }], quietSeconds: 0, shares: { page: 8, read: 2, write: 2 } },
  writes: [{ kind: "contact", shape: "people", count: 4, atOnce: 4, perSecond: 1 }, { kind: "request", shape: "people", count: 3, atOnce: 3, perSecond: 1 }],
  writesAfterSeconds: 0, expected: { accepted: 7, refused: 0 },
};
const run = (more: Partial<Parameters<typeof runTrial>[0]> = {}) =>
  runTrial({ address, commit: COMMIT, database: open(), scenario: SMALL, read: calm, run: "trial1", settleMs: 50, way: ["/", "/privacy"], ...more });
const EMPTY = "TRUNCATE leads, lead_consents, event_outbox, data_requests, request_gate_buckets CASCADE";

async function answer(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/leads" || (pathname === "/api/data-request" && !(await request.clone().text()).includes('"token"'))) {
    site.form += 1;
    const response = pathname === "/api/leads" ? await (await import("@/app/api/leads/route")).POST(request) : await (await import("@/app/api/data-request/route")).POST(request);
    await onForm();
    return response;
  }
  if (pathname === "/api/data-request") return (await import("@/app/api/data-request/route")).POST(request);
  if (pathname === "/api/health") return Response.json({ ok: true, sha: site.sha });
  if (pathname === "/api/health/deep") return (await import("@/app/api/health/deep/route")).GET(request);
  if (pathname.startsWith("/api/")) return new Response("", { status: 404 });
  if (pathname.endsWith(".js")) return new Response("");
  const locale = /^\/(tr|es-419|pt-BR|de|fr|ja|ar|it|ko|id|pl|hi|zh-Hans)(?=\/|$)/.exec(pathname)?.[1] ?? "en";
  return new Response(`<!doctype html><html lang="${locale}"><link rel="canonical" href="https://yulalab.com${pathname}"/><script src="/_next/static/a.js"></script></html>`, { headers: { "x-nextjs-cache": "HIT" } });
}

beforeAll(async () => {
  database = await openRoleDatabase(PREFIX);
  other = await openRoleDatabase(OTHER);
  await database.admin.query(`DROP ROLE IF EXISTS ${READER}`);
  // As db/operations/access-backup.sql makes it.
  await database.admin.query(`CREATE ROLE ${READER} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2; ALTER ROLE ${READER} SET default_transaction_read_only = 'on'`);
  for (const [prefix, { admin }] of [[PREFIX, database], [OTHER, other]] as const) {
    await admin.query(`COMMENT ON DATABASE ${prefix}_db IS '${TRIAL_MARK}'`);
    await admin.query(`GRANT USAGE ON SCHEMA ${prefix} TO ${READER}; GRANT SELECT ON ALL TABLES IN SCHEMA ${prefix} TO ${READER}`);
  }
  const boxes = await startBoxes(() => {});
  const mail = boxes.sendgrid.settings;
  await Promise.all([boxes.google.stop(), boxes.sendgrid.stop()]);
  settings = {
    ...trialConfig({}, { hyperdrive: "0".repeat(32), database: `${PREFIX}_db`, schema: PREFIX, intakeRole: database.role.intake, region: "aws:eu-central-1" }, mail).vars!,
    YULA_INTAKE_DATABASE_URL: wayTo(PREFIX, database.role.intake), // Here there is no Hyperdrive in between.
  };
  server = http.createServer((incoming, outgoing) => {
    got.push({ method: incoming.method!, url: incoming.url!, headers: incoming.headers });
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const body = Buffer.concat(chunks);
      void answer(new Request(`http://127.0.0.1${incoming.url}`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(body.length ? { body } : {}) }))
        .then(async (response) => outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer())), () => outgoing.writeHead(500).end());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 240_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  await (await import("@/server/db")).resetPool("intake");
  vi.unstubAllEnvs();
  for (const { admin } of [database, other]) await admin.query(`DROP OWNED BY ${READER}`);
  await database.admin.query(`DROP ROLE ${READER}`);
  await other.close();
  await database.close();
}, 60_000);

beforeEach(async () => {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", () => { throw new Error("nobody sends a mail in a trial"); });
  for (const method of ["error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  await database.admin.query(EMPTY);
  got.length = 0;
  Object.assign(site, { form: 0, sha: COMMIT });
  onForm = async () => {};
  resetRateLimit();
  resetRequestGateCache();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("one round", () => {
  it("finds what was accepted in the database, each once, and says so; only the small number of requests is red", async () => {
    const { raw, trial, verdict } = await run();
    expect(raw.records).toMatchObject({ offered: 7, accepted: 7, found: 7, duplicates: 0, incomplete: 0, foreign: 0, unanswered: 0, falseReceipts: 0, wrongReceipts: 0, storedAlthoughRefused: 0 });
    expect(trial).toMatchObject({ commit: COMMIT, probe: { accepted: 2, found: 2, duplicates: 0, incomplete: 0, wrongReceipts: 0 }, leftovers: { strangers: 0, otherTables: [], mailsTried: 0 } });
    expect(trial.links.ok).toBeGreaterThan(0);
    expect(trial.way.databaseMs).toBeGreaterThan(0);
    expect(verdict.checks.filter((check) => !check.ok && !/^((page|read|write) successes measured|unknown links answered)$/.test(check.name))).toEqual([]);
    expect((await database.admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(5);
    // The host refuses a request that brings an address of a visitor along, and a proof of work is off there.
    expect(got.filter(({ headers }) => "cf-connecting-ip" in headers)).toEqual([]);
    expect(got.filter(({ url }) => url.startsWith("/api/challenge"))).toEqual([]);
  }, 60_000);

  it("a refused form is counted as refused and is not in the database", async () => {
    // The site takes 30 messages a minute from one address, and a trial has one address.
    const { raw, verdict } = await run({ scenario: { ...SMALL, writes: [{ kind: "contact", shape: "people", count: 35, atOnce: 35, perSecond: 1 }] } });
    expect(raw.records).toMatchObject({ offered: 35, accepted: 29, refused: 6, found: 29, storedAlthoughRefused: 0 });
    expect(verdict.verdict).toBe("failed");
  }, 60_000);

  it("a day's worth of messages, whose late notes wait for a summary, leaves no stranger and no tried mail", async () => {
    const driver = createDriver(address, { run: "trial1", oneNetwork: true });
    for (let i = 0; i < 4; i += 1) {
      resetRateLimit();
      await driver.write({ kind: "contact", shape: "people", count: 18, atOnce: 6, perSecond: 20 });
    }
    driver.close();
    const { rows, ...leftovers } = await open().read("trial1");
    expect(driver.attempts.filter((one) => one.outcome === "accepted")).toHaveLength(72);
    expect(rows).toHaveLength(72);
    expect(rows.every((row) => row.parts)).toBe(true);
    expect(leftovers).toEqual({ strangers: 0, otherTables: [], mailsTried: 0 });
  }, 60_000);

  it("asks for unknown links at most six times a minute, all visitors together", async () => {
    const driver = createDriver(address, { run: "trial1", oneNetwork: true });
    await driver.readsAtOnce(80);
    driver.close();
    expect(got.filter(({ url }) => url === "/api/data-request")).toHaveLength(6);
    // The confirmation page at the address the site gives it: any other is sent on (307), which counts as an error.
    const pages = got.filter(({ url }) => url.endsWith("/data-request/verify"));
    expect(pages.length).toBeGreaterThan(20);
    expect(pages.filter(({ url }) => !SUPPORTED_LOCALES.some((locale) => url === localePath(locale, "/data-request/verify")))).toEqual([]);
    expect(driver.samples.filter((sample) => sample.path?.startsWith("/api/") && sample.outcome !== "ok")).toEqual([]);
  });
});

describe("refused before the first form", () => {
  const refused = async (reason: RegExp, more: Parameters<typeof run>[0] = {}) => {
    const error = await run(more).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(TrialRefusedError);
    expect(spoken(error)).toMatch(reason);
    expect(forms()).toBe(0);
  };

  it("a database without the mark of a trial, or with other words", async () => {
    for (const mark of ["NULL", "'production'", `'${TRIAL_MARK} '`]) {
      await database.admin.query(`COMMENT ON DATABASE ${PREFIX}_db IS ${mark}`);
      try {
        await refused(/does not carry the mark/);
      } finally {
        await database.admin.query(`COMMENT ON DATABASE ${PREFIX}_db IS '${TRIAL_MARK}'`);
      }
    }
    expect(got).toEqual([]); // Not even a page was asked for.
  });

  it("a Worker that was built from another commit, or does not say from which", async () => {
    for (const sha of ["f".repeat(40), null, "main"]) {
      site.sha = sha;
      await refused(/the Worker was built from .*, not from the one asked for/);
    }
  });

  it("a database whose schema is not named as one of a trial, as the real one", async () => {
    await database.admin.query(`ALTER SCHEMA ${PREFIX} RENAME TO yulalab_private`);
    try {
      await refused(/is not called load_trial_/);
    } finally {
      await database.admin.query(`ALTER SCHEMA yulalab_private RENAME TO ${PREFIX}`);
    }
  });

  it("a Worker that does not reach its database", async () => {
    vi.stubEnv("YULA_HEALTH_SECRET", "another-secret-that-is-long-enough-0123");
    await refused(/does not reach its database/);
  });

  it("a database with a row of anybody, in whichever table, also of this very run", async () => {
    const { rows } = await database.admin.query<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relnamespace = $1::regnamespace AND relkind IN ('r', 'p') AND relname NOT LIKE 'yulalab_migration%ledger' ORDER BY 1", [PREFIX]);
    expect(rows.length).toBeGreaterThan(10);
    for (const { name } of rows) {
      // Another table under its name, so that no rule of the real one is in the way. The migrations leave one row in the lease.
      await database.admin.query(`ALTER TABLE ${name} RENAME TO put_aside; CREATE TABLE ${name} (n int); GRANT SELECT ON ${name} TO ${READER}; INSERT INTO ${name} VALUES (1)${name === "mail_drain_lease" ? ", (2)" : ""}`);
      try {
        await refused(new RegExp(`not empty: ${name}(, put_aside)?$`)); // The lease's own row is found under the unknown name as well.
      } finally {
        await database.admin.query(`DROP TABLE ${name}; ALTER TABLE put_aside RENAME TO ${name}`);
      }
    }
    expect(got).toEqual([]);
    await open().requireEmpty();
    const driver = createDriver(address, { run: "trial1", oneNetwork: true });
    await driver.write({ kind: "contact", shape: "people", count: 1, perSecond: 1 });
    driver.close();
    got.length = 0;
    await refused(/not empty: event_outbox, lead_consents, leads$/);
    expect(got).toEqual([]);
  }, 60_000);

  it("a database into which somebody wrote while the Worker was being asked", async () => {
    const real = open();
    let asked = 0;
    await refused(/not empty: request_gate_buckets/, { database: { ...real, requireEmpty: async () => {
      if ((asked += 1) === 2) await database.admin.query("INSERT INTO request_gate_buckets VALUES (repeat('a', 64), 'lead', now(), 1, now() + interval '1 minute')");
      return real.requireEmpty();
    } } });
    expect(asked).toBe(2);
  }, 60_000);

  it("a database with a table of somebody else, but not for the tables a provider brings along", async () => {
    await database.admin.query(`CREATE SCHEMA auth; CREATE TABLE auth.users (id int)`);
    try {
      await open().requireEmpty();
      await database.admin.query("CREATE TABLE public.customers (id int)");
      await refused(/1 tables of somebody else/);
    } finally {
      await database.admin.query("DROP SCHEMA auth CASCADE; DROP TABLE IF EXISTS public.customers");
    }
  });

  it("a login that may change anything: the owner, the site's own, one with a single right, one with a role behind it", async () => {
    await expect(open(PREFIX, database.role.owner).requireEmpty()).rejects.toThrow(/may change the database/);
    await expect(open(PREFIX, database.role.intake).requireEmpty()).rejects.toThrow(/may change the database/);
    for (const [give, take] of [
      [`GRANT INSERT (email) ON leads TO ${READER}`, `REVOKE INSERT (email) ON leads FROM ${READER}`], [`GRANT TRUNCATE ON leads TO ${READER}`, `REVOKE TRUNCATE ON leads FROM ${READER}`],
      [`GRANT CREATE ON SCHEMA ${PREFIX} TO ${READER}`, `REVOKE CREATE ON SCHEMA ${PREFIX} FROM ${READER}`], [`GRANT ${database.role.owner} TO ${READER}`, `REVOKE ${database.role.owner} FROM ${READER}`],
      [`GRANT CREATE ON DATABASE ${PREFIX}_db TO ${READER}`, `REVOKE CREATE ON DATABASE ${PREFIX}_db FROM ${READER}`],
      [`ALTER ROLE ${READER} CREATEDB`, `ALTER ROLE ${READER} NOCREATEDB`],
    ]) {
      await database.admin.query(give);
      try {
        await refused(/may change the database/);
      } finally {
        await database.admin.query(take);
      }
    }
    await open().requireEmpty();
  }, 60_000);

  it("a login that does not see every row is an error, never an empty database", async () => {
    await database.admin.query(`ALTER ROLE ${READER} NOBYPASSRLS`);
    try {
      const error = await run().then(() => undefined, (thrown: unknown) => thrown);
      expect(spoken(error)).toMatch(/^load trial failed: \w+ 42501$/);
      expect(forms()).toBe(0);
    } finally {
      await database.admin.query(`ALTER ROLE ${READER} BYPASSRLS`);
    }
  });
});

it("the text a person empties it with between two rounds does so, and does nothing to a database without the mark", async () => {
  const doc = readFileSync(path.resolve(import.meta.dirname, "../docs/operations/load-scenarios.md"), "utf8");
  const text = /```sql\n( *BEGIN;[\s\S]*?COMMIT;)/.exec(doc)![1].replaceAll("<owner>", database.role.owner).replaceAll("<s>", PREFIX);
  const people = async () => (await database.admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n as number;
  await run();
  expect(await people()).toBe(5);
  await database.admin.query(`COMMENT ON DATABASE ${PREFIX}_db IS NULL`);
  await expect(database.admin.query(text)).rejects.toThrow(/not the database of a trial/);
  await database.admin.query("ROLLBACK");
  expect(await people()).toBe(5);
  await database.admin.query(`COMMENT ON DATABASE ${PREFIX}_db IS '${TRIAL_MARK}'`);
  await database.admin.query(text);
  await open().requireEmpty();
}, 60_000);

describe("after the first two forms", () => {
  it("a Worker that writes into another database gets nothing more", async () => {
    await expect(run({ database: open(OTHER) })).rejects.toThrow(/writes into another one/);
    expect(site.form).toBe(2);
  }, 60_000);

  it("a row of a stranger beside them stops it, one that comes later is red", async () => {
    const stranger = () => database.admin.query("UPDATE leads SET email = 'load-other1-1@example.invalid' WHERE email = 'load-trial1-1@example.invalid'");
    onForm = stranger;
    await expect(run()).rejects.toThrow(/not alone in this database/);
    expect(site.form).toBe(2);
    await database.admin.query(EMPTY);
    resetRateLimit();
    site.form = 0;
    onForm = async () => { if (site.form > 4) await stranger(); };
    const { verdict, trial } = await run();
    expect(trial.leftovers.strangers).toBe(1);
    expect(verdict.verdict).toBe("failed");
    expect(verdict.checks.find((check) => check.name.startsWith("rows of the forms that this run"))).toMatchObject({ ok: false, measured: "1" });
  }, 60_000);

  it("forms that do not open are said, and no load follows", async () => {
    vi.stubEnv("LEADS_ENABLED", "0");
    await expect(run()).rejects.toThrow(/do not take a message and a data request \(answers \d+ and \d+\)/);
    expect(forms()).toBe(2);
  }, 60_000);
});

describe("the database is only read", () => {
  it("the server itself refuses a change, also with a login that has the right", async () => {
    const said: string[] = [];
    const query = Client.prototype.query as unknown as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
      const text = String(typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text);
      said.push(text);
      const result = await query.apply(this, args);
      if (text.startsWith("SET LOCAL row_security")) {
        for (const change of [`TRUNCATE ${PREFIX}.leads`, `DROP TABLE ${PREFIX}.leads`, `DELETE FROM ${PREFIX}.leads`, `CREATE TABLE ${PREFIX}.x (id int)`]) {
          await query.call(this, "SAVEPOINT s");
          await expect(query.call(this, change)).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction
          await query.call(this, "ROLLBACK TO s");
        }
      }
      return result;
    } as never);
    await open(PREFIX, database.role.owner).read("trial1").catch(() => {});
    await open(PREFIX, new URL(testDatabaseUrl(PREFIX)).username).read("trial1");
    spy.mockRestore();
    expect(said.filter((text) => text.startsWith("BEGIN"))).toEqual(Array.from({ length: 2 }, () => "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"));
    expect(said.filter((text) => !/^\s*(SELECT|SET LOCAL|BEGIN)/.test(text))).toEqual([]);
  });

  it("no file of the trial knows a word that changes a database, and the trial opens it in one place", () => {
    const folder = path.resolve(import.meta.dirname, "../scripts/ops/load");
    const code = (name: string) => readFileSync(path.join(folder, name), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    for (const name of ["trial.ts", "trial-database.ts", "trial-worker.ts"]) {
      expect(code(name).replace("'INSERT, UPDATE'", "").replace("'DELETE, TRUNCATE'", ""), name).not.toMatch(/\b(DROP|TRUNCATE|DELETE|INSERT|UPDATE|ALTER|CREATE (?!')|GRANT|COMMIT)\b|migrat\w*\.mjs|role-database/);
    }
    expect(readdirSync(folder).filter((name) => /new Client\(/.test(code(name)))).toEqual(["trial-database.ts"]);
    expect(code("trial.ts")).not.toMatch(/new (Client|Pool)\(/);
  });
});

describe("the address of the database", () => {
  const SECRET = "a-long-pass%2Fword-of-no-body";
  const FAR = `postgres://reader:${SECRET}@db.nobody.invalid:5432/load`;

  it.each([
    [undefined, /is not set/], ["", /is not set/], ["db.nobody.invalid", /is not an address/], ["https://reader:a-long-password@db.nobody.invalid/load", /not the address of a PostgreSQL/],
    ["postgres://db.nobody.invalid/load", /names no server, login/], ["postgres://reader:a-long-password@db.nobody.invalid/", /names no server, login/], ["postgres://reader:short@db.nobody.invalid/load", /too short/],
    [`${FAR}?sslmode=disable`, /setting this tool does not take/], [`${FAR}?sslmode=no-verify`, /setting this tool does not take/], [`${FAR}?host=127.0.0.1`, /setting this tool does not take/],
    [`${FAR}?options=-c%20search_path=x`, /setting this tool does not take/], ["postgres://reader:%E0%A4%A@db.nobody.invalid/load", /./],
  ])("%# is refused, in words that do not repeat it", (given, reason) => {
    let error: unknown;
    try { openTrialDatabase(given); } catch (thrown) { error = thrown; }
    expect(error).toBeInstanceOf(TrialRefusedError);
    expect(spoken(error)).toMatch(reason);
    expect(spoken(error)).not.toMatch(/nobody|a-long|short@|reader:/);
  });

  it("another computer is spoken to only over an encrypted way whose certificate is checked, whatever the address asks for", async () => {
    const seen: unknown[] = [];
    const spy = vi.spyOn(Client.prototype, "connect").mockImplementation(async function (this: Client) {
      seen.push((this as unknown as { ssl: unknown }).ssl);
      throw new Error("not today");
    } as never);
    try {
      for (const end of ["", "?sslmode=require", "?sslmode=verify-full"]) await openTrialDatabase(`${FAR}${end}`).requireEmpty().catch(() => {});
    } finally {
      spy.mockRestore();
    }
    expect(seen).toEqual(Array.from({ length: 3 }, () => ({ rejectUnauthorized: true })));
  });

  it("an error of the driver, which names the server, is given on as name and code only", async () => {
    const error = await openTrialDatabase(FAR).requireEmpty().then(() => undefined, (thrown: unknown) => thrown);
    expect(String((error as Error).message)).toContain("db.nobody.invalid"); // The danger is real.
    expect(spoken(error)).toMatch(/^load trial failed: \w+ (ENOTFOUND|no code)$/);
    expect(spoken(error)).not.toMatch(/nobody|reader/);
  }, 30_000);

  it("stands in no file of the report, even if something carried it there", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "yl-trial-"));
    try {
      const done = await run();
      done.trial.commit = `${FAR} and ${decodeURIComponent(SECRET)} at DB.nobody.invalid for reader`;
      report(folder, "2026-01-01T00:00:00Z", done, FAR);
      const files = readdirSync(folder);
      expect(files.sort()).toEqual(["trial-2026-01-01T000000Z.csv", "trial-2026-01-01T000000Z.json"]);
      const text = files.map((name) => readFileSync(path.join(folder, name), "utf8")).join("\n");
      expect(text).toContain("[database]");
      expect(text).not.toMatch(/nobody\.invalid|a-long-pass|for reader/i);
      const strange = `postgres://user.abcd:${encodeURIComponent('quote"back\\slash-1')}@db.nobody.invalid/load`;
      expect(withoutAddress(JSON.stringify({ a: 'quote"back\\slash-1', b: "user.abcd" }), strange)).toBe('{"a":"[database]","b":"[database]"}');
      expect(withoutAddress("nothing", FAR)).toBe("nothing");
    } finally {
      rmSync(folder, { recursive: true });
    }
  }, 60_000);

  it("comes from the variable only: the command takes neither it nor the Worker, and starts in plain Node", () => {
    const start = (args: string[], more: Record<string, string> = {}) => spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/load/trial.ts", ...args], {
      cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...more } as unknown as NodeJS.ProcessEnv,
    });
    expect(start(["empty"]).stderr).toContain(`${TRIAL_DATABASE} is not set`);
    expect(start(["empty"], { [TRIAL_DATABASE]: wayTo(PREFIX, READER) }).stdout).toMatch(/^EMPTY: /);
    const named = start(["--commit", COMMIT, "--out", tmpdir()], { [TRIAL_DATABASE]: FAR });
    expect([named.status, named.stdout]).toEqual([1, ""]);
    expect(named.stderr).toMatch(/TEST_TARGETS holds 0 names, a trial needs exactly one/);
    for (const args of [["--commit", COMMIT, "--out", tmpdir(), "--database", FAR], ["--commit", COMMIT, "--out", tmpdir(), "https://yulalab.com"], ["--out", tmpdir()], ["--commit", "main", "--out", tmpdir()], ["empty", "--out", tmpdir()], []]) {
      const { status, stderr } = start(args, { [TRIAL_DATABASE]: wayTo(PREFIX, READER) });
      expect(status).toBe(1);
      expect(stderr).not.toMatch(/nobody|EMPTY/);
    }
  }, 120_000);
});

describe("the verdict of a trial", () => {
  const figures = { requests: 200, ok: 200, errors: {}, p50Ms: 20, p95Ms: 90, p99Ms: 120, maxMs: 200 };
  const good = (): RawReport => ({
    scenario: "trial", scale: 1, stopped: null, sessions: { peak: 1_100, heldSeconds: 300, quietSeconds: 0, perSecond: 100, locales: 14 },
    figures: { page: figures, read: figures, write: figures }, pages: { answers: 200, rendered: 0, firstVisit: 0, which: {} }, legal: { answers: 20, wrong: 0 },
    records: { offered: 110, accepted: 110, refused: 0, unanswered: 0, expected: 110, found: 110, duplicates: 0, incomplete: 0, foreign: 0, falseReceipts: 0, wrongReceipts: 0, storedAlthoughRefused: 0 },
    machine: { before: calm(), after: calm(), lowestFreePercent: 70, clientLagP99Ms: 11 },
  }) as RawReport;
  const trial = (): TrialReport => ({ commit: COMMIT, way: { plainMs: 10, databaseMs: 40, differenceMs: 30 }, probe: { ...good().records!, offered: 2, accepted: 2, expected: 2, found: 2 }, links: { ...figures, requests: 36, ok: 36 }, leftovers: { strangers: 0, otherTables: [], mailsTried: 0 }, notMeasured: [] });

  it("passes what is all right, with the limits of today", () => {
    expect(judgeTrial(TRIAL, good(), trial())).toMatchObject({ verdict: "passed", why: [] });
    expect(TRIAL.limits).toMatchObject({ readP95Ms: 500, writeP95Ms: 1_000, serverErrorShareBelow: 0.005, records: true });
    expect(TRIAL.expected).toEqual({ accepted: 110, refused: 0 });
  });

  it.each<[string, (raw: RawReport, own: TrialReport) => unknown]>([
    ["a form slower than its limit", (raw) => { raw.figures!.write = { ...figures, p95Ms: 1_001 }; }],
    ["a page slower than its limit", (raw) => { raw.figures!.page = { ...figures, p95Ms: 501 }; }],
    ["an accepted form that is not there", (raw) => { raw.records!.found = 109; raw.records!.falseReceipts = 1; }],
    ["a form stored twice", (raw) => { raw.records!.duplicates = 1; }],
    ["a refused form that is stored", (raw) => { raw.records!.storedAlthoughRefused = 1; }],
    ["a form without an answer", (raw) => { raw.records!.accepted = 109; raw.records!.unanswered = 1; }],
    ["a row of a stranger", (_, own) => { own.leftovers.strangers = 1; }],
    ["another table with rows", (_, own) => { own.leftovers.otherTables = ["request_gate_buckets"]; }],
    ["a mail that was tried", (_, own) => { own.leftovers.mailsTried = 1; }],
    ["a first message stored twice", (_, own) => { own.probe.duplicates = 1; }],
    ["a first message without its consent", (_, own) => { own.probe.incomplete = 1; }],
    ["a first receipt that names another record", (_, own) => { own.probe.wrongReceipts = 1; }],
    ["links that are slow while all reads together are fast", (_, own) => { own.links.p95Ms = 501; }],
    ["too few links", (_, own) => { own.links.ok = 19; }],
    ["a first message that is gone at the end", (_, own) => { own.probe.found = 1; }],
  ])("%s is red", (_, spoil) => {
    const [raw, own] = [good(), trial()];
    spoil(raw, own);
    expect(judgeTrial(TRIAL, raw, own).verdict).toBe("failed");
  });

  it("a trial without its own part is red, a busy computer or a shortened run no pass", () => {
    expect(judgeTrial(TRIAL, good(), undefined).verdict).toBe("failed");
    expect(judgeTrial(TRIAL, { ...good(), scale: 0.5 }, trial()).verdict).toBe("not judged");
    const busy = good();
    busy.machine!.before = { ...calm(), load: 12 };
    expect(judgeTrial(TRIAL, busy, trial()).verdict).toBe("not judged");
  });
});

describe("the trial's Worker", () => {
  const place = { hyperdrive: "0123456789abcdef".repeat(2), database: "load", schema: "load_trial_site", intakeRole: "site_intake" };
  const committed = { name: "yulalab-web", main: "scripts/cloudflare-worker.mjs", build: { command: "guard" }, routes: ["yulalab.com/*"], workers_dev: false, triggers: { crons: ["* * * * *"] }, services: [], vars: { NEXT_PUBLIC_JOURNEY_PAGES: "1", LIFEOS_DEMO_ENABLED: "1", MAIL_CRON_SECRET: "x", YULA_COUNT: "x" } };
  const region = "aws:eu-central-1";

  it("carries its own name, one access without a password, no route, no timer, no guard, no way to send a mail", () => {
    const made = trialConfig(committed, { ...place, region }, { SENDGRID_API_KEY: "load-test-not-a-key", LOAD_PROVIDER_URL: "http://127.0.0.1:1" });
    expect(Object.keys(made).sort()).toEqual(["hyperdrive", "main", "name", "placement", "preview_urls", "vars", "workers_dev"]);
    expect(made).toMatchObject({ name: "yulalab-web-load", workers_dev: true, preview_urls: false, placement: { region }, hyperdrive: [{ binding: "YULA_INTAKE_HYPERDRIVE", id: place.hyperdrive }] });
    expect(made.vars).toMatchObject({ LEADS_ENABLED: "1", REQUEST_GATE_ENABLED: "0", ALTCHA_ENABLED: "0", NEXT_PUBLIC_JOURNEY_PAGES: "1", LIFEOS_DEMO_ENABLED: "1", YULA_INTAKE_DATABASE_URL: "postgres://site_intake@hyperdrive.invalid/load" });
    expect(Object.keys(made.vars!).filter((name) => /CRON|MAIL_DATABASE|PURGE|TALLY|COUNT|LOAD_/.test(name))).toEqual([]);
  });

  it("keeps the committed place, asks for one when there is none, and takes no other form of a value", () => {
    expect(trialConfig({ ...committed, placement: { region } }, place, {}).placement).toEqual({ region });
    expect(() => trialConfig({ ...committed, placement: { region } }, { ...place, region }, {})).toThrow(/leave --region out/);
    expect(() => trialConfig(committed, place, {})).toThrow(/--region is needed/);
    for (const wrong of [{ hyperdrive: "postgres://a:b@c/d" }, { database: "load?host=x" }, { schema: 'a"b' }, { schema: "yulalab_private" }, { schema: "site" }, { schema: "load_trial" }, { intakeRole: "a:b" }, { region: "smart" }]) {
      expect(() => trialConfig(committed, { ...place, region, ...wrong }, {})).toThrow();
    }
  });
});
