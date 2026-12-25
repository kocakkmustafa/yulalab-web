import "./helpers/sender-sendgrid";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type Answer, changed, clockAt, json, mailedLink, raceDatabase, rowLock } from "./helpers/request-races";

/**
 * YL-071: double entries and races between real server instances, each with its own connections and the real roles.
 * Already covered elsewhere and not repeated: the same completion twice at once (data-request-lifecycle), two drains on
 * one connection pool, a crash between marker and send (mail-drain-lease, mail-verification-retry), the purge waiting
 * for a drain's marker, six purges at once (purge-role).
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });
const { blocked, holding, instance, logged, provider, request, sql, state } = raceDatabase("t_ra");

const one = async (id: string) => (await sql(
  "SELECT verification_state AS state, completed_at IS NOT NULL AS completed FROM data_requests WHERE id = $1", [id]))[0];
const notices = (id: string) => sql("SELECT 1 FROM event_outbox WHERE event_type = 'data_request_staff_notice' AND aggregate_id = $1", [id]);

/** Starts `first`, then `second`, both wait, for the lock or for each other; the first one in the queue goes first. */
async function inOrder(lock: string, first: [() => Promise<Answer>, "intake" | "purge" | "mail"], second: [() => Promise<Answer>, "intake" | "purge" | "mail"], between = () => {}) {
  let answers: Array<Promise<Answer>> = [];
  await holding(lock, async () => {
    answers = [first[0]()];
    await blocked(first[1], 1);
    between();
    answers.push(second[0]());
    await blocked(second[1], first[1] === second[1] ? 2 : 1);
  });
  return Promise.all(answers);
}

describe("the same thing twice", () => {
  const forms = [
    { what: "data request", table: "data_requests", scope: "dsr", status: 202, body: { email: "twice@example.test", requestType: "delete", product: "motion", locale: "en" } },
    { what: "contact form", table: "leads", scope: "lead", status: 201, body: { name: "Grace", email: "twice@example.test", intent: "product", message: "hello there", locale: "en", consent: true, website: "" } },
  ] as const;
  it.each(forms)("$what: at once on two servers, then once more: one record, one mail job, one answer; only the counters move", async ({ table, scope, status, body }) => {
    const [a, b] = [await instance(), await instance()];
    const send = (server: typeof a) => () => (table === "leads" ? server.lead(body) : server.post(body));
    // Connections open first: a form gives each of its steps one second.
    for (const server of [a, b]) expect(json(await server.post({ token: mailedLink(randomUUID()) }))).toEqual({ verified: false });
    const mails = (stored: Awaited<ReturnType<typeof state>>) => stored.event_outbox.filter((row) => !JSON.parse(row).payload_json.repeated).length;
    const before = await state();
    const answers = await inOrder(`LOCK TABLE ${table} IN SHARE MODE`, [send(a), "intake"], [send(b), "intake"]);
    expect(answers[0]).toMatchObject({ status });
    expect(answers[1]).toEqual(answers[0]);
    const between = await state();
    expect([between[table].length - before[table].length, mails(between) - mails(before)]).toEqual([1, 1]);
    // A data request sent again takes the place of a mail, a message does not (YL-092).
    const places = table === "leads" ? 0 : 1;
    expect(between.event_outbox.length - before.event_outbox.length).toBe(1 + places);
    expect(await send(b)()).toEqual(answers[0]);
    const after = await state();
    expect(changed(between, after)).toEqual([...(places ? ["event_outbox"] : []), "request_gate_buckets"]);
    expect([after.event_outbox.length - between.event_outbox.length, mails(after) - mails(between)]).toEqual([places, 0]);
    expect(await sql("SELECT scope, hits FROM request_gate_buckets ORDER BY scope")).toEqual([{ scope: `${scope}_ip_day`, hits: 3 }, { scope: `${scope}_ip_hour`, hits: 3 }]);
  });

  it("the same link opened at once on two servers: one opens, one is refused, one notice to staff; a third time changes nothing", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await request("sent");
    const token = mailedLink(id);
    const answers = await inOrder(rowLock(id), [() => a.post({ token }), "intake"], [() => b.post({ token }), "intake"]);
    expect(answers.map(json)).toEqual([{ verified: true }, { verified: false }]);
    expect(await notices(id)).toHaveLength(1);
    const before = await state();
    expect(await a.post({ token })).toEqual(answers[1]);
    expect(changed(before, await state())).toEqual([]);
  });
});

/** The provider keeps the answer back until `finish`; `started` resolves when a mail has reached it. */
function slowProvider() {
  let finish!: (response: Response | Error) => void;
  let arrived!: () => void;
  const started = new Promise<void>((resolve) => { arrived = resolve; });
  const answer = new Promise<Response>((resolve, reject) => { finish = (r) => (r instanceof Error ? reject(r) : resolve(r)); });
  provider.answer = () => { arrived(); return answer; };
  return { started, finish };
}
const accepted = () => new Response(null, { status: 202 });
const lost = () => new TypeError("connection lost after the mail was handed over");
/** A request whose first mail has an unknown result, 16 minutes ago: the next run sends it again. */
/** The last moment a mail may leave is part of the link (YL-092), so it stands before the first mail, as in the site. */
async function anHourLeft() {
  const id = await request("queued");
  await sql("UPDATE data_requests SET verification_queue_expires_at = now() + interval '1 hour'");
  return id;
}
async function uncertain(server: Awaited<ReturnType<typeof instance>>) {
  const id = await anHourLeft();
  provider.answer = async () => { throw lost(); };
  expect(json(await server.mail())).toMatchObject({ uncertain: 1, retrying: 1, held: 0 });
  await sql("UPDATE event_outbox SET send_started_at = send_started_at - interval '16 minutes'");
  return id;
}

describe.each([
  ["the first mail", 0, anHourLeft],
  ["a mail that is sent again", 1, uncertain],
] as const)("while %s is on its way", (_what, earlier, prepare) => {
  it("link, completion, purge and a second worker change nothing; afterwards the link works once and no mail follows", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await prepare(a);
    // The request runs out and falls due in an hour; the other server's clock is two hours ahead (expiry and purge).
    await sql("UPDATE data_requests SET purge_at = now() + interval '1 hour'");
    await sql("UPDATE event_outbox SET purge_at = now() + interval '1 hour'");
    const slow = slowProvider();
    const run = a.mail();
    await slow.started;
    const before = await state();
    expect(json(await b.post({ token: mailedLink(id) }))).toEqual({ verified: false });
    expect(json(await b.complete(id))).toEqual({ completed: false });
    expect(changed(before, await state())).toEqual([]);
    expect(json(await b.mail())).toMatchObject({ busy: true, delivered: 0 });
    clockAt(2);
    expect(json(await b.purge())).toMatchObject({ expiredVerifications: 0, purgedDataRequests: 0, purgedOutbox: 0 });
    // Only what these two say about themselves: the skipped run and the purge's own numbers.
    expect(changed(before, await state())).toEqual(["logs"]);
    expect(logged.slice(before.logs.length)).toEqual([expect.stringMatching(/^warn: mail drain skipped/), expect.stringMatching(/^log: request gate purge:/)]);
    clockAt(-2);

    // The lease of the first worker runs out while it still waits: the second one takes over and must not send either.
    await sql("UPDATE mail_drain_lease SET acquired_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute'");
    expect(json(await b.mail())).toMatchObject({ busy: false, leaseTakenOver: true, aborted: false, delivered: 0, dropped: 0 });
    const during = await state();
    expect([during.data_requests, during.event_outbox, during.mails]).toEqual([before.data_requests, before.event_outbox, before.mails]);

    slow.finish(accepted());
    // Delivered and recorded; the run still reports 503, because it lost its lease on the way.
    const ended = await run;
    expect([ended.status, json(ended)]).toMatchObject([503, { delivered: 1, uncertain: 0, aborted: true }]);
    expect(provider.mails).toHaveLength(earlier + 1);
    expect(new Set(provider.mails).size).toBe(1); // same person, same link
    expect(json(await b.post({ token: mailedLink(id) }))).toEqual({ verified: true });
    expect(json(await b.post({ token: mailedLink(id) }))).toEqual({ verified: false });
    expect(json(await b.complete(id))).toEqual({ completed: true });
    expect(json(await b.mail())).toMatchObject({ delivered: 0, retrying: 0, held: 0 });
    expect(provider.mails).toHaveLength(earlier + 1);
    expect([await one(id), (await notices(id)).length]).toEqual([{ state: "verified", completed: true }, 1]);
  });
});

describe("a mail that waits to be sent again", () => {
  it("the link of the first mail and a completion change nothing; after expiry and purge nobody is mailed", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await uncertain(a);
    const before = await state();
    expect(json(await b.post({ token: mailedLink(id) }))).toEqual({ verified: false });
    expect(json(await b.complete(id))).toEqual({ completed: false });
    expect(changed(before, await state())).toEqual([]);
    clockAt(24 * 31);
    expect(json(await b.purge())).toMatchObject({ expiredVerifications: 1, purgedDataRequests: 1 });
    clockAt(-24 * 31);
    provider.answer = async () => accepted();
    expect(json(await a.mail())).toMatchObject({ delivered: 0, retrying: 0, held: 0, remaining: 0 });
    expect(provider.mails).toHaveLength(1);
    expect([await one(id), await sql("SELECT 1 FROM event_outbox")]).toEqual([undefined, []]);
  });
});

describe("a link opened in its last moment, against the daily purge", () => {
  /** `due`: the request also reaches the end of its retention then, so the purge wants to delete it, not only to expire it. */
  async function lastMoment(due: boolean) {
    const servers = [await instance(), await instance()];
    const id = await request("sent");
    await sql(`UPDATE data_requests SET verification_expires_at = now() + interval '1 hour', purge_at = now() + interval '${due ? 1 : 48} hours'`);
    await sql(`UPDATE event_outbox SET purge_at = now() + interval '${due ? 1 : 48} hours'`);
    return { id, open: () => servers[0].post({ token: mailedLink(id) }), purge: () => servers[1].purge() };
  }

  it.each([["expire", false], ["delete", true]])("the link first: it counts, and the purge that wanted to %s the request leaves it", async (_what, due) => {
    const { id, open, purge } = await lastMoment(due);
    const [answer, purged] = await inOrder(rowLock(id), [open, "intake"], [purge, "purge"], () => clockAt(2));
    expect(json(answer)).toEqual({ verified: true });
    expect([purged.status, json(purged)]).toMatchObject([200, { purgedDataRequests: 0 }]);
    expect(json(purged)).toMatchObject({ expiredVerifications: 0, purgedOutbox: 0 }); // verified in that moment is not expired
    expect([await one(id), (await notices(id)).length]).toEqual([{ state: "verified", completed: false }, 1]);
  });

  it("the link first, the mail row not yet due: the purge leaves the row too", async () => {
    const { id, open, purge } = await lastMoment(true);
    await sql("UPDATE event_outbox SET purge_at = now() + interval '3 hours'");
    const [, purged] = await inOrder(rowLock(id), [open, "intake"], [purge, "purge"], () => clockAt(2));
    expect(json(purged)).toMatchObject({ expiredVerifications: 0, purgedDataRequests: 0, purgedOutbox: 0 });
    expect(await sql("SELECT 1 FROM event_outbox WHERE event_type = 'data_request_verification'")).toHaveLength(1);
  });

  it.each([["expired", false], ["deleted", true]])("the purge first: the request is %s, the link is refused like any other and leaves no notice", async (_what, due) => {
    const { id, open, purge } = await lastMoment(due);
    // The link's own clock is still before the end; only the order in the database decides.
    clockAt(2);
    const [purged, answer] = await inOrder(rowLock(id), [purge, "purge"], [open, "intake"], () => clockAt(-2));
    expect(json(purged)).toMatchObject({ expiredVerifications: 1, purgedDataRequests: due ? 1 : 0 });
    expect(answer).toMatchObject({ status: 200, text: '{"verified":false}' });
    expect([await one(id), (await notices(id)).length]).toEqual([due ? undefined : { state: "expired", completed: false }, 0]);
  });
});

describe("a mail that leaves in the last moment of its request, against the daily purge", () => {
  async function lastMail() {
    const [a, b] = [await instance(), await instance()];
    expect(json(await a.mail())).toMatchObject({ remaining: 0 }); // the connection is open: every step has one second
    const id = await request("queued");
    await sql("UPDATE data_requests SET verification_queue_expires_at = now() + interval '1 hour'");
    return { id, a, b };
  }

  it("the purge first: no mail leaves, the job goes, the link is refused like any other", async () => {
    const { id, a, b } = await lastMail();
    clockAt(2);
    const [purged, mailed] = await inOrder(rowLock(id), [() => b.purge(), "purge"], [() => a.mail(), "mail"], () => clockAt(-2));
    expect(json(purged)).toMatchObject({ expiredVerifications: 1, purgedDataRequests: 0 });
    expect([mailed.status, json(mailed)]).toMatchObject([200, { delivered: 0, dropped: 1, uncertain: 0, held: 0, remaining: 0 }]);
    expect(provider.mails).toEqual([]);
    expect(await one(id)).toEqual({ state: "expired", completed: false });
    expect(json(await a.post({ token: mailedLink(id) }))).toEqual({ verified: false });
  });

  it("the mail first: the purge leaves the request, and the link that left works", async () => {
    const { id, a, b } = await lastMail();
    await b.purge(); // its connection is open too
    // Stops the worker where it writes its marker, after it has locked the request, and nobody else: the purge then
    // comes as far as that request and waits for it.
    await sql(`CREATE FUNCTION t_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(71); RETURN NEW; END $$;
      CREATE TRIGGER t_stop BEFORE UPDATE OF send_started_at ON event_outbox FOR EACH ROW EXECUTE FUNCTION t_stop()`);
    const [mailed, purged] = await inOrder("SELECT pg_advisory_xact_lock(71)", [() => a.mail(), "mail"], [() => b.purge(), "purge"], () => clockAt(2))
      .finally(() => sql("DROP TRIGGER t_stop ON event_outbox; DROP FUNCTION t_stop()"));
    expect([mailed.status, json(mailed)]).toMatchObject([200, { delivered: 1, uncertain: 0, dropped: 0 }]);
    expect(json(purged)).toMatchObject({ expiredVerifications: 0, purgedDataRequests: 0, purgedOutbox: 0 });
    expect(provider.mails).toHaveLength(1);
    clockAt(-2);
    expect(json(await b.post({ token: mailedLink(id) }))).toEqual({ verified: true });
  });
});

describe("a completion against the daily purge", () => {
  it("past the 90 days, the completion first: it is recorded, then the request goes", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await request("verified", { ageDays: 91 });
    const [answer, purged] = await inOrder(rowLock(id), [() => a.complete(id), "intake"], [() => b.purge(), "purge"]);
    expect([json(answer), json(purged).purgedDataRequests, await one(id)]).toEqual([{ completed: true }, 1, undefined]);
  });

  it("past the 90 days, the purge first: the completion is told no and brings nothing back", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await request("verified", { ageDays: 91 });
    const [purged, answer] = await inOrder(rowLock(id), [() => b.purge(), "purge"], [() => a.complete(id), "intake"]);
    expect([json(purged).purgedDataRequests, answer.status, json(answer)]).toEqual([1, 200, { completed: false }]);
    expect([await one(id), await sql("SELECT 1 FROM event_outbox")]).toEqual([undefined, []]);
  });

  it("after 40 days: a purge during the completion leaves the open request, the next one takes the completed one", async () => {
    const [a, b] = [await instance(), await instance()];
    const id = await request("verified", { ageDays: 40 });
    let answer: Promise<Answer> | undefined;
    await holding(rowLock(id), async () => {
      answer = a.complete(id);
      await blocked("intake", 1);
      expect(json(await b.purge())).toMatchObject({ purgedDataRequests: 0 });
    });
    expect(json(await answer!)).toEqual({ completed: true });
    expect(await one(id)).toEqual({ state: "verified", completed: true });
    expect(json(await b.purge())).toMatchObject({ purgedDataRequests: 1 });
  });
});

describe("two purges at once", () => {
  it("each request is deleted and counted once, the open one stays", async () => {
    const [a, b] = [await instance(), await instance()];
    const due = [await request("completed", { ageDays: 31 }), await request("sent", { ageDays: 31 })];
    const stays = await request("verified", { ageDays: 40 });
    const purged = await inOrder(rowLock(due[0]), [() => a.purge(), "purge"], [() => b.purge(), "purge"]);
    expect(purged.map((p) => [p.status, json(p).purgedDataRequests, json(p).expiredVerifications])).toEqual([[200, 2, 1], [200, 0, 0]]);
    expect(await sql("SELECT id FROM data_requests")).toEqual([{ id: stays }]);
    const before = await state();
    expect(json(await a.purge())).toMatchObject({ purged: 0, purgedLeads: 0, purgedOutbox: 0, purgedDataRequests: 0 });
    expect(changed(before, await state())).toEqual(["logs"]);
  });
});
