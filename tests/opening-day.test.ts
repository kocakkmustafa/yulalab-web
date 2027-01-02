// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { LIMITS } from "../scripts/ops/job-alarm.mjs";
import { type Group, GROUPS, readAlarmView, readDay, readLinkPages, readPages, refusal, report, type Row, verdict } from "../scripts/ops/opening-day/reading.mjs";
import { READINGS, runRound, stateOf } from "../scripts/ops/opening-day/round.mjs";

/** The walk and the 72 hours of the opening day (docs/operations/opening-day.md). The whole against a real site: copy.ts. */
const ROOT = path.resolve(import.meta.dirname, "..");
const SITE = "http://127.0.0.1:3000";
const SHA = "a1".repeat(20);
const row = (where: string, problems: string[] = [], got = problems.length ? "500" : "200"): Row => ({ path: where, want: "200", got, problems });
const groups = (changed: Partial<Record<keyof typeof GROUPS, Row[]>> = {}): Group[] => Object.keys(GROUPS).map((id) => ({ id, rows: changed[id as keyof typeof GROUPS] ?? [row(`/${id}`)] }));
const red = (rows: Row[]) => rows.filter(({ problems }) => problems.length).map(({ path: where, problems }) => `${where}: ${problems.join(", ")}`);

describe("which address may be asked", () => {
  it.each([
    ["http://localhost:3000", false, null], ["http://127.0.0.1:3000/", false, null],
    ["https://yulalab.com", true, null], ["https://www.yulalab.com", true, null],
    ["https://yulalab.com", false, "--live"],
    ...["https://example.com", "http://yulalab.com", "https://yulalab.com.example.com", "https://yulalab.com@example.com", "https://yulalab.com/tr", "http://localhost.example.com"].map((one) => [one, true, "only this computer"] as const),
  ] as const)("%s, live %s", (origin, live, says) => {
    if (says === null) expect(refusal(origin, live)).toBeNull();
    else expect(refusal(origin, live)).toContain(says);
  });

  it.each([
    ["reading.mjs", ["https://yulalab.com", "--expect-sha", SHA]], ["reading.mjs", [SITE]], ["reading.mjs", [SITE, "--expect-sha", SHA, "--send"]],
    ["round.mjs", ["https://yulalab.com", "--expect-sha", SHA, "--record", "r.json"]], ["round.mjs", [SITE, "--expect-sha", SHA]],
    ["round.mjs", [SITE, "--expect-sha", SHA, "--record", "r.json", "--from", "2027-01-01 10:00"]],
  ])("%s ends with 64 before it asks anything: %j", (name, args) => {
    expect(spawnSync(process.execPath, [path.join(ROOT, "scripts/ops/opening-day", name), ...args], { cwd: tmpdir(), encoding: "utf8" }).status).toBe(64);
  });
});

describe("the walk", () => {
  const PAGES = ["/", ...Array.from({ length: 24 }, (_, i) => `/page-${i}`)];
  const address = (locale: string, page: string) => (locale === "en" ? page : page === "/" ? `/${locale}` : `/${locale}${page}`);
  const html = (locale: string) => `<!DOCTYPE html><html lang="${locale}" dir="ltr"><h1>Made up</h1>`;
  const languageOf = (pathname: string) => SUPPORTED_LOCALES.find((one) => pathname === `/${one}` || pathname.startsWith(`/${one}/`)) ?? "en";
  /** A site whose answers can be replaced, one address at a time. */
  const site = (changed: Record<string, () => Response> = {}, without = "") => (async (input: string | URL | Request) => {
    const { pathname } = new URL(String(input));
    if (changed[pathname]) return changed[pathname]();
    if (pathname === "/sitemap.xml") return new Response(SUPPORTED_LOCALES.flatMap((locale) => PAGES.map((page) => address(locale, page))).filter((one) => one !== without).map((one) => `<loc>https://yulalab.com${one}</loc>`).join(""));
    return new Response(html(languageOf(pathname)), { headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" } });
  }) as typeof fetch;

  it("opens every page of the sitemap in every language", async () => {
    const rows = await readPages(SITE, { fetchImpl: site() });
    expect([rows.length, red(rows)]).toEqual([1 + 14 * PAGES.length, []]);
  });

  it("names a page that is gone, in another language, empty or without an answer, and a language that lacks one", async () => {
    const rows = await readPages(SITE, { fetchImpl: site({
      "/de/page-1": () => new Response("", { status: 404 }), "/ar/page-2": () => new Response(html("en")),
      "/tr": () => new Response('<html lang="tr">'), "/page-3": () => { throw new TypeError("away"); },
    }, "/ja/page-4") });
    expect(red(rows).sort()).toEqual([
      "/ar/page-2: no <html lang=\"ar\">", "/de/page-1: status 404 != 200, no <html lang=\"de\">, no heading",
      "/page-3: request failed: TypeError", "/sitemap.xml: ja lacks /page-4", "/tr: no heading",
    ]);
  });

  it("an empty sitemap is red, never 'every page opens'", async () => {
    expect(red(await readPages(SITE, { fetchImpl: site({ "/sitemap.xml": () => new Response("") }) }))).toEqual(["/sitemap.xml: only 0 pages"]);
  });

  it("the page behind a mail's link must not be kept or found", async () => {
    expect(red(await readLinkPages(SITE, { fetchImpl: site() }))).toEqual([]);
    const rows = await readLinkPages(SITE, { fetchImpl: site({ "/pl/data-request/verify": () => new Response(html("pl")) }) });
    expect([rows.length, red(rows)]).toEqual([14, ["/pl/data-request/verify: cache-control lacks no-store, x-robots-tag lacks noindex, referrer-policy lacks no-referrer"]]);
  });

  const ages = (mail: object, purge: object = {}) => () => Response.json({ ok: true, jobs: { mail: { waiting: null, summary: null, held: null, lastSent: 3, ...mail }, purge: { on: true, overdue: null, ...purge } } });
  it.each([
    ["nothing waits", ages({}), ""], ["at the limit", ages({ waiting: LIMITS.waiting }), ""],
    ["a mail waits too long", ages({ waiting: LIMITS.waiting + 1 }), '"mail"'], ["a summary waits too long", ages({ summary: LIMITS.summary + 1 }), '"mail"'],
    ["a mail is held", ages({ held: 1 }), '"mail-held"'], ["the deletion is late", ages({}, { overdue: LIMITS.overdue + 1 }), '"purge"'],
    ["another form of answer", () => Response.json({ ok: true }), '"site"'], ["the database is away", () => Response.json({ ok: false }, { status: 503 }), '"site"'],
  ])("the jobs are judged as the alarm judges them: %s", async (_, answer, says) => {
    const { problems } = await readAlarmView(SITE, "made-up-secret", { fetchImpl: site({ "/api/health/jobs": answer }) });
    if (says) expect(problems.join()).toContain(says);
    else expect(problems).toEqual([]);
  });

  const jobsOf = async (answer: () => Response) => (await readDay(SITE, { secret: "made-up-secret", fetchImpl: site({ "/api/health/jobs": answer, "/api/health/deep": () => Response.json({ ok: true }) }) })).find(({ id }) => id === "jobs")!;
  it.each([5, 1500, LIMITS.overdue])("the whole walk calls a row %i minutes past its deletion date in order, as the alarm does", async (overdue) => {
    const { rows } = await jobsOf(ages({}, { overdue }));
    expect([rows.length, red(rows)]).toEqual([2, []]);
  });
  it("and is red over the alarm's limit", async () => {
    expect(red((await jobsOf(ages({}, { overdue: LIMITS.overdue + 1 }))).rows).join()).toContain('alarm "purge"');
  });

  const OLD: Record<string, string>[] = [{ server: "Netlify" }, { "x-nf-request-id": "made-up" }];
  it.each(OLD)("answers of the old host are named and decide nothing, and the secret does not go there: %j", async (headers) => {
    const sent: string[] = [];
    const day = await readDay(SITE, { secret: "made-up-secret", fetchImpl: (async (_: unknown, init?: RequestInit) => {
      sent.push(JSON.stringify(init?.headers ?? {}));
      return new Response("", { status: 502, headers });
    }) as typeof fetch });
    const { result, oldHost, notRead } = verdict(day);
    expect([result, notRead, sent.some((one) => one.includes("made-up-secret"))]).toEqual(["old host", ["jobs"], false]);
    expect(oldHost).toEqual(expect.arrayContaining(["/sitemap.xml", "/tr/contact", "/ar/delete-account/motion", "/pl/data-request/verify", "/api/leads"]));
    const text = report(day, { origin: SITE, commit: SHA, at: "now" });
    expect(text).toContain("one walk: NOT DECIDED");
    expect(text).toContain("Answered by the old host");
  });
  it("one single answer of the old host is enough to decide nothing", async () => {
    const day = await readDay(SITE, { fetchImpl: site({ "/ko/data-request/verify": () => new Response(html("ko"), { headers: OLD[0] }) }) });
    expect(verdict(day).oldHost).toEqual(["/ko/data-request/verify"]);
    expect(verdict(groups({ link: [{ ...row("/link"), oldHost: true }], forms: [row("/contact", ["no form"], "200")] })).result).toBe("old host");
    expect(verdict(groups({ link: [{ ...row("/link"), oldHost: true }], forms: [row("/contact", ["status 500"])] })).result).toBe("red");
  });

  it("red wins over not read, and a part that is missing or empty was not read", () => {
    expect(verdict(groups()).result).toBe("green");
    expect(verdict(groups({ jobs: [] }))).toMatchObject({ result: "not read", notRead: ["jobs"] });
    expect(verdict(groups().slice(1))).toMatchObject({ result: "not read", notRead: ["addresses"] });
    expect(verdict(groups({ jobs: [], forms: [row("/contact", ["no form"])] }))).toMatchObject({ result: "red", red: [{ group: "forms", path: "/contact" }] });
  });

  it("the report names every red address, and a sign in a cell does not break the table", () => {
    const text = report(groups({ forms: [row("/contact", ["a | b"])] }), { origin: SITE, commit: SHA, at: "now" });
    expect(text).toContain("one walk: RED");
    expect(text).toContain("| /contact | 200 | 500 | a \\| b |");
  });
});

describe("the 72 hours", () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), "opening-day-")); });
  afterEach(() => rmSync(folder, { recursive: true }));
  const START = Date.parse("2027-02-01T07:00:00Z");
  /** `answers`: what the walks see, one after the other; the last one stays. */
  const round = async (answers: Group[][], more: Partial<Parameters<typeof runRound>[0]> & { minute?: number } = {}) => {
    let minute = more.minute ?? 0;
    const asked: number[] = [];
    const file = path.join(folder, "round.json");
    const said: string[] = [];
    const code = await runRound({
      origin: SITE, commit: SHA, file, now: () => new Date(START + minute * 60_000), sleep: async (ms) => { minute += ms / 60_000; }, say: (line) => said.push(line),
      read: async () => { asked.push(minute); return answers[Math.min(asked.length, answers.length) - 1]; }, ...more,
    });
    const record = JSON.parse(readFileSync(file, "utf8")) as Parameters<typeof stateOf>[0];
    return { code, asked, said, record, results: record.readings.map(({ name, result }) => `${name} ${result}`), text: readFileSync(path.join(folder, "round.md"), "utf8") };
  };
  const from = new Date(START).toISOString();

  it("five green readings at their times are 72 clean hours", async () => {
    const { code, asked, text } = await round([groups()]);
    expect([code, asked]).toEqual([0, READINGS.map(({ after }) => after)]);
    expect(text).toContain("72 CLEAN HOURS");
  });

  it("a red reading ends it, and starting the command again changes nothing", async () => {
    const bad = groups({ jobs: [row("/api/health/jobs", ["a mail is held"], "200")] });
    const first = await round([groups(), bad, groups()]);
    expect([first.code, first.results]).toEqual([1, ["15 min green", "1 h red"]]);
    const again = await round([groups()], { minute: 400 });
    expect([again.code, again.asked, again.results]).toEqual([1, [], first.results]);
  });

  it("a part that was not read is never clean", async () => {
    const { code, text } = await round([groups({ jobs: [] })]);
    expect(code).toBe(3);
    expect(text).toContain("NOT COMPLETE, not read whole: 15 min, 1 h, 6 h, 24 h, 72 h");
  });

  it("no answer is asked once more and named; twice without one is red", async () => {
    const silent = groups({ forms: [row("/contact", ["request failed: TypeError"], "ERR")] });
    const once = await round([silent, groups()], { once: true, minute: 15, from });
    expect([once.code, once.asked, once.record.readings[0].again]).toEqual([0, [15, 17], ["/contact"]]);
    rmSync(path.join(folder, "round.json"));
    expect((await round([silent], { once: true, minute: 15, from })).code).toBe(1);
  });

  it("a wrong answer is not asked away by the second walk, which is not even made", async () => {
    const first = groups({ forms: [row("/contact", ["request failed: TypeError"], "ERR"), row("/studio", ["no form"]), row("/consulting", ["no form"])] });
    const { code, asked, record } = await round([first, groups({ forms: [row("/contact"), row("/studio")] })], { once: true, minute: 15, from });
    expect([code, asked, record.readings[0].red]).toEqual([1, [15], ["/contact: request failed: TypeError", "/studio: no form", "/consulting: no form"]]);
  });

  const old = groups({ addresses: [{ ...row("/", ["status 404 != 200"], "404"), oldHost: true }] });
  it("the old host never ends it: the reading is asked again every five minutes, and taken when the new one answers", async () => {
    const { code, asked, results, text } = await round([old, old, groups()]);
    expect([code, asked, results[0]]).toEqual([0, [15, 20, 25, 60, 360, 1440, 4320], "15 min green"]);
    expect(text).toContain("72 CLEAN HOURS");
  });
  it("an old host that answers too long makes the reading a missed one, never a red or a green one", async () => {
    const { code, asked, said, text } = await round([old, old, old, old, groups()]);
    expect([code, asked]).toEqual([3, [15, 20, 25, 30, 60, 360, 1440, 4320]]);
    expect(said.join("\n")).toContain("NOT DECIDED, 1 answers of the old host. No reason for a way back");
    expect(text).toContain("not taken: 15 min (the old host answered)");
    expect(text).not.toContain("RED");
  });
  it("--once with the old host takes no reading, so it can be asked again", async () => {
    expect(await round([old], { once: true, minute: 15, from })).toMatchObject({ code: 3, results: [] });
    expect(await round([groups()], { once: true, minute: 20 })).toMatchObject({ code: 0, results: ["15 min green"] });
  });

  it("goes on where the record stands, and says which reading was missed", async () => {
    await round([groups()], { once: true, minute: 15, from });
    const { code, asked, results, text } = await round([groups()], { minute: 500 });
    expect([code, asked, results]).toEqual([3, [1440, 4320], ["15 min green", "24 h green", "72 h green"]]);
    expect(text).toContain("not taken: 1 h, 6 h");
  });

  it("--once takes one reading and says when nothing is due", async () => {
    expect(await round([groups()], { once: true })).toMatchObject({ code: 3, asked: [] });
    expect(await round([groups()], { once: true, minute: 16 })).toMatchObject({ code: 0, asked: [16] });
    expect(await round([groups()], { once: true, minute: 17 })).toMatchObject({ code: 3, asked: [] });
  });

  it("another commit, address or start does not go on with this record", async () => {
    await round([groups()], { once: true, minute: 15, from });
    for (const other of [{ commit: "b2".repeat(20) }, { origin: "http://localhost:3001" }, { from: "2027-02-02T10:00:00Z" }]) {
      expect(await round([groups()], { minute: 60, ...other })).toMatchObject({ code: 64, asked: [] });
    }
    expect(existsSync(path.join(folder, "round.json.part"))).toBe(false);
  });
});
