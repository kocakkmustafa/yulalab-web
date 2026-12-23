import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { completeDataRequest, completionProof, purgeDataRequestResidue } from "@/server/data-requests";
import { closeWithResult, purgeRequestProofs, REQUEST_RESULTS } from "@/server/request-proof";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-063: of a handled data request only its number, the day and the result stay, for three years to the day (migration 0025).
 * The file itself, in the order of a real roll-out and of the way back; the tests build on each other. Made-up data.
 * The rights of every role: tests/db-role-matrix.test.ts.
 */
const SCHEMA = "t_dp";
const PROOFS = migrationText("0025_data_request_proofs.sql");
const [F17, F18, QUOTA, SPEED] =
  ["0017_manual_purge_send_marker.sql", "0018_purge_ended_gate_rows.sql", "0021_mail_quota_hours.sql", "0022_field_speed_counts.sql"].map(migrationText);
const TODAY = "(now() AT TIME ZONE 'UTC')::date";
const SECRET = "proof-test-secret-not-real";
const env = { DATA_REQUEST_COMPLETION_SECRET: SECRET, DATA_REQUEST_COMPLETION_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString() };

let db: RoleDatabase;
beforeAll(async () => {
  db = await openRoleDatabase(SCHEMA, "0022_field_speed_counts.sql");
}, 180_000);
afterAll(async () => {
  await db?.close();
});

/** As the files say: one that found a table busy for 400 ms (PostgreSQL's own clean-up is enough) changed nothing and is run again. */
async function apply(text: string): Promise<void> {
  for (let left = 10; ; left -= 1) {
    try {
      return await db.apply(text);
    } catch (error) {
      if (left === 0 || (error as { code?: string }).code !== "55P03") throw error;
    }
  }
}

/** Definitions, rights, rules, triggers, comments and memberships, by name. */
const catalog = async () => (await db.admin.query(
  `SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
     SELECT concat_ws(' ', c.relname, pg_get_userbyid(c.relowner), c.relacl, c.relrowsecurity, c.relforcerowsecurity, c.reloptions, obj_description(c.oid, 'pg_class'),
                      CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END) AS line FROM pg_class c WHERE c.relnamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', a.attrelid::regclass, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attacl) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
                WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0
     UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
     UNION ALL SELECT concat_ws(' ', conrelid::regclass, conname, pg_get_constraintdef(oid)) FROM pg_constraint WHERE connamespace = $1::regnamespace
     UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
     UNION ALL SELECT concat_ws(' ', oid::regprocedure, proowner::regrole, proacl, prosrc, proconfig, prosecdef, obj_description(oid, 'pg_proc')) FROM pg_proc WHERE pronamespace = $1::regnamespace
     UNION ALL SELECT concat_ws(' ', roleid::regrole, member::regrole, admin_option, inherit_option, set_option) FROM pg_auth_members WHERE roleid = $2::regrole
     UNION ALL SELECT nspacl::text FROM pg_namespace WHERE oid = $1::regnamespace) x`, [SCHEMA, db.role.viewowner])).rows[0].all as string;

/** A verified, open request with every field a person or staff could fill. */
async function verified(): Promise<string> {
  const { rows } = await db.admin.query(
    `INSERT INTO data_requests (email, request_type, product, display_locale, verification_state, verification_queue_expires_at, purge_at, created_at)
     VALUES ('ada@example.test', 'delete', 'lifeos', 'tr', 'verified', now() + interval '30 days', now() + interval '30 days', now() - interval '1 minute') RETURNING id`);
  return rows[0].id;
}
const input = (requestId: string) => ({ requestId, assignedTo: "staff-1", product: "lifeos" as const, credential: SECRET });
const close = (requestId: string, result: (typeof REQUEST_RESULTS)[number]) =>
  closeWithResult(db.intake, result, (tx) => completeDataRequest(tx, input(requestId), { now: new Date(), env }));
/** Read as the document says: the table owner lifts the row rules for one transaction. */
const read = async (sql: string) => {
  const client = await db.owner.connect();
  try {
    await client.query("BEGIN; ALTER TABLE data_request_proofs NO FORCE ROW LEVEL SECURITY");
    return await client.query(sql);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
};
const proofs = async () => (await read(`SELECT request_number, closed_on = ${TODAY} AS today, result FROM data_request_proofs ORDER BY result`)).rows;
const isOpen = async (id: string) => (await db.admin.query("SELECT completed_at IS NULL AS open FROM data_requests WHERE id = $1", [id])).rows[0].open as boolean;
const count = async (where = "true") => (await db.admin.query(`SELECT count(*)::int AS n FROM data_request_proofs WHERE ${where}`)).rows[0].n as number;
const purge = async (dry: boolean, asOf = "now()") =>
  Number((await db.purge.query(`SELECT affected FROM purge_expired(${dry}, ${asOf}) WHERE target = 'data_request_proofs'`)).rows[0]?.affected);
const pending = async () => Number((await db.count.query(`SELECT affected FROM ${SCHEMA}.purge_pending_counts WHERE target = 'data_request_proofs'`)).rows[0]?.affected);

let base: string;
let applied: string;

describe("before the table exists and at the roll-out", () => {
  it("the new code closes a request without the table, and says that no proof was kept; the daily step has nothing to do", async () => {
    const id = await verified();
    expect(await close(id, "fulfilled")).toEqual({ completed: true, proof: false });
    expect(await isOpen(id)).toBe(false);
    expect(await purgeRequestProofs(db.purge, new Date())).toBeNull();
  });

  it("refuses a wrong place, a wrong role and no transaction, and leaves nothing behind", async () => {
    base = await catalog();
    await expect(db.apply(`SELECT set_config('yulalab.count_role', '', true); ${PROOFS}`)).rejects.toThrow("must name existing roles");
    await expect(db.apply(`SELECT set_config('yulalab.purge_role', '${db.role.mail}', true); ${PROOFS}`)).rejects.toThrow("does not name the role");
    await expect(db.apply(`SELECT set_config('yulalab.view_owner_role', '${db.role.count}', true); ${PROOFS}`)).rejects.toThrow("does not name the role");
    await expect(db.apply(`${F17}; ${F18}; ${QUOTA}; ${PROOFS}`)).rejects.toThrow("apply 0022 before 0025");
    await expect(db.apply(`CREATE TABLE data_request_proofs (request_number uuid); ${PROOFS}`)).rejects.toThrow("is not the table of 0025");
    await expect(db.apply(`${PROOFS}; SELECT 1 / 0`)).rejects.toThrow("division by zero");
    const client = await db.owner.connect();
    try {
      await client.query("SELECT set_config('yulalab.one_transaction_0025', 'on', true)");
      await expect(client.query(PROOFS.slice(PROOFS.indexOf("DO $mig$")))).rejects.toThrow("in one transaction");
    } finally {
      client.release(true);
    }
    expect(await catalog()).toBe(base);
  });

  it("does not wait long behind a request that is being written, then applies, and again without a change", async () => {
    const busy = await db.admin.connect();
    try {
      await busy.query("BEGIN; LOCK TABLE data_requests IN ROW EXCLUSIVE MODE");
      const began = Date.now();
      await expect(db.apply(PROOFS)).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - began).toBeLessThan(5_000);
    } finally {
      await busy.query("ROLLBACK");
      busy.release();
    }
    expect(await catalog()).toBe(base);
    await apply(PROOFS);
    applied = await catalog();
    await apply(PROOFS);
    expect(await catalog()).toBe(applied);
    // No right, rule, column or check that was there before is different; only the two views, the purge function and a trigger.
    const now = applied.split("\n");
    const gone = base.split("\n").filter((line) => !now.includes(line)).join("\n");
    expect(gone).not.toMatch(/^(attributions|leads|lead_consents|event_outbox|data_requests|request_gate_\w+|mail_\w+|field_speed_counts) /m);
    // 0021 and 0022 would bring back a purge that does not know the table: they stop.
    await expect(db.apply(QUOTA)).rejects.toThrow("apply 0020 before 0021");
    await expect(db.apply(SPEED)).rejects.toThrow("apply 0021 before 0022");
    expect(await catalog()).toBe(applied);
  });
});

describe("what stays", () => {
  beforeEach(() => db.admin.query("TRUNCATE data_requests, data_request_proofs CASCADE"));

  it("three fields and no more: the number, the day, one word of the list", async () => {
    const ids: string[] = [];
    for (const result of REQUEST_RESULTS) {
      const id = await verified();
      ids.push(id);
      expect(await close(id, result)).toEqual({ completed: true, proof: true });
    }
    const { rows, fields } = await read("SELECT * FROM data_request_proofs");
    expect(fields.map((field) => field.name)).toEqual(["request_number", "closed_on", "result"]);
    expect(rows).toHaveLength(4);
    // Nothing of the person and nothing of staff, in no shape.
    // The number is exactly the one of the request. It is random and can spell a name ("4a16-adab"), so the words are looked for beside it.
    expect(rows.map((row) => row.request_number as string).sort()).toEqual([...ids].sort());
    expect(JSON.stringify(rows.map((row) => ({ ...row, request_number: "" })))).not.toMatch(/ada|example|lifeos|staff|delete|[0-9a-f]{40}/i);
    expect(await proofs()).toEqual(REQUEST_RESULTS.map((result, i) => ({ request_number: ids[i], today: true, result })).sort((a, b) => (a.result < b.result ? -1 : 1)));
    // The request goes in its own time; the proof stays and leads to nothing.
    await db.admin.query("UPDATE data_requests SET created_at = now() - interval '31 days', purge_at = now() - interval '1 day'");
    await db.purge.query("SELECT * FROM purge_expired(false)");
    expect((await db.admin.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
    expect(await count()).toBe(4);
  });

  it("takes no other word: the request then stays open, and no proof is written", async () => {
    const id = await verified();
    for (const word of ["Ada asked by phone", "FULFILLED", "ada@example.test"]) {
      await expect(close(id, word as "refused"), word).rejects.toMatchObject({ code: "23514" });
    }
    expect([await isOpen(id), await count()]).toEqual([true, 0]);
  });

  it("the old code closes a request as before: the proof says that no result was stated", async () => {
    const id = await verified();
    expect(await completeDataRequest(db.intake, input(id), { now: new Date(), env })).toBe(true);
    expect(await proofs()).toEqual([{ request_number: id, today: true, result: "not_stated" }]);
    // A second call closes nothing and changes nothing, whatever result it brings.
    expect(await close(id, "refused")).toEqual({ completed: false, proof: false });
    expect(await proofs()).toEqual([{ request_number: id, today: true, result: "not_stated" }]);
  });

  it("a result never reaches the next request on the same connection", async () => {
    const [first, second] = [await verified(), await verified()];
    const client = await db.intake.connect();
    try {
      const one = { connect: async () => Object.assign(Object.create(client), { query: client.query.bind(client), release: () => undefined }) };
      await closeWithResult(one as never, "refused", (tx) => completeDataRequest(tx, input(first), { now: new Date(), env }));
      expect(await completeDataRequest(client, input(second), { now: new Date(), env })).toBe(true);
    } finally {
      client.release();
    }
    expect((await proofs()).map((row) => [row.request_number, row.result])).toEqual([[second, "not_stated"], [first, "refused"]]);
  });

  it("a request that is never closed leaves none: waiting, expired, open for too long, wrong credential, wrong product", async () => {
    const id = await verified();
    await db.admin.query(
      `INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
       VALUES ('eve@example.test', 'delete', 'pending', repeat('b', 64), 'k1', now() - interval '1 day', now() + interval '20 days', now() - interval '10 days')`);
    await db.admin.query("INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'data_request_verification', id, '{}' FROM data_requests WHERE verification_state = 'pending'");
    const connect = vi.spyOn(db.intake, "connect");
    await expect(closeWithResult(db.intake, "fulfilled", (tx) => completeDataRequest(tx, { ...input(id), credential: "wrong" }, { now: new Date(), env }))).rejects.toThrow("refused");
    expect(connect).not.toHaveBeenCalled(); // a wrong credential costs no connection
    connect.mockRestore();
    expect(await closeWithResult(db.intake, "fulfilled", (tx) => completeDataRequest(tx, { ...input(id), product: "motion" }, { now: new Date(), env })))
      .toEqual({ completed: false, proof: false });
    await db.admin.query("UPDATE data_requests SET created_at = now() - interval '91 days', purge_at = now() - interval '61 days' WHERE id = $1", [id]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); // the fixed line about a mail that never left
    await purgeDataRequestResidue(db.purge, new Date());
    log.mockRestore();
    expect((await db.admin.query("SELECT verification_state AS s FROM data_requests")).rows).toEqual([{ s: "expired" }]);
    expect(await count()).toBe(0);
  });

  it("one failed query inside does not end the closing (the code may try another way), a failed closing leaves nothing", async () => {
    const id = await verified();
    const answer = await closeWithResult(db.intake, "nothing_held", async (tx) => {
      await expect(tx.query("SELECT no_such_function()")).rejects.toMatchObject({ code: "42883" });
      return completeDataRequest(tx, input(id), { now: new Date(), env });
    });
    expect(answer).toEqual({ completed: true, proof: true });
    expect(await proofs()).toEqual([{ request_number: id, today: true, result: "nothing_held" }]);
    const other = await verified();
    await expect(closeWithResult(db.intake, "fulfilled", async (tx) => {
      await completeDataRequest(tx, input(other), { now: new Date(), env });
      throw new Error("after the write");
    })).rejects.toThrow("after the write");
    expect([await isOpen(other), await count()]).toEqual([true, 1]);
  });

  it("nobody writes, changes or reads a proof beside it", async () => {
    await close(await verified(), "fulfilled");
    const write = `INSERT INTO data_request_proofs VALUES (gen_random_uuid(), ${TODAY}, 'fulfilled')`;
    for (const sql of [write, "UPDATE data_request_proofs SET result = 'refused'", "SELECT request_number FROM data_request_proofs"]) {
      for (const role of ["intake", "mail", "purge", "count"] as const) {
        await expect(db[role].query(sql.replaceAll("data_request_proofs", `${SCHEMA}.data_request_proofs`)), `${role}: ${sql}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    // The table owner under the row rules: adding is refused, and it finds no row to read, change or delete.
    await expect(db.owner.query(write)).rejects.toMatchObject({ code: "42501" });
    expect((await db.owner.query("SELECT 1 FROM data_request_proofs")).rowCount).toBe(0);
    expect((await db.owner.query("UPDATE data_request_proofs SET result = 'refused'")).rowCount).toBe(0);
    expect((await db.owner.query("DELETE FROM data_request_proofs")).rowCount).toBe(0);
    expect((await proofs()).map((row) => row.result)).toEqual(["fulfilled"]);
  });
});

describe("three years, to the day", () => {
  /** Closed so many days after the day three years ago: 0 is due today, 1 tomorrow. */
  const seed = async () => {
    await db.admin.query("TRUNCATE data_requests, data_request_proofs CASCADE");
    await db.admin.query(`INSERT INTO data_request_proofs SELECT gen_random_uuid(), (${TODAY} - interval '3 years')::date + d, 'fulfilled' FROM unnest(ARRAY[-400, -1, 0, 1, 2, 700]) d`);
  };
  const YOUNGER = `closed_on > (${TODAY} - interval '3 years')::date`;

  it("the hand-run function: the count, the view and the deletion agree, a second run finds nothing, no clock deletes early", async () => {
    await seed();
    const due = await count(`closed_on + interval '3 years' <= ${TODAY}`);
    expect(due).toBeGreaterThanOrEqual(3); // four on a 28 February that ends a leap day too
    expect([await purge(true), await pending()]).toEqual([due, due]);
    expect(await purge(true, "now() + interval '10 years'")).toBe(6); // a forecast
    expect(await purge(false, "now() + interval '4 minutes'")).toBe(due);
    expect([await purge(false), await purge(true), await pending()]).toEqual([0, 0, 0]);
    expect([await count(), await count(YOUNGER)]).toEqual([6 - due, 6 - due]);
  });

  it("the daily route's step: the same rows, twice, with a clock ahead or behind", async () => {
    await seed();
    const due = await count(`closed_on + interval '3 years' <= ${TODAY}`);
    expect(await purgeRequestProofs(db.purge, new Date(Date.now() - 2 * 86_400_000))).toBeLessThan(due);
    await seed();
    expect(await purgeRequestProofs(db.purge, new Date(Date.now() + 9 * 365 * 86_400_000))).toBe(due);
    expect(await purgeRequestProofs(db.purge, new Date())).toBe(0);
    expect(await count(YOUNGER)).toBe(6 - due);
    // The role itself reaches no younger row, whatever it writes.
    expect((await db.purge.query("DELETE FROM data_request_proofs")).rowCount).toBe(0);
  });

  it("a leap day ends on 28 February, any other day on its own date", async () => {
    await db.admin.query("TRUNCATE data_request_proofs");
    await db.admin.query("INSERT INTO data_request_proofs VALUES (gen_random_uuid(), '2028-02-29', 'refused'), (gen_random_uuid(), '2027-12-22', 'refused')");
    const due = async (at: string) => purge(true, `'${at}'::timestamptz`);
    expect([await due("2030-12-21T23:59:59Z"), await due("2030-12-22T00:00:00Z")]).toEqual([0, 1]);
    expect([await due("2031-02-27T23:59:59Z"), await due("2031-02-28T00:00:00Z")]).toEqual([1, 2]);
  });
});

describe("the way back", () => {
  /** The rollback as the header of the file says it. */
  const steps = (sql: string) => [...sql.matchAll(/^-- {3}((?:DROP|SET LOCAL) .*;)$/gm)].map((match) => match[1]);

  it("the steps of the header take everything back; requests are closed as before, and the file applies again to the same end", async () => {
    const [timeout, trigger, fn, table, ...more] = steps(PROOFS);
    expect([timeout, trigger, fn, table, ...more]).toEqual(["SET LOCAL lock_timeout = '400ms';", "DROP TRIGGER data_requests_keep_proof ON data_requests;",
      "DROP FUNCTION keep_data_request_proof();", "DROP TABLE data_request_proofs;"]);
    await expect(db.apply(`${trigger} ${fn} ${table}`)).rejects.toThrow("other objects depend on it"); // never first, never with CASCADE
    await apply([timeout, trigger, F17, F18, QUOTA, SPEED, fn, table].join("\n"));
    const names = (text: string) => text.split("\n").filter((line) => /data_request_proof|keep_/.test(line) && !line.includes("('data_request_proofs'::text)) t(target)"));
    expect(names(await catalog())).toEqual([]);
    expect([await purge(true), await pending()]).toEqual([NaN, 0]);
    const id = await verified();
    expect(await completeDataRequest(db.intake, input(id), { now: new Date(), env })).toBe(true);
    expect(await purgeRequestProofs(db.purge, new Date())).toBeNull();
    await apply(PROOFS);
    expect(await catalog()).toBe(applied);
  });
});

describe("with the functions of 0023, applied after 0025", () => {
  const F23 = migrationText("0023_data_request_functions.sql");
  /** What the second step of 0023 takes from the form role. */
  const secondStep = () => `REVOKE UPDATE (assigned_to, completed_at, verification_state, verification_token_hash) ON data_requests FROM ${db.role.intake}`;
  /** The day and the word of one request; every closing leaves exactly one row. */
  const proofOf = async (id: string) => (await proofs()).filter((row) => row.request_number === id).map((row) => [row.today, row.result]);

  it("no stored key: the older statement closes, and the proof is written with and without a result", async () => {
    await apply(F23);
    await apply(PROOFS); // again behind it: no refusal, nothing taken away
    const [told, untold] = [await verified(), await verified()];
    expect(await close(told, "partly_fulfilled")).toEqual({ completed: true, proof: true });
    expect(await completeDataRequest(db.intake, input(untold), { now: new Date(), env })).toBe(true);
    expect([await proofOf(told), await proofOf(untold)]).toEqual([[[true, "partly_fulfilled"]], [[true, "not_stated"]]]);
  });

  it("a stored key: complete_data_request() closes, also when the form role may no longer change a request, and the proof is the same", async () => {
    const digest = createHash("sha256").update(completionProof(SECRET)).digest("hex");
    await db.admin.query("INSERT INTO data_request_completion_key (proof_sha256, expires_at) VALUES ($1, now() + interval '1 hour')", [digest]);
    await apply(secondStep());
    const [told, untold] = [await verified(), await verified()];
    expect(await close(told, "refused")).toEqual({ completed: true, proof: true });
    expect(await completeDataRequest(db.intake, input(untold), { now: new Date(), env })).toBe(true);
    expect([await proofOf(told), await proofOf(untold)]).toEqual([[[true, "refused"]], [[true, "not_stated"]]]);
    // Closing again through the function writes nothing more.
    expect(await close(told, "fulfilled")).toEqual({ completed: false, proof: false });
    expect(await proofOf(told)).toEqual([[true, "refused"]]);
  });

  it("0020 again: the whole way of the header brings everything back, 0021 straight after it does not", async () => {
    const F20 = migrationText("0020_narrow_database_rights.sql");
    // The order of the names inside one list of rights says nothing.
    const sorted = async () => (await catalog()).replace(/\{([^{}\n]*=[^{}\n]*)\}/g, (_, list: string) => `{${list.split(",").sort().join(",")}}`);
    const before = await sorted();
    await expect(db.apply(`${F20}; ${QUOTA}`)).rejects.toThrow("apply 0020 before 0021");
    for (const file of [F20, F17, F18, QUOTA, SPEED, F23, secondStep(), PROOFS]) await apply(file);
    expect(await sorted()).toBe(before);
  });
});
