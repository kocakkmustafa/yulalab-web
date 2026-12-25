import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/events/route";
import { resetPool } from "@/server/db";
import { resetRateLimit } from "@/server/rate-limit";
import { resetTally } from "@/server/tally";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/* YL-092, migration 0027: the login for counting, and the places of a day. Several servers at once: tally-servers-db.test.ts. */
vi.setConfig({ testTimeout: 90_000 });
const S = "t_tally";
const DAY_LIMIT = 20_000;
const FILE = migrationText("0027_tally_login.sql");
let db: RoleDatabase;
let closing = false;
/** As many connections as the login may have. */
let tally: Pool;
const url = (user: string) => {
  const address = new URL(testDatabaseUrl(S));
  return Object.assign(address, { pathname: `/${S}_db`, username: user, password: "" }).toString();
};

beforeAll(async () => {
  db = await openRoleDatabase(S);
  tally = tolerateServerTermination(new Pool({ connectionString: url(db.role.tally), max: 8 }), () => closing);
}, 180_000);
afterAll(async () => {
  closing = true;
  await tally?.end();
  await db?.close();
});
beforeEach(async () => { await db.admin.query("DELETE FROM attributions; DELETE FROM visit_day_places"); });
afterEach(async () => {
  await resetPool("tally");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const INSERT = `INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, created_at, purge_at)
  VALUES (1, repeat('a', 64), 'home_view', 'tr', '/', $1, $1::timestamptz + interval '30 days')`;
/** 1: stored, 0: left out. */
const visit = async (at = new Date(), who: Pick<Pool, "query"> = tally) => (await who.query(INSERT, [at])).rowCount;
const stored = async () => (await db.admin.query("SELECT count(*)::int AS n FROM attributions")).rows[0].n as number;
const TODAY = "(now() AT TIME ZONE 'Europe/Istanbul')::date";
/** The day of today with room for `room` more visits, spread over the eight counters. */
const almostFull = (room: number) => db.admin.query(`INSERT INTO visit_day_places (day, place, stored, full_at)
  SELECT ${TODAY}, n, 2500 - left_over, CASE WHEN left_over = 0 THEN now() END FROM (SELECT n, $1::int / 8 + (n <= $1::int % 8)::int AS left_over FROM generate_series(1, 8) n) x`, [room]);
const full = async () => (await db.count.query("SELECT day::text, full_from FROM visit_full_days ORDER BY day")).rows;
const code = (work: Promise<unknown>) => work.then(() => "works", (error: { code?: string }) => error.code);

describe("the login", () => {
  it("adds visits and counts speeds of the running week; it reads no visit and reaches nothing else; the forms cannot count", async () => {
    expect(await visit()).toBe(1);
    for (const sql of ["SELECT 1 FROM attributions", "DELETE FROM attributions", "UPDATE attributions SET locale = 'en'", "SELECT 1 FROM leads", "INSERT INTO leads DEFAULT VALUES",
      "SELECT 1 FROM data_requests", "SELECT 1 FROM visit_day_places", "UPDATE visit_day_places SET stored = 0", "SELECT 1 FROM visit_full_days", "SELECT * FROM visit_totals(1)", "SELECT 1 FROM request_gate_buckets"]) {
      expect(await code(tally.query(sql)), sql).toBe("42501");
    }
    expect(await code(visit(new Date(), db.intake))).toBe("42501");
    expect(await code(db.intake.query("SELECT 1 FROM field_speed_counts"))).toBe("42501");
    expect(await code(db.intake.query("SELECT 1 FROM visit_day_places"))).toBe("42501");
  });

  it("the file refuses a login without a small limit, with more power, with another role or of another task, and changes nothing", async () => {
    const { tally: name, mail, viewowner } = db.role;
    const refused = async (make: string, undo: string, why: string | RegExp) => {
      await db.admin.query(make);
      await expect(db.apply(FILE), make).rejects.toThrow(why);
      await db.admin.query(undo);
    };
    for (const limit of [-1, 0, 11]) await refused(`ALTER ROLE ${name} CONNECTION LIMIT ${limit}`, `ALTER ROLE ${name} CONNECTION LIMIT 8`, "CONNECTION LIMIT from 1 to 10");
    for (const power of ["BYPASSRLS", "CREATEROLE", "CREATEDB"]) await refused(`ALTER ROLE ${name} ${power}`, `ALTER ROLE ${name} NO${power}`, "plain login of its own");
    await refused(`GRANT ${mail} TO ${name}`, `REVOKE ${mail} FROM ${name}`, "plain login of its own");
    await refused(`GRANT ${viewowner} TO ${name}`, `REVOKE ${viewowner} FROM ${name}`, "no member that acts with its rights");
    for (const other of ["intake", "mail", "purge", "count"] as const) {
      await expect(db.apply(`SELECT set_config('yulalab.tally_role', '${db.role[other]}', true); ${FILE}`), other).rejects.toThrow("plain login of its own");
    }
    await db.apply(FILE);
  });

  it("the file again keeps the counters, and gives the counting back after a rerun of 0022", async () => {
    await visit();
    await db.apply(FILE);
    expect((await db.admin.query("SELECT sum(stored)::int AS n FROM visit_day_places")).rows).toEqual([{ n: 1 }]);
    await db.apply(`SELECT set_config('yulalab.tally_role', '${db.role.intake}', true)`); // a setting alone changes nothing
    expect(await visit()).toBe(1);
  });
});

describe("the places of a day", () => {
  it("the number stands in one place", () => expect(FILE.match(/\b20[_,.]?000\b/g)).toEqual(["20000"]));

  it("240 visits at once with room for 80: 80 are stored, 160 are left out without an error, and the day holds exactly its limit", async () => {
    await almostFull(80);
    const answers = await Promise.all(Array.from({ length: 240 }, () => visit()));
    expect([answers.filter((n) => n === 1).length, answers.filter((n) => n === 0).length, await stored()]).toEqual([80, 160, 80]);
    expect((await db.admin.query("SELECT sum(stored)::int AS n, count(full_at)::int AS full FROM visit_day_places")).rows).toEqual([{ n: DAY_LIMIT, full: 8 }]);
  });

  it("the first visits of a day come at once: each is counted once and none is left out, thirty times", async () => {
    for (let round = 0; round < 30; round += 1) {
      await db.admin.query("DELETE FROM attributions; DELETE FROM visit_day_places");
      const answers = await Promise.all(Array.from({ length: 24 }, () => visit()));
      expect(answers.filter((n) => n !== 1), `round ${round}`).toEqual([]);
      expect((await db.admin.query("SELECT count(*)::int AS rows, sum(stored)::int AS n FROM visit_day_places")).rows).toEqual([{ rows: 8, n: 24 }]);
      expect(await stored()).toBe(24);
    }
  });

  it("room for 80 in one single counter: it is found by everybody who waits for it", async () => {
    await db.admin.query(`INSERT INTO visit_day_places (day, place, stored, full_at) SELECT ${TODAY}, n, CASE n WHEN 5 THEN 2420 ELSE 2500 END, CASE WHEN n <> 5 THEN now() END FROM generate_series(1, 8) n`);
    const answers = await Promise.all(Array.from({ length: 100 }, () => visit()));
    expect([answers.filter((n) => n === 1).length, await stored()]).toEqual([80, 80]);
  });

  it("eight visits under way do not wait for each other, and a visit that is not stored in the end gives its place back", async () => {
    await visit();
    const clients = await Promise.all(Array.from({ length: 8 }, () => tally.connect()));
    try {
      for (const client of clients) {
        await client.query("BEGIN; SET LOCAL lock_timeout = '1ms'");
        expect((await client.query(INSERT, [new Date()])).rowCount).toBe(1);
      }
      await Promise.all(clients.map((client, i) => client.query(i < 5 ? "ROLLBACK" : "COMMIT")));
    } finally {
      clients.forEach((client) => client.release());
    }
    expect([await stored(), (await db.admin.query("SELECT sum(stored)::int AS n FROM visit_day_places")).rows[0].n]).toEqual([4, 4]);
  });

  it.each([["COMMIT", 0], ["ROLLBACK", 1]] as const)("the last place, when its visit ends with %s: the one who waited stores %i", async (end, expected) => {
    await almostFull(1);
    const holder = await tally.connect();
    try {
      await holder.query("BEGIN");
      expect((await holder.query(INSERT, [new Date()])).rowCount).toBe(1);
      const waiting = visit();
      await vi.waitFor(async () => expect((await db.admin.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", [db.role.tally])).rowCount).toBe(1), { timeout: 10_000 });
      await holder.query(end);
      expect(await waiting).toBe(expected);
    } finally {
      holder.release();
    }
    expect(await stored()).toBe(1);
  });

  it("a full day ends at midnight in Istanbul, by itself", async () => {
    await almostFull(0);
    const { rows: [{ first, last }] } = await db.admin.query(`SELECT ${TODAY}::timestamp AT TIME ZONE 'Europe/Istanbul' AS first, ${TODAY}::timestamp AT TIME ZONE 'Europe/Istanbul' - interval '1 millisecond' AS last`);
    expect(await visit(first)).toBe(0);
    expect(await visit(last)).toBe(1); // still yesterday, which has room
    // The next midnight: as the database's owner of all, because the login may not date a visit ahead.
    expect(await visit(new Date(first.getTime() + 86_400_000 - 1), db.admin)).toBe(0);
    expect(await visit(new Date(first.getTime() + 86_400_000), db.admin)).toBe(1);
  });

  it("the first visit of a new day takes the counters away that are older than the report; deleted visits give no place back", async () => {
    await db.admin.query(`INSERT INTO visit_day_places (day, place) SELECT ${TODAY} - ago, 1 FROM unnest(ARRAY[1, 29, 31, 32, 90]) ago`);
    await visit();
    const days = await db.admin.query(`SELECT DISTINCT ${TODAY} - day AS ago FROM visit_day_places ORDER BY 1`);
    expect(days.rows.map((row) => row.ago)).toEqual([0, 1, 29, 31]);
    await db.admin.query("DELETE FROM visit_day_places");
    await almostFull(1);
    await visit();
    await db.admin.query("DELETE FROM attributions");
    expect(await visit()).toBe(0);
  });

  it("the login cannot fill the days before: a visit is at most 48 hours old when it is stored", async () => {
    expect(await visit(new Date(Date.now() - 47 * 3_600_000))).toBe(1);
    expect(await code(visit(new Date(Date.now() - 49 * 3_600_000)))).toBe("42501");
    expect(await code(visit(new Date(Date.now() + 16 * 60_000)))).toBe("42501");
  });

  it("the counters hold nothing about a visitor", async () => {
    const { rows } = await db.admin.query("SELECT attname, format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = 'visit_day_places'::regclass AND attnum > 0 ORDER BY attnum");
    expect(rows).toEqual([{ attname: "day", type: "date" }, { attname: "place", type: "smallint" }, { attname: "stored", type: "integer" }, { attname: "full_at", type: "timestamp with time zone" }]);
  });
});

describe("the report", () => {
  const script = async () => (await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/ops/visit-report.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, YULA_COUNT_DATABASE_URL: url(db.role.count).replace(/\?.*/, ""), YULA_DATABASE_SCHEMA: S },
  })).stdout;
  const text = async (sql: string) => (await db.admin.query(`SELECT (${sql})::text AS t`)).rows[0].t as string;

  it("a day is full with its last place, from that minute in Istanbul", async () => {
    await almostFull(2);
    await visit();
    expect(await full()).toEqual([]);
    await visit();
    const [{ day, full_from: from }] = await full();
    expect(day).toBe(await text(TODAY));
    // The minute may change between the visit and this question.
    expect(await text(`${TODAY} + '${from}'::time BETWEEN (now() AT TIME ZONE 'Europe/Istanbul') - interval '2 minutes' AND now() AT TIME ZONE 'Europe/Istanbul'`)).toBe("true");
  });

  it("says from when a day was full, gives no total for it, and leaves the other days as they are", async () => {
    await visit(new Date(Date.now() - 86_400_000));
    await visit();
    await db.admin.query(`UPDATE visit_day_places SET stored = 2500, full_at = (day + time '09:05' + place * interval '40 minutes 7 seconds') AT TIME ZONE 'Europe/Istanbul' WHERE day = ${TODAY}`);
    const [today, yesterday] = [await text(TODAY), await text(`${TODAY} - 1`)];
    const out = await script();
    expect(out).toContain(`\n${today}  full from 14:25, no total\n`);
    expect(out).toMatch(new RegExp(`^${today}    home_view +1 visits +1 messages until 14:25$`, "m"));
    expect(out).not.toMatch(new RegExp(`^${today}  any event`, "m"));
    expect(out).toMatch(new RegExp(`^${yesterday}  any event +1 visits +1 messages$`, "m"));
    expect(out).toContain("no total of the day");
  });

  it("a last place that was taken when the day was over makes no full day", async () => {
    await visit();
    await db.admin.query("UPDATE visit_day_places SET stored = 2500, full_at = (day + 1 + time '00:00:03') AT TIME ZONE 'Europe/Istanbul'");
    expect(await full()).toEqual([]);
    await db.admin.query("UPDATE visit_day_places SET full_at = (day + time '23:59:59') AT TIME ZONE 'Europe/Istanbul'");
    expect(await full()).toMatchObject([{ full_from: "23:59" }]);
  });
});

it("the route: a visit of a full day is answered like one that nobody counts, and leaves no line", async () => {
  for (const [name, value] of Object.entries({
    YULA_DATABASE_SCHEMA: S, YULA_TALLY_DATABASE_URL: url(db.role.tally), ATTRIBUTION_SECRET: "test-only-visits-0123456789", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", EVENTS_V2_ENABLED: "1",
  })) vi.stubEnv(name, value);
  // The eight connections of `tally` above stay open between two tests; the route needs one more.
  await db.admin.query(`ALTER ROLE ${db.role.tally} CONNECTION LIMIT 10`);
  resetRateLimit();
  resetTally();
  const log = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
  const send = async () => {
    const answer = await POST(new Request("https://yulalab.com/api/events", {
      method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com", cookie: "yula_count_visits=yes" },
      body: JSON.stringify({ v: 1, event: "home_view", locale: "tr", page: "/", session: "deadbeef".repeat(4) }),
    }));
    return [answer.status, await answer.text()];
  };
  await almostFull(1);
  expect(await send()).toEqual([202, JSON.stringify({ stored: true })]);
  expect(await send()).toEqual([204, ""]);
  expect(await stored()).toBe(1);
  for (const one of log) expect(one).not.toHaveBeenCalled();
});
