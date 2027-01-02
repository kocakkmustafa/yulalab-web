import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "ses" }));

import { POST } from "@/app/api/data-request/route";
import { GET } from "@/app/api/mail/route";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { createDataRequest, verifyDataRequest } from "@/server/data-requests";
import { resetPool } from "@/server/db";
import { MAX_ATTEMPTS } from "@/server/mail";
import { DATA_REQUEST_MAIL_LIMIT, LEAD_INSTANT_LIMIT } from "@/server/mail-admission";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { MAIL_QUOTA_ENV as Q, resetMailQuotaLog } from "@/server/mail-quota";
import { SES_MAIL_ENV } from "@/server/mail-ses-auth";
import { dataRequestDeliveryMissingConfig } from "@/server/mail-templates";
import { STAFF_NOTICE_ENV as S } from "@/server/staff-notice";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * The real queue, the real route and the real roles with the switch on Amazon SES. Amazon itself is made up (`fetch`), and so
 * is its key. No template id is set anywhere in this file; the settings of both other senders always are.
 */
const SCHEMA = "t_msq";
const KEY_ID = ["AKIA", "MADEUP", "MADEUP"].join("");
const SECRET = "made+up/".repeat(5);
const PERSON = "ada.person@example.com";
let db: RoleDatabase;
beforeAll(async () => { db = await openRoleDatabase(SCHEMA); }, 180_000);
afterAll(() => db?.close());

type Sent = { to: string; subject: string; text: string };
const amazon = { sent: [] as Sent[], hosts: new Set<string>(), answers: [] as Array<() => Response> };
const logged: string[] = [];
const env = (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value); };
const as = (role: string) => {
  const url = new URL(testDatabaseUrl("t_msq"));
  url.pathname = `/${SCHEMA}_db`;
  return Object.assign(url, { username: role, password: "" }).toString();
};
/** The mail as Amazon would read it. */
function read(data: string): Sent {
  const [head, body] = Buffer.from(data, "base64").toString("latin1").split("\r\n\r\n");
  const headers = new Map(head.replaceAll("\r\n ", "").split("\r\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
  const subject = headers.get("Subject")!.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8"));
  return { to: headers.get("To")!, subject, text: Buffer.from(body, "base64").toString("utf8") };
}

beforeEach(async () => {
  await db.admin.query("TRUNCATE leads, event_outbox, data_requests, mail_quota_hours CASCADE");
  await db.admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  Object.assign(amazon, { sent: [], hosts: new Set(), answers: [] });
  logged.length = 0;
  resetMailQuotaLog();
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  env({
    [SES_MAIL_ENV.keyId]: KEY_ID, [SES_MAIL_ENV.secret]: SECRET, SENDGRID_API_KEY: "SG.test", MAIL_GOOGLE_KEY: "{}", MAIL_GOOGLE_USER: "sender@example.org",
    [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: "test-key", [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: "test-only-current-secret-with-at-least-32-bytes",
    MAIL_CRON_SECRET: "s", CRON_SECRET: "s", YULA_DATABASE_SCHEMA: SCHEMA,
    YULA_INTAKE_DATABASE_URL: "", YULA_MAIL_DATABASE_URL: as(db.role.mail), YULA_PURGE_DATABASE_URL: "",
  });
  vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
    amazon.hosts.add(new URL(target).host);
    amazon.sent.push(read((JSON.parse(String(init.body)) as { Content: { Raw: { Data: string } } }).Content.Raw.Data));
    return (amazon.answers.shift() ?? (() => Response.json({ MessageId: "1" })))();
  });
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
  }
});
afterEach(async () => {
  // No address, link, key, signature or number of a row in any log line, and no other sender was asked.
  expect(logged.filter((line) => /@|#token=|SG\.|AKIA|made\+up|AWS4|[0-9a-f]{8}-[0-9a-f]{4}-/.test(line))).toEqual([]);
  expect([...amazon.hosts].filter((host) => host !== "email.eu-central-1.amazonaws.com")).toEqual([]);
  await resetPool("mail");
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const refused = (status: number, type = "") => () => Response.json({ __type: type, message: `about ${PERSON}` }, { status });
const silence = (): Response => { throw new DOMException(`no answer in time ${PERSON}`, "TimeoutError"); };
async function drain(): Promise<Record<string, unknown>> {
  const response = await GET(new Request("https://yulalab.com/api/mail", { headers: { authorization: "Bearer s" } }));
  return { status: response.status, ...(await response.json() as Record<string, unknown>) };
}
const request = (email = PERSON) =>
  createDataRequest(db.admin, { email, requestType: "access", locale: "en", displayLocale: "ar" }, { now: new Date(Date.now() - 60_000) });
const lead = (count = 1, deferred = false) => db.admin.query(
  `WITH stored AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     SELECT 'Ada', $2, 'studio', 'Hello', 'tr', md5(random()::text) || md5(random()::text) FROM generate_series(1, $1::int) RETURNING id)
   INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
   SELECT 'lead_internal_route', id, $3::jsonb, now() - interval '1 hour' FROM stored`,
  [count, PERSON, JSON.stringify({ receiptId: "YL-TEST", route: "studio", intent: "studio", ...(deferred ? { deferred: true } : {}) })]);
const rows = async () => (await db.admin.query<{ attempts: number; started: boolean; delivered: boolean }>(
  "SELECT attempts, send_started_at IS NOT NULL AS started, delivered_at IS NOT NULL AS delivered FROM event_outbox ORDER BY created_at, id")).rows;
const wait = (minutes: number) => db.admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 minute' * $1", [minutes]);

describe("a mail that Amazon accepts", () => {
  it("a person's mail goes once, in the language of the page, and its link works", async () => {
    const { token } = await request();
    expect(await drain()).toMatchObject({ status: 200, delivered: 1, blocked: 0, remaining: 0, missingConfig: [] });
    expect(await drain()).toMatchObject({ status: 200, delivered: 0 });
    expect(amazon.sent).toHaveLength(1);
    expect(amazon.sent[0].to).toBe(PERSON);
    expect(amazon.sent[0].subject).toMatch(/\p{Script=Arabic}/u);
    expect(amazon.sent[0].text).toContain("https://yulalab.com/ar/data-request/verify#token=");
    expect(await verifyDataRequest(db.admin, token, { now: new Date() })).toMatchObject({ verified: true });
  });

  it("notes and the summary to ourselves carry our own text and nothing of the person", async () => {
    await lead(2);
    await lead(3, true);
    expect(await drain()).toMatchObject({ status: 200, delivered: 3, digests: 1, missingConfig: [] });
    expect(amazon.sent.map(({ subject }) => subject).sort()).toEqual(["Yeni iletişim mesajı: YL-TEST", "Yeni iletişim mesajı: YL-TEST", "Siteden toplu bildirim"].sort());
    for (const { to, text } of amazon.sent) {
      expect(to).toBe(APPROVED_MAIL_IDENTITY.internalAddress);
      for (const hidden of [PERSON, "Hello", "Ada"]) expect(text).not.toContain(hidden);
    }
  });

  it("a note about a verified request ends when it is accepted: no report of another sender is waited for", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const report = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    env({ [S.enabled]: "1", [S.fallback]: "desk@example.org", [S.eventsKey]: report });
    const { token } = await request();
    await drain();
    await verifyDataRequest(db.admin, token, { now: new Date() });
    expect(await drain()).toMatchObject({ delivered: 1, held: 0, staffNoticeOverdue: false });
    expect(amazon.sent.at(-1)).toMatchObject({ to: "desk@example.org" });
    expect((await rows()).every(({ delivered }) => delivered)).toBe(true);
  });
});

describe("a mail that Amazon does not accept", () => {
  it.each([
    ["429", refused(429, "TooManyRequestsException")], ["the day's limit", refused(400, "ThrottlingException")], ["a refused key", refused(403, "InvalidSignatureException")],
    ["sending paused", refused(400, "SendingPausedException")], ["the domain is not set up", refused(400, "MailFromDomainNotVerifiedException")],
  ])("limit or account (%s): the run stops, no attempt is spent, everything leaves later", async (_name, answer) => {
    await lead(3);
    amazon.answers = [answer];
    expect(await drain()).toMatchObject({ status: 503, delivered: 0, transient: 1, uncertain: 0, held: 0, remaining: 3 });
    expect(amazon.sent).toHaveLength(1);
    expect(await rows()).toEqual(Array(3).fill({ attempts: 0, started: false, delivered: false }));
    expect(await drain()).toMatchObject({ status: 200, delivered: 3, remaining: 0 });
  });

  it("this one refused: an attempt is spent and the others leave", async () => {
    await lead(2);
    amazon.answers = [refused(400, "MessageRejected")];
    expect(await drain()).toMatchObject({ failed: 1, transient: 0, uncertain: 0, delivered: 1, remaining: 1 });
  });

  it.each([["no answer", silence], ["500", refused(500)], ["503", refused(503)]])(
    "outcome unknown (%s): a note to ourselves is held and never sent a second time", async (_name, answer) => {
      await lead(1);
      amazon.answers = [answer];
      expect(await drain()).toMatchObject({ status: 503, delivered: 0, uncertain: 1, held: 1 });
      for (let run = 0; run < 3; run += 1) {
        await wait(5_000);
        expect(await drain()).toMatchObject({ delivered: 0, held: 1, remaining: 0 });
      }
      expect(amazon.sent).toHaveLength(1);
    });

  it("outcome unknown: the verification mail is sent again, same link, five times in all and then held", async () => {
    await request();
    amazon.answers = Array.from({ length: 10 }, () => silence);
    for (let run = 0; run < MAX_ATTEMPTS + 2; run += 1) {
      await drain();
      await wait(5_000);
    }
    expect(amazon.sent).toHaveLength(MAX_ATTEMPTS);
    expect(new Set(amazon.sent.map(({ text }) => text)).size).toBe(1);
    expect(await drain()).toMatchObject({ held: 1, retrying: 0, remaining: 0 });
  });
});

describe("not set up", () => {
  const { keyId, secret } = SES_MAIL_ENV;
  it.each([[keyId, "", keyId], [secret, "", secret], [secret, SECRET.slice(1), `INVALID_${secret}`]])(
    "%s is %j: nobody is asked, no attempt is spent, the run is red and names it, the form is closed", async (name, value, problem) => {
      await lead(1);
      env({ [name]: value });
      expect(await drain()).toMatchObject({ status: 503, delivered: 0, missingConfig: [problem] });
      expect(amazon.hosts.size).toBe(0);
      expect(await rows()).toEqual([{ attempts: 0, started: false, delivered: false }]);
      expect(dataRequestDeliveryMissingConfig()).toEqual([problem]);

      env({ LEADS_ENABLED: "1", YULA_INTAKE_DATABASE_URL: as(db.role.intake), ALTCHA_ENABLED: "0", REQUEST_GATE_ENABLED: "0" });
      const closed = await POST(new Request("https://yulalab.com/api/data-request", {
        method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com" },
        body: JSON.stringify({ email: PERSON, requestType: "delete", product: "lifeos", locale: "en", displayLocale: "de" }),
      }));
      await resetPool("intake");
      expect(closed.status).toBe(503);
      expect((await db.admin.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);

      env({ [name]: name === keyId ? KEY_ID : SECRET });
      expect(dataRequestDeliveryMissingConfig()).toEqual([]);
      expect(await drain()).toMatchObject({ status: 200, delivered: 1 });
    });
});

/** The limit of the day is a number in the code for every sender: a change of the sender is no second helping. */
describe("no setting lifts the limit of the day", () => {
  const HUGE = "999999999";
  const SETTINGS: Array<[string, Record<string, string>]> = [
    ["none", {}], ["the largest quota", { [Q.enabled]: "1", [Q.timeZone]: "UTC", [Q.otherProductsPercent]: "0", [Q.hour]: HUGE, [Q.day]: HUGE, [Q.recipientDay]: HUGE }],
  ];
  /** Mails of the last day, whoever sent them. */
  const left = (count: number, type: string) => db.admin.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at, send_started_at, attempts)
     SELECT $2, gen_random_uuid(), '{}', now() - interval '1 hour', now(), now(), 1 FROM generate_series(1, $1::int)`, [count, type]);

  it.each(SETTINGS)("verification mails, at the moment of sending: %s", async (_name, values) => {
    env(values);
    await left(DATA_REQUEST_MAIL_LIMIT - 1, "data_request_verification");
    await request("one@example.com");
    await request("two@example.com");
    expect(await drain()).toMatchObject({ delivered: 1, remaining: 1 });
    expect(await drain()).toMatchObject({ delivered: 0, remaining: 1 });
    expect(amazon.sent).toHaveLength(1);
  });

  it.each(SETTINGS)("notes to ourselves, with the notes about requests on: %s", async (_name, values) => {
    env({ ...values, [S.enabled]: "1", [S.fallback]: "desk@example.org" });
    await left(LEAD_INSTANT_LIMIT - 1, "lead_internal_route");
    await lead(2);
    expect(await drain()).toMatchObject({ delivered: 1, remaining: 1 });
    expect(await drain()).toMatchObject({ delivered: 0, remaining: 1 });
    expect(amazon.sent).toHaveLength(1);
  });
});
