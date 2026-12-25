import "./helpers/sender-sendgrid";
import { execFile } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const later = vi.hoisted(() => ({ tasks: [] as Array<() => Promise<void>>, refuses: false }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => {
    if (later.refuses) throw new Error("after() outside a request, ada@example.com");
    later.tasks.push(task);
  },
}));

import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { POST as verifyRoute } from "@/app/api/data-request/route";
import { POST as eventsRoute } from "@/app/api/mail/events/route";
import { GET as mailRoute } from "@/app/api/mail/route";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV } from "@/server/data-request-token";
import { completeDataRequest, createDataRequest, type DataRequestInput } from "@/server/data-requests";
import { getPool, resetPool } from "@/server/db";
import { drainWithLease, settleMailEvents } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { fetchFailure, MailNotSentError, MailProviderRejectionError } from "@/server/mail-provider";
import { MAIL_QUOTA_ENV } from "@/server/mail-quota";
import type { MailTransport } from "@/server/mail-types";
import { resetRateLimit } from "@/server/rate-limit";
import { STAFF_NOTICE_ENV as E } from "@/server/staff-notice";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { linkOf } from "./helpers/request-link";

installFakeTemplateIds();

/**
 * YL-063: a verified data request reaches the person on our side who handles it. The whole migration chain, the real
 * roles and the real routes; only the mail provider is imitated (`fetch`), and every address is made up.
 */
const [DB, SCHEMA] = ["t_sn_db", "t_sn"];
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
const ROLE = Object.fromEntries(NAMES.map((name) => [name, `t_sn_${name}`])) as Record<(typeof NAMES)[number], string>;
const PERSON = "ada.person@example.com";
const TO = { fallback: "requests@example.org", lifeos: "lifeos-desk@example.org", motion: "motion-desk@example.org" };
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PUBLIC_KEY = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");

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
  await root.query(`ALTER ROLE ${ROLE.count} CONNECTION LIMIT 2; ALTER ROLE ${ROLE.tally} CONNECTION LIMIT 8; ALTER ROLE ${ROLE.count} SET statement_timeout = '10s'`);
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

type Mail = {
  personalizations: Array<{ to: Array<{ email: string }>; custom_args: { yulalab_outbox_id: string; yulalab_send?: string }; dynamic_template_data?: unknown }>;
  subject?: string; content?: Array<{ type: string; value: string }>; template_id?: string;
};
const provider = { mails: [] as Mail[], answer: (): Response => new Response(null, { status: 202 }) };
const logged: string[] = [];
const env = (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value); };
const on = (more: Record<string, string> = {}) => env({ [E.enabled]: "1", [E.fallback]: TO.fallback, ...more });

beforeEach(async () => {
  await admin.query("TRUNCATE leads, event_outbox, data_requests, mail_quota_hours CASCADE");
  await admin.query("UPDATE mail_drain_lease SET owner = NULL, acquired_at = NULL, expires_at = NULL");
  Object.assign(provider, { mails: [], answer: () => new Response(null, { status: 202 }) });
  Object.assign(later, { tasks: [], refuses: false });
  logged.length = 0;
  resetRateLimit();
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
  env({
    ...FAKE_TEMPLATE_IDS, ...Object.fromEntries(Object.values(E).map((name) => [name, ""])),
    [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: "test-key",
    [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: "test-only-current-secret-with-at-least-32-bytes",
    MAIL_CRON_SECRET: "s", CRON_SECRET: "s", SENDGRID_API_KEY: "SG.test", YULA_DATABASE_SCHEMA: SCHEMA, ERROR_REPORTS_ENABLED: "1",
    YULA_INTAKE_DATABASE_URL: url(ROLE.intake), YULA_MAIL_DATABASE_URL: url(ROLE.mail), YULA_PURGE_DATABASE_URL: "",
  });
  vi.stubGlobal("fetch", async (_target: string, init: RequestInit) => {
    provider.mails.push(JSON.parse(String(init.body)) as Mail);
    return provider.answer();
  });
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
  }
});
afterEach(async () => {
  // Nothing about a person or a recipient in any log line of any test here.
  expect(logged.filter((line) => /@|SG\.|[0-9a-f]{8}-[0-9a-f]{4}-/.test(line))).toEqual([]);
  await Promise.all([resetPool("intake"), resetPool("mail")]);
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

const post = (token: string) => verifyRoute(new Request("https://yulalab.com/api/data-request", {
  method: "POST", headers: { origin: "https://yulalab.com", "content-type": "application/json", "x-forwarded-for": "192.0.2.7" },
  body: JSON.stringify({ token: linkOf(token) }),
}));
/** A request whose verification mail has left; the link is opened through the real route. */
async function verified(input: Partial<DataRequestInput> = {}): Promise<{ id: string; body: unknown }> {
  const { token } = await createDataRequest(admin, { email: PERSON, requestType: "delete", locale: "tr", ...input }, { now: new Date(Date.now() - 60_000) });
  const { rows } = await admin.query<{ id: string }>(
    `UPDATE data_requests SET verification_sent_at = now(), verification_expires_at = now() + interval '1 day'
      WHERE verification_state = 'pending' RETURNING id`);
  await admin.query("DELETE FROM event_outbox WHERE event_type = 'data_request_verification' AND delivered_at IS NULL");
  const response = await post(token);
  expect(response.status).toBe(200);
  return { id: rows[0].id, body: await response.json() };
}
/** What the platform does after the answer has gone out. */
const afterTheAnswer = async () => { for (const task of later.tasks.splice(0)) await task(); };
async function drain() {
  const response = await mailRoute(new Request("https://yulalab.com/api/mail", { headers: { authorization: "Bearer s" } }));
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const notices = async () => (await admin.query<{ id: string; attempts: number; started: boolean; delivered: boolean }>(
  `SELECT id, attempts, send_started_at IS NOT NULL AS started, delivered_at IS NOT NULL AS delivered
     FROM event_outbox WHERE event_type = 'data_request_staff_notice' ORDER BY created_at, id`)).rows;
const recipients = () => provider.mails.map((mail) => mail.personalizations[0].to[0].email);
async function lead(count: number) {
  await admin.query(`WITH stored AS (INSERT INTO leads (name, email, intent, message, locale, dedupe_key)
      SELECT 'Ada', '${PERSON}', 'studio', 'Hello', 'tr', md5(random()::text) || md5(random()::text) FROM generate_series(1, $1) RETURNING id)
    INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at)
    SELECT 'lead_internal_route', id, '{"receiptId":"YL-TEST","route":"studio","intent":"studio"}', now() - interval '1 hour' FROM stored`, [count]);
}

describe("switched off (as delivered)", () => {
  it("the link works, nothing runs after it, the note waits and the monitor stays green", async () => {
    expect((await verified()).body).toEqual({ verified: true });
    expect(later.tasks).toHaveLength(0);
    expect(await drain()).toMatchObject({ status: 200, body: { blocked: 0, delivered: 0, held: 0, staffNoticeOverdue: false } });
    expect(await notices()).toMatchObject([{ attempts: 0, started: false, delivered: false }]);
    expect(provider.mails).toEqual([]);
  });
});

describe("who gets it", () => {
  it("the desk of the product, and the common one for a request without a product or a product without a desk", async () => {
    on({ [E.lifeos]: TO.lifeos });
    await verified({ product: "lifeos" });
    await verified({ product: "motion" });
    await verified({ requestType: "access" });
    await afterTheAnswer();
    expect(recipients().sort()).toEqual([TO.lifeos, TO.fallback, TO.fallback].sort());
    provider.mails = [];
    env({ [E.motion]: TO.motion });
    await admin.query("TRUNCATE event_outbox, data_requests CASCADE");
    await verified({ product: "motion" });
    await afterTheAnswer();
    expect(recipients()).toEqual([TO.motion]);
  });

  it("carries what is needed to handle the request and nothing of the person", async () => {
    on();
    const { id } = await verified({ product: "motion", displayLocale: "de" });
    await afterTheAnswer();
    const [mail] = provider.mails;
    expect(mail.subject).toBe("Doğrulanmış veri talebi: verilerinin silinmesi (Ostinato)");
    expect(mail.content).toHaveLength(1);
    expect(mail.content![0].type).toBe("text/plain");
    for (const part of [`Talep numarası: ${id}`, "Ürün: Ostinato", "Sayfa dili: de", 'product: "motion"']) expect(mail.content![0].value).toContain(part);
    expect(mail.template_id).toBeUndefined();
    expect(mail.personalizations[0].dynamic_template_data).toBeUndefined();
    expect(JSON.stringify(mail)).not.toContain(PERSON);
    // The number and the product in the note close exactly this request.
    expect(await completeDataRequest(admin, { requestId: id, assignedTo: "staff-1", product: "motion", credential: "made-up" },
      { now: new Date(), env: { DATA_REQUEST_COMPLETION_SECRET: "made-up", DATA_REQUEST_COMPLETION_EXPIRES_AT: "2099-01-01T00:00:00Z" } })).toBe(true);
  });

  it("leaves for every language of the site, and without the line for one the site does not have", async () => {
    on();
    for (const displayLocale of [...SUPPORTED_LOCALES, "xx"]) {
      provider.mails = [];
      resetRateLimit();
      await admin.query("TRUNCATE event_outbox, data_requests CASCADE");
      const { id } = await verified({ product: "motion" });
      await admin.query("UPDATE data_requests SET display_locale = $2 WHERE id = $1", [id, displayLocale]);
      await afterTheAnswer();
      expect(provider.mails, displayLocale).toHaveLength(1);
      const text = provider.mails[0].content![0].value;
      if (displayLocale === "xx") expect(text).not.toContain("Sayfa dili");
      else expect(text).toContain(`Sayfa dili: ${displayLocale}\n`);
    }
  });

  it.each([
    ["no recipient", { [E.fallback]: "" }, E.fallback],
    ["a list instead of one address", { [E.fallback]: `${TO.fallback},${TO.lifeos}` }, `INVALID_${E.fallback}`],
    ["a broken address of one product", { [E.motion]: "motion-desk" }, `INVALID_${E.motion}`],
    ["a broken key", { [E.eventsKey]: "AAAA" }, `INVALID_${E.eventsKey}`],
    ["a switch that is not 1", { [E.enabled]: "true" }, `INVALID_${E.enabled}`],
  ])("switched on with %s: refused at once, named, and no note is lost or sent", async (_name, values, problem) => {
    on(values);
    const answer = await drain(); // Before the first request already.
    expect(answer).toMatchObject({ status: 503, body: { blocked: 0 } });
    expect(answer.body.missingConfig).toContain(problem);
    await verified({ product: "motion" });
    expect(later.tasks).toHaveLength(0);
    expect(await drain()).toMatchObject({ status: 503, body: { blocked: 1, delivered: 0 } });
    expect(await notices()).toMatchObject([{ attempts: 0, started: false, delivered: false }]);
    expect(provider.mails).toEqual([]);
  });
});

describe("without waiting, and once", () => {
  it("leaves after the answer of the opened link; the timer finds nothing more to do", async () => {
    on();
    await verified();
    expect(provider.mails).toHaveLength(0); // The person's answer did not wait for it.
    await afterTheAnswer();
    expect(provider.mails).toHaveLength(1);
    expect(await notices()).toMatchObject([{ started: true, delivered: true }]);
    expect(await drain()).toMatchObject({ status: 200, body: { delivered: 0, remaining: 0, held: 0 } });
    expect(provider.mails).toHaveLength(1);
  });

  it("a link that verifies nothing starts nothing", async () => {
    on();
    expect(await (await post("f".repeat(64))).json()).toEqual({ verified: false });
    expect(later.tasks).toHaveLength(0);
  });

  it("a note about a request that nobody verified stays where it is", async () => {
    on();
    await createDataRequest(admin, { email: PERSON, requestType: "delete", locale: "tr" }, { now: new Date() });
    await admin.query("DELETE FROM event_outbox");
    await admin.query(`INSERT INTO event_outbox (event_type, aggregate_id, payload_json)
      SELECT 'data_request_staff_notice', id, '{"product":null}' FROM data_requests WHERE verification_state = 'pending'`);
    expect(await notices()).toHaveLength(1);
    expect(await drain()).toMatchObject({ status: 200, body: { delivered: 0 } });
    expect(provider.mails).toEqual([]);
    expect(await notices()).toMatchObject([{ attempts: 0, started: false, delivered: false }]);
  });

  it("two runs at once send it once", async () => {
    on();
    await verified();
    await Promise.all([afterTheAnswer(), drain()]);
    await drain();
    expect(provider.mails).toHaveLength(1);
  });

  it.each([["the provider is down", 503], ["it refuses the mail", 400]])("%s: the answer stands, and the timer sends it later", async (_name, status) => {
    on();
    provider.answer = () => new Response(null, { status });
    expect((await verified()).body).toEqual({ verified: true });
    await afterTheAnswer();
    expect(await notices()).toMatchObject([{ started: false, delivered: false }]);
    provider.answer = () => new Response(null, { status: 202 });
    await drain();
    expect(await notices()).toMatchObject([{ delivered: true }]);
  });

  it("a platform that cannot run anything after the answer changes nothing for the person", async () => {
    on();
    later.refuses = true;
    expect((await verified()).body).toEqual({ verified: true });
    await drain();
    expect(provider.mails).toHaveLength(1);
  });

  it("notes that waited while it was off leave when it is switched on; one whose request is gone is passed over", async () => {
    const { id } = await verified();
    await verified({ product: "lifeos" });
    await admin.query("DELETE FROM data_requests WHERE id = $1", [id]);
    on();
    expect(await drain()).toMatchObject({ body: { delivered: 1, dropped: 0, remaining: 0 } });
    expect(await drain()).toMatchObject({ status: 200, body: { delivered: 0, remaining: 0 } });
    expect(provider.mails).toHaveLength(1);
  });
});

describe("a held note, as the two papers find and settle it", () => {
  // The operator's own statements, run with the login the papers name.
  const paper = (file: string, start: RegExp) => {
    const text = readFileSync(path.resolve(import.meta.dirname, "../docs/operations", file), "utf8");
    const found = [...text.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter((sql) => start.test(sql));
    expect(found, `${file} ${start}`).toHaveLength(1);
    return (ids: string[] = []) => found[0].replaceAll(/yulalab_private\.|<s>\./g, `${SCHEMA}.`).replaceAll(/<checked ids>|<ids of the list>/g, ids.join(","));
  };
  const LIST = /^SELECT[^;]*send_started_at < now\(\) - interval '2 minutes'/;
  it.each(["mail-recovery.md", "cards/mail-stuck.md"])("%s: seen after two minutes, not after two hours", async (file) => {
    const operator = open(url(ROLE.mail), 1);
    const note = async (minutes: number, attempts = 0) => (await admin.query<{ id: string }>(
      `INSERT INTO event_outbox (event_type, aggregate_id, payload_json, attempts, created_at, send_started_at)
       VALUES ('data_request_staff_notice', gen_random_uuid(), '{}', $2, now() - interval '1 day', now() - $1 * interval '1 minute') RETURNING id`, [minutes, attempts])).rows[0].id;
    try {
      const [old, refused, recent, leaving] = [await note(180), await note(20, 1), await note(10), await note(1)];
      const list = async () => (await operator.query(paper(file, LIST)())).rows.map((row) => [row.id, row.word_may_come]);
      expect(await list()).toEqual([[old, false], [refused, false], [recent, true]]);
      expect((await operator.query(paper(file, /^UPDATE[^;]*SET send_started_at = NULL/)([recent, leaving]))).rowCount).toBe(1);
      expect((await operator.query(paper(file, /^UPDATE[^;]*SET delivered_at = now/)([old, leaving]))).rowCount).toBe(1);
      expect(await list()).toEqual([[refused, false]]);
    } finally {
      await operator.end();
    }
  });
});

describe("next to the other mails", () => {
  it("goes before lead notes and takes a staff place of the day, so a day still ends at its limit", async () => {
    on();
    await verified();
    await lead(39);
    for (let run = 0; run < 6; run += 1) await drain();
    expect(recipients()[0]).toBe(TO.fallback);
    expect(provider.mails).toHaveLength(39);
    await verified({ product: "lifeos" });
    expect(await drain()).toMatchObject({ body: { delivered: 0, remaining: 2 } });
    // A day later there is room again, and the note is first.
    await admin.query("UPDATE event_outbox SET created_at = created_at - interval '25 hours', send_started_at = send_started_at - interval '25 hours', delivered_at = delivered_at - interval '25 hours' WHERE delivered_at IS NOT NULL");
    await drain();
    expect(recipients()[39]).toBe(TO.fallback);
    expect(provider.mails).toHaveLength(41);
  });

  it("is counted in the quota and held back by it like a lead note, and says so when it waits too long", async () => {
    on();
    env({ [MAIL_QUOTA_ENV.enabled]: "1", [MAIL_QUOTA_ENV.timeZone]: "UTC", [MAIL_QUOTA_ENV.otherProductsPercent]: "0", [MAIL_QUOTA_ENV.day]: "5" });
    await verified();
    await verified({ product: "lifeos" });
    expect(await drain()).toMatchObject({ status: 200, body: { delivered: 1, quotaWaiting: 1, staffNoticeOverdue: false } });
    expect((await admin.query("SELECT sum(staff)::int AS staff FROM mail_quota_hours")).rows).toEqual([{ staff: 1 }]);
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '25 hours' WHERE delivered_at IS NULL");
    expect(await drain()).toMatchObject({ status: 503, body: { staffNoticeOverdue: true, quotaStuck: false } });
    expect(logged).toContain("a note about a verified data request has waited longer than a day");
  });
});

/** The provider's signed bundle. */
function said(events: unknown, options: { key?: typeof keys.privateKey; body?: string } = {}) {
  const body = options.body ?? JSON.stringify(events);
  const at = String(Math.floor(Date.now() / 1000));
  return eventsRoute(new Request("https://yulalab.com/api/mail/events", {
    method: "POST", body, headers: {
      "x-twilio-email-event-webhook-timestamp": at,
      "x-twilio-email-event-webhook-signature": sign("sha256", Buffer.from(at + JSON.stringify(events)), options.key ?? keys.privateKey).toString("base64"),
    },
  }));
}
/** About the mail sent last, unless another one is named by its place. */
const event = (id: string, kind: string, mail = provider.mails.length - 1) => ({
  email: TO.fallback, event: kind, timestamp: Math.floor(Date.now() / 1000), reason: `no such user ${TO.fallback}`,
  ...provider.mails[mail].personalizations[0].custom_args, yulalab_outbox_id: id,
});

describe("the door for the provider's word", () => {
  it("a signed bundle over the size limit is refused, one below it is read", async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    const padded = (bytes: number) => said([{ event: "delivered", pad: "x".repeat(bytes) }]);
    expect((await padded(768 * 1_024)).status).toBe(200); // the largest bundle the provider names, and the event that reaches it
    expect((await padded(800_000)).status).toBe(413);
  });

  it("four bodies are read at once; who finds no place is told to come again, and every place is free afterwards", async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    let ended = 0;
    const slow = () => {
      let end!: () => void;
      const body = new ReadableStream<Uint8Array>({ start: (controller) => { end = () => { ended += 1; controller.close(); }; } });
      const answer = eventsRoute(new Request("https://yulalab.com/api/mail/events", { method: "POST", body, duplex: "half", headers: {
        "x-twilio-email-event-webhook-timestamp": "1", "x-twilio-email-event-webhook-signature": "AAAA" } } as RequestInit));
      return { answer, end };
    };
    const held = Array.from({ length: 4 }, slow);
    expect((await said([])).status).toBe(503);
    held.forEach(({ end }) => end());
    expect((await Promise.all(held.map(({ answer }) => answer))).map(({ status }) => status)).toEqual([401, 401, 401, 401]);
    expect(ended).toBe(4);
    expect((await said([])).status).toBe(200);
  });
});

describe("proof that it arrived", () => {
  const sent = async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    await verified();
    await afterTheAnswer();
    expect(provider.mails).toHaveLength(1);
    return (await notices())[0].id;
  };

  it("accepted is not delivered: open without a fault until the provider says delivered", async () => {
    const id = await sent();
    expect(provider.mails[0].personalizations[0].custom_args.yulalab_outbox_id).toBe(id);
    expect(await notices()).toMatchObject([{ attempts: 0, started: true, delivered: false }]);
    expect(await drain()).toMatchObject({ status: 200, body: { delivered: 0, held: 0 } });
    expect(await (await said([event(id, "processed"), event(id, "delivered")])).json()).toEqual({ delivered: 1, refused: 0 });
    expect(await notices()).toMatchObject([{ delivered: true }]);
    expect(await (await said([event(id, "delivered")])).json()).toEqual({ delivered: 0, refused: 0 });
    expect(provider.mails).toHaveLength(1);
  });

  it("no word for two hours: reported in every run, not sent again; a late word still settles it", async () => {
    const id = await sent();
    await admin.query("UPDATE event_outbox SET created_at = created_at - interval '3 hours', send_started_at = send_started_at - interval '3 hours'");
    expect(await drain()).toMatchObject({ status: 503, body: { held: 1 } });
    expect(provider.mails).toHaveLength(1);
    const { rows } = await admin.query<{ mark: string }>("SELECT send_started_at::text AS mark FROM event_outbox WHERE id = $1", [id]);
    await said([{ ...event(id, "delivered"), yulalab_send: rows[0].mark }]);
    expect(await drain()).toMatchObject({ status: 200, body: { held: 0 } });
  });

  it.each(["bounce", "dropped"])("%s after acceptance: held and reported, also if it was thought delivered; a released one leaves again", async (kind) => {
    const id = await sent();
    await said([event(id, "delivered")]);
    expect(await (await said([event(id, kind)])).json()).toEqual({ delivered: 0, refused: 1 });
    expect(await (await said([event(id, "delivered")])).json()).toEqual({ delivered: 0, refused: 0 }); // Out of order.
    expect(await drain()).toMatchObject({ status: 503, body: { held: 1, delivered: 0 } });
    expect(logged).toContain("a note about a verified data request was accepted by the mail provider but not delivered: operator needed");
    // docs/operations/mail-recovery.md, step 5.
    await admin.query("UPDATE event_outbox SET send_started_at = NULL, attempts = 0 WHERE id = $1", [id]);
    await drain();
    expect(provider.mails).toHaveLength(2);
    // A late word about the first mail does not touch the second one.
    expect(await (await said([event(id, kind, 0), event(id, "delivered", 0)])).json()).toEqual({ delivered: 0, refused: 0 });
    expect(await notices()).toMatchObject([{ attempts: 0, started: true, delivered: false }]);
    expect(await drain()).toMatchObject({ status: 200, body: { held: 0 } });
  });

  it("a note that waited almost until its purge stays a day longer for the provider's word", async () => {
    await verified();
    await admin.query("UPDATE event_outbox SET created_at = now() - interval '29 days', purge_at = now() + interval '5 minutes' WHERE event_type = 'data_request_staff_notice'");
    on({ [E.eventsKey]: PUBLIC_KEY });
    expect(await drain()).toMatchObject({ body: { delivered: 1 } });
    expect((await admin.query("SELECT 1 FROM event_outbox WHERE event_type = 'data_request_staff_notice' AND purge_at > now() + interval '23 hours'")).rowCount).toBe(1);
  });

  it("the last attempt too: a lost answer after four refusals ends with the provider's word", async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    await verified();
    await admin.query("UPDATE event_outbox SET attempts = 4 WHERE event_type = 'data_request_staff_notice'");
    provider.answer = () => { throw new TypeError("connection lost"); };
    await afterTheAnswer();
    const [{ id }] = await notices();
    expect(await notices()).toMatchObject([{ attempts: 5, started: true, delivered: false }]);
    expect(await (await said([event(id, "delivered")])).json()).toEqual({ delivered: 1, refused: 0 });
  });

  it("a lost answer is held, and the provider's word settles it without a second mail", async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    await verified();
    provider.answer = () => { throw new TypeError("connection lost"); };
    await afterTheAnswer();
    provider.answer = () => new Response(null, { status: 202 });
    expect(await drain()).toMatchObject({ status: 503, body: { held: 1 } });
    await said([event((await notices())[0].id, "delivered")]);
    expect(await drain()).toMatchObject({ status: 200, body: { held: 0 } });
    expect(provider.mails).toHaveLength(1);
  });

  it("a wrong signature, a changed body and events of other mails change nothing", async () => {
    const id = await sent();
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    expect((await said([event(id, "delivered")], { key: other })).status).toBe(401);
    expect((await said([event(id, "delivered")], { body: JSON.stringify([event(id, "bounce")]) })).status).toBe(401);
    expect((await eventsRoute(new Request("https://yulalab.com/api/mail/events", { method: "POST", body: "[]" }))).status).toBe(401);
    expect((await said({ event: "delivered" })).status).toBe(400);
    await lead(1);
    await drain();
    const { rows } = await admin.query<{ id: string }>("SELECT id FROM event_outbox WHERE event_type = 'lead_internal_route'");
    const answer = await said([event(rows[0].id, "bounce"), event("not-a-number", "bounce"), { event: "bounce", email: PERSON }, null, 7]);
    expect(await answer.json()).toEqual({ delivered: 0, refused: 0 });
    expect(await notices()).toMatchObject([{ attempts: 0, started: true, delivered: false }]);
    expect((await admin.query("SELECT 1 FROM event_outbox WHERE event_type = 'lead_internal_route' AND delivered_at IS NOT NULL")).rowCount).toBe(1);
  });

  it("closed while switched off or without a key; 503 when the database does not answer, so that the provider repeats it", async () => {
    expect((await said([])).status).toBe(503);
    on();
    expect((await said([])).status).toBe(503);
    const id = await sent();
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT 1 FROM event_outbox WHERE id = $1 FOR UPDATE", [id]);
      expect((await said([event(id, "delivered")])).status).toBe(503);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    expect(await (await said([event(id, "delivered")])).json()).toEqual({ delivered: 1, refused: 0 });
  });
});

/**
 * YL-094: the queue talks to a provider only through `MailTransport`, the errors of mail-provider.ts and `MailEvent`.
 * This one is made up, answers in words of its own, and the present provider has no key here. What still belongs to the
 * present one: a mail waits until the ids of its stored templates are set (mail-templates.ts; made-up ids here).
 */
describe("a provider that is not the present one", () => {
  type Answer = "ok" | "no such person" | "enough for today" | "silence";
  function madeUp(...answers: Answer[]) {
    const asked: string[] = [];
    const transport: MailTransport = {
      configured: true,
      async send(message) {
        asked.push(message.outboxId);
        const answer = answers.shift() ?? "ok";
        if (answer === "silence") throw new DOMException("no answer in time", "TimeoutError");
        if (answer !== "ok") throw new MailProviderRejectionError(answer === "enough for today" ? 429 : 400);
      },
    };
    return { asked, run: async () => drainWithLease(await getPool("mail"), transport) };
  }
  const rows = async () => (await admin.query<{ id: string; attempts: number; mark: string | null; delivered: boolean }>(
    "SELECT id, attempts, send_started_at::text AS mark, delivered_at IS NOT NULL AS delivered FROM event_outbox ORDER BY created_at, id")).rows;
  beforeEach(() => env({ SENDGRID_API_KEY: "" }));
  afterEach(() => { expect(provider.mails).toEqual([]); });

  it("success: delivered once, nothing left", async () => {
    await lead(1);
    const other = madeUp();
    expect(await other.run()).toMatchObject({ delivered: 1, remaining: 0, held: 0 });
    expect(await other.run()).toMatchObject({ delivered: 0, remaining: 0 });
    expect(other.asked).toHaveLength(1);
  });

  it("refusal: an attempt is spent, and the next run tries again", async () => {
    await lead(1);
    const other = madeUp("no such person");
    expect(await other.run()).toMatchObject({ failed: 1, transient: 0, uncertain: 0, held: 0, remaining: 1 });
    expect(await rows()).toMatchObject([{ attempts: 1, mark: null, delivered: false }]);
    expect(await other.run()).toMatchObject({ delivered: 1 });
  });

  it("no answer in time: a note to ourselves is held, reported, and never sent a second time", async () => {
    await lead(1);
    const other = madeUp("silence");
    expect(await other.run()).toMatchObject({ delivered: 0, uncertain: 1, held: 1 });
    for (let run = 0; run < 3; run += 1) expect(await other.run()).toMatchObject({ delivered: 0, held: 1, remaining: 0 });
    expect(other.asked).toHaveLength(1);
    expect(logged).toContain("queued mail is held: a send was started and its outcome is unknown, operator check needed");
  });

  it("limit reached: the run stops, no attempt is spent, and all of them leave later", async () => {
    await lead(3);
    const other = madeUp("enough for today");
    expect(await other.run()).toMatchObject({ delivered: 0, transient: 1, uncertain: 0, held: 0, remaining: 3 });
    expect(other.asked).toHaveLength(1);
    expect((await rows()).map((row) => row.attempts)).toEqual([0, 0, 0]);
    expect(await other.run()).toMatchObject({ delivered: 3, remaining: 0 });
  });

  it("bounce report: an accepted note is held and not sent again by itself", async () => {
    on({ [E.eventsKey]: PUBLIC_KEY });
    await verified();
    const other = madeUp();
    await other.run();
    const [{ id, mark }] = await rows();
    expect(await settleMailEvents(await getPool("mail"), [{ outboxId: id, kind: "refused", mark: mark! }])).toEqual({ delivered: 0, refused: 1 });
    expect(await other.run()).toMatchObject({ delivered: 0, held: 1 });
    expect(other.asked).toEqual([id]);
  });

  it("a connection that never came about is certainly not sent; any other failure stays unknown", () => {
    const failed = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
    expect(fetchFailure(failed("ENOTFOUND"))).toBeInstanceOf(MailNotSentError);
    for (const error of [failed("ECONNRESET"), new DOMException("late", "TimeoutError"), null]) expect(fetchFailure(error)).toBe(error);
  });
});
