import "./helpers/sender-sendgrid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { applyMailDrainMigrations } from "./helpers/mail-lease-db";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
} from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { drainOutbox, type MailMessage, type MailTransport } from "@/server/mail";
import { purgeExpiredVerifications, VERIFICATION_WINDOW_HOURS } from "@/server/data-requests";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";

installFakeTemplateIds();

/**
 * WEB-061 (d)(e) and WEB-231: the whole account-deletion flow against a real PostgreSQL, in open mode
 * (LEADS_ENABLED=1, as the CI "open mode" build sets it), through the real route handlers:
 * submit -> pending row -> verification mail (a capturing transport: nothing is ever sent) -> link ->
 * verified -> duplicate refused -> expired link -> the text the person reads. Roles and migrations are
 * the ones of tests/data-request-route.test.ts.
 */
const SCHEMA = "t_dsr_flow";
const ORIGIN = "https://yulalab.com";
const INTAKE_ROLE = "t_dsr_flow_intake";
const MAIL_ROLE = "t_dsr_flow_mail";
const PURGE_ROLE = "t_dsr_flow_purge";
let pool: Pool;

const roleLoginUrl = (schema: string, username: string) => {
  const url = new URL(testDatabaseUrl(schema));
  url.username = username;
  return url.toString();
};
const migration = (file: string) => readFileSync(path.resolve(import.meta.dirname, `../db/migrations/${file}`), "utf8");

beforeAll(async () => {
  pool = new Pool({ connectionString: testDatabaseUrl(SCHEMA), max: 6 });
  const first = ["0001_attribution.sql", "0002_leads_consents_outbox.sql", "0003_data_request_verification.sql"]
    .map(migration).join("\n");
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    CREATE SCHEMA ${SCHEMA};
    SET LOCAL search_path = ${SCHEMA};
    ${first}
    DROP ROLE IF EXISTS ${INTAKE_ROLE};
    DROP ROLE IF EXISTS ${MAIL_ROLE};
    DROP ROLE IF EXISTS ${PURGE_ROLE};
    CREATE ROLE ${INTAKE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${MAIL_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE ${PURGE_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    SELECT set_config('yulalab.runtime_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.target_schema', '${SCHEMA}', false);
    SELECT set_config('yulalab.intake_role', '${INTAKE_ROLE}', false);
    SELECT set_config('yulalab.mail_role', '${MAIL_ROLE}', false);
    SELECT set_config('yulalab.purge_role', '${PURGE_ROLE}', false);
    ${migration("0004_access_boundary.sql")}
    ${migration("0009_request_gate.sql")}
    COMMIT;
  `);
  await applyMailDrainMigrations(pool, MAIL_ROLE);
  // 0011 (product column) carries its own transaction and pins the current schema.
  const client = await pool.connect();
  try {
    await client.query(`SET search_path = ${SCHEMA}`);
    await client.query(migration("0011_data_request_product.sql"));
  } finally {
    await client.query("RESET search_path");
    client.release();
  }
});

afterAll(async () => {
  await pool.query(`BEGIN;
    DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
    DROP ROLE IF EXISTS ${INTAKE_ROLE}, ${MAIL_ROLE}, ${PURGE_ROLE};
    COMMIT;`);
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE data_requests, event_outbox CASCADE");
  await pool.query("TRUNCATE request_gate_buckets, request_gate_salts");
  process.env.YULA_DATABASE_SCHEMA = SCHEMA;
  process.env.YULA_INTAKE_DATABASE_URL = roleLoginUrl(SCHEMA, INTAKE_ROLE);
  process.env.YULA_MAIL_DATABASE_URL = "postgres://mail-test@invalid.invalid/yula";
  process.env.YULA_PURGE_DATABASE_URL = "postgres://purge-test@invalid.invalid/yula";
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
  process.env.LEADS_ENABLED = "1"; // open mode
  process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
  process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV];
  delete process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV];
  process.env.SENDGRID_API_KEY = "SG.test";
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
  process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN = FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
  delete process.env.ALTCHA_ENABLED; // proof of work is flag-gated and off here, as in the open-mode build
  const { resetRateLimit } = await import("@/server/rate-limit");
  resetRateLimit();
});

afterEach(async () => {
  const { resetPool } = await import("@/server/db");
  await resetPool("intake");
  for (const key of [
    "YULA_INTAKE_DATABASE_URL", "YULA_MAIL_DATABASE_URL", "YULA_PURGE_DATABASE_URL", "YULA_DATABASE_SCHEMA", "LEADS_ENABLED",
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, "SENDGRID_API_KEY",
    "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR", "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN",
    ...Object.values(MAIL_IDENTITY_ENV),
  ]) delete process.env[key];
  vi.restoreAllMocks();
});

async function submit(email: string, locale: "tr" | "en" = "en", product: "lifeos" | "motion" = "lifeos") {
  const { POST } = await import("@/app/api/data-request/route");
  return POST(new Request(`${ORIGIN}/api/data-request`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, requestType: "delete", product, locale }),
  }));
}

async function verifyToken(token: string) {
  const { POST } = await import("@/app/api/data-request/route");
  const response = await POST(new Request(`${ORIGIN}/api/data-request`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ token }),
  }));
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

/** The mail is only captured, never sent. Returns the messages one drain delivers. */
async function drain(): Promise<MailMessage[]> {
  const sent: MailMessage[] = [];
  const transport: MailTransport = { configured: true, async send(message) { sent.push(message); } };
  await drainOutbox(pool, transport);
  return sent;
}

const tokenOf = (mail: MailMessage) => String(mail.data.verificationUrl).split("#token=")[1];

describe("the account-deletion flow end to end (open mode, real database)", () => {
  it("submit -> pending row -> mail with the link -> verified -> replay and duplicate refused", async () => {
    // (d) the person's receipt: the route answers the fixed 202 the form turns into "Your request was received",
    // and the same submission queues exactly one verification mail to the address.
    const first = await submit("Ada@Example.com");
    expect(first.status).toBe(202);
    await expect(first.json()).resolves.toEqual({ status: "submitted" });

    const pending = await pool.query(
      "SELECT email, request_type, product, verification_state, verification_token_hash, verification_sent_at FROM data_requests",
    );
    expect(pending.rows).toHaveLength(1);
    expect(pending.rows[0]).toMatchObject({
      email: "ada@example.com", request_type: "delete", product: "lifeos", verification_state: "pending", verification_sent_at: null,
    });
    expect(pending.rows[0].verification_token_hash).toMatch(/^[0-9a-f]{64}$/);
    const queued = await pool.query("SELECT event_type FROM event_outbox");
    expect(queued.rows).toEqual([{ event_type: "data_request_verification" }]);

    const mails = await drain();
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe("ada@example.com");
    expect(mails[0].locale).toBe("en");
    const token = tokenOf(mails[0]);
    expect(token).toMatch(/^[0-9a-f]{104}$/);
    expect(mails[0].data.verificationUrl).toBe(`${ORIGIN}/en/data-request/verify#token=${token}`);
    const sentRow = await pool.query(
      "SELECT EXTRACT(EPOCH FROM (verification_expires_at - verification_sent_at))::int AS window_seconds FROM data_requests",
    );
    expect(sentRow.rows[0].window_seconds).toBe(VERIFICATION_WINDOW_HOURS * 3600);

    // A duplicate within the window: the same 202, but no second request and no second mail, only its place (YL-092).
    const duplicate = await submit("ada@example.com");
    expect(duplicate.status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
    expect((await pool.query("SELECT payload_json->'repeated' AS repeated FROM event_outbox WHERE event_type = 'data_request_verification' ORDER BY created_at")).rows)
      .toEqual([{ repeated: null }, { repeated: true }]);
    expect(await drain()).toHaveLength(0);

    // Opening the link: verified, the token is spent (the staff notice of 0012 is covered by data-request-lifecycle.test.ts).
    expect(await verifyToken(token)).toEqual({ status: 200, body: { verified: true } });
    const verified = await pool.query("SELECT verification_state, verification_token_hash FROM data_requests");
    expect(verified.rows[0]).toEqual({ verification_state: "verified", verification_token_hash: null });

    // The link cannot be spent twice, and a verified request still counts as a duplicate inside the window.
    expect(await verifyToken(token)).toEqual({ status: 200, body: { verified: false } });
    expect((await submit("ada@example.com")).status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(1);
    // The same address for the other product is a separate request.
    expect((await submit("ada@example.com", "en", "motion")).status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(2);
  });

  it("WEB-231: an expired link verifies nothing and the text says: send the form again; sending it again really gives a working link", async () => {
    expect((await submit("expired@example.com", "tr")).status).toBe(202);
    const [mail] = await drain();
    const oldToken = tokenOf(mail);

    // Age the request past its window: sent more than the window ago, so the link has expired.
    await pool.query(
      `UPDATE data_requests
          SET created_at = now() - interval '26 hours',
              verification_sent_at = now() - interval '25 hours',
              verification_expires_at = now() - interval '1 hour'`,
    );
    // The route answers exactly like an unknown or used link (no oracle): 200 with verified false.
    expect(await verifyToken(oldToken)).toEqual({ status: 200, body: { verified: false } });
    expect((await pool.query("SELECT verification_state FROM data_requests")).rows[0].verification_state).toBe("pending");
    // That answer is what the verification page shows as `failed`, in every language, and `failed` says
    // what to do when the link has expired.
    const { GET } = await import("@/app/[locale]/data-request/verify/route");
    for (const locale of SUPPORTED_LOCALES) {
      const html = await (await GET(new Request(`${ORIGIN}/${locale}/data-request/verify`), { params: Promise.resolve({ locale }) })).text();
      const failed = VERIFICATION_COPY[locale].failed;
      const encoded = JSON.stringify(failed).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
      expect(html, locale).toContain(`status.textContent = verified ? ${JSON.stringify(VERIFICATION_COPY[locale].verified)} : ${encoded};`);
      // The expiry sentence is the one this order added: hand-written below, so an edit of the catalogue cannot pass by itself.
      expect(failed.endsWith(EXPIRED_HINT[locale]), locale).toBe(true);
    }

    // The scheduled purge marks it expired (still no verification possible).
    expect(await purgeExpiredVerifications(pool, new Date())).toBeGreaterThanOrEqual(1);
    expect((await pool.query("SELECT verification_state FROM data_requests")).rows[0].verification_state).toBe("expired");

    // "Send this form again": the old request is past the duplicate window, so a new one is opened,
    // a new mail goes out and its link verifies; the old link stays dead.
    expect((await submit("expired@example.com", "tr")).status).toBe(202);
    expect((await pool.query("SELECT 1 FROM data_requests")).rowCount).toBe(2);
    const [fresh] = await drain();
    expect(fresh.to).toBe("expired@example.com");
    const newToken = tokenOf(fresh);
    expect(newToken).not.toBe(oldToken);
    expect(await verifyToken(oldToken)).toEqual({ status: 200, body: { verified: false } });
    expect(await verifyToken(newToken)).toEqual({ status: 200, body: { verified: true } });
  });
});

const EXPIRED_HINT: Record<(typeof SUPPORTED_LOCALES)[number], string> = {
  tr: "talep formunu yeniden gönderin.",
  en: "send the request form again to get a new link.",
  "es-419": "vuelve a enviar el formulario de solicitud para recibir un enlace nuevo.",
  "pt-BR": "envie o formulário de solicitação novamente para receber um novo link.",
  de: "senden Sie das Anfrageformular erneut, um einen neuen Link zu erhalten.",
  fr: "renvoyez le formulaire de demande pour recevoir un nouveau lien.",
  ja: "依頼フォームをもう一度送信して新しいリンクを受け取ってください。",
  ar: "فأرسل نموذج الطلب مرة أخرى للحصول على رابط جديد.",
  it: "invia di nuovo il modulo di richiesta per ricevere un nuovo link.",
  ko: "요청 양식을 다시 제출해 새 링크를 받으세요.",
  id: "kirim ulang formulir permintaan untuk mendapatkan tautan baru.",
  pl: "wyślij formularz wniosku ponownie, aby otrzymać nowy link.",
  hi: "नया लिंक पाने के लिए अनुरोध फ़ॉर्म दोबारा भेजें।",
  "zh-Hans": "请重新提交申请表单以获取新链接。",
};
