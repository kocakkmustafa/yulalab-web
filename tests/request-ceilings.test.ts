import "./helpers/sender-sendgrid";
import { describe, expect, it, vi } from "vitest";
import {
  DATA_REQUEST_DAILY_ROW_CAP, DATA_REQUEST_DEFERRED_QUEUE_CAP, DATA_REQUEST_MAIL_LIMIT, LEAD_DAILY_ROW_CAP,
} from "@/server/mail-admission";
import { MAIL_QUOTA_ENV as E } from "@/server/mail-quota";
import { hashDataRequestToken } from "@/server/data-request-token";
import { DATA_REQUEST_GLOBAL_WINDOW_LIMIT } from "@/server/data-requests";
import { linkToken, raceDatabase, type Answer, type Instance } from "./helpers/request-races";

/**
 * YL-092: every admitted form takes one place at every ceiling, whatever is known about its address. One place is left;
 * then two forms arrive. Real routes, real PostgreSQL with every migration, the real roles.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });
const { instance, request, sql, provider } = raceDatabase("t_ce");

const STATES = [null, "queued", "sent", "verified", "completed", "expired"] as const;
type State = (typeof STATES)[number];
const WANTED = "wanted@example.test";
const VERIFICATIONS = "event_outbox WHERE event_type = 'data_request_verification'";
const number = async (from: string) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`))[0].n;

/** Requests of other people, each with its mail: `sent` or still in the queue. */
async function others(count: number, { minutes, sent, payload = {} }: { minutes: number; sent: boolean; payload?: object }) {
  await sql(
    `WITH made AS (
       INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash, verification_token_key_id,
         verification_queue_expires_at, purge_at, created_at)
       SELECT 'other-' || i || '@example.test', 'access', 'expired', NULL, 'k1', at + interval '30 days', at + interval '30 days', at
         FROM generate_series(1, $1) i, (SELECT now() - interval '1 minute' * $2 AS at) t
       RETURNING id, created_at)
     INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at, attempts)
     SELECT 'data_request_verification', id, $4::jsonb, created_at, CASE WHEN $3 THEN created_at END, $3::int FROM made`,
    [count, minutes, sent, JSON.stringify({ locale: "en", tokenKeyId: "k1", ...payload })]);
}

/** Each leaves room for exactly `places` more forms. What the address already has counts too, so that all states start alike. */
const CEILINGS: Record<string, (places: number) => Promise<void>> = {
  "requests of an hour": async (places) => others(DATA_REQUEST_GLOBAL_WINDOW_LIMIT - places - await number("data_requests"), { minutes: 10, sent: true }),
  "requests of a day": async (places) => others(DATA_REQUEST_DAILY_ROW_CAP - places - await number("data_requests"), { minutes: 180, sent: true }),
  "waiting mails": async (places) => others(DATA_REQUEST_DEFERRED_QUEUE_CAP - places, { minutes: 180, sent: false, payload: { requestDeferred: true } }),
  "the provider's quota": async (places) => {
    // Own part 5 a day, 4 of them for these mails: the eighth would have to wait for the day after tomorrow.
    // The zone in which no midnight is near: the count of the day must not begin anew during the test.
    const hour = new Date().getUTCHours();
    const zone = hour >= 22 || hour < 2 ? "Europe/Istanbul" : "UTC";
    for (const [name, value] of Object.entries({ [E.enabled]: "1", [E.day]: "10", [E.otherProductsPercent]: "50", [E.timeZone]: zone })) vi.stubEnv(name, value);
    await others(8 - places - await number(VERIFICATIONS), { minutes: 10, sent: false });
  },
};

const send = async (server: Instance, email: string) => {
  await sql("TRUNCATE request_gate_buckets"); // The count per network is not what is looked at here.
  return server.post({ email, requestType: "delete", locale: "en" });
};
/** The same start for every state of the wanted address. */
async function start(state: State) {
  await sql("TRUNCATE data_requests, event_outbox CASCADE");
  if (!state) return;
  const id = await request(state, { email: WANTED });
  // The link belongs to this address, so that a mail still in the queue can leave.
  await sql("UPDATE data_requests SET verification_token_hash = $2 WHERE id = $1 AND verification_token_hash IS NOT NULL", [id, hashDataRequestToken(linkToken(id, WANTED))]);
}

describe.each(Object.entries(CEILINGS))("%s", (name, fill) => {
  const refusal = expect.objectContaining({ status: 429, text: expect.stringContaining('"rate_limited"') });
  const accepted = expect.objectContaining({ status: 202, text: '{"status":"submitted"}' });

  it("the last place is taken by a form for any address: the next one is refused, and the answers are the same", async () => {
    const server = await instance();
    const seen: Record<string, Answer[]> = {};
    for (const state of STATES) {
      await start(state);
      await fill(1);
      seen[String(state)] = [
        await send(server, WANTED), await send(server, "made-up-1@example.test"),
        await send(server, WANTED), await send(server, "made-up-2@example.test"),
      ];
    }
    expect(seen.null).toEqual([accepted, refusal, refusal, refusal]);
    expect(seen.null[1].headers["retry-after"]).toBe(name === "the provider's quota" ? undefined : "3600");
    for (const state of STATES) expect([state, seen[String(state)]]).toEqual([state, seen.null]);
  });

  it("a form sent twice takes two places and gets the same answer twice", async () => {
    const server = await instance();
    for (const state of STATES) {
      await start(state);
      await fill(2);
      const answers = [await send(server, WANTED), await send(server, WANTED), await send(server, "made-up-1@example.test")];
      expect([state, answers]).toEqual([state, [accepted, accepted, refusal]]);
      expect(answers[1]).toEqual(answers[0]);
      // One open request and one mail to that person, however often the form came.
      expect(await number(`data_requests WHERE email = '${WANTED}' AND completed_at IS NULL AND verification_state <> 'expired'`)).toBe(1);
    }
  });

  it("four forms at the same moment and one place: one gets it, for a known address as for new ones", async () => {
    const servers = [await instance(), await instance(), await instance(), await instance()];
    for (const known of [true, false]) {
      await start(known ? "sent" : null);
      await fill(1);
      await sql("TRUNCATE request_gate_buckets");
      const answers = await Promise.all(servers.map((server, i) =>
        server.post({ email: known ? WANTED : `made-up-${i}@example.test`, requestType: "delete", locale: "en" })));
      expect([known, answers.map((answer) => answer.status).sort()]).toEqual([known, [202, 429, 429, 429]]);
    }
  });
});

describe("the mails of the day", () => {
  /** The mail run sends to the stranger's own address: did it come, and how long after the one before it? */
  const arrivals: { to: string; at: number }[] = [];
  const listen = (delay: number) => {
    arrivals.length = 0;
    provider.answer = async () => {
      const body = provider.mails.at(-1)!;
      await new Promise((resolve) => setTimeout(resolve, delay));
      const to = /[\w-]+@example\.test/.exec(body)?.[0]; // Without one it is the summary to ourselves.
      if (to) arrivals.push({ to, at: performance.now() });
      return new Response(null, { status: 202 });
    };
  };

  it("one mail is left: whether the stranger's own mail leaves today is the same for every state of the address", async () => {
    const server = await instance();
    listen(0);
    for (const state of STATES) {
      await start(state);
      await server.mail(); // What waited for the address before is not part of the question.
      await others(DATA_REQUEST_MAIL_LIMIT - 1 - await number(VERIFICATIONS), { minutes: 180, sent: true });
      for (const email of [WANTED, "stranger@example.test"]) expect(await send(server, email)).toMatchObject({ status: 202 });
      arrivals.length = 0;
      await server.mail();
      expect([state, arrivals.map(({ to }) => to).filter((to) => to !== WANTED)]).toEqual([state, []]);
    }
  });

  it("a repeated form sends no second mail, stores nothing about the person, and takes the time of a mail in the run", async () => {
    const server = await instance();
    await request("sent", { email: WANTED });
    const DELAY = 250;
    const gap = async (between: string) => {
      listen(DELAY);
      for (const email of [`first-${between}`, between, `last-${between}`]) expect(await send(server, email)).toMatchObject({ status: 202 });
      await server.mail();
      const [first, last] = [`first-${between}`, `last-${between}`].map((to) => arrivals.find((one) => one.to === to)!.at);
      return last - first;
    };
    expect(await gap(WANTED)).toBeGreaterThan(1.8 * DELAY);
    expect(arrivals.map(({ to }) => to)).toEqual([`first-${WANTED}`, `last-${WANTED}`]);
    expect(await sql(`SELECT payload_json, delivered_at IS NOT NULL AS done, attempts, send_started_at IS NOT NULL AS marked FROM ${VERIFICATIONS}
      AND NOT EXISTS (SELECT 1 FROM data_requests WHERE id = aggregate_id)`)).toEqual([{ payload_json: { repeated: true }, done: true, attempts: 1, marked: true }]);
    expect(await gap("made-up@example.test")).toBeGreaterThan(1.8 * DELAY);
  });

  it("a slow first mail of the run does not make the repeated form behind it slow", async () => {
    const server = await instance();
    await request("sent", { email: WANTED });
    const SLOW = 2_000;
    listen(0);
    const quick = provider.answer;
    let mails = 0;
    provider.answer = async () => { if ((mails += 1) === 1) await new Promise((resolve) => { setTimeout(resolve, SLOW); }); return quick(); };
    for (const email of ["first@example.test", WANTED, "last@example.test"]) expect(await send(server, email)).toMatchObject({ status: 202 });
    await server.mail();
    expect(arrivals.map(({ to }) => to)).toEqual(["first@example.test", "last@example.test"]);
    expect(arrivals[1].at - arrivals[0].at).toBeLessThan(0.9 * SLOW);
  });
});

describe("messages of a day", () => {
  const message = (email: string, text: string) => ({ name: "Made up", email, intent: "partnership", message: text, locale: "en", consent: true });

  it("whether an address has written before changes no answer, with one place left and with none", async () => {
    const server = await instance();
    const seen: unknown[] = [];
    for (const known of [true, false]) {
      await sql("TRUNCATE leads, lead_consents, event_outbox CASCADE");
      if (known) await server.lead(message(WANTED, "Written before"));
      await sql(`INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at)
        SELECT 'Made up', 'old-' || i || '@example.test', 'partnership', 'filler', 'en', md5(i::text) || md5((i + 7)::text), now() - interval '3 hours'
          FROM generate_series(1, $1) i`, [LEAD_DAILY_ROW_CAP - 1 - await number("leads")]);
      const answers: Answer[] = [];
      for (const [email, text] of [[WANTED, "A guess"], ["made-up-1@example.test", "Hello"], [WANTED, "Another guess"], ["made-up-2@example.test", "Hello"]]) {
        await sql("TRUNCATE request_gate_buckets");
        answers.push(await server.lead(message(email, text)));
      }
      expect(answers.map(({ status }) => status)).toEqual([201, 429, 429, 429]);
      seen.push(answers.map(({ text, ...rest }) => ({ ...rest, text: text.replace(/YL-[0-9A-F]{8}/, "YL-") })));
    }
    expect(seen[0]).toEqual(seen[1]);
  });
});
