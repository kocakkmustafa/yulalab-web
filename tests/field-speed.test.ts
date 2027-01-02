import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD_PAGES, fieldSpeedScript } from "@/lib/field-speed";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { formatLine, parseFieldSpeed, readFieldSpeed, recordFieldSpeed } from "@/server/field-speed";
import { resetRateLimit } from "@/server/rate-limit";

const db = vi.hoisted(() => ({ query: vi.fn(), configured: true }));
vi.mock("@/server/db", () => ({ getPool: () => ({ query: db.query }), 
  validateDatabaseRoleConfiguration: () => (db.configured ? { ready: true } : { ready: false, reason: "missing_role_database_url" }) }));

const ROOT = path.resolve(import.meta.dirname, "..");
const SHA = "a1".repeat(20);

type Entry = Record<string, unknown>;
/** Runs the real script against a small stand-in for the browser. */
function visit(start: string, options: { nav?: object; doc?: object; types?: string[]; coarse?: boolean; side?: number; count?: number; pending?: Entry[] } = {}) {
  const sent: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  const observers = new Map<string, (list: { getEntries(): Entry[] }) => void>();
  const on: Record<string, () => void> = {};
  const asked: object[] = [];
  const state = { read: false };
  const location = { pathname: start, search: "?mail=person@example.com", hash: "#token" };
  const document = { cookie: "NEXT_LOCALE=tr; yula_count_speed=yes", visibilityState: "visible", addEventListener: (k: string, f: () => void) => (on[k] = f), ...options.doc };
  class PerformanceObserver {
    static get supportedEntryTypes() { state.read = true; return options.types ?? ["largest-contentful-paint", "layout-shift", "event", "first-input"]; }
    constructor(private readonly callback: (list: { getEntries(): Entry[] }) => void) {}
    private type = "";
    observe(init: { type: string }) { asked.push(init); this.type = init.type; observers.set(init.type, this.callback); }
    takeRecords() { return this.type === "largest-contentful-paint" ? (options.pending ?? []) : []; }
    disconnect() {}
  }
  const context: Record<string, unknown> = {
    location, document, PerformanceObserver, navigator: options.nav ?? {}, performance: { interactionCount: options.count ?? 1 },
    screen: { width: options.side ?? 390, height: 844 }, matchMedia: () => ({ matches: options.coarse ?? false }),
    addEventListener: (k: string, f: () => void) => (on[k] = f),
    fetch: (url: string, init: RequestInit) => {
      sent.push({ url, init, body: JSON.parse(String(init.body)) });
      return Promise.resolve();
    },
  };
  context.window = context;
  runInNewContext(fieldSpeedScript("1", SHA), context);
  return {
    sent, location, document, asked, state, watching: observers.size,
    entry: (type: string, ...list: Entry[]) => observers.get(type)?.({ getEntries: () => list }),
    leave: (events = ["visibilitychange", "pagehide"]) => { if (events[0] === "visibilitychange") document.visibilityState = "hidden"; events.forEach((k) => on[k]?.()); },
  };
}
const lcp = { startTime: 1234.5 };

describe("the script in the browser", () => {
  it("sends one message with fixed, rounded values, without address", () => {
    const page = visit("/en/projects/lifeos", { coarse: true });
    page.entry("largest-contentful-paint", { startTime: 900 }, lcp);
    page.entry("layout-shift", { startTime: 10, value: 0.05 }, { startTime: 500, value: 0.021 }, { startTime: 600, value: 9, hadRecentInput: true }, { startTime: 9000, value: 0.06 });
    page.entry("event", { interactionId: 7, duration: 184 }, { interactionId: 7, duration: 64 }, { interactionId: 0, duration: 900 });
    page.leave();
    page.leave();
    expect(page.sent).toHaveLength(1);
    const [{ url, init, body }] = page.sent;
    expect(body).toEqual({ v: 1, release: SHA, page: "product", device: "phone", lcp: 1300, cls: 8, inp: 190 });
    expect(url).toBe("/api/field-speed");
    expect(init).toMatchObject({ credentials: "same-origin", referrerPolicy: "origin", keepalive: true });
    expect(String(init.body)).not.toMatch(/lifeos|person|token|\/en/);
    expect(parseFieldSpeed(body, SHA)).not.toBeNull(); // both halves agree
  });

  it("asks for what happened before it started, takes what is still waiting, and either leaving event is enough", () => {
    for (const event of ["visibilitychange", "pagehide"]) {
      const page = visit("/", { pending: [{ startTime: 700 }] });
      expect(page.asked).toEqual(expect.arrayContaining([{ type: "event", buffered: true, durationThreshold: 40 }]));
      expect(page.asked.every((init) => (init as { buffered: boolean }).buffered)).toBe(true);
      page.leave([event]);
      expect(page.sent.map((s) => s.body.lcp)).toEqual([700]);
    }
  });

  it.each([
    ["a pause over 1 s starts a new window", [0, 1500, 3000], 3],
    ["a window ends after 5 s", [0, 900, 1800, 2700, 3600, 4500, 5400], 18],
  ])("CLS: %s", (_name, times, cls) => {
    const page = visit("/");
    page.entry("layout-shift", ...times.map((startTime) => ({ startTime, value: 0.03 })));
    page.leave();
    expect(page.sent).toEqual([]); // nothing was painted, so CLS alone says nothing
    const painted = visit("/");
    painted.entry("largest-contentful-paint", lcp);
    painted.entry("layout-shift", ...times.map((startTime) => ({ startTime, value: 0.03 })));
    painted.leave();
    expect(painted.sent[0].body.cls).toBe(cls);
  });

  it("knows three device kinds, caps extreme values, and skips one outlier per 50 interactions", () => {
    const tablet = visit("/", { coarse: true, side: 820, count: 60 });
    tablet.entry("largest-contentful-paint", { startTime: 99_999 });
    tablet.entry("event", { interactionId: 1, duration: 5000 }, { interactionId: 2, duration: 80 });
    tablet.leave();
    expect(tablet.sent[0].body).toMatchObject({ device: "tablet", page: "home", lcp: 10_000, inp: 80, cls: 0 });
    const desktop = visit("/", { types: ["largest-contentful-paint"] });
    desktop.entry("largest-contentful-paint", { startTime: 2500 });
    desktop.leave();
    expect(desktop.sent[0].body).toEqual({ v: 1, release: SHA, page: "home", device: "desktop", lcp: 2500 });
  });

  it.each([
    ["GPC", { nav: { globalPrivacyControl: true } }],
    ["DNT", { nav: { doNotTrack: "1" } }],
    ["DNT, old form", { nav: { doNotTrack: "yes" } }],
    ["a tab in the background", { doc: { visibilityState: "hidden" } }],
    ["a prerendered page", { doc: { prerendering: true } }],
    ["a browser without the interface", { types: [] }],
  ])("%s: measures and sends nothing", (_name, options) => {
    const page = visit("/", options);
    page.entry("largest-contentful-paint", lcp);
    page.leave();
    expect(page.watching).toBe(0);
    expect(page.sent).toEqual([]);
  });

  it.each(["", "yula_count_speed=no", "yula_count_visits=yes", "yula_count_speed=yes; yula_count_speed=no", "x_yula_count_speed=yes"])(
    "without a yes for the speed (%j) it does not even ask what the browser can measure", (cookie) => {
      const page = visit("/", { doc: { cookie } });
      page.leave();
      expect(page.state.read).toBe(false);
      expect(page.watching).toBe(0);
      expect(page.sent).toEqual([]);
    });

  it("sends nothing after the yes was taken back on the open page", () => {
    const page = visit("/");
    page.entry("largest-contentful-paint", lcp);
    page.document.cookie = "yula_count_speed=no";
    page.leave();
    expect(page.sent).toEqual([]);
  });

  it("obeys a signal switched on during the visit; an explicit 'may track' is no objection", () => {
    for (const late of [false, true]) {
      const nav = { globalPrivacyControl: false, doNotTrack: "0" };
      const page = visit("/", { nav: { get globalPrivacyControl() { return nav.globalPrivacyControl; }, doNotTrack: "0" } });
      page.entry("largest-contentful-paint", lcp);
      nav.globalPrivacyControl = late;
      page.leave();
      expect(page.sent).toHaveLength(late ? 0 : 1);
    }
  });

  it("measures exactly the listed pages of src/app, in every language; all others send nothing", () => {
    const measured: Record<string, string> = {};
    for (const file of readdirSync(path.join(ROOT, "src/app/[locale]"), { recursive: true, encoding: "utf8" })) {
      if (!/(^|\/)(page\.tsx|route\.ts)$/.test(file)) continue;
      const route = `/${file.replace(/\/?(page\.tsx|route\.ts)$/, "")}`;
      const kinds = SUPPORTED_LOCALES.map((locale) => {
        const page = visit(`/${locale}${route === "/" ? "" : route.replace(/\[.*?\]/g, "x")}`);
        page.entry("largest-contentful-paint", lcp);
        page.leave();
        return page.sent[0]?.body.page as string | undefined;
      });
      expect(new Set(kinds).size, route).toBe(1);
      if (kinds[0]) measured[route] = kinds[0];
    }
    expect(measured).toEqual({
      "/": "home", "/projects": "products", "/projects/[slug]": "product", "/lab": "lab", "/notes": "notes", "/notes/[slug]": "note",
      "/accessibility": "about", "/manifesto": "about", "/operating-system": "about", "/transparency": "about", "/why-yula": "about",
    });
    expect([...new Set(Object.values(measured))].sort()).toEqual([...FIELD_PAGES].sort());
  });

  it("sends nothing from a form page reached inside the site, and counts nothing of a later page", () => {
    const form = visit("/");
    form.entry("largest-contentful-paint", lcp);
    form.location.pathname = "/contact";
    form.leave();
    expect(form.sent).toEqual([]);
    const later = visit("/");
    later.entry("largest-contentful-paint", lcp);
    later.location.pathname = "/projects";
    later.entry("layout-shift", { startTime: 5000, value: 0.9 });
    later.location.pathname = "/";
    later.entry("layout-shift", { startTime: 9000, value: 0.9 });
    later.leave();
    expect(later.sent[0].body).toMatchObject({ page: "home", lcp: 1300, cls: 0 });
  });
});

describe("the switch", () => {
  it.each([undefined, "", "0", "true", " 1", "1 "])("%j adds nothing at all", (value) => {
    expect(fieldSpeedScript(value ?? "", SHA)).toBe("");
  });

  it("adds nothing without a known version, and cannot close the script element when on", () => {
    expect(fieldSpeedScript("1", "")).toBe("");
    expect(fieldSpeedScript("1", SHA)).not.toMatch(/<[/!]|<script/i);
    expect(fieldSpeedScript("1", SHA).length).toBeLessThan(4_000);
  });

  it("reaches the page through the layout's inline script only, never through a browser file", () => {
    const layout = readFileSync(path.join(ROOT, "src/app/[locale]/layout.tsx"), "utf8");
    expect(layout.match(/fieldSpeedScript\(/g)).toHaveLength(1);
    expect(layout).toContain("const speedScript = fieldSpeedScript();");
    expect(layout).toContain("{speedScript ? <SpeedScript /> : null}");
    expect(layout.match(/<SpeedScript\b/g)).toHaveLength(1);
    const sources = new Map(readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file)).map((file) => [file, readFileSync(path.join(ROOT, "src", file), "utf8")]));
    const users = [...sources.keys()].filter((file) => sources.get(file)?.includes("@/lib/field-speed"));
    // YL-073: the privacy page asks for the switch while it is built, so that its text follows the switch.
    const privacyPage = "app/[locale]/privacy/page.tsx";
    const writer = "components/common/SpeedScript.tsx";
    expect(users.sort()).toEqual(["app/[locale]/layout.tsx", privacyPage, "app/api/field-speed/route.ts", writer, "server/field-speed.ts"]);
    // The writer is a browser component so that the text is in the HTML once; it asks for the text only where there is
    // no window, and the build drops that branch from the browser file (e2e/measurement-on.spec.ts reads the files).
    for (const file of users) if (file !== writer) expect(sources.get(file), file).not.toMatch(/^\s*["']use client["']/m);
    expect(sources.get(writer)?.match(/fieldSpeedScript\(\)/g)).toHaveLength(1);
    expect(sources.get(writer)).toMatch(/typeof window === "undefined"\s*\? \{ __html: fieldSpeedScript\(\) \}\s*: AS_FOUND/);
    // Nothing imports the page, so no browser file can bring the text along with it.
    for (const [file, source] of sources) expect(source, file).not.toMatch(/["'][^"']*privacy\/page["']/);
    const serverUsers = [...sources.keys()].filter((file) => /server\/field-speed["']/.test(sources.get(file) ?? ""));
    // The daily clean-up deletes old weeks; it is a server route like the first one.
    expect(serverUsers.sort()).toEqual(["app/api/field-speed/route.ts", "app/api/purge/route.ts"]);
    for (const file of serverUsers) expect(sources.get(file), file).not.toMatch(/^\s*["']use client["']/m);
    expect(sources.get(privacyPage)?.match(/fieldSpeed\w*\(/g)).toEqual(["fieldSpeedEnabled("]);
  });
});

const good = { v: 1, release: SHA, device: "phone", page: "home", lcp: 1300, inp: 190, cls: 8 };
const post = async (body: unknown, headers: Record<string, string> = {}) => {
  const { POST } = await import("@/app/api/field-speed/route");
  return POST(new Request("https://yulalab.com/api/field-speed", {
    method: "POST", headers: { "sec-fetch-site": "same-origin", cookie: "yula_count_speed=yes", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
  }));
};

describe("POST /api/field-speed", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    vi.stubEnv("YULA_BUILD_SHA", SHA);
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.query.mockReset().mockResolvedValue({ rows: [] });
    db.configured = true;
    resetRateLimit();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("counts a valid message and hands nothing else to the database", async () => {
    const res = await post(good, { "user-agent": "secret-agent", cookie: "NEXT_LOCALE=ar; yula_count_speed=yes", "x-forwarded-for": "203.0.113.7" });
    expect(res.status).toBe(202);
    // One of the three values, with the kind of device and page; the version was compared and is not handed on.
    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql, handed] = db.query.mock.calls[0];
    expect([["cls", 8], ["inp", 190], ["lcp", 1300]].map((value) => ["phone", "home", ...value])).toContainEqual(handed);
    expect(sql).not.toContain("release");
  });

  it.each([
    ["address", { url: "https://yulalab.com/?mail=a@b.co" }], ["path", { path: "/projects/lifeos" }], ["referrer", { referrer: "/contact" }],
    ["IP", { ip: "203.0.113.7" }], ["cookie", { cookie: "x" }], ["id", { id: "7" }], ["session", { session: "a1".repeat(16) }],
    ["language", { locale: "ar" }], ["time", { time: 1766400000 }], ["user agent", { userAgent: "x" }], ["screen", { width: 390 }],
    ["page as address", { page: "/?mail=a@b.co" }], ["form page", { page: "contact" }], ["data request page", { page: "data-request" }],
    ["finer device", { device: "iPhone17,1" }], ["other version", { release: "b2".repeat(20) }], ["text as version", { release: "a@b.co" }],
    ["finer LCP", { lcp: 1234 }], ["fraction", { cls: 0.081 }], ["too large", { inp: 2010 }], ["negative", { cls: -1 }],
    ["number as text", { lcp: "1300" }], ["list as value", { page: ["home"] }], ["other contract", { v: 2 }],
  ])("refuses %s with a fixed answer and keeps nothing", async (_name, extra) => {
    const res = await post({ ...good, ...extra });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ stored: false, reason: "invalid" });
    expect(db.query).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(["{", "null", "[]", "7", JSON.stringify({ v: 1, release: SHA, device: "phone", page: "home" })])("refuses %s", async (body) => {
    expect((await post(body)).status).toBe(400);
  });

  it.each([
    ["no choice", { cookie: "NEXT_LOCALE=ar" }, 204], ["a no", { cookie: "yula_count_speed=no" }, 204], ["a yes for the count only", { cookie: "yula_count_visits=yes" }, 204],
    ["GPC", { "sec-gpc": "1" }, 204], ["DNT", { dnt: "1" }, 204], ["another site", { "sec-fetch-site": "cross-site" }, 403],
    ["links page", { "sec-fetch-site": "same-site" }, 403],
  ])("%s: nothing kept", async (_name, headers, status) => {
    expect((await post(good, headers)).status).toBe(status);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("answers 404 while the switch is off, 405 to GET, 413 to a long body, 429 to a flood", async () => {
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "true");
    expect((await post(good)).status).toBe(404);
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    const { GET } = await import("@/app/api/field-speed/route");
    expect((await GET()).status).toBe(405);
    expect((await post("x".repeat(600))).status).toBe(413);
    for (let i = 0; i < 29; i++) expect((await post(good)).status).toBe(202);
    expect((await post(good)).status).toBe(429);
  });

  it("says 503 without storage or without the table, and logs no value", async () => {
    db.configured = false;
    const closed = await post(good);
    expect([closed.status, await closed.json()]).toEqual([503, { stored: false, reason: "no_counting_login" }]);
    expect(vi.mocked(console.error).mock.calls).toEqual([["counting is closed, the login for it is not usable:", "missing_role_database_url"]]);
    vi.mocked(console.error).mockClear();
    db.configured = true;
    db.query.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "42P01" }));
    const res = await post(good);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ stored: false, reason: "storage_unavailable" });
    expect(vi.mocked(console.error).mock.calls).toEqual([["field speed write failed", "Error", "42P01"]]);
  });
});

describe("one value of each page load", () => {
  const speed = { release: SHA, device: "phone", page: "home" } as const;
  const pool = { query: db.query } as unknown as Pool;
  beforeEach(() => void db.query.mockReset().mockResolvedValue({ rows: [] }));

  it("draws each measure equally often, and one that was not sent does not make another count instead", async () => {
    for (let i = 0; i < 3_000; i++) await recordFieldSpeed(pool, { ...speed, values: { lcp: 1300, cls: 8 } });
    const drawn = db.query.mock.calls.map((call) => call[1][2] as string);
    expect(new Set(drawn)).toEqual(new Set(["cls", "lcp"]));
    // 1000 each; the chance of leaving this range by accident is below one in a million.
    for (const metric of ["cls", "lcp"]) {
      const n = drawn.filter((m) => m === metric).length;
      expect(n).toBeGreaterThan(860);
      expect(n).toBeLessThan(1_140);
    }
  });
});

describe("the report", () => {
  const read = (rows: object[]) => readFieldSpeed({ query: vi.fn(async () => ({ rows })) } as unknown as Pool);

  it("has a line for every measure and device kind, and says no number where the database gave none", async () => {
    const lines = await read([{ metric: "lcp", device: "phone", p75: 2300, sample: 410 }]);
    expect(lines.map(formatLine)).toEqual([
      "CLS phone    too few  (n < 100)", "CLS tablet   too few  (n < 100)", "CLS desktop  too few  (n < 100)",
      "INP phone    too few  (n < 100)", "INP tablet   too few  (n < 100)", "INP desktop  too few  (n < 100)",
      "LCP phone    p75 <= 2300 ms  good  (n = 410 or a few more)", "LCP tablet   too few  (n < 100)", "LCP desktop  too few  (n < 100)",
    ]);
  });

  it("marks the open end and what is too slow", () => {
    expect(formatLine({ metric: "lcp", device: "tablet", sample: 200, p75: 10_000 })).toContain("p75 10000 ms or more  too slow");
    expect(formatLine({ metric: "cls", device: "desktop", sample: 200, p75: 8 })).toContain("p75 <= 0.08  good");
    expect(formatLine({ metric: "inp", device: "desktop", sample: 200, p75: 210 })).toContain("too slow");
  });

  const script = (env: Record<string, string>, ...args: string[]) =>
    promisify(execFile)(path.join(ROOT, "node_modules/.bin/tsx"), ["scripts/ops/field-speed-report.ts", ...args], { cwd: ROOT, env: { PATH: process.env.PATH, ...env } as never })
      .then(() => "", (error: { stderr: string }) => error.stderr);
  it("the script stops with a fixed line and never prints the address", async () => {
    const secret = "postgres://count:hidden-word@127.0.0.1:1/x";
    for (const said of [await script({}), await script({ YULA_COUNT_DATABASE_URL: secret, YULA_DATABASE_SCHEMA: "x" }),
      await script({ YULA_COUNT_DATABASE_URL: secret, YULA_DATABASE_SCHEMA: "x" }, "--page", "contact")]) {
      expect(said).toMatch(/^no report: \w+ [\w-]+ \(page kinds: all, home, .*\)\n$/);
      expect(said).not.toContain("hidden-word");
    }
  }, 30_000);
});
