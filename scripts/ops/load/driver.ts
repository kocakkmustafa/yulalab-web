/**
 * YL-076: sends the requests and keeps one line per request. Node's own `http`: `ab` and `curl`, which the Mac has too,
 * cannot give every visitor an own page, language, address and body, nor compare what came back.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { localePath } from "../../../src/i18n/locales";
import type { Attempt, RequestClass, Sample } from "./evaluate";
import { ALL_PAGES, type Page, pageOf, pickDevice, pickLocale, pickPage, type Scenario, type WritePlan } from "./scenarios";
import { LINK_SECRET } from "./stand";
import { allowedTarget, ForbiddenTargetError } from "./target";

/** As long as the site's own forms wait before they call an answer lost. */
export const TIMEOUT_MS = 15_000;
const AGENTS = {
  phone: "yulalab-load-test/1 (phone; Mobile)",
  desktop: "yulalab-load-test/1 (desktop)",
} as const;
type Visitor = { from: string; device: keyof typeof AGENTS };
export type Answer = { status: number; body: string; error?: "timeout" | "connection"; cache?: string };

/**
 * What Next says about where a page came from: "HIT" only when it was ready. "MISS": rendered for this visitor; "STALE" and
 * "REVALIDATED": rendered again; "none": a page made for every request. Its `x-nextjs-prerender` cannot tell: it names the
 * kind of the route, stays on a page rendered this moment, and comes twice ("1, 1") with a ready one.
 */
export function cacheAnswer(header: string | string[] | undefined): string {
  const values = String(header ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  return values.find((value) => value !== "HIT") ?? values[0] ?? "none";
}

/** On the Worker its page cache says it under a name of its own, and a page kept back for a failed site says that. */
export const pageFrom = (headers: Record<string, string | string[] | undefined>) =>
  headers["x-yula-ready-file"] ? "SITE FAILED" : cacheAnswer(headers["x-nextjs-cache"] ?? headers["x-opennext-cache"]);

export const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, Math.max(0, ms)); });
/** 198.18.0.0/15 is set aside for load tests (RFC 2544): no real person has such an address. */
export const madeUpAddress = (n: number) => `198.${18 + (Math.floor(n / 62_500) % 2)}.${Math.floor(n / 250) % 250}.${(n % 250) + 1}`;

const SEAL = path.resolve(import.meta.dirname, "../../../src/server/data-request-seal.ts");
/**
 * The link as a mail of this checkout would carry it: sealed, or the site answers without the database. A comparison puts this
 * tool into an older checkout too; one from before the seal has no such file and mails the plain token.
 */
export async function linkFor(token: string, file = SEAL): Promise<string> {
  if (!existsSync(file)) return token;
  const { sealDataRequestLink } = await import(/* @vite-ignore */ pathToFileURL(file).href) as typeof import("../../../src/server/data-request-seal");
  return sealDataRequestLink(token, new Date(Date.now() + 3_600_000), LINK_SECRET);
}

type Options = { run: string; timeoutMs?: number; random?: () => number; /** Every page in turn instead of by chance, for a walk too short to meet them all. */ way?: readonly string[]; /** A trial on the host, see below. */ oneNetwork?: boolean };
/**
 * A trial on the host comes from one computer, and the host itself says which one: a visitor's address of our own making is not
 * sent, it would refuse the request. So the site's limit of 30 a minute for one address holds for all of them together:
 * confirmation links are asked about this often a minute and no more, and nobody asks for a proof of work, which is off there.
 */
const LINKS_A_MINUTE = 6;
export function createDriver(address: string, { run, timeoutMs = TIMEOUT_MS, random = Math.random, way, oneNetwork = false }: Options) {
  if (!/^[a-z0-9]{4,16}$/.test(run)) throw new TypeError("run name");
  const target = allowedTarget(address);
  const local = target.protocol === "http:";
  if (!local && !oneNetwork) throw new ForbiddenTargetError("another computer only in a trial");
  const agent = local ? new http.Agent({ keepAlive: true }) : new https.Agent({ keepAlive: true });
  const started = performance.now();
  const samples: Sample[] = [];
  const attempts: Attempt[] = [];
  const legal = { answers: 0, wrong: 0 };
  /** `firstVisit`: found in the warm-up, afterwards such a page is kept and looks ready. `which`: address and answer. */
  const pages = { answers: 0, rendered: 0, firstVisit: 0, which: {} as Record<string, number> };
  const notReady = (page: Page, answer: Answer) => {
    if (answer.cache === "HIT") return 0;
    const name = `${page.path} ${answer.cache ?? "none"}`;
    pages.which[name] = (pages.which[name] ?? 0) + 1;
    return 1;
  };
  const right = new Map<string, string>();
  const localesSeen = new Set<string>();
  let stopping = false;

  type Request = Partial<Visitor> & { method?: string; body?: string; headers?: Record<string, string>; good?: (answer: Answer) => boolean };
  /** Every request of the tool goes through here: always the checked target, never a redirect followed. */
  async function send(kind: RequestClass, path: string, options: Request = {}): Promise<Answer> {
    if (!path.startsWith("/") || path.startsWith("//")) throw new TypeError("a path of the target only");
    const at = performance.now();
    const answer = await new Promise<Answer>((resolve) => {
      const request = (local ? http : https).request({
        protocol: target.protocol, hostname: target.hostname.replace(/^\[|\]$/g, ""), port: target.port || undefined, agent, path,
        method: options.method ?? "GET",
        headers: {
          "user-agent": AGENTS[options.device ?? "desktop"], "accept-encoding": "gzip", "sec-fetch-site": "same-origin",
          ...(oneNetwork ? {} : { "cf-connecting-ip": options.from ?? madeUpAddress(0) }),
          ...(options.body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(options.body)) }),
          ...options.headers,
        },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", () => finish({ status: 0, body: "", error: "connection" }));
        response.on("end", () => {
          const raw = Buffer.concat(chunks);
          try {
            finish({ status: response.statusCode ?? 0, cache: pageFrom(response.headers), body: (response.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8") });
          } catch {
            finish({ status: 0, body: "", error: "connection" });
          }
        });
      });
      const timer = setTimeout(() => { finish({ status: 0, body: "", error: "timeout" }); request.destroy(); }, timeoutMs);
      const finish = (value: Answer) => { clearTimeout(timer); resolve(value); };
      request.on("error", () => finish({ status: 0, body: "", error: "connection" }));
      request.end(options.body);
    });
    const good = options.good ?? ((a: Answer) => a.status === 200);
    samples.push({
      at: at - started, class: kind, path: path.split("?")[0], cache: answer.cache, status: answer.status, ms: performance.now() - at,
      outcome: answer.error ?? (good(answer) ? "ok" : answer.status === 429 ? "refused" : answer.status >= 500 ? "server" : "wrong"),
    });
    return answer;
  }

  const digest = (body: string) => createHash("sha256").update(body).digest("hex");
  /**
   * Before the load, one by one: every page once, and what the legal and support pages say. A page is taken as right when
   * it is in its language and names itself as this very page; its words are held by the tests of the legal texts.
   */
  async function warmUp(all: readonly Page[] = ALL_PAGES): Promise<void> {
    for (const page of all) {
      const answer = await send("page", page.path);
      if (answer.status !== 200 || !new RegExp(`<html[^>]* lang="${page.locale}"`).test(answer.body)) throw new Error(`not ready: ${page.path} answered ${answer.status}`);
      if (page.legal && !answer.body.includes(`<link rel="canonical" href="https://yulalab.com${page.path}"`)) throw new Error(`not ready: ${page.path} is another page`);
      pages.firstVisit += notReady(page, answer);
      if (page.legal) right.set(page.path, digest(answer.body));
    }
    samples.length = 0;
  }

  async function view(page: Page, visitor: Visitor & { files: Set<string> }): Promise<void> {
    localesSeen.add(page.locale);
    const answer = await send("page", page.path, visitor);
    if (answer.status === 200) {
      pages.answers += 1;
      pages.rendered += notReady(page, answer);
    }
    if (page.legal) {
      legal.answers += 1;
      if (answer.status !== 200 || right.get(page.path) !== digest(answer.body)) legal.wrong += 1;
    }
    // What a browser fetches once and keeps: scripts and styles of the page.
    const files = [...new Set(answer.body.match(/\/_next\/static\/[\w./%~-]+\.(?:js|css)/g) ?? [])].filter((file) => !visitor.files.has(file));
    files.forEach((file) => visitor.files.add(file));
    await Promise.all(files.map((file) => send("file", file, visitor)));
  }

  /** Dynamic reads in turn: an unknown confirmation link (database), a new proof of work, the confirmation page, the health answer. */
  let linksFrom = -Infinity;
  let links = 0;
  const linkIsFree = () => {
    if (!oneNetwork) return true;
    if (performance.now() - linksFrom >= 60_000) [linksFrom, links] = [performance.now(), 0];
    return (links += 1) <= LINKS_A_MINUTE;
  };
  async function read(turn: number, visitor: Visitor): Promise<void> {
    if (turn % 4 === 0 && linkIsFree()) {
      const token = await linkFor(digest(`${run}:${turn}:${visitor.from}`));
      await send("read", "/api/data-request", { ...visitor, method: "POST", body: JSON.stringify({ token }), good: (a) => a.status === 200 && a.body.includes('"verified":false') });
    } else if (turn % 4 === 1 && !oneNetwork) await send("read", "/api/challenge?purpose=lead", visitor);
    else if (turn % 2 === 0) await send("read", localePath(pickLocale(random()), "/data-request/verify"), visitor);
    else await send("read", "/api/health", visitor);
  }

  async function proof(purpose: "lead" | "data_request", from: string): Promise<string | undefined> {
    if (oneNetwork) return undefined;
    const answer = await send("read", `/api/challenge?purpose=${purpose}`, { from });
    if (answer.status !== 200) return undefined;
    const challenge = JSON.parse(answer.body) as Parameters<typeof solveChallenge>[0]["challenge"];
    const solution = await solveChallenge({ challenge, deriveKey });
    return solution ? Buffer.from(JSON.stringify({ challenge, solution })).toString("base64") : undefined;
  }

  type Submission = { key: string; kind: WritePlan["kind"]; from: string; body: Record<string, unknown> };
  const open = new Map<string, Submission>();
  /** Everybody has solved the proof before the first of them presses "send": so a group really leaves together. */
  async function submitTogether(group: readonly Submission[]): Promise<void> {
    // Each proof from an address of its own: the page's own limit on proofs is not what these scenarios measure.
    const proofs = await Promise.all(group.map((one) => proof(one.kind === "contact" ? "lead" : "data_request", madeUpAddress(20_000 + (proofsAsked += 1)))));
    await Promise.all(group.map((one, i) => submit(one, proofs[i])));
  }
  async function submit(one: Submission, altcha: string | undefined): Promise<void> {
    const done = one.kind === "contact" ? 201 : 202;
    const answer = await send("write", one.kind === "contact" ? "/api/leads" : "/api/data-request", {
      from: one.from, method: "POST", body: JSON.stringify({ ...one.body, ...(altcha ? { altcha } : {}) }), good: (a) => a.status === done,
    });
    const receipt = answer.status === 201 ? String((JSON.parse(answer.body) as { receiptId?: unknown }).receiptId) : undefined;
    const outcome = answer.status === done ? "accepted" : answer.status === 429 ? "refused" : "unknown";
    attempts.push({ key: one.key, outcome, ...(receipt ? { receipt } : {}) });
    if (outcome === "unknown") open.set(one.key, one);
    else open.delete(one.key);
  }

  let proofsAsked = 0;
  let people = 0;
  let shared = 0;
  function submissionsOf(plan: WritePlan): Submission[][] {
    const products = plan.kind === "contact" ? ["lifeos", "ostinato", "braavolabs"] : ["lifeos", "motion"];
    const first = people + 1;
    shared += 1;
    const all = Array.from({ length: plan.count }, (_, i) => {
      const person = plan.shape === "products" ? first : first + i;
      people = Math.max(people, person);
      const email = `load-${run}-${person}@example.invalid`;
      const product = plan.shape === "products" ? products[i % products.length] : plan.kind === "contact" ? "lifeos" : undefined;
      const from = madeUpAddress(plan.shape === "products" || plan.shape === "one-address" ? 50_000 + shared : 60_000 + person);
      const body = plan.kind === "contact"
        ? { name: "Load Test (nobody)", email, intent: "product", productSlug: product, message: `LOAD TEST ${run}, made up, person ${person}`, locale: "en", displayLocale: pickLocale(random()), consent: true, website: "" }
        : { email, requestType: "delete", locale: "en", displayLocale: pickLocale(random()), ...(product ? { product } : {}) };
      const submission = { key: `${plan.kind}:${email}:${product ?? "-"}`, kind: plan.kind, from, body };
      return Array.from({ length: plan.each ?? 1 }, () => submission);
    });
    const size = plan.atOnce ?? 1;
    return Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size).flat());
  }
  /** Starts them at the planned pace, whether or not earlier ones were answered. */
  async function write(plan: WritePlan): Promise<void> {
    const running: Promise<unknown>[] = [];
    const from = performance.now();
    for (const [i, group] of submissionsOf(plan).entries()) {
      await wait(from + (i * 1_000) / plan.perSecond - performance.now());
      if (stopping) break;
      running.push(submitTogether(group));
    }
    await Promise.all(running);
  }
  /** What a person does who saw no receipt: the same text once more. */
  async function sendAgain(): Promise<void> {
    for (const one of [...open.values()]) await submitTogether([one]);
  }

  type VisitOptions = { scale?: number; thinkMs?: () => number };
  /**
   * People who read, think and go on; `scale` shortens a rehearsal. The writers count as people here, the pace of what
   * they send is the write plan's.
   */
  async function visit(plan: NonNullable<Scenario["visitors"]>, { scale = 1, thinkMs = () => 5_000 + random() * 10_000 }: VisitOptions = {}) {
    const last = plan.stages[plan.stages.length - 1];
    const everybody = plan.shares.page + plan.shares.read + plan.shares.write;
    const active = new Set<number>();
    const running: Promise<void>[] = [];
    let peak = 0;
    let leaving = false;
    const session = async (n: number) => {
      active.add(n);
      const visitor = { from: madeUpAddress(n), device: pickDevice(random()), files: new Set<string>() };
      const locale = pickLocale((n * 0.618_034) % 1);
      const place = (n * 7_919) % everybody; // Spreads the three kinds over the whole ramp.
      for (let turn = n; !leaving && !stopping; turn += 1) {
        if (place < plan.shares.read) await read(turn, visitor);
        else if (place >= plan.shares.read + plan.shares.write) await view(way ? pageOf(locale, way[turn % way.length]) : pickPage(locale, random()), visitor);
        for (let left = thinkMs(); left > 0 && !leaving && !stopping; left -= 250) await wait(Math.min(left, 250));
      }
      active.delete(n);
    };
    let n = 0;
    let held = 0;
    const begin = performance.now();
    for (const stage of plan.stages) {
      const goal = Math.max(1, Math.round(stage.sessions * scale));
      const rampFrom = performance.now();
      const first = n;
      while (n < goal && !stopping) {
        await wait(rampFrom + ((n - first + 1) / (goal - first)) * stage.rampSeconds * scale * 1_000 - performance.now());
        running.push(session(n += 1));
      }
      peak = Math.max(peak, active.size);
      const holdMs = stage.holdSeconds * scale * 1_000;
      const holdFrom = performance.now();
      while (!stopping && performance.now() - holdFrom < holdMs) await wait(Math.min(250, holdMs - (performance.now() - holdFrom)));
      if (stage === last) held = (performance.now() - holdFrom) / 1_000;
    }
    const until = performance.now();
    leaving = true;
    await Promise.all(running);
    const sent = samples.filter((s) => s.class !== "mail-run" && s.at >= begin - started && s.at < until - started).length;
    return { peak, heldSeconds: held, perSecond: sent / ((until - begin) / 1_000), locales: localesSeen.size };
  }
  const readsAtOnce = (count: number) =>
    Promise.all(Array.from({ length: count }, (_, i) => read(i, { from: madeUpAddress(10_000 + i), device: "phone" })));

  return {
    samples, attempts, legal, pages, send, warmUp, visit, write, sendAgain, readsAtOnce,
    openSubmissions: () => open.size,
    stop: () => { stopping = true; },
    close: () => agent.destroy(),
  };
}
export type Driver = ReturnType<typeof createDriver>;
