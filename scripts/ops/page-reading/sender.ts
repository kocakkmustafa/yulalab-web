/**
 * The reading run: visitors who open a page, its scripts and styles once, wait and read on. GET only, never a form and
 * nothing below /api but the health answer. A redirect is never followed.
 */
import { createHash } from "node:crypto";
import { setMaxListeners } from "node:events";
import http from "node:http";
import https from "node:https";
import { loadavg } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { gunzipSync } from "node:zlib";
import { ALL_PAGES, type Page, pickLocale, pickPage } from "../load/scenarios";
import { type Kind, type Outcome, percentile, type Sample, type Sender, stopReason } from "./judge";
import { CEILING, FIRST_READ, HEALTH_EVERY_MS, RAMP_SECONDS, type Step, STEPS, THINK_MS, TIMEOUT_MS } from "./limits";
import { checked, PUBLIC_ORIGIN, type Target } from "./target";

const AGENT = "yulalab-page-reading/1";
const HEALTH = "/api/health";

/** What a reader reads: the words without markup, so that a change of the build's scripts is not a changed text. */
export const wordsOf = (body: string) => body
  .replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const digest = (body: string) => createHash("sha256").update(wordsOf(body)).digest("hex");
/** Scripts and styles of the page's own host: paths below /_next/static only. */
export const filesOf = (body: string) =>
  [...new Set([...body.matchAll(/(?:src|href)="(\/_next\/static\/[^"#]+?\.(?:js|css)(?:\?[^"#]*)?)"/g)].map((m) => m[1].replaceAll("&amp;", "&")))];

type Headers = http.IncomingHttpHeaders;
export function madeOnDemand(headers: Headers): boolean {
  const said = String(headers["x-nextjs-cache"] ?? headers["x-opennext-cache"] ?? "");
  return /MISS|STALE|REVALIDATED/.test(said) || /\b(no-store|private)\b/.test(String(headers["cache-control"] ?? ""));
}
/** The host's own refusals carry their number in the page they answer with. */
export function refusalOf(status: number, body: string): Outcome | null {
  if (status === 429) return "429";
  if (status < 400) return null;
  const found = /\berror(?:\s+code)?\s*:?\s*(1015|1102|1103)\b/i.exec(wordsOf(body));
  return (found?.[1] as Outcome | undefined) ?? null;
}

type Answer = { status: number; body: string; headers: Headers; error?: "timeout" | "broken" };
export type Options = {
  steps?: readonly Step[]; rampSeconds?: number; thinkMs?: () => number; healthEveryMs?: number; timeoutMs?: number;
  /** Below the ceiling, never above it. */
  maxPages?: number; pagesPerSecond?: number; lineMbit?: number | null; random?: () => number; firstReadPauseMs?: number;
};
export type StepReport = { name: string; visitors: number; seconds: number; requests: number; pages: number; errors: Partial<Record<Outcome, number>>; p50: number | null; p95: number | null; p99: number | null };
export type Run = { stopped: string | null; samples: Sample[]; pagesSent: number; legalPagesKept: number; legalPagesUnread: number; steps: StepReport[]; visitorsAtOnce: number; requestsAtOnce: number; sender: Sender };

export function createRun(target: Target, options: Options = {}) {
  const origin = checked(target);
  const client = origin.protocol === "http:" ? http : https;
  const agent = new client.Agent({ keepAlive: true });
  const steps = options.steps ?? STEPS;
  const rampMs = (options.rampSeconds ?? RAMP_SECONDS) * 1_000;
  const random = options.random ?? Math.random;
  const thinkMs = options.thinkMs ?? (() => {
    const { min, max } = steps[step]?.think ?? THINK_MS;
    return min + random() * (max - min);
  });
  const maxPages = Math.min(options.maxPages ?? CEILING.pages, CEILING.pages);
  const perSecond = Math.min(options.pagesPerSecond ?? CEILING.pagesPerSecond, CEILING.pagesPerSecond);
  const timeoutMs = Math.min(options.timeoutMs ?? TIMEOUT_MS, TIMEOUT_MS);

  const samples: Sample[] = [];
  const kept = new Map<string, string>();
  const abort = new AbortController();
  setMaxListeners(0, abort.signal);
  const stopping = () => abort.signal.aborted;
  let stopped: string | null = null;
  let started = performance.now();
  /** -1: the first read of the legal pages, which belongs to no step. */
  let step = -1;
  let pagesSent = 0;
  let bytes = 0;
  let open = 0;
  let mostOpen = 0;
  let used = false;

  function stop(reason: string): void {
    if (stopped !== null) return;
    stopped = reason;
    abort.abort();
  }
  const check = () => {
    // The ceiling stops the run when its last page is answered; `pageTurn` already sends none above it.
    const reason = stopReason(samples, performance.now() - started, samples.filter((s) => s.kind === "page").length, maxPages);
    if (reason) stop(reason);
  };
  /** Ends early when the run stops. */
  const wait = (ms: number) => new Promise<void>((resolve) => {
    if (stopping()) return resolve();
    const done = () => { clearTimeout(timer); abort.signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, Math.max(0, ms));
    abort.signal.addEventListener("abort", done);
  });

  function get(path: string): Promise<Answer> {
    if (!path.startsWith("/") || path.startsWith("//")) throw new TypeError("a path of the target only");
    if (path.startsWith("/api") && path !== HEALTH) throw new TypeError("nothing below /api but the health answer");
    return new Promise<Answer>((resolve) => {
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      let settled = false;
      const request = client.request({
        protocol: origin.protocol, hostname: origin.hostname, port: origin.port || undefined, agent, path, method: "GET",
        headers: { "user-agent": AGENT, "accept-encoding": "gzip", accept: "*/*" },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => { chunks.push(chunk); bytes += chunk.length; });
        response.on("error", () => finish({ status: 0, body: "", headers: {}, error: "broken" }));
        response.on("aborted", () => finish({ status: 0, body: "", headers: {}, error: "broken" }));
        response.on("end", () => {
          try {
            const raw = Buffer.concat(chunks);
            finish({ status: response.statusCode ?? 0, headers: response.headers, body: (response.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8") });
          } catch {
            finish({ status: 0, body: "", headers: {}, error: "broken" });
          }
        });
      });
      const cut = () => { finish({ status: 0, body: "", headers: {}, error: "broken" }); request.destroy(); };
      const timer = setTimeout(() => { finish({ status: 0, body: "", headers: {}, error: "timeout" }); request.destroy(); }, timeoutMs);
      const finish = (answer: Answer) => {
        if (settled) return;
        settled = true;
        open -= 1;
        clearTimeout(timer);
        abort.signal.removeEventListener("abort", cut);
        resolve(answer);
      };
      abort.signal.addEventListener("abort", cut);
      request.on("error", () => finish({ status: 0, body: "", headers: {}, error: "broken" }));
      request.end();
    });
  }

  /** One request, one line. An answer cut by the stop itself is not counted against the site. */
  async function ask(kind: Kind, path: string, judgeIt: (answer: Answer) => Outcome, extra: (answer: Answer) => Partial<Sample> = () => ({})): Promise<Answer | null> {
    if (stopping()) return null;
    const at = performance.now();
    const answer = await get(path);
    if (stopping() && answer.error === "broken") return null;
    const now = performance.now();
    const outcome = answer.error ?? refusalOf(answer.status, answer.body) ?? judgeIt(answer);
    samples.push({ step, kind, at: now - started, ms: now - at, outcome, ...extra(answer) });
    check();
    return answer;
  }

  /** Page requests in the last second, over all visitors: never more than `perSecond`. */
  const sentAt: number[] = [];
  let turn = Promise.resolve();
  function pageTurn(): Promise<boolean> {
    const mine = turn.then(async () => {
      while (!stopping()) {
        const now = performance.now();
        while (sentAt.length && now - sentAt[0] >= 1_000) sentAt.shift();
        if (sentAt.length < perSecond) break;
        await wait(1_000 - (now - sentAt[0]) + 1);
      }
      if (stopping() || pagesSent >= maxPages) return false;
      sentAt.push(performance.now());
      pagesSent += 1;
      return true;
    });
    turn = mine.then(() => {});
    return mine;
  }

  const inItsLanguage = (page: Page, answer: Answer) => answer.status === 200 && !answer.headers["x-yula-ready-file"]
    && new RegExp(`<html[^>]* lang="${page.locale}"`).test(answer.body);
  const serverOr = (answer: Answer, fine: boolean, otherwise: Outcome = "wrong"): Outcome => (answer.status >= 500 ? "server" : fine ? "ok" : otherwise);

  async function page(wanted: Page): Promise<Answer | null> {
    if (!(await pageTurn())) return null;
    return ask("page", wanted.path, (answer) => {
      const fine = inItsLanguage(wanted, answer);
      if (!wanted.legal) return serverOr(answer, fine);
      const before = kept.get(wanted.path);
      // A legal page names itself, so that no error page is ever kept as the right one.
      const right = fine && answer.body.includes(`<link rel="canonical" href="${PUBLIC_ORIGIN}${wanted.path}"`)
        && (before === undefined || before === digest(answer.body));
      // Only a right answer is kept; the steps begin only when every such page has one.
      if (right && before === undefined) kept.set(wanted.path, digest(answer.body));
      return serverOr(answer, right, "legal");
    }, (answer) => ({ legal: wanted.legal, ...(wanted.legal ? { path: wanted.path } : {}), madeOnDemand: answer.status === 200 && madeOnDemand(answer.headers) }));
  }

  const health = () => ask("health", HEALTH, (answer) => {
    let ok = false;
    try { ok = (JSON.parse(answer.body) as { ok?: unknown }).ok === true; } catch { /* not ok */ }
    return serverOr(answer, answer.status === 200 && ok);
  });

  const legalPages = ALL_PAGES.filter((one) => one.legal);
  /** Before the steps: every support and legal page is read and kept as a digest, or the run does not start. */
  async function keepLegalPages(): Promise<void> {
    for (const wanted of legalPages) {
      for (let tries = 1; !kept.has(wanted.path) && !stopping(); tries += 1) {
        if (!(await page(wanted))) return;
        if (kept.has(wanted.path)) break;
        if (tries >= FIRST_READ.tries) stop(`${wanted.path} could not be read before the steps`);
        else await wait(options.firstReadPauseMs ?? FIRST_READ.pauseMs);
      }
      if (stopping()) return;
    }
  }

  async function visitor(n: number, leaving: () => boolean, pages = Number.POSITIVE_INFINITY): Promise<void> {
    const locale = pickLocale((n * 0.618_034) % 1);
    let files = true;
    for (let read = 1; !leaving() && !stopping(); read += 1) {
      const answer = await page(pickPage(locale, random()));
      if (!answer) return;
      if (files && answer.status === 200) {
        files = false;
        await Promise.all(filesOf(answer.body).map((file) => ask("file", file, (a) => serverOr(a, a.status === 200))));
      }
      if (read >= pages) return;
      // Who waits leaves at once when the step needs fewer visitors.
      for (let left = thinkMs(); left > 0 && !leaving() && !stopping(); left -= 100) await wait(Math.min(left, 100));
    }
  }

  async function run(): Promise<Run> {
    if (used) throw new Error("one run only");
    used = true;
    const loadAtStart = loadavg()[0];
    started = performance.now();
    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    let processorShare = 0;
    let peakMbit = 0;
    let last = { at: performance.now(), cpu: process.cpuUsage(), bytes: 0 };
    const measure = () => {
      const at = performance.now();
      const ms = at - last.at;
      if (ms < 1_000) return;
      const cpu = process.cpuUsage(last.cpu);
      processorShare = Math.max(processorShare, (cpu.user + cpu.system) / 1_000 / ms);
      peakMbit = Math.max(peakMbit, ((bytes - last.bytes) * 8) / 1_000 / ms);
      last = { at, cpu: process.cpuUsage(), bytes };
    };
    const ticker = setInterval(() => { measure(); check(); }, 1_000);
    let healthTimer: ReturnType<typeof setInterval> | undefined;
    const begun: { name: string; visitors: number; seconds: number }[] = [];
    const visitors: { leave: boolean; done: Promise<void> }[] = [];
    const leftBehind: Promise<void>[] = [];
    let mostVisitors = 0;
    let present = 0;
    try {
      await health();
      healthTimer = setInterval(() => { void health(); }, options.healthEveryMs ?? HEALTH_EVERY_MS);
      await keepLegalPages();
      let count = 0;
      for (const [index, plan] of steps.entries()) {
        if (stopping()) break;
        let from = performance.now();
        const goal = Math.min(plan.visitors, CEILING.visitors);
        // Somebody alone is really alone: everybody before has left and a new visitor comes.
        for (const gone of visitors.splice(plan.pages === undefined ? goal : 0)) { gone.leave = true; leftBehind.push(gone.done); }
        if (plan.pages !== undefined) await Promise.all(leftBehind);
        // Only now: what they still read belongs to the step before.
        step = index;
        if (plan.pages !== undefined) from = performance.now();
        const arriving = goal - visitors.length;
        for (let i = 0; i < arriving && !stopping(); i += 1) {
          const one = { leave: false, done: Promise.resolve() };
          present += 1;
          mostVisitors = Math.max(mostVisitors, present);
          one.done = visitor(count += 1, () => one.leave, plan.pages).finally(() => { present -= 1; });
          visitors.push(one);
          if (plan.seconds !== undefined && i + 1 < arriving) await wait(Math.min(rampMs, plan.seconds * 1_000) / arriving);
        }
        // Who has read their pages is gone, and no longer one of the visitors of the next step.
        if (plan.seconds === undefined) await Promise.all(visitors.splice(0).map((one) => one.done));
        else await wait(from + plan.seconds * 1_000 - performance.now());
        begun.push({ name: plan.name, visitors: goal, seconds: Math.round((performance.now() - from) / 1_000) });
      }
    } finally {
      for (const one of visitors) one.leave = true;
      await Promise.all([...leftBehind, ...visitors.map((one) => one.done)]);
      clearInterval(healthTimer);
      clearInterval(ticker);
      lag.disable();
      agent.destroy();
    }
    // Counted at the end: an answer that came after its step was over still belongs to it.
    const reports = begun.map((one, index): StepReport => {
      const mine = samples.filter((s) => s.step === index);
      const pages = mine.filter((s) => s.kind === "page");
      const times = pages.filter((s) => s.outcome === "ok").map((s) => s.ms);
      const errors: StepReport["errors"] = {};
      for (const s of mine) if (s.outcome !== "ok") errors[s.outcome] = (errors[s.outcome] ?? 0) + 1;
      return { ...one, requests: mine.length, pages: pages.length, errors, p50: percentile(times, 0.5), p95: percentile(times, 0.95), p99: percentile(times, 0.99) };
    });
    return {
      stopped, samples, pagesSent, legalPagesKept: kept.size, legalPagesUnread: legalPages.length - kept.size, steps: reports, visitorsAtOnce: mostVisitors, requestsAtOnce: mostOpen,
      sender: {
        processorShare: Math.round(processorShare * 100) / 100, standstillP99Ms: Math.round(lag.percentile(99) / 1e6) || 0,
        standstillMaxMs: Math.round(lag.max / 1e6), peakMbit: Math.round(peakMbit * 10) / 10,
        lineMbit: options.lineMbit ?? null, loadAtStart: Math.round(loadAtStart * 10) / 10,
      },
    };
  }

  return { run, stop };
}
