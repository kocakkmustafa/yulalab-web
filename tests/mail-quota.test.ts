import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";
import { MailProviderRejectionError, drainWithLease } from "@/server/mail";
import type { ClientSource } from "@/server/mail-budget";
import { admitDataRequest, admitLead, lockMailQuota, type MailKind, readMailRoom } from "@/server/mail-admission";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { type ActiveMailQuota, MAIL_QUOTA_ENV as E } from "@/server/mail-quota";
import { createDataRequest } from "@/server/data-requests";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";

installFakeTemplateIds();

// YL-062a. Real temporary PostgreSQL, the real mail and intake roles, no real provider; every quota is made up.
const SCHEMA = "t_mail_quota";
const [INTAKE, MAIL, PURGE] = ["t_mq_intake", "t_mq_mail", "t_mq_purge"];
let admin: Pool;
let mail: Pool;
let intake: Pool;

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
  const as = (role: string) =>
    new Pool({ connectionString: Object.assign(new URL(testDatabaseUrl(SCHEMA)), { username: role }).toString(), max: 3 });
  [mail, intake] = [as(MAIL), as(INTAKE)];
});
afterAll(async () => {
  await Promise.all([mail.end(), intake.end()]);
  await admin.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});
beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) {
    vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  }
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, "test-key");
  vi.stubEnv(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "test-only-current-secret-with-at-least-32-bytes");
  for (const name of ["SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR", "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR",
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN"] as const) vi.stubEnv(name, FAKE_TEMPLATE_IDS[name]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const quota = (own: Partial<ActiveMailQuota["own"]>, over: Partial<ActiveMailQuota> = {}): ActiveMailQuota => ({
  state: "active", timeZone: "UTC", recipientDay: "unknown", monthStart: null,
  own: { hour: "unknown", day: "unknown", month: "unknown", ...own }, ...over,
});
/** `count` mails of one kind that left at `at`; a summary is one mail over three rows. */
async function sent(kind: MailKind, at: string, count = 1): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await admin.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
       SELECT $1, gen_random_uuid(), $2::jsonb, $3::timestamptz - interval '1 hour', $3::timestamptz + interval '1 millisecond' * $4
         FROM generate_series(1, $5)`,
      [kind === "verification" ? "data_request_verification" : "lead_internal_route",
        JSON.stringify(kind === "summary" ? { deferred: true } : {}), at, i, kind === "summary" ? 3 : 1]);
  }
}
const freeAt = async (q: ActiveMailQuota, at: string | null, kind: MailKind = "verification") =>
  (await readMailRoom(mail, q, at ? new Date(at) : null)).freeAt(kind)?.toISOString() ?? null;
const request = (email: string, requestType: "access" | "delete" | "correct" = "access") =>
  createDataRequest(admin, { email, requestType, locale: "tr" }, { now: new Date(Date.now() - 60_000) });

describe("hour, day and month", () => {
  it.each([
    // The mail left at 20:59:59 UTC, which is 23:59:59 in Istanbul on the last day of the month.
    ["hour", "UTC", "2026-11-30T20:59:59Z", "2026-11-30T20:59:59.500Z", "2026-11-30T21:00:00.000Z"],
    ["hour", "Europe/Istanbul", "2026-11-30T20:59:59Z", "2026-11-30T20:59:59.500Z", "2026-11-30T21:00:00.000Z"],
    ["day", "UTC", "2026-11-30T20:59:59Z", "2026-11-30T23:59:59.999Z", "2026-12-01T00:00:00.000Z"],
    ["day", "Europe/Istanbul", "2026-11-30T20:59:59Z", "2026-11-30T20:59:59.999Z", "2026-11-30T21:00:00.000Z"],
    ["month", "UTC", "2026-11-30T20:59:59Z", "2026-11-30T23:59:59.999Z", "2026-12-01T00:00:00.000Z"],
    ["month", "Europe/Istanbul", "2026-11-30T20:59:59Z", "2026-11-30T20:59:59.999Z", "2026-11-30T21:00:00.000Z"],
  ] as const)("a full %s (%s) is free again exactly when it ends", async (period, timeZone, left, lastMoment, end) => {
    await sent("verification", left, 5);
    const q = quota({ [period]: 5 }, { timeZone });
    expect(await freeAt(q, lastMoment)).toBe(end);
    expect(await freeAt(q, end)).toBeNull();
    expect(await freeAt(quota({ [period]: 7 }, { timeZone }), lastMoment)).toBeNull();
  });

  it("the session's own time zone changes nothing", async () => {
    await sent("verification", "2026-11-30T22:00:00Z", 5);
    const db = await mail.connect();
    try {
      await db.query("SET TimeZone = 'America/New_York'");
      const room = await readMailRoom(db, quota({ day: 5 }), new Date("2026-11-30T23:00:00Z"));
      expect(room.freeAt("verification")?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    } finally { db.release(true); }
  });

  it("with several full limits the latest end counts, and an unknown limit neither blocks nor frees", async () => {
    await sent("verification", "2026-11-10T10:00:00Z", 8);
    const at = "2026-11-10T10:30:00Z";
    expect(await freeAt(quota({ hour: 8, day: 8 }), at)).toBe("2026-11-11T00:00:00.000Z");
    expect(await freeAt(quota({ hour: 8, day: 8, month: 8 }), at)).toBe("2026-12-01T00:00:00.000Z");
    expect(await freeAt(quota({ hour: 8 }), at)).toBe("2026-11-10T11:00:00.000Z");
    expect(await freeAt(quota({}), at)).toBeNull();
  });

  it("staff mail stops first, the single note before the summary; verification leaves only the summary's place", async () => {
    const at = "2026-11-10T10:30:00Z";
    const q = quota({ day: 20 }); // staff part 8: 7 notes and 1 summary
    const free = async () => Promise.all((["verification", "summary", "note"] as const)
      .map(async (kind) => (await freeAt(q, at, kind)) === null));
    await sent("note", "2026-11-10T08:00:00Z", 6);
    expect(await free()).toEqual([true, true, true]);
    await sent("note", "2026-11-10T09:00:00Z");
    expect(await free()).toEqual([true, true, false]);
    await sent("summary", "2026-11-10T09:30:00Z"); // three rows, one mail
    expect(await free()).toEqual([true, false, false]);
    await sent("verification", "2026-11-10T09:40:00Z", 11); // the summary has left: its place is not kept a second time
    expect(await free()).toEqual([true, false, false]);
    await sent("verification", "2026-11-10T09:50:00Z");
    expect(await free()).toEqual([false, false, false]);
    await admin.query("TRUNCATE event_outbox");
    await sent("verification", "2026-11-10T09:00:00Z", 19); // no staff mail yet: the summary's place is still there
    expect(await free()).toEqual([false, true, false]);
  });

  it("what does not fit into the next period waits for the one after it", async () => {
    await sent("verification", "2026-11-10T10:00:00Z", 5);
    const room = await readMailRoom(mail, quota({ day: 6 }), new Date("2026-11-10T10:30:00Z")); // 5 a day
    expect([0, 4, 5, 10].map((ahead) => room.freeAt("verification", ahead)?.toISOString().slice(0, 10)))
      .toEqual(["2026-11-11", "2026-11-11", "2026-11-12", "2026-11-13"]);
  });
});

describe("the last free place", () => {
  /** What a sender does: lock, look, mark, commit. */
  async function takePlace(db: PoolClient, id: string, q: ActiveMailQuota): Promise<boolean> {
    await db.query("BEGIN");
    await lockMailQuota(db);
    const room = await readMailRoom(db, q);
    const free = room.freeAt("verification") === null && !room.recipientFull.includes(id);
    if (free) await db.query("UPDATE event_outbox SET send_started_at = now(), attempts = attempts + 1 WHERE id = $1", [id]);
    await db.query("COMMIT");
    return free;
  }
  it.each([
    ["account", ["ada@example.com", "bob@example.com"], quota({ day: 6 }), 4],
    ["recipient", ["ada@example.com", " ADA@example.com"], quota({}, { recipientDay: 1 }), 0],
  ] as const)("goes to one of two senders at once (%s)", async (_limit, [first, second], q, before) => {
    for (let round = 0; round < 10; round += 1) {
      await admin.query("TRUNCATE event_outbox, data_requests CASCADE");
      await admin.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at)
        SELECT 'data_request_verification', gen_random_uuid(), '{}', now() - interval '1 second', now() FROM generate_series(1, $1)`, [before]);
      await request(first);
      await request(second, "delete");
      const { rows } = await admin.query("SELECT id FROM event_outbox WHERE delivered_at IS NULL");
      const clients = await Promise.all([mail.connect(), mail.connect()]);
      try {
        const got = await Promise.all(clients.map((db, i) => takePlace(db, rows[i].id, q)));
        expect(got.filter(Boolean)).toHaveLength(1);
      } finally { clients.forEach((db) => db.release()); }
    }
  });
});

describe("the real drain with the change asked for in mail-quotas.md", () => {
  /** mail.ts is not changed here: this connection does what the REQUEST asks the drain to do before its claim. */
  const withQuota = (q: ActiveMailQuota): ClientSource => ({
    connect: async () => {
      const db = await mail.connect();
      const query = async (sql: string, values?: unknown[]) => {
        if (!/^SELECT id, event_type, aggregate_id/.test(sql) || !values) return db.query(sql, values);
        await lockMailQuota(db);
        const room = await readMailRoom(db, q);
        const open = (values[2] as string[]).filter((type) =>
          room.freeAt(type === "lead_internal_route" ? "note" : "verification") === null);
        return db.query(sql, [values[0], [...(values[1] as string[]), ...room.recipientFull], open, ...values.slice(3)]);
      };
      return { query, release: (e?: boolean) => db.release(e) } as unknown as PoolClient;
    },
  });
  const drain = async (q: ActiveMailQuota) => {
    const provider = syntheticMailProvider({ withLookup: false });
    const result = await drainWithLease(withQuota(q), provider.transport);
    return { result, to: provider.attempts.map((m) => m.to) };
  };

  it("a full limit defers and loses nothing; the mails leave in order once there is room, with a full 24-hour link", async () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) await request(`p${n}@example.com`);
    expect((await drain(quota({ day: 6 }))).to).toHaveLength(5);
    expect(await drain(quota({ day: 6 }))).toMatchObject({ to: [], result: { delivered: 0, remaining: 2, dead: 0, aborted: false } });
    const { rows: waiting } = await admin.query("SELECT attempts, send_started_at FROM event_outbox WHERE delivered_at IS NULL");
    expect(waiting).toEqual(Array(2).fill({ attempts: 0, send_started_at: null }));
    await admin.query(`UPDATE event_outbox SET created_at = created_at - interval '2 days', send_started_at = send_started_at - interval '1 day',
      delivered_at = delivered_at - interval '1 day' WHERE delivered_at IS NOT NULL`);
    expect(await drain(quota({ day: 6 }))).toMatchObject({ to: ["p6@example.com", "p7@example.com"], result: { remaining: 0 } });
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM data_requests
      WHERE verification_expires_at - verification_sent_at = interval '24 hours'`);
    expect(rows[0].n).toBe(7);
  });

  it("an address that had its mails of the day waits and does not hold up the others", async () => {
    await request("ada@example.com");
    await request("ada@example.com", "delete");
    await request("ada@example.com", "correct");
    await request("bob@example.com");
    const q = quota({}, { recipientDay: 2 });
    expect((await drain(q)).to).toEqual(["ada@example.com", "ada@example.com", "bob@example.com"]);
    expect((await drain(q)).result).toMatchObject({ delivered: 0, remaining: 1 });
  });

  it("a clearly refused mail takes no place, an uncertain one does", async () => {
    await request("ada@example.com");
    const used = async () => {
      const room = await readMailRoom(mail, quota({ day: 6 }));
      return [0, 1, 2, 3, 4].filter((ahead) => room.freeAt("verification", ahead) !== null).length;
    };
    const refusing = { configured: true, send: async () => { throw new MailProviderRejectionError(400); } };
    await drainWithLease(withQuota(quota({ day: 5 })), refusing);
    expect(await used()).toBe(0);
    const provider = syntheticMailProvider({ withLookup: false });
    provider.state.loseNextResponse = true;
    await drainWithLease(withQuota(quota({ day: 5 })), provider.transport);
    expect(provider.attempts).toHaveLength(1);
    expect(await used()).toBe(2); // an uncertain row counts every attempt, as in the drain's own budget (YL-061c3)
  });
});

describe("intake", () => {
  const NOW = new Date("2026-11-10T10:30:00Z");
  const configure = (env: Record<string, string>) => {
    for (const [name, value] of Object.entries({ [E.enabled]: "1", [E.timeZone]: "UTC", [E.otherProductsPercent]: "50", ...env })) vi.stubEnv(name, value);
  };
  const outbox = async () => (await admin.query("SELECT payload_json AS p FROM event_outbox WHERE delivered_at IS NULL")).rows.map((r) => r.p);

  it("a used-up month refuses a new request with an alert, and folds a lead note into the summary", async () => {
    await sent("verification", "2026-11-05T10:00:00Z", 10);
    configure({ [E.month]: "20" });
    expect(await admitDataRequest(intake, NOW)).toBe("refused");
    expect(await outbox()).toEqual([{ deferred: true, alert: true }]);
    expect(await admitLead(intake, NOW)).toBe("deferred");
    expect(await admitDataRequest(intake, new Date("2026-11-30T12:00:00Z"))).toBe("instant"); // free within a day
    expect(await admitDataRequest(intake, new Date("2026-12-01T00:00:00Z"))).toBe("instant");
    // Eight fit into December and eight already wait: a ninth would get a 202 and no mail until January.
    await admin.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
      SELECT 'data_request_verification', gen_random_uuid(), '{}', '2026-11-30T11:00:00Z' FROM generate_series(1, 8)`);
    expect(await admitDataRequest(intake, new Date("2026-11-30T12:00:00Z"))).toBe("refused");
  });

  it("a used-up day still takes the request: it leaves tomorrow", async () => {
    await sent("verification", "2026-11-10T10:00:00Z", 10);
    configure({ [E.day]: "20" });
    expect(await admitDataRequest(intake, NOW)).toBe("instant");
    expect(await outbox()).toEqual([]);
  });

  it.each([
    ["off", { [E.enabled]: "0", [E.month]: "20" }],
    ["unknown", { [E.month]: "unknown" }],
    ["broken", { [E.month]: "20", [E.day]: "0" }],
  ])("a quota that is %s: same answers and the same single statement as without one", async (_state, env) => {
    await sent("verification", "2026-11-05T10:00:00Z", 10);
    const calls = async () => {
      const query = vi.fn((sql: string, values?: unknown[]) => admin.query(sql, values));
      const db = { query } as unknown as PoolClient;
      return [await admitDataRequest(db, NOW), await admitLead(db, NOW), query.mock.calls];
    };
    const before = await calls();
    expect(before.slice(0, 2)).toEqual(["instant", "instant"]);
    expect(before[2]).toHaveLength(2);
    configure(env);
    expect(await calls()).toEqual(before);
  });
});
