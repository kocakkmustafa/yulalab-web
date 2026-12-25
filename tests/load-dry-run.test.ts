import "./helpers/sender-sendgrid";
import { readFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheAnswer, createDriver, madeUpAddress, pageFrom } from "../scripts/ops/load/driver";
import { evaluate, figuresOf, reconcile } from "../scripts/ops/load/evaluate";
import { SCENARIOS, type WritePlan } from "../scripts/ops/load/scenarios";
import { acceptedOf, attemptsSpent, readMails, readRows, setFault, siteSettings, startWire } from "../scripts/ops/load/stand";
import { type Box, type Mail, startBoxes } from "../scripts/ops/rehearsal/mailbox";
import { resetRequestGateCache } from "@/server/request-gate";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-076, the dry run: a handful of requests of the load tool against a small local server. The pages are made up; the
 * forms are the site's real handlers on a throwaway database with every migration, behind the tool's own wire and with
 * its pretended mail provider.
 */
const PREFIX = "t_load_dry";
const realFetch = globalThis.fetch;
let database: RoleDatabase;
let boxes: Awaited<ReturnType<typeof startBoxes>>;
let box: Box;
const mails: Mail[] = [];
let wire: Awaited<ReturnType<typeof startWire>>;
let server: http.Server;
let address: string;
let settings: Record<string, string>;
/** What the made-up pages do. */
const made = { status: 200, extra: "", hang: false, cache: "HIT", other: undefined as string | undefined };
const pages = { ...made };
const drivers: ReturnType<typeof createDriver>[] = [];
const newDriver = (run: string, timeoutMs?: number, random = () => 0.5) => {
  const driver = createDriver(address, { run, timeoutMs, random });
  drivers.push(driver);
  return driver;
};

/** As a built site of Next 16.5.2 answered on 2026-12-23: the first header stays on a page that was just rendered. */
const nextSays = (cache: string): Record<string, string> => cache === "none" ? {} : { "x-nextjs-prerender": cache === "HIT" ? "1, 1" : "1", "x-nextjs-cache": cache };

async function answer(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/leads") return (await import("@/app/api/leads/route")).POST(request);
  if (pathname === "/api/data-request") return (await import("@/app/api/data-request/route")).POST(request);
  if (pathname === "/api/challenge") return (await import("@/app/api/challenge/route")).GET(request);
  if (pathname === "/api/mail") return (await import("@/app/api/mail/route")).GET(request);
  if (pathname === "/api/events") return (await import("@/app/api/events/route")).POST(request);
  if (pathname === "/api/health") return Response.json({ ok: true });
  if (pathname.endsWith(".js")) return new Response("");
  if (pages.hang) return new Promise(() => {});
  const locale = /^\/(en|es-419|pt-BR|de|fr|ja|ar|it|ko|id|pl|hi|zh-Hans)(?=\/|$)/.exec(pathname)?.[1] ?? "tr";
  const head = `<link rel="canonical" href="https://yulalab.com${pages.other ?? pathname}"/><script src="/_next/static/a.js"></script>`;
  return new Response(`<!doctype html><html lang="${locale}">${head}${pages.extra}</html>`, { status: pages.status, headers: nextSays(pages.cache) });
}

beforeAll(async () => {
  database = await openRoleDatabase(PREFIX);
  boxes = await startBoxes((mail) => mails.push(mail));
  box = boxes.sendgrid;
  wire = await startWire(Number(new URL(testDatabaseUrl(PREFIX)).port || 5432));
  server = http.createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const body = Buffer.concat(chunks);
      void answer(new Request(`http://127.0.0.1${incoming.url}`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(body.length ? { body } : {}) }))
        .then(async (response) => outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer())), () => outgoing.writeHead(500).end());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  settings = siteSettings({ url: `postgres://127.0.0.1:${wire.port}/${PREFIX}_db`, schema: PREFIX, role: database.role as never }, box.settings.LOAD_PROVIDER_URL).base;
}, 180_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const { resetPool } = await import("@/server/db");
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  await resetPool("intake");
  await resetPool("mail");
  await resetPool("tally");
  vi.unstubAllEnvs();
  await wire.stop();
  await boxes.google.stop();
  await boxes.sendgrid.stop();
  await database.close();
}, 60_000);

beforeEach(async () => {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname !== "api.sendgrid.com") throw new Error("the dry run knows one provider only");
    return realFetch(new URL(url.pathname, box.settings.LOAD_PROVIDER_URL), init);
  });
  for (const method of ["error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  await database.admin.query("TRUNCATE leads, lead_consents, event_outbox, data_requests, request_gate_buckets CASCADE");
  mails.length = 0;
  wire.state.begun = 0;
  Object.assign(pages, made);
  resetRequestGateCache(); // As a freshly started site.
});
afterEach(() => {
  drivers.splice(0).forEach((driver) => driver.close());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const people = (kind: WritePlan["kind"], count: number): WritePlan => ({ kind, shape: "people", count, perSecond: 50 });
const count = async () => reconcile(drivers[drivers.length - 1].attempts, await readRows(database.admin));
const mailsNow = async () => readMails(database.admin, await acceptedOf(database.admin, mails));
const mailRun = (driver: ReturnType<typeof createDriver>) => driver.send("mail-run", "/api/mail", { headers: { authorization: "Bearer load-test-only-mail-secret" } });

describe("dry run", () => {
  it("reads, writes and mails, and the numbers of rows, receipts and mails agree", async () => {
    const driver = newDriver("dry1");
    await driver.warmUp();
    const [visited] = await Promise.all([
      driver.visit({ stages: [{ sessions: 6, rampSeconds: 0.2, holdSeconds: 1 }], quietSeconds: 0, shares: { page: 3, read: 2, write: 1 } }, { thinkMs: () => 100 }),
      driver.write(people("contact", 3)), driver.write(people("request", 2)),
    ]);
    await mailRun(driver);
    expect(visited).toMatchObject({ peak: 6 });
    expect(visited.heldSeconds).toBeGreaterThanOrEqual(1);
    for (const kind of ["page", "file", "read", "write", "mail-run"] as const) {
      const figures = figuresOf(driver.samples.filter((s) => s.class === kind));
      expect([kind, figures.errors]).toEqual([kind, {}]);
      expect(figures.ok).toBeGreaterThan(0);
    }
    expect(await count()).toMatchObject({ offered: 5, accepted: 5, found: 5, wrongReceipts: 0, incomplete: 0, foreign: 0 });
    expect(await mailsNow()).toEqual({ accepted: 5, twice: 0, waiting: 0, unknown: 0, summary: 0, lost: 0 });
    const { rows } = await database.admin.query("SELECT email FROM leads UNION SELECT email FROM data_requests");
    expect(rows.every(({ email }) => /^load-dry1-\d+@example\.invalid$/.test(email))).toBe(true);
    // A handful of requests is never a pass, however clean.
    const raw = { scenario: "mixed", scale: 0.01, stopped: null, legal: driver.legal, records: await count() };
    expect(evaluate(SCENARIOS.find((one) => one.id === "mixed")!, raw).verdict).toBe("failed");
  }, 60_000);

  it("a visit is stored with the login of the counts, and the settings of the stand are enough for it", async () => {
    vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1"); // The build decides this one.
    const visit = { v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: "deadbeef".repeat(4) };
    const stored = async () => (await database.admin.query("SELECT count(*)::int AS n FROM attributions")).rows[0].n as number;
    const before = await stored();
    const answered = await realFetch(`${address}/api/events`, { method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com", cookie: "yula_count_visits=yes" }, body: JSON.stringify(visit) });
    expect([answered.status, await answered.json()]).toEqual([202, { stored: true }]);
    expect(await stored()).toBe(before + 1);
    vi.stubEnv("YULA_TALLY_DATABASE_URL", "");
    const closed = await realFetch(`${address}/api/events`, { method: "POST", headers: { "content-type": "application/json", origin: "https://yulalab.com", cookie: "yula_count_visits=yes" }, body: JSON.stringify(visit) });
    expect([closed.status, await closed.json()]).toEqual([503, { stored: false, reason: "no_counting_login" }]);
  });

  it("the wire holds no piece back, to the database and to the site: a held one would count as time of the site", async () => {
    const atOnce = vi.spyOn(net.Socket.prototype, "setNoDelay");
    const site = net.connect(wire.port, "127.0.0.1");
    try {
      await expect.poll(() => (atOnce.mock.contexts as net.Socket[]).map((one) => (one.localPort === wire.port ? "to the site" : "to the database")).sort()).toEqual(["to the database", "to the site"]);
      expect(atOnce.mock.calls).toEqual([[true], [true]]);
    } finally {
      site.destroy();
    }
  });

  it("the Worker stage puts its wire before every database address of the stand", () => {
    const line = /^const DATABASES = (\[.*\]);$/m.exec(readFileSync("scripts/ops/load/worker-site.mjs", "utf8"))![1];
    expect((JSON.parse(line) as string[]).sort()).toEqual(Object.keys(settings).filter((name) => name.endsWith("_DATABASE_URL")).sort());
  });

  it("several products of one person, a repeated click, and one address with too many messages", async () => {
    const driver = newDriver("dry2");
    await driver.write({ kind: "contact", shape: "products", count: 3, perSecond: 50 });
    await driver.write({ kind: "request", shape: "products", count: 2, perSecond: 50 });
    await driver.write({ kind: "contact", shape: "clicks", count: 1, each: 3, perSecond: 50 });
    expect(await count()).toMatchObject({ offered: 6, accepted: 6, found: 6, duplicates: 0, wrongReceipts: 0, unanswered: 0 });
    await driver.write({ kind: "contact", shape: "one-address", count: 5, perSecond: 50 });
    expect(await count()).toMatchObject({ offered: 11, accepted: 9, refused: 2, found: 9, storedAlthoughRefused: 0 });
  }, 60_000);

  it("a data request clicked three times: one record and one mail, and the places of the other two are no lost mails", async () => {
    const driver = newDriver("dry13");
    await driver.write({ kind: "request", shape: "clicks", count: 1, each: 3, perSecond: 50 });
    expect(await count()).toMatchObject({ found: 1, duplicates: 0, unanswered: 0 });
    expect((await database.admin.query("SELECT 1 FROM event_outbox")).rowCount).toBe(3);
    await mailRun(driver);
    expect(await mailsNow()).toEqual({ accepted: 1, twice: 0, waiting: 0, unknown: 0, summary: 0, lost: 0 });
  }, 60_000);

  it("40 messages of one address: 3 are kept, 37 get 429, nobody is refused for a missing proof", async () => {
    const driver = newDriver("dry10");
    await driver.write({ kind: "contact", shape: "one-address", count: 40, perSecond: 40 });
    expect(await count()).toMatchObject({ offered: 40, accepted: 3, refused: 37, unanswered: 0, found: 3 });
    expect(figuresOf(driver.samples.filter((s) => s.class === "write")).errors).toEqual({ "refused 429": 37 });
  }, 60_000);

  it("a group leaves together: 14 messages and 8 data requests at once, each stored once", async () => {
    const driver = newDriver("dry11");
    await Promise.all([
      driver.write({ kind: "contact", shape: "people", count: 14, atOnce: 14, perSecond: 1 }),
      driver.write({ kind: "request", shape: "people", count: 8, atOnce: 8, perSecond: 1 }),
    ]);
    // On a busy computer the last ones wait too long for the one connection. They must get a 503, never a receipt; how
    // many there are is judged by the real run, not here.
    const late = driver.samples.filter((s) => s.class === "write" && s.outcome !== "ok");
    expect(late.filter((s) => s.status !== 503)).toEqual([]);
    expect(await count()).toMatchObject({ offered: 22, accepted: 22 - late.length, unanswered: late.length, falseReceipts: 0, wrongReceipts: 0 });
    for (let tries = 0; driver.openSubmissions() && tries < 3; tries += 1) await driver.sendAgain();
    expect(await count()).toMatchObject({ offered: 22, accepted: 22, found: 22, duplicates: 0, wrongReceipts: 0 });
  }, 120_000);

  it("a mail marked delivered that the provider never saw is lost", async () => {
    const driver = newDriver("dry12");
    await driver.write(people("contact", 1));
    await database.admin.query("UPDATE event_outbox SET delivered_at = now()");
    expect(await mailsNow()).toMatchObject({ accepted: 0, lost: 1 });
  }, 60_000);

  it.each(["db-away", "counter-away"] as const)("%s: no receipt is given, and the second try is stored once", async (fault) => {
    const driver = newDriver("dry3");
    await setFault(fault, true, { wire, box, admin: database.admin });
    try {
      await driver.write(people("contact", 1));
      await driver.write(people("request", 1));
    } finally {
      await setFault(fault, false, { wire, box, admin: database.admin });
    }
    expect(await count()).toMatchObject({ offered: 2, unanswered: 2, accepted: 0, found: 0 });
    expect(driver.openSubmissions()).toBe(2);
    await driver.sendAgain();
    expect(await count()).toMatchObject({ offered: 2, unanswered: 0, accepted: 2, found: 2, duplicates: 0 });
  }, 60_000);

  it.each(["contact", "request"] as const)("%s, the answer to the last COMMIT is lost: no receipt but an end, the next person is served, the second try finds the same row", async (kind) => {
    const driver = newDriver("dry4");
    await setFault("submit-timeout", true, { wire, box, admin: database.admin });
    try {
      await driver.write(people(kind, 1));
    } finally {
      wire.state.mode = "clear"; // Only for new connections: the silent one stays silent.
    }
    expect(driver.samples.filter((s) => s.class === "write")).toMatchObject([{ status: 503, outcome: "server" }]);
    expect(await count()).toMatchObject({ unanswered: 1, accepted: 0, found: 1, falseReceipts: 0 });
    await driver.write(people("contact", 1));
    expect(await count()).toMatchObject({ unanswered: 1, accepted: 1, found: 2 });
    await driver.sendAgain();
    expect(await count()).toMatchObject({ unanswered: 0, accepted: 2, found: 2, wrongReceipts: 0, duplicates: 0 });
  }, 60_000);

  it.each(["contact", "request"] as const)("%s, the connection breaks while it is used: a plain 503, nothing stored, then stored once", async (kind) => {
    const driver = newDriver("dry8");
    wire.state.delayMs = 150;
    await setFault("db-slow", true, { wire, box, admin: database.admin });
    const written = driver.write(people(kind, 1));
    // The form's own transaction has begun and waits in the wire.
    await expect.poll(() => wire.state.begun, { timeout: 20_000, interval: 5 }).toBeGreaterThan(1);
    await setFault("db-away", true, { wire, box, admin: database.admin });
    await written;
    await setFault("db-away", false, { wire, box, admin: database.admin });
    wire.state.delayMs = 60;
    expect(await count()).toMatchObject({ unanswered: 1, accepted: 0, found: 0 });
    await driver.sendAgain();
    expect(await count()).toMatchObject({ unanswered: 0, accepted: 1, found: 1, duplicates: 0 });
  }, 60_000);

  it.each(["mail-503", "mail-limit"] as const)("%s: the mail stays in the queue, no attempt is spent, and it leaves once", async (fault) => {
    const driver = newDriver("dry5");
    await setFault(fault, true, { wire, box, admin: database.admin });
    try {
      await driver.write(people("contact", 1));
      expect((await mailRun(driver)).status).toBe(503);
      expect(await mailsNow()).toMatchObject({ accepted: 0, waiting: 1 });
      expect(await attemptsSpent(database.admin)).toBe(0);
    } finally {
      await setFault(fault, false, { wire, box, admin: database.admin });
    }
    expect((await mailRun(driver)).status).toBe(200);
    expect(await mailsNow()).toEqual({ accepted: 1, twice: 0, waiting: 0, unknown: 0, summary: 0, lost: 0 });
  }, 60_000);

  it("the month's mails are used up: a message is kept for the summary, a data request is refused and not stored", async () => {
    const now = new Date();
    const { quotaUsedUp } = siteSettings({ url: "postgres://127.0.0.1:1024/x", schema: PREFIX, role: database.role as never }, "", now);
    for (const [name, value] of Object.entries(quotaUsedUp)) vi.stubEnv(name, value);
    const driver = newDriver("dry6");
    await driver.write(people("contact", 1));
    await driver.write(people("request", 1));
    const lastDay = new Date(Date.now() + 86_400_000).getUTCDate() === 1; // Then the wait is under a day and the request is queued.
    expect(await count()).toMatchObject(lastDay ? { accepted: 2, refused: 0, found: 2 } : { accepted: 1, refused: 1, found: 1, storedAlthoughRefused: 0 });
  }, 60_000);

  it("notices a wrong legal page, an error page and a page that never answers", async () => {
    const driver = newDriver("dry7", 300, () => 0.85); // The support page.
    await driver.warmUp();
    const visit = () => driver.visit({ stages: [{ sessions: 12, rampSeconds: 0.1, holdSeconds: 0.5 }], quietSeconds: 0, shares: { page: 12, read: 0, write: 0 } }, { thinkMs: () => 50 });
    await visit();
    expect(driver.legal.answers).toBeGreaterThan(0);
    expect(driver.legal.wrong).toBe(0);
    expect(driver.pages).toEqual({ answers: driver.legal.answers, rendered: 0, firstVisit: 0, which: {} });
    pages.extra = "changed";
    await visit();
    expect(driver.legal.wrong).toBeGreaterThan(0);
    pages.status = 500;
    await visit();
    pages.hang = true;
    await visit();
    const { errors } = figuresOf(driver.samples.filter((s) => s.class === "page"));
    expect(errors["server 500"]).toBeGreaterThan(0);
    expect(errors.timeout).toBeGreaterThan(0);
  }, 60_000);

  it.each(["MISS", "STALE", "REVALIDATED", "none"])("a page that is not ready is counted and named: %s", async (cache) => {
    const driver = newDriver("dry13", 5_000, () => 0.85);
    const page = { path: "/en/support", locale: "en", legal: true } as const;
    await driver.warmUp([page]);
    expect(driver.pages).toMatchObject({ firstVisit: 0, which: {} });
    const visit = () => driver.visit({ stages: [{ sessions: 3, rampSeconds: 0.1, holdSeconds: 0.2 }], quietSeconds: 0, shares: { page: 3, read: 0, write: 0 } }, { thinkMs: () => 50 });
    await visit();
    const ready = driver.pages.answers;
    expect(ready).toBeGreaterThan(0);
    pages.cache = cache;
    await visit();
    const { answers, rendered, which } = driver.pages;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBe(answers - ready); // Every one of the second visit, none of the first.
    expect(Object.keys(which).every((name) => name.endsWith(` ${cache}`))).toBe(true);
    expect(Object.values(which).reduce((sum, n) => sum + n, 0)).toBe(rendered);
    // Next keeps a page after its first visit: only the warm-up can see that it was not built.
    const first = newDriver("dry14");
    await first.warmUp([page]);
    pages.cache = "HIT";
    await first.warmUp([page]);
    expect(first.pages).toEqual({ answers: 0, rendered: 0, firstVisit: 1, which: { [`/en/support ${cache}`]: 1 } });
  }, 60_000);

  it("reads Next's word on the cache, also when it is sent twice", () => {
    expect(["HIT", "HIT, HIT", "HIT, MISS", ["HIT", "STALE"], "", undefined].map(cacheAnswer)).toEqual(["HIT", "HIT", "MISS", "STALE", "none", "none"]);
    expect([{ "x-opennext-cache": "HIT" }, { "x-opennext-cache": "STALE" }, { "x-nextjs-cache": "MISS", "x-opennext-cache": "HIT" }, { "x-nextjs-cache": "HIT", "x-yula-ready-file": "1" }, {}].map(pageFrom))
      .toEqual(["HIT", "STALE", "MISS", "SITE FAILED", "none"]);
  });

  it("warms up only on pages that are right", async () => {
    pages.status = 404;
    await expect(newDriver("dry9").warmUp()).rejects.toThrow("not ready");
    Object.assign(pages, made, { other: "/privacy" });
    await expect(newDriver("dry9").warmUp([{ path: "/privacy/motion", locale: "tr", legal: true }])).rejects.toThrow("another page");
  });

  it("uses only addresses set aside for load tests, a different one per person", () => {
    const some = Array.from({ length: 70_000 }, (_, i) => madeUpAddress(i));
    expect(new Set(some).size).toBe(70_000);
    expect(some.every((ip) => /^198\.1[89]\./.test(ip))).toBe(true);
  });
});
