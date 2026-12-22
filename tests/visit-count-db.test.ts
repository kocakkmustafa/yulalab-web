import { execFile } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readVisits, recordAttribution, purgeExpiredAttributions } from "@/server/attribution";
import { resetPool } from "@/server/db";
import { resetRateLimit } from "@/server/rate-limit";
import { POST } from "@/app/api/events/route";
import type { EventPayload } from "@/lib/analytics/events";
import { createIsolatedSchema, dropSchema, testDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-079: a known number of visits goes in, the report must say the same number. Real PostgreSQL, the real route
 * behind a real connection, and the real report script.
 */
const SCHEMA = "t_visit_count";
const READER = "t_visit_count_reader";
const SITE = "https://yulalab.com";
const STORE = "https://apps.apple.com/app/id6771527233";
const SECRET = "test-secret-not-a-real-one";
const run = promisify(execFile);

let pool: Pool;
let server: Server;
const login = (role = process.env.USER ?? "postgres") => {
  const url = new URL(testDatabaseUrl(SCHEMA));
  url.username = role;
  return url.toString();
};
const token = (n: number) => n.toString(16).padStart(32, "0");
const seen = (rows: { day: string; event: string | null; product: string | null; visits: number; messages: number }[]) =>
  rows.map((r) => [r.day, r.event, r.product, r.visits, r.messages]);

beforeAll(async () => {
  pool = await createIsolatedSchema(SCHEMA, { funnel: true });
  // Next.js gives the route a web Request made from the connection; the same is done here.
  server = createServer((req, res) => {
    const headers = new Headers(Object.entries(req.headers).map(([k, v]): [string, string] => [k, String(v)]));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        req.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
        req.on("end", () => controller.close());
        req.on("error", (error) => controller.error(error));
      },
    });
    void POST(new Request(`${SITE}${req.url}`, { method: "POST", headers, body, duplex: "half" } as RequestInit))
      .then((answer) => { answers.push(answer.status); res.writeHead(answer.status).end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.query(`DROP OWNED BY ${READER}`).catch(() => {});
  await pool.query(`DROP ROLE IF EXISTS ${READER}`);
  await dropSchema(pool, SCHEMA);
});

const answers: number[] = [];
beforeEach(async () => {
  answers.length = 0;
  resetRateLimit();
  await pool.query("TRUNCATE attributions");
  vi.stubEnv("YULA_DATABASE_SCHEMA", SCHEMA);
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", login());
  vi.stubEnv("ATTRIBUTION_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
  vi.stubEnv("EVENTS_V2_ENABLED", "1");
});
afterEach(async () => {
  await resetPool("intake");
  vi.unstubAllEnvs();
});

/** One message over a real connection. `cut`: the visitor's connection ends after that many bytes, or before the answer. */
function send(body: object, options: { headers?: Record<string, string>; cut?: number | "answer"; ip?: string } = {}): Promise<number | "cut"> {
  const text = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = httpRequest({
      host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/api/events", method: "POST",
      headers: { origin: SITE, cookie: "yula_count_visits=yes", "content-type": "application/json", "content-length": Buffer.byteLength(text), "x-forwarded-for": options.ip ?? "203.0.113.1", ...options.headers },
    }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
    req.on("error", () => resolve("cut"));
    if (typeof options.cut === "number") req.write(text.slice(0, options.cut), () => setTimeout(() => req.destroy(), 20));
    else req.end(text, () => { if (options.cut === "answer") setTimeout(() => req.destroy(), 0); });
  });
}
const home = (n: number) => ({ v: 1, event: "home_view", locale: "tr", page: "/", session: token(n) });
const product = (n: number, slug = "lifeos") => ({ v: 1, event: "product_view", locale: "en", page: `/en/projects/${slug}`, product: slug, session: token(n) });
const store = (n: number) => ({ ...product(n), event: "store_outbound", target: STORE, targetCategory: "store" });
const settled = (n: number) => vi.waitFor(() => expect(answers).toHaveLength(n), { timeout: 5_000 });

describe("totals read back", () => {
  // One moment for the whole test, so that a run over midnight in Istanbul does not see two days.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); });
  afterEach(() => { vi.useRealTimers(); });

  it("40 visits: 40 home pages, 25 LifeOS pages, 5 Ostinato pages, 10 store clicks", async () => {
    const messages = [
      ...Array.from({ length: 40 }, (_, n) => home(n)),
      ...Array.from({ length: 25 }, (_, n) => product(n)),
      ...Array.from({ length: 5 }, (_, n) => product(n, "ostinato")),
      ...Array.from({ length: 10 }, (_, n) => store(n)),
    ];
    for (const [i, body] of messages.entries()) expect(await send(body, { ip: `198.51.100.${i}` })).toBe(202);

    const rows = await readVisits(pool, new Date());
    expect(rows.map((r) => [r.event, r.product, r.visits, r.messages])).toEqual([
      [null, null, 40, 80],
      ["home_view", null, 40, 40],
      ["product_view", "lifeos", 25, 25],
      ["product_view", "ostinato", 5, 5],
      ["store_outbound", "lifeos", 10, 10],
    ]);

    // The script a person runs says the same, and nothing about a visitor or an address.
    const { stdout } = await run(process.execPath, ["--import", "tsx", "scripts/ops/visit-report.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: { ...process.env, YULA_REPORT_DATABASE_URL: login(), YULA_DATABASE_SCHEMA: SCHEMA },
    });
    expect(stdout).toMatch(/ any event +40 visits +80 messages/);
    expect(stdout).toMatch(/store_outbound · lifeos +10 visits +10 messages/);
    expect(stdout).not.toMatch(/https?:|[0-9a-f]{32}/);
  }, 60_000);

  it("a message that is sent twice, also at the same moment, is one visit", async () => {
    await Promise.all([send(store(1)), send(store(1)), send(store(1)), send(store(2))]);
    await send(store(1));
    const rows = await readVisits(pool, new Date());
    expect(rows.map((r) => [r.event, r.visits, r.messages])).toEqual([[null, 2, 5], ["store_outbound", 2, 5]]);
  });

  it("a connection that is cut in the message stores nothing, one cut before the answer at most one visit", async () => {
    expect(await send(home(1), { cut: 30 })).toBe("cut");
    await settled(1);
    expect(await readVisits(pool, new Date())).toEqual([]);

    await send(home(2), { cut: "answer" });
    await settled(2);
    // The visitor's browser does not try again. Even if something on the way does, it stays one visit.
    expect(await send(home(2))).toBe(202);
    expect((await readVisits(pool, new Date())).map((r) => [r.event, r.visits])).toEqual([[null, 1], ["home_view", 1]]);
  });

  it("a browser without a yes leaves nothing, whatever way it says so", async () => {
    const refusals: Record<string, string>[] = [{ "sec-gpc": "1" }, { dnt: "1" }, { cookie: "NEXT_LOCALE=tr; yula_count_visits=no" },
      { cookie: "NEXT_LOCALE=tr; yula_count_speed=yes" }, { cookie: "yula_count_visits=yes; yula_count_visits=no" }];
    for (const headers of refusals) {
      expect(await send(home(1), { headers })).toBe(204);
      expect(await send(home(1), { headers: { ...headers, origin: "https://links.yulalab.com" } })).toBe(204);
    }
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "");
    expect(await send(home(1))).toBe(404);
    expect((await pool.query("SELECT 1 FROM attributions")).rowCount).toBe(0);
  });
});

describe("the change of the day in Istanbul", () => {
  const at = (when: string, n: number, extra: Partial<EventPayload> = {}) =>
    recordAttribution(pool, { v: 1, event: "home_view", locale: "tr", page: "/", session: token(n), ...extra }, { now: new Date(when), secret: SECRET });

  it("counts by the day in Istanbul, also between 00:00 and 03:00 where UTC is still on the day before", async () => {
    await at("2026-08-19T20:59:59.999Z", 1); // 23:59:59 on the 19th
    await at("2026-08-19T21:00:00.000Z", 2); // 00:00:00 on the 20th
    await at("2026-08-19T23:30:00Z", 3); //     02:30 on the 20th, and the same tab goes on over 03:00
    await at("2026-08-20T00:30:00Z", 3);
    const rows = await readVisits(pool, new Date("2026-08-20T12:00:00Z"));
    expect(seen(rows)).toEqual([
      ["2026-08-19", null, null, 1, 1], ["2026-08-19", "home_view", null, 1, 1],
      ["2026-08-20", null, null, 2, 3], ["2026-08-20", "home_view", null, 2, 3],
    ]);
  });

  it("a tab open over midnight is one visit on each of the two days, and the two cannot be put together", async () => {
    await at("2026-08-19T20:50:00Z", 1);
    await at("2026-08-19T21:10:00Z", 1);
    const rows = await readVisits(pool, new Date("2026-08-20T12:00:00Z"));
    expect(rows.filter((r) => !r.event).map((r) => [r.day, r.visits])).toEqual([["2026-08-19", 1], ["2026-08-20", 1]]);
    expect((await pool.query("SELECT DISTINCT session_id_hash FROM attributions")).rowCount).toBe(2);
  });

  it("stores the day, not the time, so a sent form cannot be put next to the contact message of that second", async () => {
    await at("2026-08-20T09:41:17.345Z", 1, { event: "lead_form_submitted", page: "/contact" });
    const { rows } = await pool.query("SELECT created_at, purge_at FROM attributions");
    expect(rows).toEqual([{ created_at: new Date("2026-08-19T21:00:00Z"), purge_at: new Date("2026-09-18T21:00:00Z") }]);
  });

  it("shows no day of which the purge may already have taken a part", async () => {
    const now = new Date("2026-08-20T12:00:00Z");
    await at("2026-07-21T11:00:00Z", 1); // the last day that is over 30 days old
    await at("2026-07-21T13:00:00Z", 2);
    await at("2026-07-21T21:00:00Z", 3); // 00:00 on the 22nd: the first whole day
    const before = await readVisits(pool, now);
    expect(await purgeExpiredAttributions(pool, now)).toBe(2);
    expect(await readVisits(pool, now)).toEqual(before);
    expect(seen(before)).toEqual([["2026-07-22", null, null, 1, 1], ["2026-07-22", "home_view", null, 1, 1]]);
  });
});

it("a login that would see only a part gets an error, not a small number", async () => {
  await pool.query(`DROP ROLE IF EXISTS ${READER}`);
  await pool.query(`CREATE ROLE ${READER} LOGIN NOSUPERUSER NOBYPASSRLS`);
  await pool.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${READER}; GRANT SELECT ON attributions TO ${READER}`);
  await pool.query("ALTER TABLE attributions ENABLE ROW LEVEL SECURITY");
  try {
    const report = run(process.execPath, ["--import", "tsx", "scripts/ops/visit-report.ts"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: { ...process.env, YULA_REPORT_DATABASE_URL: login(READER), YULA_DATABASE_SCHEMA: SCHEMA },
    });
    await expect(report).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("42501 this login may not read the whole table") });
  } finally {
    await pool.query("ALTER TABLE attributions DISABLE ROW LEVEL SECURITY");
  }
}, 60_000);
