import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createIsolatedSchema, testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { UNSTATED_PROCESS_LOCALE } from "@/i18n/process-locale";
import { deletionRequestPayload } from "@/lib/forms/deletion-request";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
} from "@/server/data-request-token";
import { drainOutbox, type MailMessage } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { templateFor } from "@/server/mail-templates";

installFakeTemplateIds();

/**
 * YL-065 a on a real PostgreSQL: page language -> request -> stored row -> mail -> link, for all
 * fourteen, and the rows written before the contract. The mail is captured, never sent.
 */
const SCHEMA = "t_process_locale";
const ORIGIN = "https://yulalab.com";
const KEY_ID = "2026-12-current";
const ENV: Record<string, string> = {
  YULA_DATABASE_SCHEMA: SCHEMA,
  YULA_MAIL_DATABASE_URL: "postgres://mail-test@invalid.invalid/yula",
  YULA_PURGE_DATABASE_URL: "postgres://purge-test@invalid.invalid/yula",
  NEXT_PUBLIC_SITE_URL: ORIGIN,
  LEADS_ENABLED: "1",
  STUDIO_ENABLED: "true",
  SENDGRID_API_KEY: "SG.test",
  [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: KEY_ID,
  [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: "test-only-process-locale-secret-with-32-bytes",
  [MAIL_IDENTITY_ENV.fromEmail]: APPROVED_MAIL_IDENTITY.fromEmail,
  [MAIL_IDENTITY_ENV.fromName]: APPROVED_MAIL_IDENTITY.fromName,
  [MAIL_IDENTITY_ENV.replyToEmail]: APPROVED_MAIL_IDENTITY.replyToEmail,
  ...FAKE_TEMPLATE_IDS,
};
let pool: Pool;

const ROLES = ["intake", "mail", "purge"].map((name) => `${SCHEMA}_${name}`);
const migration = (file: string) => readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${file}`), "utf8");

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA);
  await pool.query(migration("0002_leads_consents_outbox.sql"));
  await pool.query(`BEGIN;
    ${migration("0003_data_request_verification.sql")}
    ${ROLES.map((role) => `DROP ROLE IF EXISTS ${role};
      CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;`).join("\n")}
    SELECT set_config('yulalab.runtime_role', '${ROLES[0]}', true),
           set_config('yulalab.target_schema', '${SCHEMA}', true),
           set_config('yulalab.intake_role', '${ROLES[0]}', true),
           set_config('yulalab.mail_role', '${ROLES[1]}', true),
           set_config('yulalab.purge_role', '${ROLES[2]}', true);
    ${migration("0004_access_boundary.sql")}
    COMMIT;`);
  await applyMailDrainMigrations(pool, ROLES[1]);
  await pool.query(migration("0011_data_request_product.sql"));
});
afterAll(async () => {
  await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE; DROP ROLE ${ROLES.join(", ")};`);
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE leads, lead_consents, event_outbox, data_requests CASCADE");
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = ROLES[0];
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", url.toString());
  (await import("@/server/rate-limit")).resetRateLimit();
});
afterEach(async () => {
  await (await import("@/server/db")).resetPool("intake");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const request = (route: string, payload: unknown) => new Request(`${ORIGIN}${route}`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN },
  body: JSON.stringify(payload),
});
async function askForData(payload: unknown) {
  return (await import("@/app/api/data-request/route")).POST(request("/api/data-request", payload));
}
async function drain() {
  const sent: MailMessage[] = [];
  const result = await drainOutbox(pool, { configured: true, async send(message) { sent.push(message); } });
  return { sent, result };
}
const storedLocale = async () =>
  (await pool.query("SELECT payload_json->>'locale' AS locale FROM event_outbox")).rows.map((row) => row.locale);

describe.each(SUPPORTED_LOCALES)("page language %s", (locale) => {
  const expected = locale === "tr" ? "tr" : "en";
  const own = locale === "tr" || locale === "en";

  it("deletion request: the row, the mail, the template and the link carry one process language", async () => {
    const response = await askForData(deletionRequestPayload({ email: "ada@example.com", product: "lifeos", locale }));
    expect(response.status).toBe(202);
    expect(await storedLocale()).toEqual([expected]);
    const { sent } = await drain();
    expect(sent.map((mail) => mail.locale)).toEqual([expected]);
    expect(String(sent[0].data.verificationUrl).split("#")[0])
      .toBe(`${ORIGIN}/${expected}/data-request/verify`);
    expect(templateFor("data_request_verification", sent[0].locale))
      .toBe(FAKE_TEMPLATE_IDS[`SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${expected === "tr" ? "TR" : "EN"}`]);
  });

  it("a raw page language sent to the data-request route is refused unless it is a process language", async () => {
    const response = await askForData({ email: "ada@example.com", requestType: "access", locale });
    expect(response.status).toBe(own ? 202 : 400);
    expect(await storedLocale()).toEqual(own ? [locale] : []);
  });

  it("lead: stored as it is or refused, never stored in another language", async () => {
    const { POST } = await import("@/app/api/leads/route");
    const response = await POST(request("/api/leads", {
      name: "Ada", email: "ada@example.com", intent: "product", message: "Hello", locale, consent: true, website: "",
    }));
    expect(response.status).toBe(own ? 201 : 400);
    const { rows } = await pool.query("SELECT locale FROM leads");
    expect(rows).toEqual(own ? [{ locale }] : []);
  });
});

describe("rows and callers from before the contract", () => {
  it("a data request without a language is still a Turkish one", async () => {
    expect((await askForData({ email: "ada@example.com", requestType: "access" })).status).toBe(202);
    expect(await storedLocale()).toEqual([UNSTATED_PROCESS_LOCALE]);
  });

  it.each(["tr", "en"])("a queued %s row is sent in %s", async (locale) => {
    await askForData({ email: "ada@example.com", requestType: "access", locale: locale === "tr" ? "en" : "tr" });
    await pool.query("UPDATE event_outbox SET payload_json = payload_json || $1::jsonb", [JSON.stringify({ locale })]);
    expect((await drain()).sent.map((mail) => mail.locale)).toEqual([locale]);
  });

  it("a queued row with no language at all is held too", async () => {
    await askForData({ email: "ada@example.com", requestType: "access" });
    await pool.query("UPDATE event_outbox SET payload_json = payload_json - 'locale'");
    expect((await drain()).result).toMatchObject({ delivered: 0, failed: 0, dropped: 0, blocked: 1 });
  });

  it.each(["de", "TR", "", null, 7])("a queued row with the unknown language %j is held: not sent, not counted, not dropped", async (locale) => {
    await askForData({ email: "ada@example.com", requestType: "access" });
    await pool.query("UPDATE event_outbox SET payload_json = payload_json || $1::jsonb", [JSON.stringify({ locale })]);
    const { sent, result } = await drain();
    expect(sent).toEqual([]);
    expect(result).toMatchObject({ delivered: 0, failed: 0, dropped: 0, blocked: 1 });
    const { rows } = await pool.query("SELECT attempts, delivered_at FROM event_outbox");
    expect(rows).toEqual([{ attempts: 0, delivered_at: null }]);
  });
});
