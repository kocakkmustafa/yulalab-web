import "./helpers/sender-sendgrid";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as verificationPage } from "@/app/[locale]/data-request/verify/route";
import { POST as postDataRequest } from "@/app/api/data-request/route";
import { POST as postLead } from "@/app/api/leads/route";
import { VERIFICATION_COPY } from "@/data/verification-copy";
import { type Locale, SUPPORTED_LOCALES } from "@/i18n/locales";
import { answerLocaleFor } from "@/i18n/process-locale";
import { deletionRequestPayload } from "@/lib/forms/deletion-request";
import { DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, deriveDataRequestToken } from "@/server/data-request-token";
import { resetPool } from "@/server/db";
import { drainWithLease, sendgridTransport } from "@/server/mail";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { PERSON_MAIL_LOCALES, PROCESS_MAILS } from "@/server/process-mails";
import { resetRateLimit } from "@/server/rate-limit";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import { tolerateServerTermination } from "./helpers/pool-termination";
import { syntheticMailProvider } from "./helpers/synthetic-mail-provider";
import { linkOf } from "./helpers/request-link";

/**
 * YL-065 b and c: migration 0019 and the code around it, in the order of a real roll-out and of the way back. The
 * repository's runner applies the chain as the table owner, first WITHOUT 0019; the forms log in as the intake role, the
 * mails as the mail role. The tests build on each other. What each role may not do: tests/db-role-matrix.test.ts.
 */
const [DB, SCHEMA, FILE] = ["t_dl_db", "t_dl", "0019_display_locale.sql"];
const NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
const ROLE = Object.fromEntries(NAMES.map((name) => [name, `t_dl_${name}`])) as Record<(typeof NAMES)[number], string>;
const ROOT = path.resolve(import.meta.dirname, "..");
const ORIGIN = "https://yulalab.com";
const SECRET = "test-only-display-locale-secret-with-32-bytes";
const SQL = readFileSync(path.join(ROOT, "db/migrations", FILE), "utf8");

let root: Pool;
let admin: Pool;
let owner: Pool;
let mail: Pool;
let closing = false;
const temp = mkdtempSync(path.join(tmpdir(), "yl-065b-"));
installFakeTemplateIds();

const url = (user?: string) => {
  const parsed = new URL(testDatabaseUrl(SCHEMA));
  parsed.pathname = `/${DB}`;
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const open = (connectionString: string, max = 2) =>
  tolerateServerTermination(new Pool({ connectionString, max }), () => closing);
const dropRoles = () => root.query(`DROP ROLE IF EXISTS ${Object.values(ROLE).join(", ")}`);

async function migrate(orderPath?: string) {
  const target = new URL(url(ROLE.owner));
  target.searchParams.delete("options");
  await promisify(execFile)(process.execPath, [path.join(ROOT, "scripts/db/migrate.mjs"), "apply", "--throwaway-db", DB], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(PG|NODE_)/.test(name))),
      NODE_ENV: "test", YULA_MIGRATE_TARGET: "test", MIGRATION_DATABASE_URL: target.toString(), YULA_MIGRATE_SCHEMA: SCHEMA,
      YULA_MIGRATE_INTAKE_ROLE: ROLE.intake, YULA_MIGRATE_MAIL_ROLE: ROLE.mail, YULA_MIGRATE_PURGE_ROLE: ROLE.purge,
      YULA_MIGRATE_COUNT_ROLE: ROLE.count, YULA_MIGRATE_TALLY_ROLE: ROLE.tally, YULA_MIGRATE_VIEW_OWNER_ROLE: ROLE.viewowner,
      ...(orderPath ? { YULA_MIGRATE_ORDER_FILE: orderPath } : {}),
    } as NodeJS.ProcessEnv,
  });
}
/** The file by hand, with its own BEGIN and COMMIT, on one connection of the table owner (one query, not psql itself). */
async function applyFile(mailRole = ROLE.mail, purgeRole = ROLE.purge) {
  const client = await owner.connect();
  try {
    await client.query("SELECT set_config('yulalab.mail_role', $1, false), set_config('yulalab.purge_role', $2, false)", [mailRole, purgeRole]);
    await client.query(SQL);
  } finally {
    client.release(true);
  }
}

beforeAll(async () => {
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(testDatabaseUrl(SCHEMA)).hostname);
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
  admin = open(url());
  await admin.query(`CREATE SCHEMA ${SCHEMA} AUTHORIZATION ${ROLE.owner}`);
  await admin.query(`GRANT ${ROLE.viewowner} TO ${ROLE.owner} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
  // Up to the file before this one, and up to this one: later files change rights (the whole chain: tests/db-role-matrix.test.ts).
  for (const [name, keep] of [["before", (file: string) => file < FILE], ["with", (file: string) => file <= FILE]] as const) {
    const order = JSON.parse(readFileSync(path.join(ROOT, "db/operations/migration-order.json"), "utf8")) as { order: { file: string }[] };
    order.order = order.order.filter((entry) => keep(entry.file));
    writeFileSync(path.join(temp, `${name}.json`), JSON.stringify(order));
  }
  await migrate(path.join(temp, "before.json"));
  owner = open(url(ROLE.owner));
  mail = open(url(ROLE.mail));
}, 180_000);

afterAll(async () => {
  closing = true;
  for (const pool of [mail, owner, admin]) await pool?.end();
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await dropRoles();
  await root.end();
  rmSync(temp, { recursive: true });
});

beforeEach(() => {
  const env: Record<string, string> = {
    YULA_DATABASE_SCHEMA: SCHEMA, YULA_INTAKE_DATABASE_URL: url(ROLE.intake),
    YULA_MAIL_DATABASE_URL: "postgres://mail-test@invalid.invalid/yula", YULA_PURGE_DATABASE_URL: "postgres://purge-test@invalid.invalid/yula",
    NEXT_PUBLIC_SITE_URL: ORIGIN, LEADS_ENABLED: "1", STUDIO_ENABLED: "true", SENDGRID_API_KEY: "SG.test",
    [DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]: "k1",
    [DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]: SECRET,
    ...FAKE_TEMPLATE_IDS,
  };
  for (const key of ["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const) env[MAIL_IDENTITY_ENV[key]] = APPROVED_MAIL_IDENTITY[key];
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  resetRateLimit();
});
afterEach(async () => {
  await resetPool("intake");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const send = (route: string, payload: unknown) => new Request(`${ORIGIN}${route}`, {
  method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify(payload),
});
const lead = (email: string, fields: object) => postLead(send("/api/leads", {
  name: "Ada", email, intent: "studio", message: "Hello", consent: true, website: "", ...fields,
}));
const dataRequest = (email: string, fields: object) => postDataRequest(send("/api/data-request", { email, requestType: "access", ...fields }));

type Stored = { email: string; process: string; display: string | null | undefined };
const LEADS = "SELECT email, locale AS process, to_jsonb(l)->'display_locale' AS display FROM leads l ORDER BY email";
const REQUESTS = `SELECT r.email, o.payload_json->>'locale' AS process, to_jsonb(r)->'display_locale' AS display
  FROM data_requests r JOIN event_outbox o ON o.aggregate_id = r.id AND o.event_type = 'data_request_verification' ORDER BY r.email`;
const stored = async (sql: string) => (await admin.query<Stored>(sql)).rows;
/** Every row without the new column. */
const content = async () => (await admin.query(
  `SELECT to_jsonb(l) - 'display_locale' AS row FROM leads l UNION ALL SELECT to_jsonb(r) - 'display_locale' FROM data_requests r
   UNION ALL SELECT to_jsonb(o) FROM event_outbox o ORDER BY 1`)).rows;
/** Rights, row rules, indexes, triggers, other constraints and other columns of the schema. */
const catalog = async () => (await admin.query(
  `SELECT concat_ws(' ', c.relname, c.relacl::text, c.relrowsecurity, c.relforcerowsecurity) AS line FROM pg_class c WHERE relnamespace = '${SCHEMA}'::regnamespace
   UNION ALL SELECT concat_ws(' ', polrelid::regclass, polname, polcmd, polpermissive, polroles::text, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) FROM pg_policy
   UNION ALL SELECT concat_ws(' ', tgrelid::regclass, tgname) FROM pg_trigger WHERE NOT tgisinternal
   UNION ALL SELECT concat_ws(' ', conrelid::regclass, conname, pg_get_constraintdef(oid)) FROM pg_constraint
     WHERE connamespace = '${SCHEMA}'::regnamespace AND conname !~ '_display_locale_shape$'
   UNION ALL SELECT concat_ws(' ', attrelid::regclass, attname, atttypid::regtype, attnotnull, attacl::text) FROM pg_attribute a JOIN pg_class c ON c.oid = attrelid
     WHERE c.relnamespace = '${SCHEMA}'::regnamespace AND attnum > 0 AND NOT attisdropped AND attname <> 'display_locale'
   ORDER BY 1`)).rows;

/** Only the two INSERTs of the site before this change, word for word (0c6c92a5), run as the intake role. */
async function oldCodeStores(email: string) {
  const intake = open(url(ROLE.intake), 1);
  try {
    await intake.query(
      `INSERT INTO leads (name, email, company, intent, product_slug, message, locale, dedupe_key, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id`, ["Ada", email, null, "studio", null, "Hello", "en", createHash("sha256").update(email).digest("hex"), new Date()]);
    await intake.query(
      `INSERT INTO data_requests (
         id, email, request_type, verification_state, verification_token_hash,
         verification_token_key_id, verification_queue_expires_at, purge_at, created_at, product
       )
       VALUES (gen_random_uuid(),$1,$2,'pending',$3,$4,$5,$6,$7,$8)
       RETURNING id`, [email, "delete", createHash("sha256").update(`token ${email}`).digest("hex"), "k1", new Date(Date.now() + 864e5), new Date(Date.now() + 864e5), new Date(), "motion"]);
  } finally {
    await intake.end();
  }
}

let beforeCatalog: unknown;

/** YL-067 c: the real SendGrid transport up to the network; `losing`: the provider takes the mail and its answer is lost. */
function network(losing = false) {
  const bodies: string[] = [];
  const fetchImpl = async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    if (losing) throw new TypeError("network connection lost after the provider accepted the message");
    return new Response("", { status: 202 });
  };
  return { bodies, transport: sendgridTransport("SG.test", APPROVED_MAIL_IDENTITY, fetchImpl as typeof fetch) };
}
type Queued = { until: Date; outbox: string; request: string; email: string; type: string; process: Locale; display: string | null };
const queued = async () => (await admin.query<Queued>(
  `SELECT r.verification_queue_expires_at AS until, o.id AS outbox, r.id AS request, r.email, r.request_type AS type, o.payload_json->>'locale' AS process, to_jsonb(r)->>'display_locale' AS display
     FROM event_outbox o JOIN data_requests r ON r.id = o.aggregate_id WHERE o.event_type = 'data_request_verification' ORDER BY r.email`)).rows;
const mailLink = (row: Queued, locale: string) => `${ORIGIN}/${locale}/data-request/verify#token=${linkOf(deriveDataRequestToken(row.request, row.email, SECRET), SECRET, row.until)}`;
/** Written out: what the provider got for this row before the page language was read. */
const providerBody = (row: Queued) =>
  `{"personalizations":[{"to":[{"email":"${row.email}"}],"custom_args":{"yulalab_outbox_id":"${row.outbox}"},`
  + `"dynamic_template_data":{"requestType":"${row.type}","verificationUrl":"${mailLink(row, row.process)}"}}],`
  + '"from":{"email":"yula@yulalab.com","name":"Yula Lab"},"reply_to":{"email":"yula@yulalab.com"},'
  + `"template_id":"${FAKE_TEMPLATE_IDS[`SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${row.process === "tr" ? "TR" : "EN"}`]}",`
  + '"tracking_settings":{"click_tracking":{"enable":false,"enable_text":false},"open_tracking":{"enable":false}}}';
/** Sends the whole queue as the mail role, then puts it back as it was. Bodies by outbox id. */
async function sendAll(siteText: "1" | undefined) {
  vi.stubEnv("MAIL_SITE_TEXT_ENABLED", siteText);
  const rows = (await admin.query("SELECT 1 FROM event_outbox")).rowCount ?? 0;
  const { bodies, transport } = network();
  while (bodies.length < rows) {
    const run = await drainWithLease(mail, transport);
    expect(run).toMatchObject({ aborted: false, blocked: 0, failed: 0, dropped: 0 });
    expect(run.delivered).toBeGreaterThan(0);
  }
  await admin.query("UPDATE event_outbox SET delivered_at = NULL, send_started_at = NULL, attempts = 0");
  await admin.query("UPDATE data_requests SET verification_sent_at = NULL, verification_expires_at = NULL");
  return new Map(bodies.map((body) => [JSON.parse(body).personalizations[0].custom_args.yulalab_outbox_id as string, body]));
}
/** Subject, plain text, HTML, link and the opened page of one mail are all in `locale`. */
async function expectOwnText(body: string | undefined, row: Queued, locale: Locale) {
  const { subject, content, template_id } = JSON.parse(body!);
  const [text, html] = content.map((part: { value: string }) => part.value) as string[];
  const copy = VERIFICATION_COPY[locale];
  expect(template_id).toBeUndefined();
  expect(subject).toBe(copy.title);
  expect(text).toBe([copy.heading, ...PROCESS_MAILS.data_request_verification.texts[locale].paragraphs, `${copy.button}\n${mailLink(row, locale)}`, "Yula Lab"].join("\n\n") + "\n");
  expect([...html.matchAll(/ lang="([^"]*)"/g)].map(([, lang]) => lang)).toEqual([locale, locale]);
  expect([...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)).toEqual(Array(2).fill(mailLink(row, locale)));
  const page = await verificationPage(new Request(mailLink(row, locale)), { params: Promise.resolve({ locale }) });
  expect(await page.text()).toContain(`<html lang="${locale}"`);
}
/** No page language on record: both kinds of mail are the ones from before, in the process language. */
async function expectMailsAsBefore(emails: string[]) {
  const rows = await queued();
  expect(rows.map((row) => [row.email, row.display])).toEqual(emails.map((email) => [email, null]));
  const [off, on] = [await sendAll(undefined), await sendAll("1")];
  for (const row of rows) {
    expect(off.get(row.outbox)).toBe(providerBody(row));
    await expectOwnText(on.get(row.outbox), row, row.process);
  }
}

describe("the new code on the old database (0019 not applied)", () => {
  it("stores every form as before and says once per record, without any content, that the page language was left out", async () => {
    beforeCatalog = await catalog();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await lead("old-1@example.com", { locale: "en", displayLocale: "de" })).status).toBe(201);
    expect((await dataRequest("old-1@example.com", { locale: "en", displayLocale: "ja" })).status).toBe(202);
    expect((await dataRequest("old-2@example.com", {})).status).toBe(202);
    expect(await stored(LEADS)).toEqual([{ email: "old-1@example.com", process: "en", display: null }]);
    expect(await stored(REQUESTS)).toEqual([
      { email: "old-1@example.com", process: "en", display: null }, { email: "old-2@example.com", process: "tr", display: null },
    ]);
    expect(warned.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(["leads", "data_requests"].map((table) =>
      ({ event: "display_locale_not_stored", table, hint: "migration 0019 not applied" })));
  });

  it("the mail run works without the column: every mail as before, switch off and on", async () => {
    await expectMailsAsBefore(["old-1@example.com", "old-2@example.com"]);
  });
});

describe("migration 0019", () => {
  it("stops, and leaves nothing behind, without the right role names or before 0016", async () => {
    await expect(applyFile("", ROLE.purge)).rejects.toThrow("must name existing roles");
    await expect(applyFile(ROLE.mail, "t_dl_nobody")).rejects.toThrow("must name existing roles");
    await expect(applyFile(ROLE.count, ROLE.purge)).rejects.toThrow("does not name the role of 0004");
    await expect(applyFile(ROLE.mail, ROLE.mail)).rejects.toThrow("does not name the role of 0004");
    await owner.query(`GRANT SELECT ON data_requests TO ${ROLE.purge}`);
    await expect(applyFile()).rejects.toThrow("apply 0016 before 0019: the purge role reaches data_requests.display_locale");
    await migrationRights();
    await owner.query(`GRANT UPDATE ON leads TO ${ROLE.mail}`);
    await expect(applyFile()).rejects.toThrow("the mail role can write leads.display_locale");
    await owner.query(`REVOKE UPDATE ON leads FROM ${ROLE.mail}`);
    await owner.query("ALTER TABLE leads ADD COLUMN display_locale text");
    await expect(applyFile()).rejects.toThrow("leads.display_locale exists but is not the column of 0019");
    await owner.query("ALTER TABLE leads DROP COLUMN display_locale");
    // The right name with another rule would refuse every other language later.
    await owner.query("ALTER TABLE leads ADD COLUMN display_locale text CONSTRAINT leads_display_locale_shape CHECK (display_locale = 'tr')");
    await expect(applyFile()).rejects.toThrow("leads.display_locale exists but is not the column of 0019");
    await owner.query("ALTER TABLE leads DROP COLUMN display_locale");
    expect(await catalog()).toEqual(beforeCatalog);
    expect((await admin.query("SELECT 1 FROM pg_attribute WHERE attname = 'display_locale' AND NOT attisdropped")).rowCount).toBe(0);
  });

  it("gives up within the time a lead has (1 s) while a long reader holds the second table, and changes nothing", async () => {
    const reader = await admin.connect();
    try {
      await reader.query("BEGIN");
      await reader.query("SELECT 1 FROM data_requests LIMIT 1");
      await expect(applyFile()).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await reader.query("ROLLBACK");
      reader.release();
    }
    expect(SQL).toContain("SET LOCAL lock_timeout = '400ms';");
    expect(await catalog()).toEqual(beforeCatalog);
    expect((await admin.query("SELECT 1 FROM pg_attribute WHERE attname = 'display_locale' AND NOT attisdropped")).rowCount).toBe(0);
  });

  it("applied by the runner, then again by hand: no row, right, rule or other column changes; old rows are empty", async () => {
    const rows = await content();
    await migrate(path.join(temp, "with.json"));
    for (const _ of [1, 2]) {
      expect(await content()).toEqual(rows);
      expect(await catalog()).toEqual(beforeCatalog);
      expect((await admin.query("SELECT display_locale FROM leads UNION SELECT display_locale FROM data_requests")).rows).toEqual([{ display_locale: null }]);
      await applyFile();
    }
  });

  it("takes every language of the site and nothing that is not shaped like one", async () => {
    for (const table of ["leads", "data_requests"]) {
      for (const locale of SUPPORTED_LOCALES) await admin.query(`UPDATE ${table} SET display_locale = $1`, [locale]);
      for (const wrong of ["", "d", "DE", "de_DE", "de-", "de\n", "de en", "Deutsch", "zh-Hans-CN", "<b>"]) {
        await expect(admin.query(`UPDATE ${table} SET display_locale = $1`, [wrong]), wrong).rejects.toMatchObject({ code: "23514" });
      }
      await admin.query(`UPDATE ${table} SET display_locale = NULL`);
    }
  });
});

/** Puts the rights of 0016 on data_requests back after the probe above. */
async function migrationRights() {
  await owner.query(`REVOKE SELECT ON data_requests FROM ${ROLE.purge}`);
  await owner.query(`GRANT SELECT (id, verification_state, verification_sent_at, verification_expires_at,
    verification_queue_expires_at, created_at, completed_at, purge_at) ON data_requests TO ${ROLE.purge}`);
}

describe("the new code on the new database", () => {
  it("rows from before mean what they meant: each mail goes out in its stored language, and so does an answer", async () => {
    await expectMailsAsBefore(["old-1@example.com", "old-2@example.com"]);
    const provider = syntheticMailProvider({ withLookup: false });
    expect(await drainWithLease(mail, provider.transport)).toMatchObject({ delivered: 3, blocked: 0, failed: 0, dropped: 0 });
    expect(provider.attempts.filter((m) => m.eventType === "data_request_verification").map((m) => m.locale).sort()).toEqual(["en", "tr"]);
    expect(provider.attempts.map((m) => m.displayLocale)).toEqual([null, null, null]);
    for (const row of [...await stored(LEADS), ...await stored(REQUESTS)]) {
      expect(row.display).toBeNull();
      expect(answerLocaleFor(row.display, row.process)).toBe(row.process);
    }
    await admin.query("TRUNCATE leads, data_requests, event_outbox CASCADE");
  });

  it("stores the page language of all fourteen beside the process language, which stays tr or en", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      resetRateLimit();
      const email = `${locale.toLowerCase()}@example.com`;
      const process = locale === "tr" ? "tr" : "en";
      expect((await postDataRequest(send("/api/data-request", deletionRequestPayload({ email, product: "lifeos", locale })))).status).toBe(202);
      expect((await lead(email, { locale: process, displayLocale: locale })).status).toBe(201);
    }
    const expected = [...SUPPORTED_LOCALES].map((locale) => ({ email: `${locale.toLowerCase()}@example.com`, process: locale === "tr" ? "tr" : "en", display: locale }));
    const byEmail = (rows: Stored[]) => [...rows].sort((a, b) => (a.email < b.email ? -1 : 1));
    expect(byEmail(await stored(LEADS))).toEqual(byEmail(expected));
    expect(byEmail(await stored(REQUESTS))).toEqual(byEmail(expected));
    // The queue row is read by the mail code only: it does not get a second copy.
    expect((await admin.query("SELECT 1 FROM event_outbox WHERE payload_json ? 'displayLocale' OR payload_json ? 'display_locale'")).rowCount).toBe(0);
    await admin.query("TRUNCATE leads, data_requests, event_outbox CASCADE");
  });

  it("not said is stored as not recorded, never guessed from the process language; unknown is refused and not echoed", async () => {
    expect((await lead("a@example.com", { locale: "en" })).status).toBe(201);
    expect((await dataRequest("a@example.com", { locale: "en" })).status).toBe(202);
    expect((await dataRequest("b@example.com", { displayLocale: null })).status).toBe(202);
    for (const displayLocale of ["xx", "TR", "de-DE", "", 7, ["de"]]) {
      resetRateLimit();
      for (const answer of [await lead("c@example.com", { locale: "en", displayLocale }), await dataRequest("c@example.com", { displayLocale })]) {
        expect([answer.status, await answer.json()]).toEqual([400, { error: "displayLocale" }]);
      }
    }
    expect(await stored(LEADS)).toEqual([{ email: "a@example.com", process: "en", display: null }]);
    expect((await stored(REQUESTS)).map((row) => row.display)).toEqual([null, null]);
  });

  it("the same form again from a page in another language keeps the first page language", async () => {
    const first = await (await lead("same@example.com", { locale: "en", displayLocale: "de" })).json();
    expect(await (await lead("same@example.com", { locale: "en", displayLocale: "fr" })).json()).toEqual(first);
    await dataRequest("same@example.com", { locale: "en", displayLocale: "de" });
    expect((await dataRequest("same@example.com", { locale: "en", displayLocale: "fr" })).status).toBe(202);
    for (const sql of [LEADS, REQUESTS]) {
      expect((await stored(sql)).filter((row) => row.email === "same@example.com").map((row) => row.display)).toEqual(["de"]);
    }
  });
});

describe("the mail knows the page language (YL-067 c)", () => {
  beforeEach(() => admin.query("TRUNCATE leads, data_requests, event_outbox CASCADE"));

  it("from the stored row to the request: own text in the page language, the provider's template as before", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      resetRateLimit();
      const sent = await postDataRequest(send("/api/data-request", deletionRequestPayload({ email: `${locale.toLowerCase()}@example.com`, product: "lifeos", locale })));
      expect(sent.status).toBe(202);
    }
    // Shaped like a language, but not one of the site: the process language, never a guess.
    resetRateLimit();
    expect((await dataRequest("unknown@example.com", { locale: "tr", displayLocale: "tr" })).status).toBe(202);
    await admin.query("UPDATE data_requests SET display_locale = 'sv' WHERE email = 'unknown@example.com'");
    expect((await lead("lead@example.com", { locale: "en", displayLocale: "de" })).status).toBe(201);
    const rows = await queued();
    expect(rows).toHaveLength(SUPPORTED_LOCALES.length + 1);
    const [off, on] = [await sendAll(undefined), await sendAll("1")];
    const seen: Record<string, Locale> = {};
    for (const row of rows) {
      expect(off.get(row.outbox)).toBe(providerBody(row));
      // Its own text where there is one (eight languages, 14 with YL-068), otherwise the process language of the row.
      const locale = PERSON_MAIL_LOCALES.find((own) => own === row.display) ?? row.process;
      await expectOwnText(on.get(row.outbox), row, locale);
      seen[row.display!] = locale;
    }
    expect(seen).toMatchObject({ tr: "tr", en: "en", "es-419": "es-419", "pt-BR": "pt-BR", de: "de", fr: "fr", it: "it", pl: "pl", sv: "tr" });
    // The note to our own inbox does not follow the person's page.
    const notes = [off, on].map((bodies) => [...bodies].filter(([outbox]) => !rows.some((row) => row.outbox === outbox)));
    expect(notes[0]).toHaveLength(1);
    expect(notes[1]).toEqual(notes[0]);
    expect(JSON.parse(notes[0][0][1]).template_id).toBe(FAKE_TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR);
  });

  it.each([undefined, "1"] as const)("switch %j: the automatic second mail is the first one again, also after the form came again from another page", async (siteText) => {
    vi.stubEnv("MAIL_SITE_TEXT_ENABLED", siteText);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await dataRequest("again@example.com", { locale: "en", displayLocale: "de" })).status).toBe(202);
    const [row] = await queued();
    const lost = network(true);
    expect(await drainWithLease(mail, lost.transport)).toMatchObject({ uncertain: 1, delivered: 0, retrying: 1 });
    expect((await dataRequest("again@example.com", { locale: "en", displayLocale: "fr" })).status).toBe(202);
    await admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '16 minutes'");
    const second = network();
    expect(await drainWithLease(mail, second.transport)).toMatchObject({ delivered: 1, held: 0, remaining: 0 });
    expect(second.bodies).toEqual(lost.bodies);
    if (siteText) await expectOwnText(second.bodies[0], row, "de");
    else expect(second.bodies[0]).toBe(providerBody(row));
  });
});

describe("the way back", () => {
  it("the INSERTs of the old code work with the column in place: its rows are empty", async () => {
    await admin.query("TRUNCATE leads, data_requests, event_outbox CASCADE");
    await oldCodeStores("back@example.com");
    expect((await admin.query("SELECT display_locale FROM leads UNION ALL SELECT display_locale FROM data_requests")).rows)
      .toEqual([{ display_locale: null }, { display_locale: null }]);
  });

  it("the rollback of the header drops the page language only; both codes work, and 0019 can be applied again", async () => {
    await lead("kept@example.com", { locale: "en", displayLocale: "de" });
    const rows = await content();
    const rollback = /^-- {3}(BEGIN; SET LOCAL lock_timeout[^]*?COMMIT;)$/m.exec(SQL)?.[1].replace("\n--", "\n");
    expect(rollback).toBeDefined();
    await owner.query(rollback!);
    expect(await content()).toEqual(rows);
    expect(await catalog()).toEqual(beforeCatalog);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await oldCodeStores("back-2@example.com");
    expect((await lead("back-3@example.com", { locale: "tr", displayLocale: "tr" })).status).toBe(201);
    await applyFile();
    expect((await lead("back-4@example.com", { locale: "en", displayLocale: "pl" })).status).toBe(201);
    expect((await stored(LEADS)).map((row) => row.display)).toEqual([null, null, "pl", null, null]);
  });
});
