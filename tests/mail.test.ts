import "./helpers/sender-sendgrid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema } from "./helpers/attribution-db";
import {
  drainOutbox, DRAIN_BATCH_LIMIT, MAX_ATTEMPTS,
  MailProviderRejectionError, unconfiguredTransport,
} from "@/server/mail";
import { createLead } from "@/server/leads";
import type { MailMessage, MailTransport } from "@/server/mail";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";

installFakeTemplateIds();

/**
 * The outbox consumer.
 *
 * The property everything else serves: a transport that is not configured, or
 * that fails, must NEVER mark a row delivered. A wrongly-delivered row is
 * never retried, so the message is lost permanently and nothing anywhere
 * records that it did not arrive — silent success, made worse by a queue.
 */
const SCHEMA = "t_mail";
let pool: Pool;

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  for (const file of [
    "../db/migrations/0002_leads_consents_outbox.sql",
    "../db/migrations/0003_data_request_verification.sql",
  ]) {
    await pool.query(readFileSync(path.resolve(import.meta.dirname, file), "utf8"));
  }
  await applyMailDrainMigrations(pool);
});

afterAll(async () => {
  await dropSchema(pool, SCHEMA);
});

beforeEach(async () => {
  await pool.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  // A type is deliverable only once it has BOTH an address and its
  // templates, so the fixture has to supply them like a real deployment.
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-data-request-secret-at-least-32-bytes";
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
});

let seq = 0;
/**
 * A real lead plus the ONE outbox row createLead() queues beside it: the note to
 * our own inbox (WEB-059 P4: there is no receipt mail to the person). The
 * helper keeps its historical name; every call site means "one queued lead job".
 */
async function queueReceipt(email = `person${(seq += 1)}@example.com`): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     VALUES ('Ada', $1, 'studio', 'hello', 'tr', $2) RETURNING id`,
    [email, String(seq).padStart(64, "0")],
  );
  const leadId = rows[0].id as string;
  await pool.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
     VALUES ('lead_internal_route', $1, $2::jsonb)`,
    [leadId, JSON.stringify({ receiptId: `YL-${seq}`, route: "studio", intent: "studio" })],
  );
  return leadId;
}

/**
 * "fails" = the provider rejects THIS message (400): it spends a retry attempt.
 * "provider-down" = the provider's own 5xx/429: it spends none (P4b review N-1).
 */
function transportThat(
  behaviour: "succeeds" | "fails" | "provider-down" | "account-refused",
): MailTransport & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    sent,
    configured: true,
    async send(message) {
      if (behaviour === "fails") throw new MailProviderRejectionError(400);
      if (behaviour === "provider-down") throw new MailProviderRejectionError(503);
      if (behaviour === "account-refused") throw new MailProviderRejectionError(403);
      sent.push(message);
    },
  };
}

describe("an unconfigured transport", () => {
  it("delivers nothing and marks nothing delivered", async () => {
    await queueReceipt();
    await queueReceipt();
    const result = await drainOutbox(pool, unconfiguredTransport());
    expect(result.delivered).toBe(0);
    expect(result.skipped).toBe(2);

    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM event_outbox WHERE delivered_at IS NULL",
    );
    expect(rows[0].n).toBe(2);
  });

  it("does not burn retry attempts on rows it never tried to send", async () => {
    // Otherwise a month of cron runs against an unconfigured provider would
    // exhaust every row's budget, and the queue would be dead on the morning
    // mail is finally switched on.
    await queueReceipt();
    for (let i = 0; i < 5; i += 1) {
      await drainOutbox(pool, unconfiguredTransport());
    }
    const { rows } = await pool.query("SELECT max(attempts)::int AS a FROM event_outbox");
    expect(rows[0].a).toBe(0);
  });
});

describe("delivery", () => {
  it("sends undelivered rows and stamps them", async () => {
    await queueReceipt();
    await queueReceipt();
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(result.delivered).toBe(2);
    expect(transport.sent).toHaveLength(2);

    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM event_outbox WHERE delivered_at IS NULL",
    );
    expect(rows[0].n).toBe(0);
  });

  it("takes no clock from its caller, and stamps after creation", async () => {
    // Named for what it can actually observe. "The database's clock, not
    // the caller's" is unobservable when both clocks agree — which they do
    // in a test — so the ordering assertion below passed just as happily
    // with `SET delivered_at = $2, [new Date()]`, the very thing it was
    // supposed to forbid.
    //
    // The first attempt at this asserted `drainOutbox.length === 2`, which
    // was theatre: a default parameter does not count toward `.length`, so
    // `options: { now?: Date } = {}` reintroduces the injected clock and
    // sails past. What follows is a source-shape guard and is honest about
    // being one — the stamp must come from now() in SQL, never from a bound
    // parameter. The ordering assertion below is real but weak: it fails
    // only when insert and delivery land in the same millisecond, which is
    // why it caught the caller-clock mutation nondeterministically.
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../src/server/mail.ts"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
    expect(source).toMatch(/SET delivered_at = greatest\(now\(\), created_at\)/);
    expect(source).not.toMatch(/SET delivered_at = \$/);

    const before = new Date();
    await queueReceipt();
    await drainOutbox(pool, transportThat("succeeds"));
    const { rows } = await pool.query("SELECT delivered_at, created_at FROM event_outbox");
    expect(rows[0].delivered_at.getTime()).toBeGreaterThanOrEqual(rows[0].created_at.getTime());
    expect(rows[0].delivered_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it("never sends a delivered row twice", async () => {
    await queueReceipt();
    const transport = transportThat("succeeds");
    await drainOutbox(pool, transport);
    await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(1);
  });

  it("counts a failure, leaves the row undelivered, and stops hammering a down provider", async () => {
    await queueReceipt();
    await queueReceipt();
    const result = await drainOutbox(pool, transportThat("fails"));
    expect(result.delivered).toBe(0);
    expect(result.failed).toBe(2);

    const { rows } = await pool.query(
      "SELECT attempts, delivered_at FROM event_outbox ORDER BY created_at",
    );
    // One attempt each within a single run — a failing row must not be
    // re-claimed by the same drain, or one bad provider minute would spend
    // every retry a row will ever get.
    expect(rows.map((r) => r.attempts)).toEqual([1, 1]);
    expect(rows.every((r) => r.delivered_at === null)).toBe(true);
  });

  it("spends NO attempt on a provider 5xx/429 and stops the run, however often it happens", async () => {
    await queueReceipt();
    await queueReceipt();
    for (let i = 0; i < MAX_ATTEMPTS + 3; i += 1) {
      const result = await drainOutbox(pool, transportThat("provider-down"));
      expect(result).toMatchObject({ delivered: 0, failed: 1, transient: 1, aborted: false });
    }
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox ORDER BY created_at");
    expect(rows.map((r) => r.attempts)).toEqual([0, 0]);
    expect(rows.every((r) => r.delivered_at === null)).toBe(true);
    // The provider recovers: both rows are still alive and go out.
    const ok = transportThat("succeeds");
    expect(await drainOutbox(pool, ok)).toMatchObject({ delivered: 2, dead: 0 });
  });

  it.each([401, 402, 403])("spends NO attempt on an account-level %i (key, credit, sender), stops the run and logs a fixed line", async (status) => {
    await queueReceipt();
    await queueReceipt();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const refusing: MailTransport = {
      configured: true,
      async send() { throw new MailProviderRejectionError(status); },
    };
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
      expect(await drainOutbox(pool, refusing)).toMatchObject({ delivered: 0, failed: 1, transient: 1, aborted: false });
    }
    expect((await pool.query("SELECT attempts FROM event_outbox ORDER BY created_at")).rows).toEqual([{ attempts: 0 }, { attempts: 0 }]);
    expect(error).toHaveBeenCalledWith("mail provider refused the account (credentials, credit or sender): nothing can be sent");
    error.mockRestore();
    // A 400 about the message itself is not account-level: it still spends one.
    await drainOutbox(pool, transportThat("fails"));
    expect((await pool.query("SELECT attempts FROM event_outbox ORDER BY created_at")).rows).toEqual([{ attempts: 1 }, { attempts: 1 }]);
  });

  it("flags a provider failure that meets a row already waiting 3 h (several runs without progress), not a fresh one", async () => {
    await queueReceipt();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fresh = await drainOutbox(pool, transportThat("provider-down"));
    expect(fresh).toMatchObject({ transient: 1, transientStuck: false });
    expect(error).not.toHaveBeenCalledWith("mail provider has been failing for several runs: queued mail is not leaving");
    await pool.query("UPDATE event_outbox SET created_at = now() - interval '4 hours'");
    const stuck = await drainOutbox(pool, transportThat("provider-down"));
    expect(stuck).toMatchObject({ transient: 1, transientStuck: true });
    expect(error).toHaveBeenCalledWith("mail provider has been failing for several runs: queued mail is not leaving");
    error.mockRestore();
  });

  it("gives up after MAX_ATTEMPTS rather than retrying forever", async () => {
    await queueReceipt();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
      await drainOutbox(pool, transportThat("fails"));
    }
    const { rows } = await pool.query("SELECT attempts FROM event_outbox");
    expect(rows[0].attempts).toBe(MAX_ATTEMPTS);

    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.delivered).toBe(0);
  });
});

describe("a lead that has been deleted", () => {
  it("drops its pending notification instead of sending it", async () => {
    // The queue holds a pointer, not a copy. Purging the lead — retention or
    // an honoured deletion request — must take the unsent notification with it.
    const leadId = await queueReceipt();
    await pool.query("DELETE FROM leads WHERE id = $1", [leadId]);

    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.dropped).toBe(1);
    expect(result.delivered).toBe(0);
  });

  it("removes the row rather than leaving a pointer to an erased person", async () => {
    // Two reasons it is deleted instead of retired by spending its attempts.
    // The row carries a pointer to a lead we promised to forget, and leaving
    // it for purge_at keeps that pointer thirty more days. And a row retired
    // with attempts = MAX is indistinguishable from one the provider refused
    // five times, which would make every honoured deletion inflate the count
    // of genuinely-failed deliveries.
    const leadId = await queueReceipt();
    await pool.query("DELETE FROM leads WHERE id = $1", [leadId]);
    await drainOutbox(pool, transportThat("succeeds"));

    const { rows } = await pool.query("SELECT count(*)::int AS n FROM event_outbox");
    expect(rows[0].n).toBe(0);

    const again = await drainOutbox(pool, transportThat("succeeds"));
    expect(again.dropped).toBe(0);
    // Never recorded as delivered along the way, because it was not.
    expect(again.dead).toBe(0);
  });
});

describe("a verification row whose capability cannot be reconstructed", () => {
  it("blocks a corrupt hash rather than sending a broken link", async () => {
    const { rows } = await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
       VALUES ('ada@example.com', 'access', repeat('a', 64), now() + interval '1 hour')
       RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('data_request_verification', $1, '{"requestType":"access","locale":"tr"}'::jsonb)`,
      [rows[0].id],
    );
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.blocked).toBe(1);

    const { rows: after } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(after[0].attempts).toBe(0);
    expect(after[0].delivered_at).toBeNull();
  });

  it("blocks an internal route with nowhere to route to", async () => {
    delete process.env[MAIL_IDENTITY_ENV.internalAddress];
    await queueReceipt();
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.blocked).toBe(1);
    expect(result.delivered).toBe(0);
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows[0].attempts).toBe(0); // blocked is not failed: no retry spent
    expect(rows[0].delivered_at).toBeNull();
  });
});

describe("an event whose template id is not the approved container", () => {
  it("never calls the provider or spends an attempt", async () => {
    await queueReceipt();
    process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = "d-other";
    const transport = transportThat("succeeds");

    const result = await drainOutbox(pool, transport);

    expect(transport.sent).toHaveLength(0);
    expect(result.blocked).toBe(1);
    expect(result.missingConfig).toContain("INVALID_SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR");
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows[0].attempts).toBe(0);
    expect(rows[0].delivered_at).toBeNull();
  });
});

describe("two workers do not send the same message twice", () => {
  it("claims each row exactly once under concurrency", async () => {
    // More than one instance runs in production, and each row must be sent
    // once. This asserts exactly-once, which is the row lock's doing —
    // measured: it still passes with SKIP LOCKED removed, because Postgres
    // re-checks `delivered_at IS NULL` after granting the lock. SKIP LOCKED
    // earns its place on throughput (no worker queues behind another's
    // network call), which is a latency property this cannot assert without
    // becoming a flaky clock test.
    for (let i = 0; i < 6; i += 1) await queueReceipt();
    const a = transportThat("succeeds");
    const b = transportThat("succeeds");
    const [ra, rb] = await Promise.all([
      drainOutbox(pool, a),
      drainOutbox(pool, b),
    ]);
    expect(ra.delivered + rb.delivered).toBe(6);
    const ids = [...a.sent, ...b.sent].map((m) => m.outboxId);
    expect(new Set(ids).size).toBe(6);
  });
});

describe("what reaches the transport", () => {
  it("mails only our own inbox: one message per lead, never the person, and no message body", async () => {
    // Queued by the REAL createLead, not by this file's fixture.
    //
    // Asserting "the body is absent" against a payload the test wrote
    // itself proves only that the test did not write one. If createLead
    // started copying `message` into payload_json — the change this is
    // meant to catch — the fixture version stayed green.
    const secret = "please keep this between us";
    await createLead(
      pool,
      {
        name: "Ada",
        email: "ada@example.com",
        intent: "studio",
        message: secret,
        locale: "tr",
      },
      { now: new Date() },
    );

    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    const transport = transportThat("succeeds");
    await drainOutbox(pool, transport);

    // ONE job per lead (WEB-059 P4): the note to our own inbox. The address
    // typed into the anonymous form is unverified, so nothing is ever mailed to it.
    expect(transport.sent).toHaveLength(1);
    const notice = transport.sent[0];
    expect(notice.eventType).toBe("lead_internal_route");
    expect(notice.to).toBe(APPROVED_MAIL_IDENTITY.internalAddress);
    expect(notice.locale).toBe("tr");
    expect(Object.keys(notice.data).sort()).toEqual(["intent", "receiptId", "route"]);
    // The note says "a lead arrived". It does not quote the message, and it
    // does not carry the person's address — not to the provider either.
    expect(JSON.stringify(transport.sent)).not.toContain(secret);
    expect(JSON.stringify(transport.sent)).not.toContain("ada@example.com");
  });
});

describe("a backlog of rows that cannot be addressed", () => {
  it("does not starve the lead notices behind it", async () => {
    // data_request_verification is permanently blocked and never retired, so
    // those rows sit at the front of `ORDER BY created_at` until they purge
    // 30 days later. If examining one costs a slot in the batch, a backlog
    // larger than the batch means real notices are never reached — not this
    // run, and not any later run either, because the backlog does not move.
    const { rows } = await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
       VALUES ('ada@example.com', 'access', repeat('a', 64), now() + interval '1 hour')
       RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
       SELECT 'data_request_verification', $1, '{"requestType":"access"}'::jsonb,
              now() - interval '1 hour'
         FROM generate_series(1, 120)`,
      [rows[0].id],
    );
    await queueReceipt("ada@example.com");

    delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(result.delivered).toBe(1);
    expect(transport.sent[0]?.to).toBe(APPROVED_MAIL_IDENTITY.internalAddress);

    // And the backlog is reported whole. A count capped at the batch size
    // would sit at 100 while the queue grew past it — the number a monitor
    // watches would go flat exactly as the problem got worse.
    expect(result.blocked).toBe(120);
  });
});

describe("deletion is honoured for the internal notification too", () => {
  it("drops the internal notification when the lead is gone", async () => {
    // Honouring "delete my data" must also stop the studio inbox from being
    // told about a person whose record we promised to erase.
    const leadId = await queueReceipt();
    await pool.query("DELETE FROM leads WHERE id = $1", [leadId]);

    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.dropped).toBe(1);
  });

  it("never claims a legacy lead_receipt row: it is not sent and waits for purge_at", async () => {
    // Pre-P4 rows may still exist (CHECK and retention still list the type).
    const leadId = await queueReceipt();
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('lead_receipt', $1, '{"receiptId":"YL-OLD","locale":"tr"}'::jsonb)`,
      [leadId],
    );
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(result.delivered).toBe(1); // only the internal note
    expect(transport.sent.map((m) => m.eventType)).toEqual(["lead_internal_route"]);
    const { rows } = await pool.query(
      "SELECT attempts, delivered_at FROM event_outbox WHERE event_type = 'lead_receipt'",
    );
    expect(rows).toEqual([{ attempts: 0, delivered_at: null }]);
  });
});

describe("what is left over after a run", () => {
  it("reports the backlog the batch could not reach", async () => {
    // A small successful batch must still measure the entire backlog.
    // Admission and scheduler cadence are separate from per-run throughput.
    for (let i = 0; i < 105; i += 1) await queueReceipt();
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.delivered).toBe(DRAIN_BATCH_LIMIT);
    expect(result.remaining).toBe(105 - DRAIN_BATCH_LIMIT);
  });

  it("is zero when the queue is genuinely empty", async () => {
    await queueReceipt();
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.remaining).toBe(0);
  });
});

describe("the unconfigured count", () => {
  it("does not inflate 'waiting on credentials' with rows credentials cannot help", async () => {
    const { rows } = await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
       VALUES ('ada@example.com', 'access', repeat('a', 64), now() + interval '1 hour')
       RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       SELECT 'data_request_verification', $1, '{"requestType":"access"}'::jsonb
         FROM generate_series(1, 2)`,
      [rows[0].id],
    );
    await queueReceipt();

    delete process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV];
    const result = await drainOutbox(pool, unconfiguredTransport());
    expect(result.skipped).toBe(1);
    expect(result.blocked).toBe(2);
  });
});

describe("where an internal notification actually goes", () => {
  it("is sent to the configured studio address", async () => {
    // Asserting only that it is 'blocked without an address' leaves the
    // destination itself unanchored: pointing every lead notification at
    // the wrong inbox would not have failed a single test.
    await queueReceipt();
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;

    const transport = transportThat("succeeds");
    await drainOutbox(pool, transport);
    const internal = transport.sent.find((m) => m.eventType === "lead_internal_route");
    expect(internal?.to).toBe("yula@yulalab.com");
  });
});

describe("a queue that has permanently failed", () => {
  it("does not report perfect health once every retry is spent", async () => {
    // `remaining` carries the claim query's `attempts < MAX_ATTEMPTS` filter,
    // so it falls to zero at the exact moment failure becomes permanent.
    // Without a separate count, two jobs that will never be delivered look
    // identical to an empty queue: {delivered:0, failed:0, remaining:0}.
    await queueReceipt();
    await queueReceipt();
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await drainOutbox(pool, transportThat("fails"));
    }
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.remaining).toBe(0);
    expect(result.dead).toBe(2);
  });

  it("counts an honoured deletion as dropped, never as a failed delivery", async () => {
    // The two used to be the same row state. If a deletion registered as a
    // dead delivery, every erasure request would raise a false alarm about
    // notices nobody was owed.
    const leadId = await queueReceipt();
    await pool.query("DELETE FROM leads WHERE id = $1", [leadId]);
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.dropped).toBe(1);
    expect(result.dead).toBe(0);
    // Measured, not arithmetic. Deriving it as `before - delivered` leaves a
    // permanent non-zero floor equal to the number of rows ever dropped.
    expect(result.remaining).toBe(0);
  });

  it("says which env var is holding a blocked type back", async () => {
    // A queue reporting `blocked: N` with no way to learn why is how an
    // operator concludes the consumer is broken.
    delete process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
    await queueReceipt();
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.delivered).toBe(0);
    expect(result.blocked).toBe(1);
    expect(result.missingConfig).toContain("SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR");
  });
});

describe("when the database goes away mid-run", () => {
  it("reports the work that did happen instead of discarding it", async () => {
    // The likeliest reason a drain aborts is the database — which is also
    // when the final count fails. Throwing there meant a run that delivered
    // 99 and then lost the connection reported nothing at all.
    await queueReceipt();
    await queueReceipt();
    await queueReceipt();

    // A pool that hands out one connection and then refuses, rather than
    // DROPping the table: the drain holds a row lock on event_outbox, so a
    // DROP waits on ACCESS EXCLUSIVE and the test hangs instead of failing.
    //
    // One row acquisition fails; a subsequent independent connection can
    // still measure the queue. Both snapshots now own bounded connections.
    let delivered = 0;
    let failedOnce = false;
    const failing = {
      connect: async () => {
        if (delivered >= 1 && !failedOnce) {
          failedOnce = true;
          throw new Error("connection terminated");
        }
        return pool.connect();
      },
      query: pool.query.bind(pool),
    } as unknown as typeof pool;

    const transport = transportThat("succeeds");
    const result = await drainOutbox(failing, {
      configured: true,
      async send(message) {
        await transport.send(message);
        delivered += 1;
      },
    });

    expect(result.aborted).toBe(true);
    expect(result.delivered).toBe(1);
    // The database still answers, so the counts are real: two rows queued,
    // one delivered, one still waiting.
    expect(result.remaining).toBe(2);
  });
});

describe("an error inside the transaction, not just at connect time", () => {
  it("marks the run aborted and keeps the deliveries it already made", async () => {
    // The earlier abort test fails at pool.connect(), which is a different
    // branch. Nothing exercised the catch around the transaction itself, so
    // `result.aborted = true` there could be deleted with the suite green.
    await queueReceipt();
    await queueReceipt();
    let stamps = 0;
    const brittle = {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await pool.connect();
        const original = client.query.bind(client);
        // Restored on release. A patched client goes back into the POOL, and
        // the next test to borrow it inherits the fault — the failure looks
        // exactly like a leak and is nothing of the sort.
        const originalRelease = client.release.bind(client);
        client.release = ((...args: unknown[]) => {
          client.query = original as typeof client.query;
          client.release = originalRelease;
          return (originalRelease as (...a: unknown[]) => unknown)(...args);
        }) as typeof client.release;
        client.query = ((...args: unknown[]) => {
          const sql = typeof args[0] === "string" ? args[0] : "";
          if (sql.includes("UPDATE event_outbox") && sql.includes("delivered_at = greatest(now()")) {
            stamps += 1;
            // The first row goes through; the connection dies on the second.
            if (stamps > 1) throw new Error("connection terminated mid-transaction");
          }
          return original(...(args as Parameters<typeof original>));
        }) as typeof client.query;
        return client;
      },
    } as unknown as typeof pool;

    const result = await drainOutbox(brittle, transportThat("succeeds"));

    expect(result.aborted).toBe(true);
    expect(result.delivered).toBe(1);
  });

  it("says so when only the closing measurement fails", async () => {
    // Everything delivered fine; the count at the end did not. Reporting
    // remaining: 0 here would claim an empty queue on no evidence.
    await queueReceipt();
    let counts = 0;
    const brittle = {
      connect: async () => {
        const client = await pool.connect();
        const original = client.query.bind(client);
        const originalRelease = client.release.bind(client);
        client.release = ((...args: unknown[]) => {
          client.query = original as typeof client.query;
          client.release = originalRelease;
          return (originalRelease as (...a: unknown[]) => unknown)(...args);
        }) as typeof client.release;
        client.query = ((...args: unknown[]) => {
          const sql = typeof args[0] === "string" ? args[0] : "";
          // The measurement query only (the claim query also holds a count for
          // the data-request bucket room check, P4b).
          if (sql.includes("count(*)") && sql.includes("AS deliverable")) {
            counts += 1;
            // 1st = the opening measurement; 2nd = the closing one.
            if (counts > 1) throw new Error("connection terminated");
          }
          return original(...(args as Parameters<typeof original>));
        }) as typeof client.query;
        return client;
      },
    } as unknown as typeof pool;

    const result = await drainOutbox(brittle, transportThat("succeeds"));
    expect(result.delivered).toBe(1);
    expect(result.aborted).toBe(true);
    expect(result.remaining).toBeNull();
    expect(result.dead).toBeNull();
  });
});

// WEB-059 P4b: deferred lead notes are folded into ONE summary mail.
describe("the summary mail for deferred lead notes", () => {
  const DEFERRED_PAYLOAD = (n: number) =>
    JSON.stringify({ receiptId: `YL-DEF${n}`, route: "studio", intent: "studio", deferred: true });

  /** A real lead plus its DEFERRED outbox row, as createLead writes them when the instant budget is full. */
  async function queueDeferred(): Promise<string> {
    seq += 1;
    const { rows } = await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       VALUES ('Ada', $1, 'studio', 'secret deferred text', 'tr', $2) RETURNING id`,
      [`deferred${seq}@example.com`, String(seq).padStart(64, "0")],
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('lead_internal_route', $1, $2::jsonb)`,
      [rows[0].id, DEFERRED_PAYLOAD(seq)],
    );
    return rows[0].id as string;
  }

  const undeliveredDeferred = async () =>
    (await pool.query(
      "SELECT count(*)::int AS n FROM event_outbox WHERE payload_json->>'deferred' = 'true' AND delivered_at IS NULL",
    )).rows[0].n as number;

  it("sends ONE message for all of them, to our own inbox, and stamps every row delivered", async () => {
    for (let i = 0; i < 5; i += 1) await queueDeferred();
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);

    expect(transport.sent).toHaveLength(1);
    const mail = transport.sent[0];
    expect(mail.eventType).toBe("lead_internal_route");
    expect(mail.to).toBe(APPROVED_MAIL_IDENTITY.internalAddress);
    expect(mail.data).toMatchObject({ digest: true, route: "digest", count: "5" });
    expect(String(mail.data.intent)).toContain("5 başvurunun anlık bildirimi");
    expect(mail.data).not.toHaveProperty("warning"); // nothing at a ceiling
    // No message text, no person's address in what the provider sees.
    expect(JSON.stringify(transport.sent)).not.toContain("secret deferred text");
    expect(JSON.stringify(transport.sent)).not.toContain("@example.com");
    expect(result).toMatchObject({ delivered: 1, digests: 1, failed: 0, aborted: false, deferred: 0, remaining: 0 });
    expect(await undeliveredDeferred()).toBe(0);
  });

  it("sends nothing extra when no lead is deferred, and reports 0 digests", async () => {
    await queueReceipt(); // an ordinary instant note
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent.map((m) => m.data.route)).toEqual(["studio"]);
    expect(result).toMatchObject({ digests: 0, deferred: 0 });
  });

  it("sends at most one summary per 24 h: later deferred leads wait, then go out together", async () => {
    await queueDeferred();
    await drainOutbox(pool, transportThat("succeeds"));

    await queueDeferred();
    await queueDeferred();
    const early = transportThat("succeeds");
    const waiting = await drainOutbox(pool, early);
    expect(early.sent).toHaveLength(0);
    expect(waiting).toMatchObject({ digests: 0, deferred: 2, remaining: 0, aborted: false });

    // 25 hours after the previous summary was stamped, the next one is due.
    await pool.query(
      `UPDATE event_outbox SET delivered_at = now() - interval '25 hours', created_at = now() - interval '26 hours'
        WHERE delivered_at IS NOT NULL AND payload_json->>'deferred' = 'true'`,
    );
    const due = transportThat("succeeds");
    const sent = await drainOutbox(pool, due);
    expect(due.sent).toHaveLength(1);
    expect(due.sent[0].data).toMatchObject({ count: "2" });
    expect(sent).toMatchObject({ digests: 1, deferred: 0 });
  });

  it("adds a visible WARNING line when a ceiling or the data-request quota is at its limit, and logs a fixed line", async () => {
    await queueDeferred();
    await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       SELECT 'Cap', 'cap-' || i || '@example.com', 'partnership', 'filler', 'en', md5(i::text) || md5((i + 7)::text)
         FROM generate_series(1, 120) i`,
    );
    await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
       SELECT 'dsr-' || i || '@example.com', 'access', repeat('a', 64), now() + interval '1 hour'
         FROM generate_series(1, 300) i`,
    );
    // One data request whose verification mail waits for a free place (P4b).
    await pool.query(
      `WITH req AS (
         INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at)
         VALUES ('dsr-waits@example.com', 'access', repeat('b', 64), now() + interval '1 hour')
         RETURNING id)
       INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       SELECT 'data_request_verification', id, '{"locale":"tr","tokenKeyId":"k","requestDeferred":true}'::jsonb FROM req`,
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const transport = transportThat("succeeds");
      const result = await drainOutbox(pool, transport);
      const warning = String(transport.sent[0].data.warning);
      expect(warning).toContain("başvuru depolama tavanı doldu");
      expect(warning).toContain("veri talebi günlük depolama tavanı doldu");
      expect(warning).toContain("ertelenmiş veri talebi: 1");
      expect(String(transport.sent[0].data.intent)).toContain("UYARI");
      expect(result.deferredRequests).toBe(1);
      expect(warn.mock.calls.map((c) => c.join(" "))).toEqual([
        "lead summary mail sent: notification budget was full; storage or quota ceiling WARNING included",
        "data requests waiting for mail budget: verification mails deferred",
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("drops the deferred note of an erased lead instead of mailing about it", async () => {
    const leadId = await queueDeferred();
    await pool.query("DELETE FROM leads WHERE id = $1", [leadId]);
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.dropped).toBe(1);
    expect((await pool.query("SELECT 1 FROM event_outbox")).rowCount).toBe(0);
  });

  it("keeps the rows, unstamped and unspent, while the internal address is missing", async () => {
    await queueDeferred();
    delete process.env[MAIL_IDENTITY_ENV.internalAddress];
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.digests).toBe(0);
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows).toEqual([{ attempts: 0, delivered_at: null }]);
  });

  it("records a rejected summary as a failed attempt on every row, stamping none, and retries next run", async () => {
    await queueDeferred();
    await queueDeferred();
    const failed = await drainOutbox(pool, transportThat("fails"));
    expect(failed).toMatchObject({ digests: 0, failed: 1, delivered: 0 });
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox ORDER BY id");
    expect(rows.every((r) => r.attempts === 1 && r.delivered_at === null)).toBe(true);
    const retry = transportThat("succeeds");
    expect(await drainOutbox(pool, retry)).toMatchObject({ digests: 1, delivered: 1 });
    expect(retry.sent[0].data).toMatchObject({ count: "2" });
  });

  it("a provider 5xx/429 on the summary spends no attempt (an outage cannot retire the deferred leads or the alert)", async () => {
    await queueDeferred();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
      expect(await drainOutbox(pool, transportThat("provider-down"))).toMatchObject({ digests: 0, failed: 1, transient: 1 });
    }
    expect((await pool.query("SELECT attempts FROM event_outbox")).rows).toEqual([{ attempts: 0 }]);
  });
});

describe("WEB-206: the staff notice of a verified data request does not keep the monitor red", () => {
  // Last in the file on purpose: it widens the type CHECK of this schema to what migration 0012 allows.
  beforeAll(async () => {
    await pool.query("ALTER TABLE event_outbox DROP CONSTRAINT event_outbox_event_type_check");
    await pool.query(`ALTER TABLE event_outbox ADD CONSTRAINT event_outbox_event_type_check CHECK (event_type IN
      ('lead_receipt', 'lead_internal_route', 'data_request_verification', 'data_request_staff_notice'))`);
  });

  async function queueStaffNotice(): Promise<void> {
    const { rows } = await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_state, verification_expires_at)
       VALUES ('ada@example.com', 'access', 'verified', now() + interval '1 hour') RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('data_request_staff_notice', $1, '{}'::jsonb)`,
      [rows[0].id],
    );
  }

  it("a waiting staff notice is not counted as blocked, is never sent and spends no attempt", async () => {
    await queueStaffNotice();
    const transport = transportThat("succeeds");
    const result = await drainOutbox(pool, transport);
    expect(result.blocked).toBe(0);
    expect(result.dead).toBe(0);
    expect(transport.sent).toHaveLength(0);
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows).toEqual([{ attempts: 0, delivered_at: null }]);
  });

  it("a real failure stays visible next to it: an internal route with no address is still blocked", async () => {
    await queueStaffNotice();
    delete process.env[MAIL_IDENTITY_ENV.internalAddress];
    await queueReceipt();
    const result = await drainOutbox(pool, transportThat("succeeds"));
    expect(result.blocked).toBe(1);
  });
});
