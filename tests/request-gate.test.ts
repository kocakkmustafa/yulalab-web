import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import {
  consumeRequestGate,
  gateFor,
  gateKey,
  GATE_RULES,
  RequestGateUnavailableError,
  requestGateEnabled,
  resetRequestGateCache,
  type GateRule,
} from "@/server/request-gate";
import { DATA_REQUEST_DAILY_ROW_CAP, LEAD_DAILY_ROW_CAP } from "@/server/mail-admission";
import { ipCounterSubject, trustedClientIp } from "@/server/rate-limit";

/**
 * WEB-059 P1: the durable counter, against a REAL Postgres with the real 0004
 * role boundary and 0009 applied on top — the grants and RLS are the claim, so
 * they are exercised as the actual intake / mail / purge roles.
 */
const SCHEMA = "t_request_gate";
const ORIGIN = "https://yulalab.com";
const INTAKE = "t_request_gate_intake";
const MAIL = "t_request_gate_mail";
const PURGE = "t_request_gate_purge";
const migration = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${name}`), "utf8");
const roleUrl = (role: string) => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return url.toString();
};

let admin: Pool;
let intake: Pool;
let mail: Pool;
let purge: Pool;

const GUCS = `
  SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
  SELECT set_config('yulalab.intake_role', '${INTAKE}', false);
  SELECT set_config('yulalab.mail_role', '${MAIL}', false);
  SELECT set_config('yulalab.purge_role', '${PURGE}', false);`;

async function applyBoundary() {
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    ${GUCS}
    ${["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql", "0004_access_boundary.sql"].map(migration).join("\n")}
    COMMIT;`);
}

async function apply0009() {
  await admin.query(`BEGIN;
    SET LOCAL search_path = ${SCHEMA};
    ${GUCS}
    ${migration("0009_request_gate.sql")}
    COMMIT;`);
}

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 3 });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  for (const role of [INTAKE, MAIL, PURGE]) {
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await applyBoundary();
  await apply0009();
  intake = new Pool({ connectionString: roleUrl(INTAKE), max: 20, options: `-c search_path=${SCHEMA}` });
  mail = new Pool({ connectionString: roleUrl(MAIL), max: 1, options: `-c search_path=${SCHEMA}` });
  purge = new Pool({ connectionString: roleUrl(PURGE), max: 1, options: `-c search_path=${SCHEMA}` });
});

afterAll(async () => {
  await Promise.all([intake.end(), mail.end(), purge.end()]);
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${INTAKE}, ${MAIL}, ${PURGE}`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query("TRUNCATE request_gate_buckets, request_gate_salts");
  resetRequestGateCache();
});

/** The database's UTC day: the migration's delete policy uses exactly this. */
const UTC_TODAY = "(timezone('utc', now()))::date";
const T0 = new Date("2026-12-01T10:00:00.000Z");
const RULE: GateRule = { scope: "t_rule", limit: 3, windowSeconds: 3600 };
const NOW_OPTS = { now: T0 };

describe("0009 migration", () => {
  it("creates both tables, marks them, and is safe to apply twice", async () => {
    await apply0009();
    await apply0009();
    for (const table of ["request_gate_buckets", "request_gate_salts"]) {
      const { rows } = await admin.query(`SELECT obj_description('${SCHEMA}.${table}'::regclass) AS note`);
      expect(rows[0].note).toBe("yulalab:migration=0009:request-gate");
    }
  });

  it("refuses to run before the 0004 boundary exists", async () => {
    const bare = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 1 });
    await bare.query("DROP SCHEMA IF EXISTS t_request_gate_bare CASCADE; CREATE SCHEMA t_request_gate_bare");
    try {
      await expect(
        bare.query(`BEGIN;
          SET LOCAL search_path = t_request_gate_bare;
          SELECT set_config('yulalab.intake_role', '${INTAKE}', false);
          SELECT set_config('yulalab.mail_role', '${MAIL}', false);
          SELECT set_config('yulalab.purge_role', '${PURGE}', false);
          ${migration("0009_request_gate.sql")}`),
      ).rejects.toThrow(/0001-0004 access boundary/);
    } finally {
      await bare.query("ROLLBACK").catch(() => undefined);
      await bare.query("DROP SCHEMA IF EXISTS t_request_gate_bare CASCADE");
      await bare.end();
    }
  });

  it("caps a row's lifetime at 48 hours in the table itself", async () => {
    const insert = (hours: number) =>
      admin.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES (repeat('a', 64), 't', now(), 1, now() + interval '${hours} hours')`,
      );
    await expect(insert(49)).rejects.toMatchObject({ code: "23514" });
    await insert(48);
  });

  it("rejects a key that is not a hex digest (an IP cannot be written by mistake)", async () => {
    await expect(
      admin.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES ('203.0.113.7', 't', now(), 1, now() + interval '1 hour')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("gives the mail role nothing, the purge role read+delete, intake no TRUNCATE", async () => {
    await consumeRequestGate(intake, "203.0.113.7", [RULE], { now: new Date() });
    for (const table of ["request_gate_buckets", "request_gate_salts"]) {
      await expect(mail.query(`SELECT 1 FROM ${table}`)).rejects.toMatchObject({ code: "42501" });
      await expect(mail.query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: "42501" });
      await expect(intake.query(`TRUNCATE ${table}`)).rejects.toMatchObject({ code: "42501" });
    }
    await expect(
      purge.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         VALUES (repeat('b', 64), 't', now(), 1, now() + interval '1 hour')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(purge.query("UPDATE request_gate_buckets SET hits = 9")).rejects.toMatchObject({ code: "42501" });
    expect((await purge.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(1);
    expect((await purge.query("DELETE FROM request_gate_buckets")).rowCount).toBe(1);
    expect((await purge.query("DELETE FROM request_gate_salts")).rowCount).toBeGreaterThanOrEqual(0);
  });

  it("lets intake delete only EXPIRED buckets (RLS), never a live counter", async () => {
    await admin.query(
      `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES
         (repeat('c', 64), 't', now() - interval '2 hours', 1, now() - interval '1 hour'),
         (repeat('d', 64), 't', now(), 1, now() + interval '1 hour')`,
    );
    const deleted = await intake.query("DELETE FROM request_gate_buckets");
    expect(deleted.rowCount).toBe(1);
    const left = await admin.query("SELECT key FROM request_gate_buckets");
    expect(left.rows).toEqual([{ key: "d".repeat(64) }]);
  });

  it("makes a salt write-once and deletable by intake only once it is two days old", async () => {
    await admin.query(
      `INSERT INTO request_gate_salts (day, salt) VALUES
         (${UTC_TODAY}, decode(repeat('01', 32), 'hex')),
         (${UTC_TODAY} - 1, decode(repeat('02', 32), 'hex')),
         (${UTC_TODAY} - 2, decode(repeat('03', 32), 'hex'))`,
    );
    await expect(intake.query("UPDATE request_gate_salts SET salt = decode(repeat('ff', 32), 'hex')"))
      .rejects.toMatchObject({ code: "42501" });
    const deleted = await intake.query("DELETE FROM request_gate_salts");
    expect(deleted.rowCount).toBe(1);
    const left = await admin.query("SELECT salt FROM request_gate_salts ORDER BY day");
    expect(left.rows).toHaveLength(2);
    // Only a 32-byte salt is storable.
    await expect(
      admin.query(`INSERT INTO request_gate_salts (day, salt) VALUES (${UTC_TODAY} + 5, decode('00', 'hex'))`),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the daily salt", () => {
  const saltRows = async () =>
    (await admin.query<{ day: string; salt: Buffer }>("SELECT day::text AS day, salt FROM request_gate_salts ORDER BY day")).rows;

  it("is made by the database, 32 random bytes, once per UTC day", async () => {
    await consumeRequestGate(intake, "198.51.100.1", [RULE], NOW_OPTS);
    await consumeRequestGate(intake, "198.51.100.2", [RULE], NOW_OPTS);
    resetRequestGateCache(); // a fresh instance reads the SAME salt back
    await consumeRequestGate(intake, "198.51.100.3", [RULE], NOW_OPTS);
    const rows = await saltRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].day).toBe("2026-12-01");
    expect(rows[0].salt).toHaveLength(32);

    await consumeRequestGate(intake, "198.51.100.1", [RULE], { now: new Date("2026-12-02T01:00:00Z") });
    const two = await saltRows();
    expect(two).toHaveLength(2);
    expect(two[0].salt.equals(two[1].salt)).toBe(false);
  });

  it("yields exactly one salt when 30 cold instances race for the first request of a day", async () => {
    const big: GateRule = { scope: "t_salt_race", limit: 1000, windowSeconds: 3600 };
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        resetRequestGateCache();
        return consumeRequestGate(intake, `198.51.100.${i + 1}`, [big], { now: T0, timeoutMs: 30_000 });
      }),
    );
    expect(results.every((r) => r.allowed)).toBe(true);
    expect(await saltRows()).toHaveLength(1);
  });

  it("makes stored keys impossible to recompute without the salt", async () => {
    const ip = "203.0.113.55";
    await consumeRequestGate(intake, ip, [RULE], NOW_OPTS);
    const [{ salt }] = await saltRows();
    const { rows } = await admin.query<{ key: string }>("SELECT key FROM request_gate_buckets");
    expect(rows[0].key).toBe(gateKey("t_rule", ip, T0, salt));
    // The old "public constant" key, an empty key and another day's salt all miss.
    const unsalted = createHmac("sha256", "yulalab:request-gate:").update(`t_rule\u001f2026-12-01\u001f${ip}`).digest("hex");
    expect(rows[0].key).not.toBe(unsalted);
    expect(rows[0].key).not.toBe(gateKey("t_rule", ip, T0, Buffer.alloc(32)));
  });

  it("keeps no salt in memory from a transaction that rolled back", async () => {
    // The first request of the day creates the salt, then its counter upsert
    // fails: the whole transaction is gone, salt row included.
    const failing = {
      connect: async () => {
        const client = await intake.connect();
        const original = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        (client as { query: unknown }).query = (text: unknown, ...rest: unknown[]) =>
          typeof text === "string" && text.includes("INSERT INTO request_gate_buckets")
            ? Promise.reject(new Error("boom"))
            : original(text, ...rest);
        return client;
      },
    };
    await expect(consumeRequestGate(failing, "198.51.100.40", [RULE], NOW_OPTS)).rejects.toBeInstanceOf(
      RequestGateUnavailableError,
    );
    expect(await saltRows()).toHaveLength(0);

    // A healthy request on the SAME instance (cache NOT reset) must use the
    // salt the database now holds. Had the rolled-back salt been cached, this
    // key would have been computed from a salt that exists nowhere.
    await consumeRequestGate(intake, "198.51.100.40", [RULE], NOW_OPTS);
    const [{ salt }] = await saltRows();
    const { rows } = await admin.query<{ key: string }>("SELECT key FROM request_gate_buckets");
    expect(rows).toEqual([{ key: gateKey("t_rule", "198.51.100.40", T0, salt) }]);
  });

  it("fails closed, with no counter written, when the salt cannot be read", async () => {
    await admin.query("ALTER TABLE request_gate_salts RENAME TO request_gate_salts_off");
    try {
      await expect(consumeRequestGate(intake, "198.51.100.9", [RULE], NOW_OPTS)).rejects.toBeInstanceOf(
        RequestGateUnavailableError,
      );
      expect((await admin.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
    } finally {
      await admin.query("ALTER TABLE request_gate_salts_off RENAME TO request_gate_salts");
    }
  });
});

describe("consumeRequestGate", () => {
  it("allows exactly `limit` requests in a window and refuses the next with Retry-After", async () => {
    for (let i = 1; i <= 3; i += 1) {
      const d = await consumeRequestGate(intake, "198.51.100.1", [RULE], NOW_OPTS);
      expect(d.allowed, `hit ${i}`).toBe(true);
    }
    const later = new Date(T0.getTime() + 600_000);
    const refused = await consumeRequestGate(intake, "198.51.100.1", [RULE], { now: later });
    expect(refused).toEqual({ allowed: false, scope: "t_rule", retryAfterSeconds: 3000 });
    expect((await consumeRequestGate(intake, "198.51.100.2", [RULE], { now: later })).allowed).toBe(true);
  });

  it("starts a fresh window once the old one has expired", async () => {
    for (let i = 0; i < 4; i += 1) await consumeRequestGate(intake, "198.51.100.3", [RULE], NOW_OPTS);
    const after = new Date(T0.getTime() + 3600_000 + 1_000);
    expect((await consumeRequestGate(intake, "198.51.100.3", [RULE], { now: after })).allowed).toBe(true);
    const { rows } = await admin.query("SELECT hits FROM request_gate_buckets");
    expect(rows).toEqual([{ hits: 1 }]);
  });

  it("serialises 60 concurrent requests: exactly `limit` are allowed", async () => {
    const rule: GateRule = { scope: "t_race", limit: 10, windowSeconds: 3600 };
    const results = await Promise.all(
      Array.from({ length: 60 }, () => consumeRequestGate(intake, "198.51.100.4", [rule], { now: T0, timeoutMs: 30_000 })),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => !r.allowed)).toHaveLength(50);
    const { rows } = await admin.query("SELECT hits FROM request_gate_buckets");
    expect(rows).toEqual([{ hits: 60 }]);
  });

  it("rolls over at UTC midnight: the pseudonym changes, so the count restarts", async () => {
    const rule: GateRule = { scope: "t_day", limit: 2, windowSeconds: 86_400 };
    const lateDay1 = new Date("2026-12-01T23:59:58.000Z");
    const earlyDay2 = new Date("2026-12-02T00:00:02.000Z");
    const hit = (now: Date) => consumeRequestGate(intake, "198.51.100.5", [rule], { now });
    expect((await hit(lateDay1)).allowed).toBe(true);
    expect((await hit(lateDay1)).allowed).toBe(true);
    expect((await hit(lateDay1)).allowed).toBe(false);
    expect((await hit(earlyDay2)).allowed).toBe(true);
    const { rows } = await admin.query("SELECT key, hits FROM request_gate_buckets ORDER BY hits DESC");
    expect(rows).toHaveLength(2);
    expect(rows[0].key).not.toBe(rows[1].key);
  });

  it.each([
    // [scope, opened, ends]: at the end of the window, or 15 minutes after the UTC day of the key, whichever is first.
    ["lead_ip_day", "2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z"],
    ["lead_ip_day", "2026-12-01T00:15:00.001Z", "2026-12-02T00:15:00.000Z"],
    ["lead_ip_day", "2026-12-01T01:00:01.000Z", "2026-12-02T00:15:00.000Z"],
    ["lead_ip_day", "2026-12-01T23:59:59.999Z", "2026-12-02T00:15:00.000Z"],
    ["lead_ip_hour", "2026-12-01T22:00:00.000Z", "2026-12-01T23:00:00.000Z"],
    ["lead_ip_hour", "2026-12-01T23:30:00.000Z", "2026-12-02T00:15:00.000Z"],
  ])("%s opened %s ends %s, so the 01:00 UTC purge of the next day takes it (YL-061f)", async (scope, opened, ends) => {
    const now = new Date(opened);
    for (let i = 0; i < 2; i += 1) await consumeRequestGate(intake, "198.51.100.77", [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay], { now });
    const { rows } = await admin.query("SELECT hits, expires_at AS end FROM request_gate_buckets WHERE scope = $1", [scope]);
    expect(rows).toEqual([{ hits: 2, end: new Date(ends) }]);
    // Due 15 minutes later (purge-request-gate.ts); by 01:00 of the next UTC day in every case.
    expect(new Date(ends).getTime() + 15 * 60_000).toBeLessThanOrEqual(Date.parse("2026-12-02T01:00:00.000Z"));
  });

  it("tells a refused caller to come back at midnight when that is sooner than the window", async () => {
    const day: GateRule = { scope: "t_ra_day", limit: 1, windowSeconds: 86_400 };
    const at23 = new Date("2026-12-01T23:00:00.000Z");
    await consumeRequestGate(intake, "198.51.100.10", [day], { now: at23 });
    const refused = await consumeRequestGate(intake, "198.51.100.10", [day], { now: at23 });
    expect(refused).toMatchObject({ allowed: false, retryAfterSeconds: 3600 });
  });

  it("lets the lead day rule (5) bind across hour windows: 3 + 2 pass, the 6th is refused by the DAY rule", async () => {
    const rules = [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay];
    expect(GATE_RULES.leadIpHour.limit).toBe(3);
    expect(GATE_RULES.leadIpDay.limit).toBe(5);
    const hit = (iso: string) => consumeRequestGate(intake, "198.51.100.11", rules, { now: new Date(iso) });
    for (let i = 1; i <= 3; i += 1) expect((await hit("2026-12-01T01:00:00.000Z")).allowed, `hour 1 hit ${i}`).toBe(true);
    // Two hours on, a fresh hour window: hits 4 and 5 of the day still pass...
    for (let i = 4; i <= 5; i += 1) expect((await hit("2026-12-01T03:00:00.000Z")).allowed, `day hit ${i}`).toBe(true);
    // ...and the 6th is refused by the DAY rule although this hour has room (2 of 3 used).
    expect(await hit("2026-12-01T03:05:00.000Z")).toMatchObject({ allowed: false, scope: "lead_ip_day" });
  });

  it("lets the data-request day rule (4) bind across hour windows: 2 + 2 pass, the 5th is refused by the DAY rule", async () => {
    const rules = [GATE_RULES.dataRequestIpHour, GATE_RULES.dataRequestIpDay];
    expect(GATE_RULES.dataRequestIpHour.limit).toBe(5);
    expect(GATE_RULES.dataRequestIpDay.limit).toBe(4);
    expect(GATE_RULES.dataRequestAnonDay.limit).toBeGreaterThan(GATE_RULES.dataRequestIpDay.limit);
    const hit = (iso: string) => consumeRequestGate(intake, "198.51.100.12", rules, { now: new Date(iso) });
    for (let i = 1; i <= 2; i += 1) expect((await hit("2026-12-01T01:00:00.000Z")).allowed, `hour 1 hit ${i}`).toBe(true);
    for (let i = 3; i <= 4; i += 1) expect((await hit("2026-12-01T03:00:00.000Z")).allowed, `day hit ${i}`).toBe(true);
    expect(await hit("2026-12-01T05:00:00.000Z")).toMatchObject({ allowed: false, scope: "dsr_ip_day" });
  });

  it("answers with the LONGEST wait and the rule that sets it when several rules refuse: the 6th attempt in an hour names dsr_ip_day (> 1 h)", async () => {
    const rules = [GATE_RULES.dataRequestIpHour, GATE_RULES.dataRequestIpDay];
    const at = new Date("2026-12-01T01:00:00.000Z");
    const hit = () => consumeRequestGate(intake, "198.51.100.50", rules, { now: at });
    for (let i = 1; i <= 4; i += 1) expect((await hit()).allowed, `hit ${i}`).toBe(true);
    // 5th: only the DAY rule refuses (hour 5 <= 5): the wait runs to the end of the UTC day, 23 h.
    const fifth = await hit();
    expect(fifth).toMatchObject({ allowed: false, scope: "dsr_ip_day", retryAfterSeconds: 82_800 });
    // 6th: the HOUR rule refuses too (6 > 5) but its wait is only 3600 s; the answer names the DAY rule,
    // the one that sets the (longer) wait, so scope and Retry-After agree.
    const sixth = await hit();
    expect(sixth).toMatchObject({ allowed: false, scope: "dsr_ip_day", retryAfterSeconds: 82_800 });
    expect(sixth.allowed === false && sixth.retryAfterSeconds).toBeGreaterThan(3600);
  });

  it("counts against every rule in ONE statement and refuses on the rule with the longest wait", async () => {
    const day: GateRule = { scope: "t_both_day", limit: 1, windowSeconds: 86_400 };
    const hour: GateRule = { scope: "t_both_hour", limit: 5, windowSeconds: 3600 };
    expect((await consumeRequestGate(intake, "198.51.100.6", [hour, day], NOW_OPTS)).allowed).toBe(true);
    const second = await consumeRequestGate(intake, "198.51.100.6", [hour, day], NOW_OPTS);
    expect(second).toMatchObject({ allowed: false, scope: "t_both_day" });
  });

  it("stores no raw IP and no address anywhere in either table", async () => {
    const ip = "203.0.113.77";
    await consumeRequestGate(intake, ip, [RULE, GATE_RULES.leadIpDay], NOW_OPTS);
    for (const table of ["request_gate_buckets", "request_gate_salts"]) {
      const { rows } = await admin.query(`SELECT t::text AS row FROM ${table} t`);
      expect(rows.length).toBeGreaterThan(0);
      for (const { row } of rows) expect(row).not.toContain("203.0.113");
    }
    const { rows: shape } = await admin.query(
      "SELECT key, extract(epoch FROM expires_at - window_start) AS life FROM request_gate_buckets",
    );
    for (const r of shape) {
      expect(r.key).toMatch(/^[0-9a-f]{64}$/);
      expect(Number(r.life)).toBeLessThanOrEqual(48 * 3600);
    }
  });

  describe("retention", () => {
    const seedExpired = (n: number) =>
      admin.query(
        `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at)
         SELECT md5(i::text) || md5((i + 1000)::text), 't', now() - interval '3 hours', 1, now() - interval '2 hours'
           FROM generate_series(1, $1) i`,
        [n],
      );
    const expiredLeft = async () =>
      (await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets WHERE expires_at < now()")).rows[0].n;

    it("deletes at least twice as many expired rows as the request opened", async () => {
      await seedExpired(10);
      // Two rules, a new subject: two windows opened -> up to four expired rows removed.
      await consumeRequestGate(intake, "198.51.100.20", [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay], { now: new Date() });
      expect(await expiredLeft()).toBe(6);
      await consumeRequestGate(intake, "198.51.100.21", [GATE_RULES.leadIpHour, GATE_RULES.leadIpDay], { now: new Date() });
      expect(await expiredLeft()).toBe(2);
    });

    it("does not sweep when the request only continued an open window", async () => {
      await consumeRequestGate(intake, "198.51.100.22", [RULE], { now: new Date() });
      await seedExpired(3);
      await consumeRequestGate(intake, "198.51.100.22", [RULE], { now: new Date() });
      expect(await expiredLeft()).toBe(3);
    });

    it("also drops salts that are two days old, never a salt still in use", async () => {
      await admin.query(
        `INSERT INTO request_gate_salts (day, salt) VALUES
           (${UTC_TODAY} - 1, decode(repeat('04', 32), 'hex')),
           (${UTC_TODAY} - 4, decode(repeat('05', 32), 'hex'))`,
      );
      await consumeRequestGate(intake, "198.51.100.23", [RULE], { now: new Date() });
      const { rows } = await admin.query(`SELECT (${UTC_TODAY} - day) AS age FROM request_gate_salts ORDER BY day`);
      expect(rows.map((r) => Number(r.age))).toEqual([1, 0]);
    });
  });

  describe("failing closed", () => {
    it("with a name-only error when the database cannot answer", async () => {
      const broken = { connect: () => Promise.reject(new Error("connect ECONNREFUSED 203.0.113.9:5432")) };
      const error = await consumeRequestGate(broken as never, "203.0.113.9", [RULE], NOW_OPTS).catch((e) => e);
      expect(error).toBeInstanceOf(RequestGateUnavailableError);
      expect(String(error.message)).not.toContain("203.0.113");
    });

    it("cancels the statement SERVER-side: a blocked upsert is never applied later", async () => {
      const blocker = await admin.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("LOCK TABLE request_gate_buckets IN ACCESS EXCLUSIVE MODE");
        const started = Date.now();
        await expect(
          consumeRequestGate(intake, "198.51.100.30", [RULE], { now: T0, timeoutMs: 300 }),
        ).rejects.toBeInstanceOf(RequestGateUnavailableError);
        expect(Date.now() - started).toBeLessThan(2_000);
        await blocker.query("COMMIT");
      } finally {
        blocker.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      // Had the query merely been abandoned, it would have run once the lock went.
      expect((await admin.query("SELECT 1 FROM request_gate_buckets")).rowCount).toBe(0);
      const active = await admin.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE usename = $1 AND state <> 'idle' AND query LIKE '%request_gate_buckets%'`,
        [INTAKE],
      );
      expect(active.rows[0].n).toBe(0);
      // And the pool is healthy afterwards.
      expect((await consumeRequestGate(intake, "198.51.100.30", [RULE], NOW_OPTS)).allowed).toBe(true);
    });

    it("destroys (never recycles) a connection that overruns the budget", async () => {
      const release = vi.fn();
      const client = {
        query: () => new Promise(() => undefined),
        release,
      } as unknown as PoolClient;
      const hung = { connect: () => Promise.resolve(client) };
      await expect(consumeRequestGate(hung, "198.51.100.31", [RULE], { now: T0, timeoutMs: 50 })).rejects.toBeInstanceOf(
        RequestGateUnavailableError,
      );
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(true);
    });

    it("gives back unused a connection that arrives after the budget ran out", async () => {
      const release = vi.fn();
      const client = { query: vi.fn(), release } as unknown as PoolClient;
      const late = { connect: () => new Promise<PoolClient>((resolve) => setTimeout(() => resolve(client), 400)) };
      await expect(consumeRequestGate(late, "198.51.100.32", [RULE], { now: T0, timeoutMs: 50 })).rejects.toBeInstanceOf(
        RequestGateUnavailableError,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(client.query).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledExactlyOnceWith();
    });

    it("rejects a rule the table would refuse before touching the database", async () => {
      const connect = vi.fn();
      const bad: GateRule[][] = [
        [],
        [{ scope: "t", limit: 1, windowSeconds: 49 * 3600 }],
        [{ scope: "T_UPPER", limit: 1, windowSeconds: 60 }],
        [RULE, RULE],
        [{ scope: "t", limit: 0, windowSeconds: 60 }],
      ];
      for (const rules of bad) {
        await expect(consumeRequestGate({ connect } as never, "198.51.100.9", rules, NOW_OPTS)).rejects.toBeInstanceOf(
          RequestGateUnavailableError,
        );
      }
      expect(connect).not.toHaveBeenCalled();
    });
  });
});

describe("gateKey and the flag", () => {
  it("is a stable digest that differs by scope, subject, day and salt", () => {
    const salt = Buffer.alloc(32, 7);
    const base = gateKey("lead_ip_hour", "203.0.113.7", T0, salt);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(base).toBe(gateKey("lead_ip_hour", "203.0.113.7", new Date(T0.getTime() + 3_600_000), salt));
    expect(base).not.toBe(gateKey("lead_ip_day", "203.0.113.7", T0, salt));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.8", T0, salt));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.7", new Date("2026-12-02T10:00:00Z"), salt));
    expect(base).not.toBe(gateKey("lead_ip_hour", "203.0.113.7", T0, Buffer.alloc(32, 8)));
  });

  it("is on for 1, off for 0 and empty, and never off for a value that is neither (YL-072b)", () => {
    for (const off of [undefined, "", "0"]) expect(requestGateEnabled({ REQUEST_GATE_ENABLED: off })).toBe(false);
    expect(requestGateEnabled({ REQUEST_GATE_ENABLED: "true" })).toBe(true);
    expect(requestGateEnabled({ REQUEST_GATE_ENABLED: "1" })).toBe(true);
  });
});

describe("which address the gate trusts", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  const forged = { "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2", "x-nf-client-connection-ip": "198.51.100.3" };
  const CF = { YULA_PLATFORM: "cloudflare" };
  const from = (ip: string) => h({ ...forged, "cf-connecting-ip": ip });

  it("trusts the address that Cloudflare's edge writes, and nothing a caller sends", () => {
    expect(trustedClientIp(from("203.0.113.9"), CF)).toBe("203.0.113.9");
    expect(trustedClientIp(h(forged), CF)).toBeNull();
    expect(trustedClientIp(h({}), CF)).toBeNull();
  });

  it("trusts no address on an unknown host, whatever the request or the runtime says", () => {
    vi.stubGlobal("Netlify", { context: { ip: "203.0.113.9" } });
    try {
      for (const env of [{}, { NETLIFY: "true" }]) {
        expect(trustedClientIp(from("203.0.113.9"), env)).toBeNull();
        expect(gateFor("lead", from("203.0.113.9"), env)).toMatchObject({ subject: "anonymous", trusted: false });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("trusts Vercel's overwritten forwarding header only on Vercel", () => {
    expect(trustedClientIp(h({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }), { VERCEL: "1" })).toBe("198.51.100.1");
    expect(trustedClientIp(h({ "x-forwarded-for": "junk" }), { VERCEL: "1" })).toBeNull();
  });

  it("falls back to ONE separate, looser, bounded 'anonymous' bucket instead of a forged key", () => {
    const anon = gateFor("lead", h(forged), {});
    expect(anon).toMatchObject({ subject: "anonymous", trusted: false });
    expect(anon.rules.map((r) => r.scope)).toEqual(["lead_anon_hour", "lead_anon_day"]);
    const perIp = GATE_RULES.leadIpHour;
    expect(GATE_RULES.leadAnonHour.limit).toBeGreaterThan(perIp.limit);
    expect(GATE_RULES.leadAnonHour.limit).toBeLessThanOrEqual(perIp.limit * 3);
    const dsr = gateFor("dataRequest", h(forged), {});
    expect(dsr.rules.map((r) => r.scope)).toEqual(["dsr_anon_hour", "dsr_anon_day"]);
  });

  it("uses per-IP rules when the platform address is present", () => {
    const lead = gateFor("lead", from("203.0.113.9"), CF);
    expect(lead).toMatchObject({ subject: "203.0.113.9", trusted: true });
    expect(lead.rules.map((r) => r.scope)).toEqual(["lead_ip_hour", "lead_ip_day"]);
    expect(gateFor("dataRequest", from("203.0.113.9"), CF).rules.map((r) => r.scope)).toEqual(["dsr_ip_hour", "dsr_ip_day"]);
  });

  it("adds looser day counts for the /56 and the /48 around an IPv6 address, and only there (YL-072b)", () => {
    const wider = (ip: string, kind: "lead" | "dataRequest" = "lead") => gateFor(kind, from(ip), CF).wider;
    expect(wider("2001:db8:1:2::1")).toEqual([
      { subject: "v6/56:2001:db8:1:0", rules: [GATE_RULES.leadHomeDay] },
      { subject: "v6/48:2001:db8:1", rules: [GATE_RULES.leadSiteDay] },
    ]);
    const subjects = (ip: string) => wider(ip).map((count) => count.subject);
    expect(subjects("2001:db8:1:ff::1")).toEqual(subjects("2001:db8:1::1"));
    expect(subjects("2001:db8:1:ab12::1")).toEqual(["v6/56:2001:db8:1:ab", "v6/48:2001:db8:1"]);
    expect(wider("2001:db8::1", "dataRequest").map((c) => c.rules)).toEqual([[GATE_RULES.dataRequestHomeDay], [GATE_RULES.dataRequestSiteDay]]);
    for (const ip of ["203.0.113.9", "::ffff:203.0.113.9"]) expect(wider(ip), ip).toEqual([]);
    expect(gateFor("lead", h(forged), {}).wider).toEqual([]); // no trusted address: the shared bucket alone
    // Each is looser than the one before; no home can fill a /48, no /48 can come near the day's ceiling.
    for (const [address, home, site, cap] of [
      [GATE_RULES.leadIpDay, GATE_RULES.leadHomeDay, GATE_RULES.leadSiteDay, LEAD_DAILY_ROW_CAP],
      [GATE_RULES.dataRequestIpDay, GATE_RULES.dataRequestHomeDay, GATE_RULES.dataRequestSiteDay, DATA_REQUEST_DAILY_ROW_CAP],
    ] as const) {
      expect(home.limit).toBeGreaterThanOrEqual(address.limit * 2);
      expect(site.limit).toBeGreaterThanOrEqual(home.limit * 3);
      expect(site.limit).toBeLessThanOrEqual(cap / 4);
    }
  });

  it("reduces IPv6 to its /64 so one subscriber cannot rotate addresses", () => {
    expect(ipCounterSubject("2001:db8:1:2:3:4:5:6")).toBe("v6/64:2001:db8:1:2");
    expect(ipCounterSubject("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("v6/64:2001:db8:1:2");
    expect(ipCounterSubject("2001:DB8:1:2::1")).toBe("v6/64:2001:db8:1:2");
    expect(ipCounterSubject("2001:db8:1:3::1")).toBe("v6/64:2001:db8:1:3");
    expect(ipCounterSubject("2001:db8::1")).toBe("v6/64:2001:db8:0:0");
    expect(ipCounterSubject("::1")).toBe("v6/64:0:0:0:0");
    expect(ipCounterSubject("::")).toBe("v6/64:0:0:0:0");
    expect(ipCounterSubject("2001:db8:1:2::")).toBe("v6/64:2001:db8:1:2");
  });

  it("keeps IPv4 as is, unwraps IPv4-mapped IPv6, and refuses anything else", () => {
    expect(ipCounterSubject("203.0.113.9")).toBe("203.0.113.9");
    expect(ipCounterSubject("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ipCounterSubject("::FFFF:cb00:7109")).toBe("203.0.113.9");
    expect(ipCounterSubject("fe80::1%eth0")).toBeNull();
    expect(ipCounterSubject("not-an-ip")).toBeNull();
    expect(ipCounterSubject("")).toBeNull();
  });
});

describe("POST /api/leads with the durable gate", () => {
  let counter = 0;
  const lead = (overrides: Record<string, unknown> = {}) => ({
    name: "Kaan",
    email: "someone@example.com",
    intent: "product",
    message: `Gate test message ${(counter += 1)}`,
    locale: "tr",
    consent: true,
    website: "",
    ...overrides,
  });
  /** `ip` is the address that the host's edge writes; `forged` is what the caller claims. */
  async function post(payload: unknown, ip: string | null, forged: Record<string, string> = {}) {
    const { POST } = await import("@/app/api/leads/route");
    if (ip) process.env.YULA_PLATFORM = "cloudflare";
    try {
      return await POST(
        new Request(`${ORIGIN}/api/leads`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, ...forged, ...(ip ? { "cf-connecting-ip": ip } : {}) },
          body: JSON.stringify(payload),
        }),
      );
    } finally {
      delete process.env.YULA_PLATFORM;
    }
  }

  beforeEach(async () => {
    await admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
    process.env.YULA_DATABASE_SCHEMA = SCHEMA;
    process.env.YULA_INTAKE_DATABASE_URL = roleUrl(INTAKE);
    process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
    process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
    process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
    process.env.LEADS_ENABLED = "1";
    process.env.REQUEST_GATE_ENABLED = "1";
    const { resetRateLimit } = await import("@/server/rate-limit");
    resetRateLimit();
  });

  afterEach(async () => {
    const { resetPool } = await import("@/server/db");
    await resetPool("intake");
    for (const key of [
      "YULA_INTAKE_DATABASE_URL",
      "YULA_MAIL_DATABASE_URL",
      "YULA_PURGE_DATABASE_URL",
      "YULA_DATABASE_SCHEMA",
      "LEADS_ENABLED",
      "REQUEST_GATE_ENABLED",
    ]) {
      delete process.env[key];
    }
  });

  const perIpHour = GATE_RULES.leadIpHour.limit;

  it("answers the 4th lead from one IP in an hour with 429, the contact address and Retry-After", async () => {
    for (let i = 1; i <= perIpHour; i += 1) {
      expect((await post(lead(), "203.0.113.31")).status, `lead ${i}`).toBe(201);
    }
    const refused = await post(lead(), "203.0.113.31");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    const retry = Number(refused.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    expect((await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(perIpHour);
    expect((await post(lead(), "203.0.113.32")).status).toBe(201);
    const { rows } = await admin.query("SELECT t::text AS row FROM request_gate_buckets t");
    expect(rows.every((r) => !r.row.includes("203.0.113"))).toBe(true);
  });

  it("treats every address in one IPv6 /64 as the same client", async () => {
    const lan = (n: number) => `2001:db8:77:5:${n.toString(16)}::1`;
    for (let i = 1; i <= perIpHour; i += 1) expect((await post(lead(), lan(i))).status, `lead ${i}`).toBe(201);
    expect((await post(lead(), lan(99))).status).toBe(429);
    expect((await post(lead(), "2001:db8:77:6::1")).status).toBe(201);
  });

  it("cannot be dodged by forging forwarding headers: no platform IP means ONE shared anonymous bucket", async () => {
    const limit = GATE_RULES.leadAnonHour.limit;
    for (let i = 1; i <= limit; i += 1) {
      const res = await post(lead(), null, {
        "x-forwarded-for": `198.51.100.${i}`,
        "x-nf-client-connection-ip": `198.51.100.${100 + i}`,
      });
      expect(res.status, `lead ${i}`).toBe(201);
    }
    const refused = await post(lead(), null, { "x-forwarded-for": "198.51.100.250" });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited", contact: "support@yulalab.com" });
    const { rows } = await admin.query("SELECT scope FROM request_gate_buckets ORDER BY scope");
    expect(rows.map((r) => r.scope)).toEqual(["lead_anon_day", "lead_anon_hour"]);
    // ...and a visitor with a real platform address is not locked out by it.
    expect((await post(lead(), "203.0.113.40")).status).toBe(201);
  });

  it("survives a cold start: the in-memory limiter is gone, the counter is not", async () => {
    const { resetRateLimit } = await import("@/server/rate-limit");
    for (let i = 1; i <= perIpHour; i += 1) await post(lead(), "203.0.113.33");
    resetRateLimit(); // a fresh serverless instance
    expect((await post(lead(), "203.0.113.33")).status).toBe(429);
  });

  it("does not count a honeypot submission", async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await post(lead({ website: "http://spam" }), "203.0.113.34")).status).toBe(201);
    }
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
    for (let i = 1; i <= perIpHour; i += 1) expect((await post(lead(), "203.0.113.34")).status).toBe(201);
  });

  it("is a no-op while the flag is off", async () => {
    delete process.env.REQUEST_GATE_ENABLED;
    for (let i = 1; i <= 8; i += 1) expect((await post(lead(), "203.0.113.35")).status).toBe(201);
    expect((await admin.query("SELECT count(*)::int AS n FROM request_gate_buckets")).rows[0].n).toBe(0);
  });

  it("fails closed with 503 and stores no lead when the counter table is unreachable", async () => {
    await admin.query("ALTER TABLE request_gate_buckets RENAME TO request_gate_buckets_off");
    try {
      const res = await post(lead(), "203.0.113.36");
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "storage_unavailable" });
      expect((await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(0);
    } finally {
      await admin.query("ALTER TABLE request_gate_buckets_off RENAME TO request_gate_buckets");
    }
  });

  it("fails closed with 503 when the day's salt cannot be obtained", async () => {
    await admin.query("ALTER TABLE request_gate_salts RENAME TO request_gate_salts_off");
    try {
      const res = await post(lead(), "203.0.113.37");
      expect(res.status).toBe(503);
      expect((await admin.query("SELECT count(*)::int AS n FROM leads")).rows[0].n).toBe(0);
    } finally {
      await admin.query("ALTER TABLE request_gate_salts_off RENAME TO request_gate_salts");
    }
  });
});
