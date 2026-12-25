import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/data/mail-provider-switch", () => ({ MAIL_PROVIDER: "google" }));

import { POST } from "@/app/api/data-request/route";
import { GET } from "@/app/api/mail/route";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, openDataRequestLink } from "@/server/data-request-token";
import { createDataRequest, verifyDataRequest } from "@/server/data-requests";
import { resetPool } from "@/server/db";
import { MAX_ATTEMPTS } from "@/server/mail";
import { admitDataRequest, admitLead, DATA_REQUEST_MAIL_LIMIT, LEAD_INSTANT_LIMIT, MAIL_RUN_LIMIT } from "@/server/mail-admission";
import { forgetGoogleToken, GOOGLE_MAIL_ENV } from "@/server/mail-google-auth";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { MAIL_QUOTA_ENV as Q, resetMailQuotaLog } from "@/server/mail-quota";
import { dataRequestDeliveryMissingConfig } from "@/server/mail-templates";
import { STAFF_NOTICE_ENV as S } from "@/server/staff-notice";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { tolerateServerTermination } from "./helpers/pool-termination";

/**
 * YL-094: the real queue, the real route and the real roles with the switch on Google. Google itself is made up (`fetch`),
 * the key is made here. No template id is set anywhere in this file, and the key of the other sender always is.
 */
const [DB, SCHEMA] = ["t_mgq_db", "t_mgq"];
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
const ROLE = Object.fromEntries(NAMES.map((name) => [name, `t_mgq_${name}`])) as Record<(typeof NAMES)[number], string>;
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const KEY_FILE = JSON.stringify({ type: "service_account", client_email: "made-up@made-up.iam.gserviceaccount.com", private_key_id: "key-1", private_key: PEM });
const TOKEN = "ya29.made-up-token";
const PERSON = "ada.person@example.com";
let root: Pool;
let admin: Pool;
let closing = false;

const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${DB}`;
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const open = (connectionString: string, max: number) =>
  tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(ROLE).join(", ")}`);

beforeAll(async () => {
  root = open(testDatabaseUrl("public"), 1);
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.query(`CREATE DATABASE ${DB}`);
  await root.query(`REVOKE TEMPORARY ON DATABASE ${DB} FROM PUBLIC`);
  for (const name of NAMES) {
    await root.query(`CREATE ROLE ${ROLE[name]} ${name === "viewowner" ? "NOLOGIN" : "LOGIN"} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
  }
  await root.query(`ALTER ROLE ${ROLE.count} CONNECTION LIMIT 2`);
  await root.query(`ALTER ROLE ${ROLE.tally} CONNECTION LIMIT 8`);
  await root.query(`ALTER ROLE ${ROLE.count} SET statement_timeout = '10s'`);
  admin = open(url(), 3);
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${ROLE.owner}`);
  await admin.query(`GRANT ${ROLE.viewowner} TO ${ROLE.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  const target = new URL(url(ROLE.owner));
  target.searchParams.delete("options");
  await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
      NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: target.toString(), YULA_MIGRATE_SCHEMA: SCHEMA,
      YULA_MIGRATE_INTAKE_ROLE: ROLE.intake, YULA_MIGRATE_MAIL_ROLE: ROLE.mail, YULA_MIGRATE_PURGE_ROLE: ROLE.purge,
      YULA_MIGRATE_COUNT_ROLE: ROLE.count, YULA_MIGRATE_TALLY_ROLE: ROLE.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: ROLE.viewowner,
    } as NodeJS.ProcessEnv,
  });
}, 180_000);
afterAll(async () => {
  closing = true;
  await admin?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
});

type Sent = { to: string; subject: string; text: string };
const google = { sent: [] as Sent[], hosts: new Set<string>(), answers: [] as Array<() => Response>, tokens: 0 };
const logged: string[] = [];
const env = (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value); };
/** The mail as Google would read it. */
function read(raw: string): Sent {
  const [head, body] = Buffer.from(raw, "base64url").toString("latin1").split("\r\n\r\n");
  const headers = new Map(head.replaceAll("\r\n ", "").split("\r\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
  const subject = headers.get("Subject")!.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8"));
  return { to: headers.get("To")!, subject, text: Buffer.from(body, "base64").toString("utf8") };
}

beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests, mail_quota_hours CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  Object.assign(google, { sent: [], hosts: new Set(), answers: [], tokens: 0 });
  logged.length = 0;
  forgetGoogleToken();
  resetMailQuotaLog();
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  env({
    [GOOGLE_MAIL_ENV.key]: KEY_FILE, [GOOGLE_MAIL_ENV.user]: "sender@example.org", SENDGRID_API_KEY: "SG.test",
    [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: "test-key", [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: "test-only-current-secret-with-at-least-32-bytes",
    MAIL_CRON_SECRET: "s", CRON_SECRET: "s", YULA_DATABASE_SCHEMA: SCHEMA,
    YULA_INTAKE_DATABASE_URL: "", YULA_MAIL_DATABASE_URL: url(ROLE.mail), YULA_PURGE_DATABASE_URL: "",
  });
  vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
    const { host } = new URL(target);
    google.hosts.add(host);
    if (host === "oauth2.googleapis.com") {
      google.tokens += 1;
      return Response.json({ access_token: TOKEN, expires_in: 3599 });
    }
    google.sent.push(read((JSON.parse(String(init.body)) as { raw: string }).raw));
    return (google.answers.shift() ?? (() => Response.json({ id: "1" })))();
  });
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
  }
});
afterEach(async () => {
  // No address, key, token or number of a row in any log line, and the other sender was never asked.
  expect(logged.filter((line) => /@|SG\.|ya29|PRIVATE KEY|[0-9a-f]{8}-[0-9a-f]{4}-/.test(line))).toEqual([]);
  expect([...google.hosts].filter((host) => !["oauth2.googleapis.com", "gmail.googleapis.com"].includes(host))).toEqual([]);
  await resetPool("mail");
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const refused = (status: number, reason?: string) => () => Response.json(reason ? { error: { code: status, errors: [{ reason, message: PERSON }] } } : {}, { status });
const silence = (): Response => { throw new DOMException(`no answer in time ${TOKEN}`, "TimeoutError"); };
async function drain(): Promise<Record<string, unknown>> {
  const response = await GET(new Request("https://yulalab.com/api/mail", { headers: { authorization: "Bearer s" } }));
  return { status: response.status, ...(await response.json() as Record<string, unknown>) };
}
const request = (email = PERSON) =>
  createDataRequest(admin, { email, requestType: "access", locale: "en", displayLocale: "ar" }, { now: new Date(Date.now() - 60_000) });
const lead = (count = 1, deferred = false) => admin.query(
  `WITH stored AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
     SELECT 'Ada', $2, 'studio', 'Hello', 'tr', md5(random()::text) || md5(random()::text) FROM generate_series(1, $1::int) RETURNING id)
   INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
   SELECT 'lead_internal_route', id, $3::jsonb, now() - interval '1 hour' FROM stored`,
  [count, PERSON, JSON.stringify({ receiptId: "YL-TEST", route: "studio", intent: "studio", ...(deferred ? { deferred: true } : {}) })]);
const rows = async () => (await admin.query<{ attempts: number; started: boolean; delivered: boolean }>(
  "SELECT attempts, send_started_at IS NOT NULL AS started, delivered_at IS NOT NULL AS delivered FROM event_outbox ORDER BY created_at, id")).rows;
const wait = (minutes: number) => admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 minute' * $1", [minutes]);

describe("the form with Google as the sender", () => {
  const post = (body: object) => POST(new Request("https://yulalab.com/api/data-request", {
    method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com" }, body: JSON.stringify(body),
  }));
  const submission = { email: PERSON, requestType: "delete", product: "lifeos", locale: "en", displayLocale: "de" };
  beforeEach(() => env({ LEADS_ENABLED: "1", YULA_INTAKE_DATABASE_URL: url(ROLE.intake), ALTCHA_ENABLED: "0", REQUEST_GATE_ENABLED: "0" }));
  afterEach(() => resetPool("intake"));

  it("a deletion request is taken without a setting of the other sender, its mail leaves and its link works", async () => {
    vi.stubEnv("SENDGRID_API_KEY", "");
    const response = await post(submission);
    expect([response.status, await response.json()]).toEqual([202, { status: "submitted" }]);
    await drain();
    await vi.waitFor(() => expect(google.sent).toHaveLength(1));
    expect(google.sent[0].to).toBe(PERSON);
    const token = /#token=(\S+)/.exec(google.sent[0].text)![1];
    expect((await post({ token })).status).toBe(200);
    expect((await admin.query("SELECT verification_state, product FROM data_requests")).rows).toEqual([{ verification_state: "verified", product: "lifeos" }]);
  });

  it("without Google's key nothing is taken, although the other sender's key is there", async () => {
    vi.stubEnv(GOOGLE_MAIL_ENV.key, "");
    expect((await post(submission)).status).toBe(503);
    expect((await admin.query("SELECT 1 FROM data_requests")).rowCount).toBe(0);
  });
});

describe("a mail that Google accepts", () => {
  it("a person's mail goes once, in the language of the page, and its link works", async () => {
    const { token } = await request();
    expect(await drain()).toMatchObject({ status: 200, delivered: 1, blocked: 0, remaining: 0, missingConfig: [] });
    expect(await drain()).toMatchObject({ status: 200, delivered: 0 });
    expect(google.sent).toHaveLength(1);
    const [{ to, subject, text }] = google.sent;
    expect(to).toBe(PERSON);
    expect(subject).toMatch(/\p{Script=Arabic}/u);
    expect(openDataRequestLink(/https:\/\/yulalab\.com\/ar\/data-request\/verify#token=(\w+)/.exec(text)![1], new Date())).toBe(token);
    expect(await verifyDataRequest(admin, token, { now: new Date() })).toMatchObject({ verified: true });
  });

  it("notes and the summary to ourselves carry our own text and nothing of the person; one token is enough", async () => {
    await lead(2);
    await lead(3, true);
    expect(await drain()).toMatchObject({ status: 200, delivered: 3, digests: 1, missingConfig: [] });
    expect(google.sent.map(({ subject }) => subject).sort())
      .toEqual(["Yeni iletişim mesajı: YL-TEST", "Yeni iletişim mesajı: YL-TEST", "Siteden toplu bildirim"].sort());
    for (const { to, text } of google.sent) {
      expect(to).toBe(APPROVED_MAIL_IDENTITY.internalAddress);
      for (const hidden of [PERSON, "Hello", "Ada"]) expect(text).not.toContain(hidden);
    }
    expect(google.tokens).toBe(1);
  });

  it("a note about a verified request ends when it is accepted, even with the other sender's report key there", async () => {
    const report = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    env({ [S.enabled]: "1", [S.fallback]: "desk@example.org", [S.eventsKey]: report });
    const { token } = await request();
    await drain();
    await verifyDataRequest(admin, token, { now: new Date() });
    expect(await drain()).toMatchObject({ delivered: 1, held: 0, staffNoticeOverdue: false });
    expect(google.sent.at(-1)).toMatchObject({ to: "desk@example.org" });
    expect((await rows()).every(({ delivered }) => delivered)).toBe(true);
  });
});

describe("a mail that Google does not accept", () => {
  it.each([
    ["429", refused(429)], ["403, day's limit", refused(403, "dailyLimitExceeded")], ["403, too fast", refused(403, "userRateLimitExceeded")],
    ["401", refused(401)], ["403", refused(403)], ["404", refused(404)],
  ])("limit or account (%s): the run stops, no attempt is spent, everything leaves later", async (_name, answer) => {
    await lead(3);
    google.answers = [answer];
    expect(await drain()).toMatchObject({ status: 503, delivered: 0, transient: 1, uncertain: 0, held: 0, remaining: 3 });
    expect(google.sent).toHaveLength(1);
    expect(await rows()).toEqual(Array(3).fill({ attempts: 0, started: false, delivered: false }));
    expect(await drain()).toMatchObject({ status: 200, delivered: 3, remaining: 0 });
  });

  it("this one refused: an attempt is spent and the others leave", async () => {
    await lead(2);
    google.answers = [refused(400)];
    expect(await drain()).toMatchObject({ failed: 1, transient: 0, uncertain: 0, delivered: 1, remaining: 1 });
  });

  it.each([["no answer", silence], ["500", refused(500)], ["503", refused(503)]])(
    "outcome unknown (%s): a note to ourselves is held and never sent a second time", async (_name, answer) => {
      await lead(1);
      google.answers = [answer];
      expect(await drain()).toMatchObject({ status: 503, delivered: 0, uncertain: 1, held: 1 });
      for (let run = 0; run < 3; run += 1) {
        await wait(5_000);
        expect(await drain()).toMatchObject({ delivered: 0, held: 1, remaining: 0 });
      }
      expect(google.sent).toHaveLength(1);
    });

  it("outcome unknown: the verification mail is sent again, same link, five times in all and then held", async () => {
    await request();
    google.answers = Array.from({ length: 10 }, () => silence);
    for (let run = 0; run < MAX_ATTEMPTS + 2; run += 1) {
      await drain();
      await wait(5_000);
    }
    expect(google.sent).toHaveLength(MAX_ATTEMPTS);
    expect(new Set(google.sent.map(({ text }) => text)).size).toBe(1);
    expect(await drain()).toMatchObject({ held: 1, retrying: 0, remaining: 0 });
  });
});

describe("not set up", () => {
  const { key, user } = GOOGLE_MAIL_ENV;
  it.each([[key, "", key], [user, "", user], [key, "{", `INVALID_${key}`]])(
    "%s is %j: nobody is asked, no attempt is spent, the run is red and names it, the form is closed", async (name, value, problem) => {
      await lead(1);
      env({ [name]: value });
      expect(await drain()).toMatchObject({ status: 503, delivered: 0, missingConfig: [problem] });
      expect(google.hosts.size).toBe(0);
      expect(await rows()).toEqual([{ attempts: 0, started: false, delivered: false }]);
      expect(dataRequestDeliveryMissingConfig()).toEqual([problem]);
      env({ [name]: name === key ? KEY_FILE : "sender@example.org" });
      expect(dataRequestDeliveryMissingConfig()).toEqual([]);
      expect(await drain()).toMatchObject({ status: 200, delivered: 1 });
    });
});

/** The mails share the limit of a person's own mailbox: the site's own limit is a number in the code. */
describe("no setting lifts the limit of the day", () => {
  const HUGE = "999999999";
  const huge = { [Q.enabled]: "1", [Q.timeZone]: "UTC", [Q.otherProductsPercent]: "0", [Q.hour]: HUGE, [Q.day]: HUGE, [Q.recipientDay]: HUGE };
  const SETTINGS: Array<[string, Record<string, string>]> = [
    ["none", {}], ["the largest quota", huge], ["a quota that is broken", { ...huge, [Q.day]: "-1" }], ["a quota nobody knows", { [Q.enabled]: "1", [Q.day]: "unknown" }],
    ["the names of the numbers in the code", { MAIL_RUN_LIMIT: HUGE, DATA_REQUEST_MAIL_LIMIT: HUGE, LEAD_MAIL_LIMIT: HUGE, LEAD_INSTANT_LIMIT: HUGE }],
  ];
  const left = (count: number, type: string) => admin.query(
    `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at, delivered_at, send_started_at, attempts)
     SELECT $2, gen_random_uuid(), '{}', now() - interval '1 hour', now(), now(), 1 FROM generate_series(1, $1::int)`, [count, type]);

  /** Requests of the last day, all done with. */
  const asked = (count: number) => admin.query(
    `INSERT INTO data_requests (id, email, request_type, verification_state, verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at)
     SELECT gen_random_uuid(), 'p' || n || '@example.com', 'access', 'verified', now(), now() + interval '1 day', now() + interval '30 days', now() + interval '30 days',
       now() - interval '1 hour' FROM generate_series(1, $1::int) AS n`, [count]);

  it("the parts add up to 100", () => {
    expect([MAIL_RUN_LIMIT, DATA_REQUEST_MAIL_LIMIT + LEAD_INSTANT_LIMIT + 1]).toEqual([100, 100]);
  });

  it.each(SETTINGS)("verification mails, at the moment of sending: %s", async (_name, values) => {
    env(values);
    await left(DATA_REQUEST_MAIL_LIMIT - 1, "data_request_verification");
    await request("one@example.com");
    await request("two@example.com");
    expect(await drain()).toMatchObject({ delivered: 1, remaining: 1 });
    expect(await drain()).toMatchObject({ delivered: 0, remaining: 1 });
    expect(google.sent).toHaveLength(1);
  });

  it.each(SETTINGS)("notes about verified requests share the part of the notes, at the moment of sending: %s", async (_name, values) => {
    env({ ...values, [S.enabled]: "1", [S.fallback]: "desk@example.org" });
    await left(LEAD_INSTANT_LIMIT - 1, "lead_internal_route");
    await lead(2);
    expect(await drain()).toMatchObject({ delivered: 1, remaining: 1 });
    expect(await drain()).toMatchObject({ delivered: 0, remaining: 1 });
    expect(google.sent).toHaveLength(1);
  });

  it.each(SETTINGS)("notes to ourselves, when a message comes in: %s", async (_name, values) => {
    env(values);
    await left(LEAD_INSTANT_LIMIT - 1, "lead_internal_route");
    expect(await admitLead(admin, new Date())).toBe("instant");
    await left(1, "lead_internal_route");
    expect(await admitLead(admin, new Date())).toBe("deferred");
  });

  it.each(SETTINGS)("a data request beyond the day's part waits: %s", async (_name, values) => {
    env(values);
    await asked(DATA_REQUEST_MAIL_LIMIT - 1);
    expect(await admitDataRequest(admin, new Date())).toBe("instant");
    await asked(1);
    expect(await admitDataRequest(admin, new Date())).toBe("deferred");
  });
});
