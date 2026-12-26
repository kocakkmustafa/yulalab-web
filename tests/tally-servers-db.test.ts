import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { deriveDataRequestToken, hashDataRequestToken } from "@/server/data-request-token";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { FAKE_TEMPLATE_IDS } from "./helpers/fake-template-ids";
import "./helpers/sender-sendgrid";
import { linkOf } from "./helpers/request-link";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-092: several servers on one database, as Cloudflare runs them: each with its own modules, so with its own places, and each request
 * with a connection of its own. The visits are held in the database by a lock, so every connection they can get is taken while
 * people send forms. No pause decides anything here.
 */
vi.setConfig({ testTimeout: 90_000 });
const S = "t_tally_servers";
const SERVERS = 6;
const SECRET = "test-only-token-secret-with-at-least-32-bytes";
const SITE = "https://yulalab.com";
let db: RoleDatabase;
const url = (user: string) => Object.assign(new URL(testDatabaseUrl(S)), { pathname: `/${S}_db`, username: user, password: "" }).toString();

beforeAll(async () => {
  db = await openRoleDatabase(S);
  await db.admin.query(`ALTER ROLE ${db.role.intake} CONNECTION LIMIT 20`); // as prepare-empty-target.sql makes it
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  for (const [name, value] of Object.entries({
    YULA_PLATFORM: "cloudflare", YULA_DATABASE_SCHEMA: S, YULA_INTAKE_DATABASE_URL: url(db.role.intake), YULA_MAIL_DATABASE_URL: url(db.role.mail), YULA_TALLY_DATABASE_URL: url(db.role.tally),
    YULA_PURGE_DATABASE_URL: "", LEADS_ENABLED: "1", REQUEST_GATE_ENABLED: "1", ALTCHA_ENABLED: "", STAFF_NOTICE_ENABLED: "", NEXT_PUBLIC_SITE_URL: SITE,
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "k1", DATA_REQUEST_TOKEN_CURRENT_SECRET: SECRET,
    ATTRIBUTION_SECRET: "test-only-visits-0123456789", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", EVENTS_V2_ENABLED: "1",
    // Without these the site takes no request. Nothing here sends: no test calls the mail run.
    SENDGRID_API_KEY: "SG.test", ...FAKE_TEMPLATE_IDS,
    ...Object.fromEntries((["fromEmail", "fromName", "replyToEmail", "internalAddress"] as const).map((k) => [MAIL_IDENTITY_ENV[k], APPROVED_MAIL_IDENTITY[k]])),
  })) vi.stubEnv(name, value);
}, 180_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await db?.close();
});
afterEach(() => { vi.restoreAllMocks(); });

let caller = 0;
/** Everybody has an address of their own: no limit per address is what holds the crowd here. */
const from = () => { caller += 1; return `198.18.${caller >> 8}.${caller & 255}`; };
async function server() {
  vi.resetModules();
  (await import("./helpers/fake-template-ids")).installFakeTemplateIds();
  const [events, leads, requests] = [await import("@/app/api/events/route"), await import("@/app/api/leads/route"), await import("@/app/api/data-request/route")];
  const send = async (route: (request: Request) => Promise<Response>, address: string, body: unknown) => {
    const answer = await route(new Request(`${SITE}${address}`, {
      method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: SITE, "cf-connecting-ip": from(), cookie: "yula_count_visits=yes" },
    }));
    return [answer.status, answer.status === 204 ? null : await answer.json()] as [number, Record<string, unknown> | null];
  };
  return {
    visit: async () => (await send(events.POST, "/api/events", { v: 1, event: "home_view", locale: "tr", page: "/", session: randomUUID().replaceAll("-", "") }))[0],
    message: (mark: string) => send(leads.POST, "/api/leads", { name: "Made up", email: `m-${mark}@example.test`, intent: "product", message: `made up ${mark}`, locale: "en", consent: true, website: "" }),
    request: (mark: string) => send(requests.POST, "/api/data-request", { email: `r-${mark}@example.test`, requestType: "delete", locale: "en" }),
    link: (token: string) => send(requests.POST, "/api/data-request", { token }),
  };
}
/** A request whose mail has left, and the link in that mail. */
async function mailedLink(): Promise<string> {
  const id = randomUUID();
  const token = deriveDataRequestToken(id, `l-${id}@example.test`, SECRET);
  await db.admin.query(`INSERT INTO data_requests (id, email, request_type, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at, verification_sent_at, verification_expires_at)
    VALUES ($1, $2, 'delete', 'pending', $3, 'k1', now() + interval '30 days', now() + interval '30 days', now(), now() + interval '24 hours')`, [id, `l-${id}@example.test`, hashDataRequestToken(token)]);
  return linkOf(token, SECRET);
}
const connections = async (role: string, more = "") => (await db.admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 ${more}`, [role])).rows[0].n as number;

/**
 * What a red result says besides the two numbers: the lines of the site, which these tests mute, and what the connections of the
 * forms do in the database at that moment. One that works for seconds on a question over empty tables is a slow disk, not the site.
 */
async function why(lines: { mock: { calls: unknown[][] } }): Promise<string> {
  const said = new Map<string, number>();
  for (const call of lines.mock.calls) said.set(call.map(String).join(" "), (said.get(call.map(String).join(" ")) ?? 0) + 1);
  const busy = (await db.admin.query(`SELECT concat_ws(' ', count(*), state, wait_event_type || '/' || wait_event, max(round(extract(epoch FROM clock_timestamp() - query_start), 1)) || ' s:', left(regexp_replace(query, '\\s+', ' ', 'g'), 80)) AS line
    FROM pg_stat_activity WHERE usename = $1 GROUP BY state, wait_event_type, wait_event, left(regexp_replace(query, '\\s+', ' ', 'g'), 80)`, [db.role.intake])).rows as { line: string }[];
  return ["the site said:", ...[...said].map(([line, n]) => `${n} ${line}`), "the forms in the database:", ...busy.map(({ line }) => line)].join("\n  ");
}

it("visits from many addresses on six servers hold every connection they can get, and every message, request and link gets through", async () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const servers = [];
  for (let i = 0; i < SERVERS; i += 1) servers.push(await server());
  const links = await Promise.all(servers.map(mailedLink));
  const holder = await db.admin.connect();
  let crowd: Promise<number>[] = [];
  let forms: Awaited<ReturnType<Awaited<ReturnType<typeof server>>["message"]>>[][];
  let reason = "";
  try {
    await holder.query("BEGIN; LOCK TABLE visit_day_places IN ACCESS EXCLUSIVE MODE");
    // Exactly as many as may in, two from each of four servers. PostgreSQL's limit is approximate: of two that knock at the last
    // place in the same instant it may refuse both, and only a later visit takes that place. Then everybody else comes.
    crowd = servers.slice(0, 4).flatMap(({ visit }) => [visit(), visit()]);
    await vi.waitFor(async () => expect(await connections(db.role.tally, "AND wait_event_type = 'Lock'")).toBe(8), { timeout: 10_000, interval: 5 });
    crowd.push(...servers.flatMap(({ visit }, i) => Array.from({ length: i < 4 ? 38 : 40 }, visit)));
    forms = await Promise.all(servers.map((one, i) => Promise.all([one.message(`a${i}`), one.request(`a${i}`), one.link(links[i])])));
    reason = await why(lines);
    // Still so: the forms did not wait for the visits to end.
    expect(await connections(db.role.tally)).toBeLessThanOrEqual(8);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  expect(forms.map((three) => three.map(([status]) => status)), reason).toEqual(servers.map(() => [201, 202, 200]));
  expect(forms.map(([, , link]) => link[1])).toEqual(servers.map(() => ({ verified: true })));

  const answers = await Promise.all(crowd);
  const counted = answers.filter((status) => status === 202).length;
  expect(new Set(answers)).toEqual(new Set([202, 503]));
  expect((await db.admin.query("SELECT (SELECT count(*)::int FROM attributions) AS visits, (SELECT sum(stored)::int FROM visit_day_places) AS places, (SELECT count(*)::int FROM leads) AS messages, (SELECT count(*)::int FROM data_requests WHERE verification_state = 'verified') AS links")).rows)
    .toEqual([{ visits: counted, places: counted, messages: SERVERS, links: SERVERS }]);
  // A visit without a place or a connection is no fault: only one whose question took too long may leave a line.
  for (const [what] of lines.mock.calls) expect(what).toBe("attribution write failed");

  // The crowd is gone: every server counts again, at the latest when its short pause is over.
  for (const { visit } of servers) await vi.waitFor(async () => expect(await visit()).toBe(202), { timeout: 10_000, interval: 100 });
});

it("forms that gave up waiting leave the database: a link still gets a connection", async () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const servers: Awaited<ReturnType<typeof server>>[] = [];
  for (let i = 0; i < SERVERS; i += 1) servers.push(await server());
  const token = await mailedLink();
  // One form does not get on, and all the others wait for it: here the lock is simply held.
  const holder = await db.admin.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('yulalab:mail-admission:global', 0))");
    // Two times twelve forms: more than the 20 connections of their login, if those of the first twelve stayed.
    for (const wave of ["c", "d"]) {
      const answers = await Promise.all(servers.flatMap((one, i) => [one.message(`${wave}${i}`), one.request(`${wave}${i}`)]));
      expect(new Set(answers.map(([status]) => status)), await why(lines)).toEqual(new Set([503]));
    }
    expect(await servers[0].link(token), await why(lines)).toEqual([200, { verified: true }]);
    await vi.waitFor(async () => expect(await connections(db.role.intake), await why(lines)).toBe(0), { timeout: 10_000, interval: 50 });
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  // Nothing of a refused form was stored, and the next one gets through.
  expect((await db.admin.query("SELECT (SELECT count(*)::int FROM leads WHERE message ~ '^made up [cd]') AS messages, (SELECT count(*)::int FROM data_requests WHERE email ~ '^r-[cd]') AS requests")).rows).toEqual([{ messages: 0, requests: 0 }]);
  expect((await servers[0].message("e"))[0], await why(lines)).toBe(201);
  // The same forms sent again, twice, on another server each time: accepted, and stored once.
  const again = (shift: number) => Promise.all(servers.flatMap((_, i) => {
    const one = servers[(i + shift) % SERVERS];
    return [one.message(`c${i}`), one.request(`c${i}`)];
  }));
  const [first, second] = [await again(1), await again(2)];
  expect(first.map(([status]) => status), await why(lines)).toEqual(servers.flatMap(() => [201, 202]));
  expect(second, await why(lines)).toEqual(first); // The same number for a message, the same words for a request.
  expect((await db.admin.query("SELECT (SELECT count(*)::int FROM leads WHERE message ~ '^made up c') AS messages, (SELECT count(*)::int FROM data_requests WHERE email ~ '^r-c') AS requests")).rows).toEqual([{ messages: SERVERS, requests: SERVERS }]);
});

it("without the login for counting, or with a wrong one, only the counting is closed", async () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const right = process.env.YULA_TALLY_DATABASE_URL!;
  for (const [i, [address, reason]] of ([
    ["", "missing_role_database_url"], ["not an address", "invalid_role_database_url"], [url(db.role.intake), "shared_role_database_identity"],
  ] as const).entries()) {
    lines.mockClear();
    vi.stubEnv("YULA_TALLY_DATABASE_URL", address);
    const one = await server();
    expect([await one.visit(), await one.visit()]).toEqual([503, 503]);
    expect(lines.mock.calls).toEqual([["counting is closed, the login for it is not usable:", reason]]); // once, not for each visit
    const [message, request, link] = [await one.message(`b${i}`), await one.request(`b${i}`), await one.link(await mailedLink())];
    expect([message[0], request[0]], await why(lines)).toEqual([201, 202]);
    expect(link, await why(lines)).toEqual([200, { verified: true }]);
  }
  vi.stubEnv("YULA_TALLY_DATABASE_URL", right);
  expect(await (await server()).visit()).toBe(202);
});
