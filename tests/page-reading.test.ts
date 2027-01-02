import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_PAGES } from "../scripts/ops/load/scenarios";
import { judge, narrowPlaces, percentile, type Sample, type Sender, stopReason } from "../scripts/ops/page-reading/judge";
import { ALONE_THINK_MS, CEILING, FIRST_READ, GOOD, HEALTH_EVERY_MS, RAMP_SECONDS, STEPS, STOP, THINK_MS, TIMEOUT_MS } from "../scripts/ops/page-reading/limits";
import { createRun, filesOf, madeOnDemand, type Options, refusalOf, wordsOf } from "../scripts/ops/page-reading/sender";
import { localTarget } from "../scripts/ops/page-reading/target";

/** The reading run against a small pretended site on this computer. */
type Reply = { status?: number; body?: string; headers?: Record<string, string>; delayMs?: number };
type Seen = { method: string; url: string; at: number };

const pageBody = (url: string, extra = "") => {
  const locale = ALL_PAGES.find((one) => one.path === url)?.locale ?? "en";
  return `<!doctype html><html lang="${locale}"><head><link rel="canonical" href="https://yulalab.com${url}">`
    + `<link rel="stylesheet" href="/_next/static/a.css"><script src="/_next/static/b.js?dpl=1"></script>`
    + `<script src="https://elsewhere.example/_next/static/c.js"></script><script src="/api/d.js"></script></head>`
    + `<body><p>Words of ${url}${extra}</p><form action="/api/leads" method="post"></form></body></html>`;
};
const usual = (url: string): Reply => url === "/api/health" ? { body: '{"ok":true}' } : url.startsWith("/_next/") ? { body: "x" } : { body: pageBody(url) };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });
async function site(reply: (url: string, count: number) => Reply = usual) {
  const seen: Seen[] = [];
  const counts = new Map<string, number>();
  const server = http.createServer((request, response) => {
    const url = request.url ?? "";
    seen.push({ method: request.method ?? "", url, at: performance.now() });
    counts.set(url, (counts.get(url) ?? 0) + 1);
    const { status = 200, body = "", headers = {}, delayMs = 0 } = reply(url, counts.get(url)!);
    const send = () => { response.writeHead(status, { "content-type": "text/html", ...headers }).end(body); };
    if (delayMs) setTimeout(send, delayMs); else send();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { seen, target: localTarget((server.address() as AddressInfo).port) };
}
const quick: Options = { firstReadPauseMs: 10, steps: [{ name: "a", visitors: 3, seconds: 1 }], rampSeconds: 0.01, thinkMs: () => 20, healthEveryMs: 50 };
const pagePaths = new Set(ALL_PAGES.map((one) => one.path));
const isLegal = (url: string) => ALL_PAGES.some((one) => one.legal && one.path === url);
/** After the digest of the 70 legal and support pages is taken. */
const later = (url: string, count: number) => pagePaths.has(url) && (!isLegal(url) || count > 1);

describe("the run", () => {
  it("only reads: GET, the pages and their own scripts and styles, and the health answer", async () => {
    const { seen, target } = await site();
    const result = await createRun(target, quick).run();
    expect(result.stopped).toBeNull();
    expect(new Set(seen.map((one) => one.method))).toEqual(new Set(["GET"]));
    const other = [...new Set(seen.map((one) => one.url).filter((url) => !pagePaths.has(url)))].sort();
    expect(other).toEqual(["/_next/static/a.css", "/_next/static/b.js?dpl=1", "/api/health"]);
    // Once per visitor.
    expect(seen.filter((one) => one.url === "/_next/static/a.css")).toHaveLength(result.visitorsAtOnce);
    expect(result.legalPagesKept).toBe(ALL_PAGES.filter((one) => one.legal).length);
    expect(result.legalPagesKept).toBe(70);
    expect(result.steps[0]).toMatchObject({ name: "a", visitors: 3, errors: {} });
  });

  it("never follows a redirect and counts it as a wrong page", async () => {
    const elsewhere = await site();
    const { target } = await site((url, count) => (later(url, count) ? { status: 302, headers: { location: `${elsewhere.target.origin}/` } } : usual(url)));
    const result = await createRun(target, quick).run();
    expect(elsewhere.seen).toEqual([]);
    expect(result.stopped).toMatch(/wrong|unwanted/);
    expect(result.samples.some((one) => one.outcome === "wrong" || one.outcome === "legal")).toBe(true);
  });

  it.each([
    ["server errors", (url: string, count: number) => (later(url, count) ? { status: 500 } : usual(url)), /unwanted answers within 30 s/],
    ["one 429", (url: string, count: number) => (later(url, count) ? { status: 429 } : usual(url)), /answered 429/],
    ["one 1102", (url: string, count: number) => (later(url, count) ? { status: 503, body: "<h1>Error 1102</h1>" } : usual(url)), /answered 1102/],
    ["one 1015", (url: string, count: number) => (later(url, count) ? { status: 429, body: "error code: 1015" } : usual(url)), /answered 429/],
    ["a changed legal page", (url: string, count: number) => (isLegal(url) && count > 1 ? { body: pageBody(url, " and more") } : usual(url)), /legal page was wrong/],
    ["health not ok", (url: string) => (url === "/api/health" ? { body: '{"ok":false}' } : usual(url)), /health not ok twice/],
  ])("stops by itself at %s", async (_name, reply, reason) => {
    const { target, seen } = await site(reply);
    const result = await createRun(target, { ...quick, steps: [{ name: "a", visitors: 3, seconds: 20 }] }).run();
    expect(result.stopped).toMatch(reason);
    // What was already on the way when it stopped may still arrive.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = seen.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.length).toBe(after);
  }, 15_000);

  it.each([
    ["an error", { status: 500, body: "oops" }],
    ["a cut answer", { status: 200, delayMs: 400 }],
  ])("keeps no digest of a first read that failed with %s, and holds the next right one", async (_name, failed) => {
    const { target } = await site((url, count) => (url === "/tr/support" && count === 1 ? { ...usual(url), ...failed } : usual(url)));
    // Every visitor reads the support page, the second of them in Turkish.
    const result = await createRun(target, { ...quick, timeoutMs: 200, random: () => 0.86 }).run();
    expect(result.stopped).toBeNull();
    expect(result.samples.filter((one) => one.outcome !== "ok")).toHaveLength(1);
    expect(result.samples.filter((one) => one.legal && one.step === 0).length).toBeGreaterThan(0);
    const verdict = judge(result.samples, { stopped: null, shortened: false, steps: 1, sender: result.sender, unread: result.legalPagesUnread });
    expect(verdict.checks[2]).toMatchObject({ state: "holds" });
  });

  it.each([
    ["answers with an error", { status: 500, body: "oops" }, /\/ar\/terms could not be read before the steps/, 3],
    ["is another page", { body: "<html lang=\"ar\">oops</html>" }, /legal page was wrong: \/ar\/terms/, 1],
  ])("does not start when a legal page always %s, and names it", async (_name, reply, reason, asked) => {
    const { target, seen } = await site((url) => (url === "/ar/terms" ? reply : usual(url)));
    const result = await createRun(target, { ...quick, steps: [{ name: "a", visitors: 1, pages: 3 }] }).run();
    expect(result.stopped).toMatch(reason);
    expect(seen.filter((one) => one.url === "/ar/terms")).toHaveLength(asked);
    expect(result.steps).toEqual([]);
    expect(result.samples.some((one) => one.step >= 0)).toBe(false);
    expect(result.legalPagesUnread).toBeGreaterThan(0);
    expect(judge(result.samples, { stopped: result.stopped, shortened: false, steps: 1, sender: result.sender, unread: result.legalPagesUnread }).verdict).toBe("failed");
  });

  it("counts what was still open at the end of a step in that step, not in the next one", async () => {
    // Slow pages: when somebody is to read alone, the three before are still waiting for theirs.
    const { target } = await site((url, count) => (later(url, count) ? { ...usual(url), delayMs: 300 } : usual(url)));
    const result = await createRun(target, { ...quick, steps: [{ name: "a", visitors: 3, seconds: 1 }, { name: "b", visitors: 1, pages: 3 }] }).run();
    expect(result.stopped).toBeNull();
    expect(result.steps[1].pages).toBe(3);
    const pages = result.samples.filter((one) => one.kind === "page" && one.step >= 0);
    expect(result.steps[0].pages + result.steps[1].pages).toBe(pages.length);
  }, 15_000);

  it("still sees a change of a legal page whose first read failed", async () => {
    const { target } = await site((url, count) => {
      if (url !== "/tr/support") return usual(url);
      return count === 1 ? { status: 500 } : count === 2 ? usual(url) : { body: pageBody(url, " and more") };
    });
    // Every visitor reads the support page, so that it comes again and again.
    const result = await createRun(target, { ...quick, random: () => 0.86, steps: [{ name: "a", visitors: 3, seconds: 5 }] }).run();
    expect(result.stopped).toMatch(/legal page was wrong/);
  }, 15_000);

  it("stops at pages that are too slow", async () => {
    const { target } = await site((url, count) => (later(url, count) ? { ...usual(url), delayMs: STOP.slowMs + 100 } : usual(url)));
    const result = await createRun(target, { ...quick, steps: [{ name: "a", visitors: 3, seconds: 20 }] }).run();
    expect(result.stopped).toMatch(/over 2 s/);
  }, 25_000);

  it("stops at the ceiling of pages and sends none above it", async () => {
    const { target, seen } = await site();
    const result = await createRun(target, { ...quick, maxPages: 80, steps: [{ name: "a", visitors: 3, seconds: 20 }] }).run();
    expect(result.stopped).toBe("80 pages sent");
    expect(seen.filter((one) => pagePaths.has(one.url))).toHaveLength(80);
    expect(result.pagesSent).toBe(80);
  }, 15_000);

  it("keeps to 25 page requests a second and 150 visitors, whatever is asked", async () => {
    const { target, seen } = await site();
    const result = await createRun(target, { ...quick, pagesPerSecond: 10_000, thinkMs: () => 1, steps: [{ name: "a", visitors: 400, seconds: 2 }] }).run();
    const times = seen.filter((one) => pagePaths.has(one.url)).map((one) => one.at);
    // A second at the sender, measured where the answers are made: a little less than a second for the jitter of the way.
    for (const from of times) expect(times.filter((at) => at >= from && at < from + 900).length).toBeLessThanOrEqual(CEILING.pagesPerSecond);
    expect(result.visitorsAtOnce).toBe(CEILING.visitors);
    expect(result.steps[0].visitors).toBe(CEILING.visitors);
  }, 30_000);

  it("reads the pages of somebody alone one after the other, alone", async () => {
    const { target } = await site();
    const result = await createRun(target, { ...quick, steps: [{ name: "a", visitors: 1, pages: 5 }, { name: "b", visitors: 3, seconds: 2 }, { name: "c", visitors: 1, pages: 5 }] }).run();
    expect(result.steps.map((one) => [one.visitors, one.pages >= 5])).toEqual([[1, true], [3, true], [1, true]]);
    expect([result.steps[0].pages, result.steps[2].pages]).toEqual([5, 5]);
    // Who was alone before is gone: the next step gets all its visitors.
    expect(result.visitorsAtOnce).toBe(3);
    const between = result.samples.filter((one) => one.step === 2 && one.kind === "page");
    for (let i = 1; i < between.length; i += 1) expect(between[i].at - between[i].ms).toBeGreaterThanOrEqual(between[i - 1].at - 1);
  });

  it("stops at once by hand, with requests on their way, and does not start again", async () => {
    const { target } = await site((url, count) => (later(url, count) ? { ...usual(url), delayMs: 8_000 } : usual(url)));
    const run = createRun(target, { ...quick, steps: [{ name: "a", visitors: 3, seconds: 60 }, { name: "b", visitors: 3, seconds: 60 }] });
    const from = performance.now();
    setTimeout(() => run.stop("stopped by hand"), 4_000);
    const result = await run.run();
    expect(performance.now() - from).toBeLessThan(6_000);
    expect(result.stopped).toBe("stopped by hand");
    expect(result.steps).toHaveLength(1);
    expect(result.samples.every((one) => one.outcome === "ok")).toBe(true);
    await expect(run.run()).rejects.toThrow("one run only");
  }, 15_000);
});

describe("figures", () => {
  it("are those of the plan", () => {
    expect(CEILING).toEqual({ visitors: 150, pagesPerSecond: 25, pages: 7_500 });
    expect(STEPS.map((one) => [one.visitors, one.seconds ?? `${one.pages} pages`])).toEqual([[1, "100 pages"], [50, 120], [150, 300], [1, "100 pages"]]);
    expect([STEPS[0].think, STEPS[1].think, STEPS[2].think, STEPS[3].think]).toEqual([ALONE_THINK_MS, undefined, undefined, ALONE_THINK_MS]);
    expect([ALONE_THINK_MS.min, ALONE_THINK_MS.max, RAMP_SECONDS, GOOD.aloneAfterTimes, GOOD.aloneAfterMs]).toEqual([1_000, 2_000, 30, 1.5, 50]);
    expect(FIRST_READ).toEqual({ tries: 3, pauseMs: 2_000 });
    expect([THINK_MS.min, THINK_MS.max, TIMEOUT_MS, HEALTH_EVERY_MS]).toEqual([5_000, 15_000, 10_000, 15_000]);
    expect(STOP).toEqual({ windowMs: 30_000, unwanted: 5, slowMs: 2_000, slowAtLeast: 3, healthInARow: 2 });
  });

  it("compare words, not the markup around them", () => {
    expect(wordsOf('<script>var a=1</script><p class="x">One  two</p><!-- c -->')).toBe("One two");
    expect(filesOf(pageBody("/support"))).toEqual(["/_next/static/a.css", "/_next/static/b.js?dpl=1"]);
    expect(madeOnDemand({ "x-opennext-cache": "MISS" })).toBe(true);
    expect(madeOnDemand({ "cache-control": "private, no-store" })).toBe(true);
    expect(madeOnDemand({ "x-nextjs-cache": "HIT" })).toBe(false);
    expect(madeOnDemand({})).toBe(false);
    expect(refusalOf(503, "<span>Error</span> <span>1103</span>")).toBe("1103");
    expect(refusalOf(200, "error 1102")).toBeNull();
    expect(refusalOf(500, "plain")).toBeNull();
  });

  const one = (over: Partial<Sample> = {}): Sample => ({ step: 0, kind: "page", at: 1_000, ms: 100, outcome: "ok", ...over });
  const many = (count: number, over: Partial<Sample> = {}) => Array.from({ length: count }, () => one(over));

  it("stop at each point of the line, and not before it", () => {
    const at = (samples: Sample[], now = 2_000) => stopReason(samples, now, 10, 7_500);
    expect(at(many(4, { outcome: "server" }))).toBeNull();
    expect(at(many(5, { outcome: "timeout", kind: "file" }))).toMatch("5 unwanted");
    expect(at(many(5, { outcome: "broken" }), 40_000)).toBeNull();
    for (const outcome of ["429", "1015", "1102", "1103"] as const) expect(at([one({ outcome })], 90_000)).toMatch(outcome);
    expect(at([one({ outcome: "legal" })], 90_000)).toMatch("legal");
    const bad = one({ kind: "health", outcome: "wrong" });
    expect(at([bad, one({ kind: "health" }), bad])).toBeNull();
    expect(at([one({ kind: "health" }), bad, one(), bad])).toMatch("health");
    expect(at(many(2, { ms: 3_000 }))).toBeNull();
    expect(at([...many(97), ...many(3, { ms: 3_000 })])).toBeNull();
    expect(at([...many(20), ...many(3, { ms: 3_000 })])).toMatch("over 2 s");
    expect(at(many(3, { ms: 3_000 }), 40_000)).toBeNull();
    expect(stopReason([], 0, 7_500, 7_500)).toBe("7500 pages sent");
    expect(stopReason([], 0, 7_499, 7_500)).toBeNull();
  });

  const calm: Sender = { processorShare: 0.1, standstillP99Ms: 12, standstillMaxMs: 20, peakMbit: 5, lineMbit: 100, loadAtStart: 0.5 };
  const good = [...many(200, { step: 0 }), ...many(200, { step: 3, ms: 110 }), one({ legal: true })];
  const verdictOf = (samples: Sample[], over: Partial<Parameters<typeof judge>[1]> = {}) => judge(samples, { stopped: null, shortened: false, steps: 4, sender: calm, unread: 0, ...over });

  it("give a verdict from the five limits", () => {
    expect(percentile([5, 1, 4, 2, 3], 0.95)).toBe(5);
    expect(percentile([], 0.5)).toBeNull();
    expect(verdictOf(good).verdict).toBe("passed");
    expect(verdictOf([...good, ...many(3, { outcome: "server", step: 1 })]).verdict).toBe("failed");
    expect(verdictOf([...good, ...many(100, { ms: 900, step: 1 })]).checks[1].state).toBe("red");
    expect(verdictOf([...good, one({ legal: true, outcome: "legal" })]).checks[2].state).toBe("red");
    expect(verdictOf([...good, one({ madeOnDemand: true })]).checks[3].state).toBe("red");
    const alone = (before: number, after: number) => verdictOf([...many(100, { step: 0, ms: before }), ...many(100, { step: 3, ms: after }), one({ legal: true })]).checks[4].state;
    // Red only when over 1.5 times and more than 50 ms slower, by the median.
    expect(alone(200, 301)).toBe("red");
    expect(alone(200, 299)).toBe("holds");
    expect(alone(10, 60)).toBe("holds");
    expect(alone(10, 61)).toBe("red");
    expect(verdictOf([...many(100, { step: 0 }), ...many(94, { step: 3 }), ...many(6, { step: 3, ms: 400 }), one({ legal: true })]).checks[4].state).toBe("holds");
    expect(verdictOf(good, { stopped: "by hand" }).verdict).toBe("failed");
    expect(verdictOf(good, { shortened: true }).verdict).toBe("not proven");
    expect(verdictOf(many(10)).verdict).toBe("not proven");
    expect(verdictOf(good, { unread: 1 })).toMatchObject({ verdict: "not proven" });
  });

  it("call a slow time not proven where the sender was the narrow place or its line is unknown", () => {
    const slow = [...good, ...many(100, { ms: 900, step: 1 })];
    for (const sender of [{ ...calm, processorShare: 0.9 }, { ...calm, standstillP99Ms: 80 }, { ...calm, peakMbit: 90 }, { ...calm, loadAtStart: 3 }, { ...calm, lineMbit: null }]) {
      expect(verdictOf(slow, { sender })).toMatchObject({ verdict: "not proven" });
    }
    expect(narrowPlaces(calm)).toEqual([]);
    expect(verdictOf(slow).verdict).toBe("failed");
  });
});
