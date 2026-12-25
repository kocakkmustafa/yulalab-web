import "./helpers/sender-sendgrid";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { completionProof } from "@/server/data-requests";
import { hashDataRequestToken } from "@/server/data-request-token";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { STILL_OPEN } from "./helpers/db-role-matrix";
import { type Answer, changed, CREDENTIAL, json, linkToken, mailedLink, raceDatabase, rowLock } from "./helpers/request-races";

/**
 * YL-052f: migration 0023 and its second step, on a database with every migration, the real roles and the real routes. The
 * blocks run in the order of a release and each leaves the database in the state the next one starts from: 0023 without a key,
 * 0023 with a key, the second step, the second step taken back, 0023 taken back, 0023 again. "The old code" is the two
 * statements the site sent before 0023; "the new code" is this repository.
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });
const S = "t_rf";
const { blocked, holding, instance, logged, request, sql, state } = raceDatabase(S);
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const MIGRATION = read("db/migrations/0023_data_request_functions.sql");
const SECOND = "second-step-0023-request-rights.sql";
const LOGINS = ["owner", "intake", "mail", "purge", "count"] as const;
type Login = (typeof LOGINS)[number];

const url = (login?: Login) => {
  const parsed = new URL(testDatabaseUrl(S));
  parsed.pathname = `/${S}_db`;
  parsed.searchParams.delete("options");
  if (login) Object.assign(parsed, { username: `${S}_${login}`, password: "" });
  return parsed.toString();
};
/** One connection of that login; the result, or the code of the refusal. Every statement stands alone. */
async function as(login: Login, ...statements: Array<string | [string, unknown[]]>): Promise<unknown[]> {
  const client = new Client({ connectionString: url(login) });
  await client.connect();
  const out: unknown[] = [];
  try {
    await client.query(`SET search_path = ${S}`);
    for (const statement of statements) {
      const [text, values] = typeof statement === "string" ? [statement, undefined] : statement;
      out.push(await client.query(text, values).then(
        (r) => (r.fields?.length === 1 && r.rows.length === 1 ? Object.values(r.rows[0])[0] : r.rowCount),
        (e: { code?: string; message: string }) => {
          expect(e.message).not.toMatch(/@example|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-/);
          return e.code;
        }));
    }
  } finally {
    await client.end();
  }
  return out;
}
function psql(file: string, vars: Record<string, string>, env: Record<string, string> = {}, options = "") {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|DATA_REQUEST_)/.test(name)));
  const run = spawnSync("psql", [url("owner"), "--no-psqlrc", "-q", ...Object.entries({ schema: S, ...vars }).map(([k, v]) => `--set=${k}=${v}`),
    "--file", path.join(ROOT, "db/operations", file)], { encoding: "utf8", cwd: ROOT, timeout: 60_000, env: { ...clean, ...env, PGOPTIONS: options } as unknown as NodeJS.ProcessEnv });
  return { status: run.status, text: run.stdout + run.stderr };
}
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const setKey = (credential: string, expires = later(1)) => psql("set-completion-key.sql", { expires_at: expires }, { DATA_REQUEST_COMPLETION_SECRET: credential });
const secondStep = (confirm = "new-code-is-live-and-read-back") => psql(SECOND, { intake_role: `${S}_intake`, confirm });
/** The SQL written in a header, as the operator copies it. */
const wayBack = (text: string) => [...text.matchAll(/^-- {3}((?:SET LOCAL|LOCK TABLE|DROP|REVOKE|GRANT) .*;)$/gm)].map((m) => m[1]).join("\n")
  .replaceAll("<intake role>", `${S}_intake`).replaceAll("<view owner role>", `${S}_viewowner`);
const SETTINGS = ["intake", "mail", "purge", "count", "view_owner"].map((name) =>
  `SELECT set_config('yulalab.${name}_role', '${S}_${name.replace("_", "")}', true);`).join("\n");
/** As the table owner in one transaction; the view-owner membership is given for it and taken back, as at a release. */
async function asOwner(text: string) {
  await sql(`GRANT ${S}_viewowner TO ${S}_owner WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const client = new Client({ connectionString: url("owner") });
  await client.connect();
  try {
    await client.query(`BEGIN; SET LOCAL search_path = ${S}; ${SETTINGS}`);
    await client.query(`${text}; COMMIT`);
  } finally {
    await client.end();
    await sql(`REVOKE ${S}_viewowner FROM ${S}_owner`);
  }
}
/** Rights, row rules and functions, whatever their order or number inside PostgreSQL. */
const rights = async () => (await sql<{ all: string }>(`SELECT string_agg(line, E'\\n' ORDER BY line COLLATE "C") AS all FROM (
    SELECT concat_ws(' ', c.relname, '-', acl.grantee::regrole, acl.privilege_type) AS line FROM pg_class c, aclexplode(c.relacl) acl WHERE c.relnamespace = $1::regnamespace
    UNION ALL SELECT concat_ws(' ', c.relname, a.attname, acl.grantee::regrole, acl.privilege_type) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid, aclexplode(a.attacl) acl WHERE c.relnamespace = $1::regnamespace
    UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::regrole[], pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
    UNION ALL SELECT concat_ws(' ', n.nspname, acl.grantee::regrole, acl.privilege_type) FROM pg_namespace n, aclexplode(n.nspacl) acl WHERE n.oid = $1::regnamespace
    UNION ALL SELECT concat_ws(' ', oid::regprocedure, proowner::regrole, prosecdef, proconfig, proacl, prosrc) FROM pg_proc WHERE pronamespace = $1::regnamespace) x`, [S]))[0].all;

/** What the site sent before 0023; `bare`: the release before YL-063, whose note names no product. */
const oldVerify = (token: string, bare = false): [string, unknown[]] => [`WITH spent AS (
     UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL
      WHERE verification_token_hash = $1 AND verification_state = 'pending' AND verification_sent_at IS NOT NULL AND verification_expires_at > $2
      RETURNING id, to_jsonb(data_requests)->>'product' AS product
   ), notice AS (
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
     SELECT 'data_request_staff_notice', id, ${bare ? "'{}'::jsonb" : "jsonb_strip_nulls(jsonb_build_object('product', product))"}, $2 FROM spent ON CONFLICT DO NOTHING RETURNING 1
   ) SELECT count(*)::int FROM spent`, [hashDataRequestToken(token), new Date()]];
const oldComplete = (id: string, product: string | null = null): [string, unknown[]] => [`UPDATE data_requests SET completed_at = $3, assigned_to = $2
    WHERE id = $1 AND verification_state = 'verified' AND completed_at IS NULL AND created_at <= $3 AND product IS NOT DISTINCT FROM $4 RETURNING 1`,
[id, "staff-1", new Date(), product]];
const verify = (token: string): [string, unknown[]] => ["SELECT verify_data_request($1)", [token]];
const complete = (id: string, proof: string | null = completionProof(CREDENTIAL), product: string | null = null, staff = "staff-1"): [string, unknown[]] =>
  ["SELECT complete_data_request($1, $2, $3, $4)", [id, staff, product, proof]];

const row = async (id: string) => (await sql("SELECT verification_state AS state, verification_token_hash IS NULL AS spent, completed_at IS NOT NULL AS completed, assigned_to AS staff FROM data_requests WHERE id = $1", [id]))[0];
const OPEN = { state: "verified", spent: true, completed: false, staff: null };
const DONE = { ...OPEN, completed: true, staff: "staff-1" };
const notes = async (id: string) => (await sql<{ p: unknown }>("SELECT payload_json AS p FROM event_outbox WHERE event_type = 'data_request_staff_notice' AND aggregate_id = $1", [id])).map((r) => r.p);

/** The whole way of one request through the site: link, note with product, link again, completion, completion again. */
async function siteWorks() {
  const server = await instance();
  const filed = await server.post({ email: "eve@example.test", requestType: "delete", product: "motion", locale: "en" });
  expect(filed.status, logged.join("|")).toBe(202);
  const [{ id }] = await sql<{ id: string }>("SELECT id FROM data_requests WHERE email = 'eve@example.test'");
  expect(json(await server.post({ token: mailedLink(id, "eve@example.test") }))).toEqual({ verified: false }); // its mail has not left yet
  expect((await server.mail()).status).toBe(200);
  expect(json(await server.post({ token: mailedLink(id, "eve@example.test") }))).toEqual({ verified: true });
  expect(json(await server.post({ token: mailedLink(id, "eve@example.test") }))).toEqual({ verified: false });
  expect([await row(id), await notes(id)]).toEqual([OPEN, [{ product: "motion" }]]);
  expect(json(await server.complete(id, "lifeos"))).toEqual({ completed: false });
  expect((await server.complete(id, "motion", "a-wrong-credential-of-some-length")).status).toBe(401);
  expect(await row(id)).toEqual(OPEN);
  expect(json(await server.complete(id, "motion"))).toEqual({ completed: true });
  expect(json(await server.complete(id, "motion"))).toEqual({ completed: false });
  expect(await row(id)).toEqual(DONE);
}
/** Both start behind one lock, the first in the queue goes first. */
async function race(id: string, first: () => Promise<unknown>, second: () => Promise<unknown>) {
  let answers: Array<Promise<unknown>> = [];
  await holding(rowLock(id), async () => {
    answers = [first()];
    await blocked("intake", 1);
    answers.push(second());
    await blocked("intake", 2);
  });
  return Promise.all(answers);
}
const body = (answer: unknown) => json(answer as Answer);

beforeAll(async () => {
  // The helper switches the guard of 0020 off, because its tests move the site's clock. These do not: it is on, as in production.
  await sql("ALTER TABLE data_requests ENABLE TRIGGER data_requests_guard");
});
let before0023: string;
beforeEach(() => expect(logged).toEqual([]));

describe("0023 is there, the site runs the old or the new code, no key is stored", () => {
  it("the new code does the whole way", siteWorks);

  it("the old code does the whole way", async () => {
    const id = await request("sent", { product: "lifeos" });
    expect(await as("intake", oldVerify(linkToken(id)), oldVerify(linkToken(id)))).toEqual([1, 0]);
    expect([await row(id), await notes(id)]).toEqual([OPEN, [{ product: "lifeos" }]]);
    expect(await as("intake", oldComplete(id, "motion"), oldComplete(id, "lifeos"), oldComplete(id, "lifeos"))).toEqual([0, 1, 0]);
    expect(await row(id)).toEqual(DONE);
    const earlier = await request("sent", { product: "lifeos" });
    expect(await as("intake", oldVerify(linkToken(earlier), true))).toEqual([1]);
    expect([await row(earlier), await notes(earlier)]).toEqual([OPEN, [{}]]);
  });

  it.each(["old", "new"])("both at once on one link and on one completion, the %s code first: one proof, one note, one completion", async (first) => {
    const server = await instance();
    await server.post({ token: mailedLink(randomUUID()) }); // its connection is open
    const id = await request("sent");
    const pair = <T>(old: () => Promise<T>, now: () => Promise<T>) => (first === "old" ? [old, now] : [now, old]) as [() => Promise<T>, () => Promise<T>];
    const links = await race(id, ...pair<unknown>(async () => ({ verified: (await as("intake", oldVerify(linkToken(id))))[0] === 1 }), async () => json(await server.post({ token: mailedLink(id) }))));
    expect(links).toEqual([{ verified: true }, { verified: false }]);
    expect([await row(id), await notes(id)]).toEqual([OPEN, [{}]]);
    const ends = await race(id, ...pair<unknown>(async () => ({ completed: (await as("intake", oldComplete(id)))[0] === 1 }), async () => json(await server.complete(id))));
    expect(ends).toEqual([{ completed: true }, { completed: false }]);
    expect(await row(id)).toEqual(DONE);
  });

  it("without a key the function completes nothing and says so", async () => {
    const id = await request("verified");
    expect(await as("intake", complete(id))).toEqual(["no_key"]);
    expect(await row(id)).toEqual(OPEN);
  });
});

describe("the key", () => {
  const LONG = "0123456789abcdef-test-only-credential";
  it("is stored by the written operation: a digest of the proof, never the credential or the proof; replaced, not added", async () => {
    for (const credential of [CREDENTIAL, LONG]) {
      const run = setKey(credential);
      expect(run).toEqual({ status: 0, text: expect.stringMatching(/^stored: the completion key ends /) });
      const stored = await sql<{ proof_sha256: string }>("SELECT proof_sha256 FROM data_request_completion_key");
      expect(stored).toEqual([{ proof_sha256: hashDataRequestToken(completionProof(credential)) }]);
      for (const secret of [credential, completionProof(credential), stored[0].proof_sha256]) expect(run.text).not.toContain(secret);
    }
  });

  it("is refused, and the stored one stays: no value, a short, simple or padded one, an end that is past or not UTC", async () => {
    const before = await sql("SELECT * FROM data_request_completion_key");
    for (const [credential, expires] of [["", later(1)], ["short", later(1)], ["a".repeat(40), later(1)], [` ${LONG}`, later(1)], [LONG, later(-1)], [LONG, "2099-01-01"], [LONG, "infinity"]]) {
      const run = setKey(credential, expires);
      expect(run.status, `${credential.length} ${expires}`).toBe(3);
      if (credential.length > 5) expect(run.text).not.toContain(credential.trim());
    }
    expect(await sql("SELECT * FROM data_request_completion_key")).toEqual(before);
    await expect(sql("INSERT INTO data_request_completion_key VALUES (false, repeat('a', 64), now())")).rejects.toMatchObject({ code: "23514" });
    await expect(sql("UPDATE data_request_completion_key SET proof_sha256 = 'readable'")).rejects.toMatchObject({ code: "23514" });
  });

  it("no login reads or changes it, and the owner of the table sees nothing", async () => {
    for (const login of LOGINS) {
      expect(await as(login, "SELECT count(*)::int FROM data_request_completion_key", "UPDATE data_request_completion_key SET expires_at = now()", "DELETE FROM data_request_completion_key"), login)
        .toEqual(login === "owner" ? [0, 0, 0] : ["42501", "42501", "42501"]);
    }
  });

  it("with another key than the site's, or an ended one, the site answers 401 and nothing is completed", async () => {
    const server = await instance();
    const id = await request("verified");
    const refused = await server.complete(id); // LONG is stored
    expect(refused).toMatchObject({ status: 401, text: '{"error":"unauthorized"}' });
    expect(setKey(CREDENTIAL).status).toBe(0);
    const close = [...read("db/operations/set-completion-key.sql").matchAll(/^-- {3}((?:BEGIN|ALTER|UPDATE|COMMIT).*;)$/gm)].map((m) => m[1]);
    expect(close).toHaveLength(5);
    expect(await as("owner", ...close)).toContainEqual(expect.any(Date)); // the row it has to print
    expect(await server.complete(id)).toEqual(refused);
    expect(await server.complete("00000000-0000-4000-8000-000000000000")).toEqual(refused); // says nothing about the request
    expect(await row(id)).toEqual(OPEN);
    expect(setKey(CREDENTIAL).status).toBe(0);
    expect(json(await server.complete(id))).toEqual({ completed: true });
  });

  it("a transaction held open does not outlive the key: ended or replaced since, it is refused", async () => {
    const id = await request("verified");
    for (const change of ["UPDATE data_request_completion_key SET expires_at = clock_timestamp()", "UPDATE data_request_completion_key SET proof_sha256 = repeat('0', 64)"]) {
      for (const level of ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]) {
        expect(setKey(CREDENTIAL).status).toBe(0);
        const held = new Client({ connectionString: url("intake") });
        await held.connect();
        try {
          await held.query(`SET search_path = ${S}; BEGIN ISOLATION LEVEL ${level}; SELECT count(*) FROM data_requests`);
          await sql(change);
          expect((await held.query(...complete(id))).rows, `${level}: ${change}`).toEqual([{ complete_data_request: "refused" }]);
        } finally {
          await held.end();
        }
      }
    }
    expect(await row(id)).toEqual(OPEN);
    expect(setKey(CREDENTIAL).status).toBe(0);
  });

  it("a transaction held open does not outlive the link", async () => {
    const id = await request("sent");
    const held = new Client({ connectionString: url("intake") });
    await held.connect();
    try {
      await sql("ALTER TABLE data_requests DISABLE TRIGGER data_requests_guard");
      await sql("UPDATE data_requests SET verification_expires_at = clock_timestamp() + interval '2 seconds' WHERE id = $1", [id]);
      await sql("ALTER TABLE data_requests ENABLE TRIGGER data_requests_guard");
      await held.query(`SET search_path = ${S}; BEGIN; SELECT pg_sleep(2.5)`);
      expect((await held.query(...verify(linkToken(id)))).rows).toEqual([{ verify_data_request: false }]);
    } finally {
      await held.end();
    }
    expect(await row(id)).toMatchObject({ state: "pending", spent: false });
  });

  it("running 0023 again changes no right and keeps the key", async () => {
    const [before, key] = [await rights(), await sql("SELECT * FROM data_request_completion_key")];
    await asOwner(MIGRATION);
    expect([await rights(), await sql("SELECT * FROM data_request_completion_key")]).toEqual([before, key]);
  });
});

describe("what the functions answer and change", () => {
  it("a link: only a sent, running one, once; every other answer is the same and nothing moves", async () => {
    const waiting = await request("queued");
    const ended = await request("sent");
    await sql("UPDATE data_requests SET verification_sent_at = now() - interval '25 hours', verification_expires_at = now() - interval '1 minute' WHERE id = $1", [ended]);
    const before = await state();
    const [hash] = await sql<{ h: string }>("SELECT verification_token_hash AS h FROM data_requests WHERE id = $1", [waiting]);
    expect(await as("intake", verify(linkToken(waiting)), verify(linkToken(ended)), verify(linkToken(await request("verified"))), verify("f".repeat(64)), verify(hash.h), verify(""),
      ["SELECT verify_data_request($1)", [null]])).toEqual(Array(7).fill(false));
    const server = await instance();
    const answers = [await server.post({ token: mailedLink(ended) }), await server.post({ token: "e".repeat(64) })];
    expect(answers[0]).toEqual(answers[1]);
    const after = await state();
    expect(after.event_outbox.filter((line) => line.includes("staff_notice"))).toEqual([]);
    expect(before.data_requests.every((line) => after.data_requests.includes(line))).toBe(true);
  });

  it("the caller's own settings change nothing: search path, time zone, row security", async () => {
    const id = await request("sent");
    expect(await as("intake", "SET search_path = pg_temp, public", "SET TimeZone = 'Pacific/Kiritimati'", [`SELECT ${S}.verify_data_request($1)`, [linkToken(id)]])).toEqual([null, null, true]);
    const other = await request("sent");
    expect(await as("intake", "SET row_security = off", verify(linkToken(other)))).toEqual([null, "42501"]); // an error, not a way past the rules
    expect((await row(other)).state).toBe("pending");
  });

  it("a completion: only a proven, open request of the named product, by an internal id", async () => {
    const [open, done, waiting] = [await request("verified", { product: "lifeos" }), await request("completed"), await request("sent")];
    const before = await state();
    const proof = completionProof(CREDENTIAL);
    expect(await as("intake",
      complete(open), complete(open, proof, "motion"), complete(open, proof, "lifeos", "ada@example.test"), complete(open, proof, "lifeos", ""),
      complete(done), complete(waiting), complete("00000000-0000-4000-8000-000000000000"),
      ["SELECT complete_data_request($1, NULL, 'lifeos', $2)", [open, proof]],
    )).toEqual(Array(8).fill("not_completed"));
    expect(await as("intake", ...[null, "", CREDENTIAL, hashDataRequestToken(proof), proof.toUpperCase()].map((wrong) => complete(open, wrong, "lifeos")))).toEqual(Array(5).fill("refused"));
    expect(changed(before, await state())).toEqual([]);
    expect(await as("intake", complete(open, proof, "lifeos"))).toEqual(["completed"]);
    expect(changed(before, await state())).toEqual(["data_request_proofs", "data_requests"]); // the proof of 0025: number, day, result
  });

  it("only the form role may call them", async () => {
    for (const login of LOGINS.filter((name) => name !== "intake")) expect(await as(login, verify("f".repeat(64)), complete("00000000-0000-4000-8000-000000000000")), login).toEqual(["42501", "42501"]);
  });
});

describe("the second step", () => {
  it("is refused without the written word, and nothing changes", async () => {
    const before = await rights();
    for (const confirm of ["", "yes"]) expect(secondStep(confirm)).toEqual({ status: 3, text: expect.stringContaining("refused, nothing changed") });
    expect(psql(SECOND, { intake_role: `${S}_mail`, confirm: "new-code-is-live-and-read-back" })).toEqual({ status: 3, text: expect.stringContaining("does not name the form role") });
    const reader = new Client({ connectionString: url() });
    await reader.connect();
    try {
      await reader.query(`BEGIN; SELECT 1 FROM ${S}.data_requests`);
      expect(secondStep()).toEqual({ status: 3, text: expect.stringContaining("lock timeout") });
    } finally {
      await reader.end();
    }
    expect(await rights()).toBe(before);
  });

  it("takes exactly the UPDATE of the form role and its way to queue the staff note; twice is the same", async () => {
    const before = (await rights()).split("\n");
    expect(secondStep()).toEqual({ status: 0, text: expect.stringMatching(/^done: .* Completion key: stored, ends /) });
    const after = await rights();
    const lines = after.split("\n");
    expect(before.filter((line) => !lines.includes(line))).toEqual(["assigned_to", "completed_at", "verification_state", "verification_token_hash"].map((c) => `data_requests ${c} ${S}_intake UPDATE`));
    expect(lines.filter((line) => !before.includes(line))).toEqual([expect.stringMatching(/^event_outbox yulalab_intake_no_staff_notice a f /)]);
    expect(secondStep().status).toBe(0);
    expect(await rights()).toBe(after);
  });

  it("counts the notes that do not fit their request, and the open requests, and changes none", async () => {
    const counts = () => secondStep().text.match(/staff notes .*: (\d+) \(has to be 0\); without its product, from an older release: (\d+); proven requests still open: (\d+)/)?.slice(1).map(Number);
    const [waiting, proven] = [await request("sent"), await request("verified")];
    const [odd, bare, open] = counts()!;
    await sql("INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('data_request_staff_notice', $1, '{}')", [waiting]);
    expect(counts()).toEqual([odd + 1, bare, open]);
    await sql("DELETE FROM event_outbox WHERE event_type = 'data_request_staff_notice' AND aggregate_id = $1", [proven]);
    await sql("INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('data_request_staff_notice', $1, '{\"product\":\"lifeos\"}')", [proven]);
    expect(counts()).toEqual([odd + 2, bare, open]);
    expect([await notes(waiting), await notes(proven)]).toEqual([[{}], [{ product: "lifeos" }]]);
    expect(odd).toBe(0);
    await sql("UPDATE data_requests SET product = 'motion' WHERE id = $1", [proven]);
    await sql("UPDATE event_outbox SET payload_json = '{}' WHERE event_type = 'data_request_staff_notice' AND aggregate_id = $1", [proven]);
    expect(counts()).toEqual([odd + 1, bare + 1, open]); // the note of an older release is no alarm
  });

  it("the new code does the whole way", siteWorks);

  it("the stolen login of the form role: everything it reads does not prove or complete a request", async () => {
    const [waiting, open] = [await request("sent"), await request("verified")];
    const before = await state();
    const probes = STILL_OPEN.filter(({ role }) => role === "intake").map(({ probe }) => probe);
    expect(probes).toHaveLength(2);
    expect(await as("intake", ...probes, oldVerify(linkToken(waiting)), oldComplete(open), "SELECT 1 FROM data_requests FOR UPDATE", "DELETE FROM data_requests",
      "UPDATE data_requests SET email = 'x@example.test'", "SELECT * FROM data_request_completion_key")).toEqual(Array(8).fill("42501"));
    const [hash] = await as("intake", ["SELECT verification_token_hash FROM data_requests WHERE id = $1", [waiting]]); // it may read this
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await as("intake", verify(String(hash)), complete(open, "guess"))).toEqual([false, "refused"]);
    // The real note cannot be taken away beforehand by a row of its own.
    expect(await as("intake", ["INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('data_request_staff_notice', $1, '{}')", [waiting]],
      ["WITH x AS (SELECT 1) INSERT INTO event_outbox (event_type, aggregate_id, payload_json) SELECT 'data_request_staff_notice', $1, '{}' FROM x ON CONFLICT DO NOTHING", [waiting]])).toEqual(["42501", "42501"]);
    // A row of its own with a known token stays unproven: its mail never left.
    const token = "ab".repeat(32);
    expect(await as("intake", [`INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at, created_at)
      VALUES ('victim@example.test', 'delete', 'pending', $1, 'k1', now() + interval '1 day', now() + interval '1 day', now())`, [hashDataRequestToken(token)]], verify(token))).toEqual([1, false]);
    const after = await state();
    expect(before.data_requests.every((line) => after.data_requests.includes(line))).toBe(true);
    expect(after.event_outbox).toEqual(before.event_outbox);
  });

  it("the same link and the same completion at once on two servers: one each, one note", async () => {
    const [a, b] = [await instance(), await instance()];
    for (const server of [a, b]) await server.post({ token: mailedLink(randomUUID()) });
    const id = await request("sent", { product: "motion" });
    expect((await race(id, () => a.post({ token: mailedLink(id) }), () => b.post({ token: mailedLink(id) }))).map(body)).toEqual([{ verified: true }, { verified: false }]);
    expect((await race(id, () => a.complete(id, "motion"), () => b.complete(id, "motion"))).map(body)).toEqual([{ completed: true }, { completed: false }]);
    expect([await row(id), await notes(id)]).toEqual([DONE, [{ product: "motion" }]]);
  });

  it("a proof that cannot queue its note is no proof", async () => {
    const id = await request("sent");
    await sql(`CREATE FUNCTION t_full() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'full'; END $$;
      CREATE TRIGGER t_full BEFORE INSERT ON event_outbox FOR EACH ROW EXECUTE FUNCTION t_full()`);
    const server = await instance();
    expect((await server.post({ token: mailedLink(id) })).status).toBe(503);
    await sql("DROP TRIGGER t_full ON event_outbox; DROP FUNCTION t_full()");
    expect(await row(id)).toMatchObject({ state: "pending", spent: false });
    expect(json(await server.post({ token: mailedLink(id) }))).toEqual({ verified: true });
    expect(logged.splice(0)).not.toEqual([]); // the helper looks for addresses, links and ids in every line of a test
  });

  it("without a key a completion answers 503 and changes nothing; the step says so when it runs", async () => {
    await sql("DELETE FROM data_request_completion_key");
    const id = await request("verified");
    const server = await instance();
    expect(await server.complete(id)).toMatchObject({ status: 503, text: '{"error":"temporarily_unavailable"}' });
    expect(await row(id)).toEqual(OPEN);
    expect(secondStep().text).toContain("NONE: closing a request through the site answers 503");
    expect(setKey(CREDENTIAL).status).toBe(0);
    expect(json(await server.complete(id))).toEqual({ completed: true });
  });

  it("its written way back gives the old code its rights again", async () => {
    const id = await request("sent");
    await asOwner(wayBack(read(`db/operations/${SECOND}`)));
    expect(await as("intake", oldVerify(linkToken(id)), oldComplete(id))).toEqual([1, 1]);
    expect([await row(id), await notes(id)]).toEqual([DONE, [{}]]);
    expect(await rights()).not.toContain("no_staff_notice");
  });
});

describe("0023 is taken back while the new code runs", () => {
  it("its written rollback leaves nothing behind, and the new code does the whole way on the old database", async () => {
    const applied = await rights();
    const text = wayBack(MIGRATION);
    expect(text.split("\n")).toHaveLength(9);
    await asOwner(text);
    before0023 = await rights();
    expect(before0023).not.toMatch(/request_functions|completion_key|verify_data_request|complete_data_request/);
    expect(before0023).not.toMatch(new RegExp(`^(data_requests|event_outbox) .*${S}_viewowner (UPDATE|INSERT)$`, "m"));
    await siteWorks();
    expect(secondStep()).toEqual({ status: 3, text: expect.stringContaining("apply 0023 first") });
    expect(await rights()).toBe(before0023);
    await asOwner(MIGRATION);
    expect(await rights()).toBe(applied);
  });

  it("stops with nothing changed: a missing 0022, a wrong or missing role, an owner with a login or a member, a foreign key table, a busy table", async () => {
    const applied = await rights();
    const wrong = async (text: string, message: string) => expect(asOwner(text), message).rejects.toThrow(message);
    const role = (name: string, value: string) => `SELECT set_config('yulalab.${name}_role', '${value}', true); ${MIGRATION}`;
    await wrong(`DROP TRIGGER data_requests_guard ON data_requests; DROP FUNCTION guard_data_request_change(); ${MIGRATION}`, "apply 0022 before 0023");
    await wrong(role("intake", `${S}_mail`), "does not name the role");
    await wrong(role("view_owner", `${S}_count`), "does not name the role");
    await wrong(role("purge", `${S}_nobody`), "must name existing roles");
    await wrong(`COMMENT ON TABLE data_request_completion_key IS 'other'; ${MIGRATION}`, "is not the table of 0023");
    await wrong(`GRANT SELECT ON data_request_completion_key TO PUBLIC; REVOKE ALL ON data_request_completion_key FROM ${S}_mail; GRANT SELECT (email) ON data_requests TO ${S}_viewowner; ${MIGRATION}`, "wider right than they need");
    await sql(`ALTER ROLE ${S}_viewowner LOGIN`);
    await wrong(MIGRATION, "must have no login").finally(() => sql(`ALTER ROLE ${S}_viewowner NOLOGIN`));
    await sql(`GRANT ${S}_viewowner TO ${S}_intake WITH INHERIT FALSE`);
    await wrong(MIGRATION, "must have no login").finally(() => sql(`REVOKE ${S}_viewowner FROM ${S}_intake`));
    await holding("SELECT 1 FROM data_requests", () => wrong(MIGRATION, "lock timeout"));
    expect(await rights()).toBe(applied);
  });
});
