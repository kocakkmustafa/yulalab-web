import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { createDataRequest } from "@/server/data-requests";
import { getPool, resetPool } from "@/server/db";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { createLead, type LeadInput } from "@/server/leads";
import {
  DATA_REQUEST_DAILY_ROW_CAP, DATA_REQUEST_DEFERRED_QUEUE_CAP, DATA_REQUEST_MAIL_LIMIT, LEAD_DAILY_ROW_CAP, LEAD_INSTANT_LIMIT,
} from "@/server/mail-admission";
import { MAIL_QUOTA_ENV as E } from "@/server/mail-quota";
import { beginWithin } from "@/server/together";

/**
 * YL-092: what the lock of all forms protects. Each rule with one place left and eight real senders at the same moment, each
 * on a connection of its own to a real PostgreSQL, as the real intake role; once with several questions in one trip and once
 * with one question after the other. The clock of the forms runs slower here: a busy computer must not decide who gets the
 * place. That a form gives up in time is held in leads-contract.test.ts.
 */
vi.setConfig({ testTimeout: 90_000 });
const SLOWER = 30;
const SCHEMA = "t_forms_at_once";
const [INTAKE, MAIL, PURGE] = ["t_fao_intake", "t_fao_mail", "t_fao_purge"];
const SENDERS = 8;
const NOW = new Date("2026-11-10T10:30:00Z");
let admin: Pool;
const pools: Record<string, Pool> = {};

beforeAll(async () => {
  admin = await createIsolatedSchema(SCHEMA);
  const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8");
  await admin.query(`BEGIN;
    ${read("0002_leads_consents_outbox.sql")} ${read("0003_data_request_verification.sql")}
    DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE};
    ${[INTAKE, MAIL, PURGE].map((r) => `CREATE ROLE ${r} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;`).join(" ")}
    ${Object.entries({ runtime_role: INTAKE, target_schema: SCHEMA, intake_role: INTAKE, mail_role: MAIL, purge_role: PURGE })
      .map(([key, value]) => `SELECT set_config('yulalab.${key}', '${value}', true);`).join(" ")}
    ${read("0004_access_boundary.sql")}
    COMMIT;`);
  await applyMailDrainMigrations(admin, MAIL);
  const [table] = /CREATE TABLE IF NOT EXISTS mail_quota_hours \([\s\S]*?\n    \);/.exec(read("0021_mail_quota_hours.sql"))!;
  await admin.query(`${table} GRANT SELECT ON mail_quota_hours TO ${INTAKE}`);
  const connectionString = Object.assign(new URL(testDatabaseUrl(SCHEMA)), { username: INTAKE }).toString();
  for (const pipeline of [true, false]) {
    pools[String(pipeline)] = new Pool({ connectionString, max: SENDERS, idleTimeoutMillis: 0, pipeline } as ConstructorParameters<typeof Pool>[0]);
    // The limit in the database runs slower too, by the same factor.
    pools[String(pipeline)].on("connect", (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((text: unknown, ...rest: unknown[]) => query(
        typeof text === "string" ? text.replace(/(?<=^BEGIN; .*_timeout = )\d+/g, (ms) => String(Number(ms) * SLOWER)) : text, ...rest,
      )) as typeof client.query;
    });
  }
});
afterAll(async () => {
  await Promise.all(Object.values(pools).map((pool) => pool.end()));
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests, mail_quota_hours CASCADE");
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "test-key");
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-secret-with-at-least-32-bytes");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const [now, timer] = [performance.now.bind(performance), globalThis.setTimeout];
  vi.spyOn(performance, "now").mockImplementation(() => now() / SLOWER);
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => timer(run, ms * SLOWER)) as typeof setTimeout);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
async function storedLeads(count: number) {
  await admin.query(`INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at)
    SELECT 'Made up', 'old-' || i || '@example.com', 'partnership', 'filler', 'en', md5(i::text) || md5((i + 7)::text), $1
      FROM generate_series(1, $2) i`, [minutesAgo(180), count]);
}
async function storedRequests(count: number, at: Date) {
  await admin.query(`INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash,
      verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
    SELECT 'old-' || i || '@example.com', 'access', 'pending', md5(i::text) || md5((i + 7)::text), 'k',
           $1::timestamptz + interval '30 days', $1::timestamptz + interval '30 days', $1
      FROM generate_series(1, $2) i`, [at, count]);
}
async function queued(type: string, count: number, payload: object, delivered = false, at = minutesAgo(180)) {
  await admin.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
    SELECT $1, gen_random_uuid(), $2::jsonb, $3, $4 FROM generate_series(1, $5)`,
  [type, JSON.stringify(payload), at, delivered ? at : null, count]);
}
const count = async (from: string) => (await admin.query(`SELECT count(*)::int AS n FROM ${from}`)).rows[0].n as number;
const ALERTS = "event_outbox WHERE payload_json->>'alert' = 'true'";
const VERIFICATIONS = "event_outbox WHERE event_type = 'data_request_verification'";
const DEFERRED = `${VERIFICATIONS} AND payload_json->>'requestDeferred' = 'true'`;

/** All senders, each with a connection that is open already, start in the same turn. */
async function atOnce<T>(pool: Pool, send: (sender: number) => Promise<T>): Promise<{ got: T[]; refused: { name: string }[] }> {
  const clients = await Promise.all(Array.from({ length: SENDERS }, () => pool.connect()));
  await Promise.all(clients.map((client) => client.query("SELECT 1")));
  clients.forEach((client) => client.release());
  const all = await Promise.allSettled(Array.from({ length: SENDERS }, (_, sender) => send(sender)));
  return {
    got: all.flatMap((one) => one.status === "fulfilled" ? [one.value] : []),
    refused: all.flatMap((one) => one.status === "rejected" ? [one.reason] : []),
  };
}
const lead = (sender: number, over: Partial<LeadInput> = {}): LeadInput => ({
  name: "Made up", email: `sender-${sender}@example.com`, intent: "partnership", message: `Question ${sender}`, locale: "en", ...over,
});
const request = (sender: number) => ({ email: `sender-${sender}@example.com`, requestType: "access" as const });

it("a connection that is thrown away with open questions is closed at once: a form that gave up must not hold the lock later", async () => {
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", Object.assign(new URL(testDatabaseUrl(SCHEMA)), { username: INTAKE, search: "" }).toString());
  const holder = await admin.connect();
  try {
    await holder.query("BEGIN; SELECT pg_advisory_xact_lock(92)");
    const client = await (await getPool("intake")).connect();
    const asked = Promise.allSettled([client.query("SELECT pg_advisory_xact_lock(92)"), client.query("SELECT 1")]);
    const { stream } = (client as unknown as { connection: { stream: NodeJS.EventEmitter } }).connection;
    const closed = new Promise((resolve) => stream.once("close", () => resolve("closed")));
    client.release(true);
    // The lock is still taken: nothing was answered. Without the cut the driver waits for the answers (3 s, slowed down here).
    expect(await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve("open"), 500))])).toBe("closed");
    expect((await asked).map((one) => one.status)).toEqual(["rejected", "rejected"]);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    await resetPool("intake");
  }
});

describe.each([["in one trip", "true"], ["one after the other", "false"]])("eight senders at the same moment, questions %s", (_how, key) => {
  const messages = (input = lead, now: (sender: number) => Date = () => NOW) =>
    atOnce(pools[key], (sender) => createLead(pools[key], input(sender), { now: now(sender) }));
  const requests = (input = request) => atOnce(pools[key], (sender) => createDataRequest(pools[key], input(sender), { now: NOW }));

  it("the last place of the day for a message goes to one; the others are refused, with one alert", async () => {
    await storedLeads(LEAD_DAILY_ROW_CAP - 1);
    const { got, refused } = await messages();
    expect(got).toHaveLength(1);
    expect(refused.map((error) => error.name)).toEqual(Array(SENDERS - 1).fill("StorageCapExceededError"));
    expect(await count("leads")).toBe(LEAD_DAILY_ROW_CAP);
    expect(await count(ALERTS)).toBe(1);
  });

  it("the last note of the day goes to one message; the others are stored and wait for the summary", async () => {
    await queued("lead_internal_route", LEAD_INSTANT_LIMIT - 1, {}, true);
    const { got } = await messages();
    expect(got).toHaveLength(SENDERS);
    expect(got.filter((one) => one.deferred)).toHaveLength(SENDERS - 1);
    expect(await count("leads")).toBe(SENDERS);
    expect(await count("lead_consents WHERE lawful_basis = 'legitimate_interest'")).toBe(SENDERS);
    // The number in our note is the number on the sender's screen.
    const { rows } = await admin.query(`SELECT payload_json->>'receiptId' AS receipt FROM event_outbox AS o JOIN leads AS l ON l.id = o.aggregate_id`);
    expect(rows.map((row) => row.receipt).sort()).toEqual(got.map((one) => one.receiptId).sort());
  });

  it("the same message is stored once and everybody gets its number, also across midnight", async () => {
    const midnight = Date.parse("2026-11-11T00:00:00Z");
    const { got, refused } = await messages(() => lead(0), (sender) => new Date(midnight + (sender % 2 ? 5 : -5)));
    expect(refused).toEqual([]);
    expect(new Set(got.map((one) => one.receiptId)).size).toBe(1);
    expect([await count("leads"), await count("lead_consents"), await count("event_outbox")]).toEqual([1, 1, 1]);
  });

  it("the last verification mail of the day goes to one request; the others are stored and wait, with one alert", async () => {
    await storedRequests(DATA_REQUEST_MAIL_LIMIT - 1, minutesAgo(180));
    const { got } = await requests();
    expect(got).toHaveLength(SENDERS);
    expect(got.filter((one) => one.deferred)).toHaveLength(SENDERS - 1);
    expect([await count(VERIFICATIONS), await count(DEFERRED), await count(ALERTS)]).toEqual([SENDERS, SENDERS - 1, 1]);
  });

  it("nobody overtakes a request that waits", async () => {
    await queued("data_request_verification", 1, { requestDeferred: true });
    const { got } = await requests();
    expect(got.filter((one) => one.deferred)).toHaveLength(SENDERS);
  });

  it.each([
    ["in the queue of those that wait", () => queued("data_request_verification", DATA_REQUEST_DEFERRED_QUEUE_CAP - 1, { requestDeferred: true })],
    ["of the hour", () => storedRequests(99, minutesAgo(30))],
    ["of the day", () => storedRequests(DATA_REQUEST_DAILY_ROW_CAP - 1, minutesAgo(180))],
  ])("the last place %s goes to one request; the others are refused, with one alert", async (_place, fill) => {
    await fill();
    const before = await count("data_requests");
    const { got, refused } = await requests();
    expect(got).toHaveLength(1);
    expect(refused).toEqual(Array.from({ length: SENDERS - 1 }, () => expect.objectContaining({ name: "DataRequestCapacityError", reason: "storage" })));
    expect(await count("data_requests")).toBe(before + 1);
    expect(await count(ALERTS)).toBe(1);
  });

  it("the last mail of the provider's month goes to one request; the others are refused", async () => {
    for (const [name, value] of Object.entries({ [E.enabled]: "1", [E.timeZone]: "UTC", [E.otherProductsPercent]: "50", [E.month]: "20" })) vi.stubEnv(name, value);
    await admin.query("INSERT INTO mail_quota_hours (hour) VALUES ('2026-10-31T23:00:00Z')"); // Counted before the month began.
    await queued("data_request_verification", 7, {}, true, new Date("2026-11-05T10:00:00Z"));
    const { got, refused } = await requests();
    expect(got).toHaveLength(1);
    expect(refused).toEqual(Array.from({ length: SENDERS - 1 }, () => expect.objectContaining({ reason: "mail_quota" })));
    expect([await count("data_requests"), await count(ALERTS)]).toEqual([1, 1]);
  });

  it("the same request is open once, with one mail, and everybody gets the same answer", async () => {
    const { got, refused } = await requests(() => request(0));
    expect(refused).toEqual([]);
    expect(new Set(got.map((one) => JSON.stringify(one))).size).toBe(1);
    const REPEATED = `${VERIFICATIONS} AND payload_json = '{"repeated": true}'`;
    expect([await count("data_requests"), await count(VERIFICATIONS), await count(REPEATED)]).toEqual([1, SENDERS, SENDERS - 1]);
  });

  it("asks few questions while it holds the lock: where each waits for the last, all other forms wait for each of them", async () => {
    const client = await pools[key].connect();
    const asked: string[] = [];
    const watched = { connect: async () => ({
      pipeline: key === "true", release: () => {},
      query: (...args: unknown[]) => { asked.push(String(args[0])); return (client.query as (...all: unknown[]) => unknown)(...args); },
    }) } as unknown as Pool;
    const held = async (send: () => Promise<unknown>) => {
      asked.length = 0;
      await send();
      return asked.slice(asked.findIndex((text) => text.includes("pg_advisory_xact_lock")), asked.indexOf("COMMIT") + 1).length;
    };
    try {
      expect(await held(() => createLead(watched, lead(1), { now: NOW }))).toBe(5);
      expect(await held(() => createDataRequest(watched, request(1), { now: NOW }))).toBe(10);
      expect(await held(() => createDataRequest(watched, request(1), { now: NOW }))).toBe(10); // sent again: the same work
    } finally { client.release(); }
  });

  it("messages and requests do not block each other", async () => {
    const { got, refused } = await atOnce<unknown>(pools[key], (sender) => sender % 2
      ? createLead(pools[key], lead(sender), { now: NOW }) : createDataRequest(pools[key], request(sender), { now: NOW }));
    expect(refused).toEqual([]);
    expect(got).toHaveLength(SENDERS);
    expect([await count("leads"), await count("data_requests")]).toEqual([SENDERS / 2, SENDERS / 2]);
  });

  it("a month limit that cannot be counted yet stops no form", async () => {
    for (const [name, value] of Object.entries({ [E.enabled]: "1", [E.timeZone]: "UTC", [E.otherProductsPercent]: "50", [E.month]: "20" })) vi.stubEnv(name, value);
    // A database before the migrations a quota needs: the quota is refused as a whole, with a line in the log.
    await admin.query("ALTER TABLE mail_quota_hours RENAME TO not_yet; ALTER TABLE event_outbox RENAME COLUMN send_started_at TO not_yet");
    try {
      expect([(await messages()).refused, (await requests()).refused]).toEqual([[], []]);
    } finally { await admin.query("ALTER TABLE not_yet RENAME TO mail_quota_hours; ALTER TABLE event_outbox RENAME COLUMN not_yet TO send_started_at"); }
  });

  it.each([["comes too late", undefined], ["is lost with the connection", "57P01"], ["is lost behind a pooler", "08006"]])("says that it does not know when the answer to the COMMIT %s", async (_how, code) => {
    const client = await pools[key].connect();
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    const released: unknown[] = [];
    const late = { connect: async () => ({
      pipeline: key === "true", release: (error?: unknown) => { released.push(error); },
      query: async (...args: unknown[]) => { const answer = await query(...args); if (args[0] === "COMMIT") throw Object.assign(new Error("Query read timeout"), code ? { code } : {}); return answer; },
    }) } as unknown as Pool;
    try {
      await expect(createDataRequest(late, request(1), { now: NOW })).rejects.toMatchObject({ name: "DataRequestCommitUncertainError" });
      await expect(createLead(late, lead(1), { now: NOW })).rejects.toMatchObject({ name: "LeadCommitUncertainError" });
      expect(released).toEqual([true, true]); // Neither connection serves another form.
      expect([await count("data_requests"), await count("leads")]).toEqual([1, 1]);
    } finally { client.release(); }
  });

  it.each([["58000"], ["XX000"], ["57014"]])("an error %s in place of the answer to the COMMIT is not taken for a refusal", async (code) => {
    const client = await pools[key].connect();
    const late = { connect: async () => ({
      pipeline: key === "true", release: () => {},
      query: async (...args: unknown[]) => { const answer = await (client.query as (...all: unknown[]) => Promise<unknown>)(...args); if (args[0] === "COMMIT") throw Object.assign(new Error("made up"), { code }); return answer; },
    }) } as unknown as Pool;
    try {
      await expect(createDataRequest(late, request(1), { now: NOW })).rejects.toMatchObject({ name: "DataRequestCommitUncertainError" });
      await expect(createLead(late, lead(1), { now: NOW })).rejects.toMatchObject({ name: "LeadCommitUncertainError" });
      expect([await count("data_requests"), await count("leads")]).toEqual([1, 1]);
    } finally { client.release(); }
  });

  const through = (client: PoolClient, answer: (text: string, ask: (...args: unknown[]) => Promise<unknown>, args: unknown[]) => Promise<unknown>) => ({ connect: async () => ({
    pipeline: key === "true", release: () => {},
    query: (...args: unknown[]) => answer(String(args[0]), client.query.bind(client) as (...all: unknown[]) => Promise<unknown>, args),
  }) }) as unknown as Pool;

  it("a COMMIT that ends as a ROLLBACK without an error is not taken for stored", async () => {
    const client = await pools[key].connect();
    const undone = through(client, (text, ask, args) => (text === "COMMIT" ? ask("ROLLBACK") : ask(...args)));
    try {
      await expect(createDataRequest(undone, request(1), { now: NOW })).rejects.toThrow("not committed");
      await expect(createLead(undone, lead(1), { now: NOW })).rejects.toThrow("not committed");
      expect([await count("data_requests"), await count("leads")]).toEqual([0, 0]);
    } finally { client.release(); }
  });

  it("a pooler that answers the row and the COMMIT with an error: stored and unknown in one trip, otherwise refused before the COMMIT", async () => {
    const client = await pools[key].connect();
    const lost = through(client, async (text, ask, args) => {
      const answer = await ask(...args);
      if (text === "COMMIT" || /INSERT INTO (leads|data_requests) /.test(text)) throw Object.assign(new Error("made up"), { code: "58000" });
      return answer;
    });
    try {
      const oneTrip = key === "true";
      await expect(createDataRequest(lost, request(1), { now: NOW })).rejects.toMatchObject(oneTrip ? { name: "DataRequestCommitUncertainError" } : { code: "58000" });
      await expect(createLead(lost, lead(1), { now: NOW })).rejects.toMatchObject(oneTrip ? { name: "LeadCommitUncertainError" } : { code: "58000" });
      expect([await count("data_requests"), await count("leads")]).toEqual(oneTrip ? [1, 1] : [0, 0]);
    } finally { client.release(); }
  });

  it.each([["the place alone, new address", "NEW.payload_json ? 'repeated'", false], ["the request, address with an open one", "NOT NEW.payload_json ? 'repeated'", true]])(
    "what the person hears is what is stored when the database refuses %s", async (_what, refused, open) => {
      if (open) await createDataRequest(pools[key], request(1), { now: NOW });
      const before = [await count("data_requests"), await count("event_outbox")];
      await admin.query(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'made up' USING ERRCODE = '40P01'; END $$;
        CREATE TRIGGER refuse BEFORE INSERT ON event_outbox FOR EACH ROW WHEN (${refused}) EXECUTE FUNCTION refuse()`);
      try {
        const heard = await createDataRequest(pools[key], request(1), { now: NOW }).then(() => "stored", (error: { code?: string }) => error.code);
        const more = [await count("data_requests") - before[0], await count("event_outbox") - before[1]];
        // In one trip the savepoint heals it and everything meant to stay is there; one after the other nothing is sent any more.
        expect([heard, ...more]).toEqual(key === "true" ? ["stored", open ? 0 : 1, 1] : ["40P01", 0, 0]);
      } finally { await admin.query("DROP TRIGGER refuse ON event_outbox; DROP FUNCTION refuse()"); }
      expect((await requests()).got).toHaveLength(SENDERS);
    });

  it("a form that falls silent with the lock in its hand is ended by the database", async () => {
    const client = await admin.connect(); // not one of the eight the senders need
    client.on("error", () => {});
    await client.query(beginWithin(1_000).replace(/(?<=idle_in_transaction_session_timeout = )\d+/, "5"));
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:mail-admission:global', 0))").catch(() => {});
    try { expect((await messages()).got).toHaveLength(SENDERS); } finally { client.release(true); }
  });

  it("a row the database refuses leaves nothing behind, and the connection serves the next form", async () => {
    await admin.query("ALTER TABLE event_outbox ADD CONSTRAINT t_refused CHECK (payload_json->>'intent' IS DISTINCT FROM 'studio' AND payload_json->>'locale' IS DISTINCT FROM 'tr')");
    try {
      await expect(createLead(pools[key], lead(1, { intent: "studio" }), { now: NOW })).rejects.toMatchObject({ code: "23514" });
      await expect(createDataRequest(pools[key], { ...request(1), locale: "tr" }, { now: NOW })).rejects.toMatchObject({ code: "23514" });
      expect([await count("leads"), await count("lead_consents"), await count("data_requests"), await count("event_outbox")]).toEqual([0, 0, 0, 0]);
    } finally { await admin.query("ALTER TABLE event_outbox DROP CONSTRAINT t_refused"); }
    expect((await messages()).got).toHaveLength(SENDERS);
    expect((await requests()).got).toHaveLength(SENDERS);
  });
});
