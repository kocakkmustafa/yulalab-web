import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, dropSchema } from "./helpers/attribution-db";
import { drainOutbox } from "@/server/mail";
import type { MailMessage, MailTransport } from "@/server/mail";
import { MailProviderRejectionError } from "@/server/mail-provider";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";

installFakeTemplateIds();

// WEB-075 slice 5: recipient resolution and the digest's provider-failure branches, against a real schema.
const SCHEMA = "t_mail_drain_edges";
let pool: Pool;

function transportThatFails(error: unknown): MailTransport & { attempts: MailMessage[] } {
  const attempts: MailMessage[] = [];
  return { attempts, configured: true, async send(m) { attempts.push(m); throw error; } };
}
function okTransport(): MailTransport & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return { sent, configured: true, async send(m) { sent.push(m); } };
}

function setEnv(withInternal = true): void {
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  if (withInternal) process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  else delete process.env[MAIL_IDENTITY_ENV.internalAddress];
  process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-data-request-secret-at-least-32-bytes";
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
}

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  for (const file of ["0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]) {
    await pool.query(readFileSync(path.resolve(import.meta.dirname, "../db/migrations", file), "utf8"));
  }
  await applyMailDrainMigrations(pool);
  // The two columns 0004 adds and the drain reads; the rest of 0004 is role grants this test does not need.
  await pool.query(`ALTER TABLE data_requests
    ADD COLUMN verification_token_key_id text, ADD COLUMN verification_queue_expires_at timestamptz`);
});
afterAll(async () => { await dropSchema(pool, SCHEMA); });
afterEach(() => { vi.restoreAllMocks(); });
beforeEach(async () => {
  await pool.query("TRUNCATE leads, event_outbox, data_requests CASCADE");
  setEnv();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const queueAlert = () => pool.query(
  `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
   VALUES ('lead_internal_route', gen_random_uuid(), '{"deferred":true,"alert":true}'::jsonb)`,
);
const attemptsOf = async () => (await pool.query("SELECT attempts, delivered_at FROM event_outbox")).rows[0];

describe("digest provider failures", () => {
  it("a provider 4xx spends an attempt, leaves the row queued and does not mark the run uncertain", async () => {
    await queueAlert();
    const transport = transportThatFails(new MailProviderRejectionError(400));
    const result = await drainOutbox(pool, transport);
    expect(transport.attempts).toHaveLength(1);
    expect(result).toMatchObject({ failed: 1, digests: 0, delivered: 0, uncertain: 0, transient: 0, aborted: false });
    const row = await attemptsOf();
    expect(row.attempts).toBe(1);
    expect(row.delivered_at).toBeNull();
  });

  it("a provider 5xx is transient: it spends no attempt", async () => {
    await queueAlert();
    const result = await drainOutbox(pool, transportThatFails(new MailProviderRejectionError(503)));
    expect(result).toMatchObject({ failed: 1, transient: 1, uncertain: 0, aborted: false });
    expect((await attemptsOf()).attempts).toBe(0);
  });

  it("a network error after the send began is uncertain and aborts the run", async () => {
    await queueAlert();
    const result = await drainOutbox(pool, transportThatFails(new Error("socket hang up")));
    expect(result).toMatchObject({ failed: 1, uncertain: 1, aborted: true, digests: 0 });
    expect((await attemptsOf()).attempts).toBe(1);
  });

  it("with no internal address configured the digest is skipped and nothing is sent", async () => {
    setEnv(false);
    await queueAlert();
    const transport = okTransport();
    const result = await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect(result.digests).toBe(0);
    expect((await attemptsOf()).delivered_at).toBeNull();
  });
});

describe("recipient resolution", () => {
  it("drops a lead notice whose lead was erased instead of sending it", async () => {
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('lead_internal_route', gen_random_uuid(), '{}'::jsonb)`,
    );
    const transport = okTransport();
    await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
  });

  it("blocks a lead notice when the internal address is not configured, without burning attempts", async () => {
    setEnv(false);
    const lead = await pool.query(
      `INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
       VALUES ('Ada', 'a@example.com', 'studio', 'hello', 'tr', repeat('0', 64)) RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json) VALUES ('lead_internal_route', $1, '{}'::jsonb)`,
      [lead.rows[0].id],
    );
    const transport = okTransport();
    await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    expect((await attemptsOf()).attempts).toBe(0);
  });

  it("expires a data request whose verification queue window has passed and mails nothing", async () => {
    const req = await pool.query(
      `INSERT INTO data_requests (email, request_type, verification_token_hash, verification_expires_at,
                                  verification_token_key_id, verification_queue_expires_at)
       VALUES ('dsr@example.com', 'access', repeat('a', 64), now() + interval '1 hour',
               '2026-08-current', now() - interval '1 minute') RETURNING id`,
    );
    await pool.query(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
       VALUES ('data_request_verification', $1, '{"locale":"tr","tokenKeyId":"2026-08-current"}'::jsonb)`,
      [req.rows[0].id],
    );
    const transport = okTransport();
    await drainOutbox(pool, transport);
    expect(transport.sent).toHaveLength(0);
    const state = await pool.query("SELECT verification_state, verification_token_hash FROM data_requests");
    expect(state.rows[0]).toEqual({ verification_state: "expired", verification_token_hash: null });
  });
});
