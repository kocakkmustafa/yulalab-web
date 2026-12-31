/**
 * YL-080: the stage of the opening rehearsal. Database, wall and site come from the load tool (YL-076); added here are a
 * mailbox that keeps the mails, a front that changes from one version of the site to the other as a host does, and
 * people with a browser. Everything is on this computer and made up; addresses end in example.com.
 */
import { spawnSync } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "@playwright/test";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { LOCAL_ONLY_BROWSER_ARGS } from "../../../.github/ci/browser-options";
import { MEASUREMENT_TEXTS } from "../../../src/data/measurement-choice-texts";
import { type Locale, localePath } from "../../../src/i18n/locales";
import { openRoleDatabase, type RoleDatabase } from "../../../tests/helpers/role-database";
import { createDriver, madeUpAddress, wait } from "../load/driver";
import { keysOfQueue, siteSettings, startSite } from "../load/stand";
import { type Mail, otherThan, type Sender, startBoxes } from "./mailbox";
import { type Act, type Count, countRecords, type Kept, type Told } from "./record";
import { startSteps, type Steps, within } from "./steps";

const ROOT = path.resolve(import.meta.dirname, "../../..");
/** The address people see. It is answered from this computer; no name is ever looked up. */
export const SITE = "https://yulalab.com";
export const pagePath = (locale: string, page: string) => localePath(locale, page || "/");

/** Where our side reads its mail in the rehearsal. The inbox of the lead notes is fixed in the code. */
export const STAFF = { any: "staff@example.com", lifeos: "staff-lifeos@example.com", motion: "staff-ostinato@example.com", leads: "yula@yulalab.com" } as const;
const SECRETS = { completion: "rehearsal-only-completion-0123456789abcdef", health: "rehearsal-only-health-0123456789abcdef", mail: "load-test-only-mail-secret" };
export const MAIL_RUN = { headers: { authorization: `Bearer ${SECRETS.mail}` } };
export const HEALTH_SECRET = SECRETS.health;

/** Everything on, on top of the settings of the load tool. */
export function dayOn(completionEnds: string): Record<string, string> {
  return {
    STUDIO_ENABLED: "true", MAIL_SITE_TEXT_ENABLED: "1", ERROR_REPORTS_ENABLED: "1", EVENTS_V2_ENABLED: "1",
    NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1",
    ATTRIBUTION_SECRET: "rehearsal-only-visits-0123456789abcdef",
    STAFF_NOTICE_ENABLED: "1", STAFF_NOTICE_TO: STAFF.any, STAFF_NOTICE_TO_LIFEOS: STAFF.lifeos, STAFF_NOTICE_TO_MOTION: STAFF.motion,
    DATA_REQUEST_COMPLETION_SECRET: SECRETS.completion, DATA_REQUEST_COMPLETION_EXPIRES_AT: completionEnds,
    YULA_HEALTH_SECRET: SECRETS.health,
    ...(process.env.YULA_BUILD_SHA ? { YULA_BUILD_SHA: process.env.YULA_BUILD_SHA } : {}),
  };
}

/** One address in front of the versions. A request belongs to the version it met, from its first byte to its last. */
export async function startFront() {
  let target: URL | undefined;
  const busy = new Map<string, number>();
  const agent = new http.Agent({ keepAlive: true });
  const server = http.createServer((incoming, outgoing) => {
    const to = target;
    if (!to) return void outgoing.writeHead(502).end();
    const count = (by: number) => busy.set(to.origin, (busy.get(to.origin) ?? 0) + by);
    count(1);
    outgoing.once("close", () => count(-1));
    const request = http.request({ hostname: to.hostname, port: to.port, path: incoming.url, method: incoming.method, headers: incoming.headers, agent }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    });
    request.on("error", () => (outgoing.headersSent ? outgoing.destroy() : outgoing.writeHead(502).end()));
    incoming.pipe(request);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    show(address: string) {
      const next = new URL(address);
      if (next.hostname !== "127.0.0.1" || next.protocol !== "http:") throw new Error("rehearsal: a version on this computer only");
      target = next;
    },
    busy: (address: string) => busy.get(new URL(address).origin) ?? 0,
    stop: () => new Promise<void>((resolve) => { agent.destroy(); server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** Every record of the two forms, with the queue ids of its mails and the parts it lacks. */
export async function readKept(admin: RoleDatabase["admin"]): Promise<Kept[]> {
  const { rows } = await admin.query<{ key: string; receipt: string | null; mails: { id: string; type: string }[]; consents: number | null; verified: boolean }>(`
    WITH mail AS (SELECT aggregate_id, json_agg(json_build_object('id', id, 'type', event_type)) AS mails FROM event_outbox GROUP BY 1)
    SELECT email AS key, 'YL-' || upper(left(replace(id::text, '-', ''), 8)) AS receipt, coalesce(mails, '[]') AS mails,
           (SELECT count(*)::int FROM lead_consents WHERE lead_id = leads.id) AS consents, false AS verified
      FROM leads LEFT JOIN mail ON aggregate_id = leads.id
    UNION ALL
    SELECT email, NULL, coalesce(mails, '[]'), NULL, verification_state = 'verified'
      FROM data_requests LEFT JOIN mail ON aggregate_id = data_requests.id`);
  return rows.map(({ key, receipt, mails, consents, verified }) => {
    const wanted = receipt ? ["lead_internal_route"] : ["data_request_verification", ...(verified ? ["data_request_staff_notice"] : [])];
    const missing = wanted.filter((type) => mails.filter((mail) => mail.type === type).length !== 1);
    return { key, ...(receipt ? { receipt } : {}), mails: mails.map(({ id }) => id), missing: [...missing, ...(consents === null || consents === 1 ? [] : ["consent"])] };
  });
}

/** What the answers of the two form routes mean to a person. */
export const ANSWERS = {
  accepted: (status: number) => status === 201 || status === 202,
  closed: (status: number, body: string) => status === 503 && /"(?:studio_)?not_accepting_submissions"/.test(body),
  unavailable: (status: number, body: string) => status === 503 && /"(?:storage_unavailable|temporarily_unavailable|challenge_unavailable)"/.test(body),
  refused: (status: number, body: string) => (status === 403 && body.includes("challenge")) || status === 429,
};
export function saidBy(status: number, body: string): { word: keyof typeof ANSWERS | "half"; told: Told["said"] } {
  const word = (Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]).find((name) => ANSWERS[name](status, body)) ?? "half";
  return { word, told: word === "accepted" || word === "closed" || word === "half" ? word : "again" };
}

export type Kind = "contact" | "studio" | "request";
/** The check against robots, done by the person with this address. `proof`: what was answered when it was asked for. */
type Solved = { from: string; altcha?: string; proof: string | number };
const LONG = "Made up for the rehearsal of the opening; nobody wrote this. ".repeat(3);
export function bodyOf(kind: Kind, email: string, locale = "en"): Record<string, unknown> {
  const language = { locale: locale === "tr" ? "tr" : "en", displayLocale: locale };
  if (kind === "request") return { email, requestType: "delete", product: "lifeos", ...language };
  const person = { name: "Nobody (rehearsal)", email, message: LONG, consent: true, website: "", ...language };
  return kind === "contact" ? { ...person, intent: "product", productSlug: "lifeos" }
    : { ...person, intent: "studio", budgetBand: "unsure", timing: "exploring", decisionRole: "other" };
}

/** In place of a line of the site that shows what no log may show: the report is kept, so the line itself is not printed. */
export const HIDDEN = "a line with a key, a token, an address or the words of the sender";
const NOT_FOR_A_LOG = /PRIVATE KEY|ya29|eyJ|@example\.com|made-up words/;
export const hideIn = (line: string, secrets: readonly string[]) => (NOT_FOR_A_LOG.test(line) || secrets.some((one) => line.includes(one)) ? HIDDEN : line);

type DayOptions = { name: string; postgres: string; /** Whose mails the built site hands over. */ sender: Sender; /** The site runs in the Workers runtime. */ worker?: boolean; command?: readonly string[]; /** What the act waits for. */ steps?: Steps; /** Where a page that went wrong leaves its trace. */ traces?: string };
/** One day on a database of its own: the site's daily mail limits hold here as they do outside. */
export async function openDay({ name, postgres, sender, worker = false, command, traces, steps = startSteps() }: DayOptions) {
  process.env.ATTRIBUTION_TEST_DATABASE_URL = postgres;
  const prefix = `t_open_${name}`;
  const closers: { what: string; end: () => Promise<unknown> }[] = [];
  /** Ends everything, the last first, and names what did not end in its time. */
  const close = async () => {
    const left: string[] = [];
    for (const { what, end } of closers.splice(0).reverse()) await within(what, 20_000, end()).catch((error: Error) => { if (error.message.startsWith("waited ")) left.push(what); });
    return left;
  };
  try {
    const database = await steps.step("the database with every migration", 120_000, () => {
      const opened = openRoleDatabase(prefix);
      closers.push({ what: "the end of the database", end: () => opened.then((one) => one.close()) });
      return opened;
    });
    // A question of ours that waits for a lock the site holds would wait for ever.
    for (const pool of [database.admin, database.mail]) {
      const ask = pool.query.bind(pool) as (...all: unknown[]) => Promise<unknown>;
      const asked = (...all: unknown[]) => steps.step(`an answer of the database to "${String(all[0]).trim().replace(/\s+/g, " ").slice(0, 60)}"`, 30_000, () => ask(...all));
      pool.query = asked as typeof pool.query;
    }
    const mails: Mail[] = [];
    const boxes = await startBoxes((mail) => mails.push(mail));
    closers.push({ what: "the end of the pretended SendGrid", end: boxes.sendgrid.stop }, { what: "the end of the pretended Google", end: boxes.google.stop });
    const front = await startFront();
    closers.push({ what: "the end of the front", end: front.stop });
    const requests = createDriver(front.address, { run: `day${name.replaceAll("_", "")}`.slice(0, 16) });
    closers.push({ what: "the end of the requests", end: async () => requests.close() });
    // The driver gives up a request by itself, sooner than this.
    const driver = { send: (...[kind, where, options]: Parameters<typeof requests.send>) => steps.step(`${options?.method ?? "GET"} ${where}`, 60_000, () => requests.send(kind, where, options)) };

    const address = new URL(postgres);
    address.pathname = `/${prefix}_db`;
    const ends = new Date(Date.now() + 86_400_000).toISOString();
    const on: Record<string, string> = {
      ...siteSettings({ url: address.toString(), schema: prefix, role: database.role as Record<"intake" | "mail" | "purge" | "tally", string> }, "").base, ...dayOn(ends),
      // Both senders are set up, as on the day: the one the switch does not name must never be asked.
      ...boxes.sendgrid.settings, ...boxes.google.settings,
    };
    // Reads and deletes nothing here, and has no place on the site.
    delete on.YULA_PURGE_DATABASE_URL;
    const as = (user: string) => Object.assign(new URL(address), { username: user, password: "" }).toString();

    const hide = (line: string) => hideIn(line, [...boxes.sendgrid.secrets(), ...boxes.google.secrets()]);
    let stranger = 0;
    const told: Told[] = [];
    /** Queue ids of proof mails that had an open outcome and were sent a second time. */
    const twice = new Set<string>();
    /** Hosts a page asked for besides our own; the request was dropped. */
    const elsewhere: string[] = [];
    const versions: Awaited<ReturnType<typeof startSite>>[] = [];
    const from = () => madeUpAddress(1_000 + (stranger += 1));
    const person = () => `rehearsal-${name.replaceAll("_", "-")}-${stranger += 1}@example.com`;
    const mailRun = () => driver.send("mail-run", "/api/mail", { ...MAIL_RUN, good: () => true });
    const day = {
      /** What the act has read so far: kept also when it is ended before its end. */
      notes: { checks: [], counts: {}, lines: [] } as Pick<Act, "checks" | "counts" | "lines" | "notMeasured">,
      name, steps, sender, worker, database, mails, boxes, box: boxes[sender], otherBox: boxes[otherThan(sender)], twice, front, driver, on, told, elsewhere, as, versions, traces,
      /** The step of release-steps.md that is done once before the first request can be closed. */
      storeCompletionKey() {
        const done = spawnSync("psql", [as(database.role.owner), "--no-psqlrc", "--quiet", `--set=schema=${prefix}`, `--set=expires_at=${ends}`, "--file", "db/operations/set-completion-key.sql"], {
          cwd: ROOT, encoding: "utf8", timeout: 30_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, DATA_REQUEST_COMPLETION_SECRET: SECRETS.completion } as unknown as NodeJS.ProcessEnv,
        });
        if (done.status !== 0) throw new Error(`rehearsal: the completion key was not stored${done.error ? `: psql ${(done.error as NodeJS.ErrnoException).code}` : ""}\n${done.stderr}`);
      },
      /** The step of the operator that comes days after the move: the login of the forms changes no request any more. */
      takeRequestRights() {
        const done = spawnSync("psql", [as(database.role.owner), "--no-psqlrc", "--quiet", `--set=schema=${prefix}`, `--set=intake_role=${database.role.intake}`, "--set=confirm=new-code-is-live-and-read-back", "--file", "db/operations/second-step-0023-request-rights.sql"], {
          cwd: ROOT, encoding: "utf8", timeout: 30_000, env: { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv,
        });
        return { ok: done.status === 0, said: `${done.stdout}${done.stderr}`.trim() };
      },
      /** A version of the site with these changes; visitors do not see it before `front.show`. */
      async start(change: Readonly<Record<string, string | undefined>> = {}, other?: readonly string[]) {
        const settings = Object.fromEntries(Object.entries({ ...on, ...change }).filter((entry): entry is [string, string] => entry[1] !== undefined));
        const nr = versions.length + 1;
        return steps.step(`the start of version ${nr}`, 120_000, () => {
          const begun = startSite(settings, other ?? command);
          // Also one that comes up only after the act was given up: `close` waits for it here.
          closers.push({ what: `the end of version ${nr}`, end: () => begun.then((site) => site.stop()) });
          return begun;
        }).then((site) => {
          versions.push(site);
          return { ...site, stop: () => steps.step(`the end of version ${nr}`, 20_000, site.stop) };
        }, (error: Error) => { throw new Error(error.message.split("\n").map(hide).join("\n")); });
      },
      /** An address nobody used yet: the limits per person are not what is walked here. */
      from, person, mailRun,
      mailTo: (email: string) => mails.filter(({ to }) => to === email),
      async count(): Promise<Count> {
        const before = [...told]; // First what was told: a row that comes later cannot hide a lost one.
        const arrived = [...mails];
        const [kept, keys] = [await readKept(database.admin), await keysOfQueue(database.admin)];
        const sent = new Map<string, number>();
        for (const { id, about, via } of arrived) {
          const row = id || keys.get(about) || `${via}: ${about}`; // Without a row it is counted as a stray mail.
          sent.set(row, (sent.get(row) ?? 0) + 1);
        }
        return countRecords(before, kept, sent, twice);
      },
      /** Runs the timer until nothing waits. What cannot leave is the answer, and the count finds it. */
      async emptyQueue(): Promise<number> {
        for (let i = 0, until = performance.now() + 60_000; ; i += 1) {
          const { rows } = await database.admin.query<{ left: number }>("SELECT count(*)::int AS left FROM event_outbox WHERE delivered_at IS NULL");
          if (!rows[0].left || i === 30 || performance.now() > until) return rows[0].left;
          await mailRun();
          await wait(200);
        }
      },
      /** The check against robots of one person: asked for and solved. */
      async solve(kind: Kind, at = from()): Promise<Solved> {
        const asked = await driver.send("read", `/api/challenge?purpose=${kind === "request" ? "data_request" : "lead"}`, { from: at, good: () => true });
        let altcha: string | undefined;
        if (asked.status === 200) {
          const challenge = JSON.parse(asked.body) as Parameters<typeof solveChallenge>[0]["challenge"];
          altcha = Buffer.from(JSON.stringify({ challenge, solution: await solveChallenge({ challenge, deriveKey }) })).toString("base64");
        }
        return { from: at, altcha, proof: asked.error ?? asked.status };
      },
      /** What a form does, without its page: ask for the check, solve it, send, and note what was answered. `solved`: the check was done before. */
      async submit(kind: Kind, { locale = "en", key = person(), from: own, solved }: { locale?: string; key?: string; from?: string; solved?: Solved } = {}) {
        const { from: at, altcha, proof } = solved ?? await day.solve(kind, own);
        const answer = await driver.send("write", kind === "request" ? "/api/data-request" : "/api/leads", {
          from: at, method: "POST", body: JSON.stringify({ ...bodyOf(kind, key, locale), ...(altcha ? { altcha } : {}) }), good: () => true,
        });
        const { word, told: said } = saidBy(answer.status, answer.body);
        const receipt = answer.status === 201 ? String((JSON.parse(answer.body) as { receiptId?: unknown }).receiptId) : undefined;
        told.push({ key, said, ...(receipt ? { receipt } : {}) });
        return { key, word, status: answer.status, body: answer.body, ...(answer.error ? { error: answer.error } : {}), proof };
      },
      confirm: async (token: string) => (await driver.send("write", "/api/data-request", { from: from(), method: "POST", body: JSON.stringify({ token }), good: () => true })).body,
      /** What our side does once the work in the product is done. */
      complete: (requestId: string, product: string) => driver.send("write", "/api/data-request/complete", {
        from: from(), method: "POST", headers: { authorization: `Bearer ${SECRETS.completion}` },
        body: JSON.stringify({ requestId, assignedTo: "rehearsal-1", product, result: "fulfilled" }), good: () => true,
      }),
      async waitForMail(find: (mail: Mail) => boolean, ms = 10_000): Promise<Mail | undefined> {
        return steps.step("a mail", ms + 5_000, async () => {
          for (const until = performance.now() + ms; ; await wait(100)) {
            const mail = mails.find(find);
            if (mail || performance.now() > until) return mail;
          }
        });
      },
      /** Tried to leave this computer: the wall refused it, and it is a fault all the same. */
      blocked: () => versions.reduce((sum, { seen }) => sum + seen.blocked, 0),
      log: () => versions.flatMap(({ seen }) => [...seen.log].map(([line, times]) => `${times}x ${hide(line)}`)),
      close,
    };
    return day;
  } catch (error) {
    await close();
    throw error;
  }
}
export type Day = Awaited<ReturnType<typeof openDay>>;

export const linkIn = (mail: Pick<Mail, "text" | "data">) => /https:\/\/[^\s<>"]+#token=[0-9a-f]{104}/.exec(`${mail.text} ${Object.values(mail.data).join(" ")}`)?.[0] ?? "";
export const tokenIn = (link: string) => link.split("#token=")[1] ?? "";

/** `scene`: with the graphics card of this computer, for the 3D scene. Without it the browser is what the runner has. */
export const openBrowser = (scene = false) => chromium.launch({
  args: [...LOCAL_ONLY_BROWSER_ARGS, ...(scene ? ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])] : [])],
});

type Asked = { method: string; path: string; headers: Record<string, string>; body?: Buffer | null };
export type Got = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
/** One request to the front under the name of the real address. It follows nothing and can reach nothing else. */
export const askFront = (front: string, { method, path: where, headers, body }: Asked) => new Promise<Got>((resolve, reject) => {
  const rest = Object.fromEntries(Object.entries(headers).filter(([name]) => name !== "accept-encoding")); // The answer comes as it is, not packed.
  const { hostname, port } = new URL(front);
  const request = http.request({ hostname, port, path: where, method, agent: false, headers: { ...rest, host: new URL(SITE).host, ...(body ? { "content-length": String(body.length) } : {}) } }, (answer) => {
    const parts: Buffer[] = [];
    answer.on("data", (part: Buffer) => parts.push(part)).once("error", reject).once("end", () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: Buffer.concat(parts) }));
  });
  request.setTimeout(60_000, () => request.destroy(new Error("the front did not answer in a minute")));
  request.once("error", reject);
  request.end(body ?? undefined);
});
/** Where a redirect leads: a page of ours, with the part behind # the browser would keep. Anywhere else is a fault. */
export function redirectTo(from: URL, location: string, front: string): URL {
  const next = new URL(location, from);
  if (next.origin !== SITE && next.origin !== new URL(front).origin && !/^https?:\/\/(?:127\.0\.0\.1|localhost|yulalab\.com)(?::\d+)?$/.test(next.origin)) throw new Error(`redirected to ${next.origin}`);
  return new URL(`${next.pathname}${next.search}${next.hash || from.hash}`, SITE);
}
/** A cookie of an answer for the browser; `gone` when the answer takes it away. */
export function readCookie(line: string) {
  const [pair, ...rest] = line.split(";").map((part) => part.trim());
  const at = pair.indexOf("=");
  const about = new Map(rest.map((part) => [part.split("=")[0].toLowerCase(), part.split("=").slice(1).join("=")]));
  const age = about.has("max-age") ? Number(about.get("max-age")) : about.has("expires") ? (Date.parse(about.get("expires")!) - Date.now()) / 1_000 : undefined;
  const sameSite = ({ strict: "Strict", none: "None" } as const)[about.get("samesite")?.toLowerCase() as "strict" | "none"] ?? "Lax";
  return {
    gone: age !== undefined && age <= 0,
    cookie: {
      name: pair.slice(0, at), value: pair.slice(at + 1), domain: about.has("domain") ? `.${about.get("domain")!.replace(/^\./, "")}` : new URL(SITE).host, path: about.get("path") || "/",
      expires: age === undefined ? -1 : Math.max(1, Math.floor(Date.now() / 1_000 + age)), httpOnly: about.has("httponly"), secure: about.has("secure"), sameSite,
    },
  };
}
/** What belongs to one connection or was already taken care of. */
const NOT_PASSED = ["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "set-cookie"];

/**
 * A person with a browser of their own. The page is the real address with the real links, so a mail's link is opened as it
 * stands; every request is answered by the front. A request to any other host is dropped and noted.
 */
export async function openPerson(browser: Browser, day: Pick<Day, "front" | "elsewhere" | "traces" | "steps">, { locale, from }: { locale: string; from: string }) {
  const { step } = day.steps;
  const context = await step("a new browser", 30_000, () => browser.newContext({ locale, serviceWorkers: "block", viewport: { width: 1280, height: 800 } }));
  const elsewhere: string[] = [];
  /** Messages of the visit count and the speed measurement that left the page, whatever the site did with them. */
  const counted: string[] = [];
  // tsx marks named functions with a helper of its own; one that is handed to the page would miss it there.
  await context.addInitScript({ content: "globalThis.__name ??= (one) => one;" });
  await context.addInitScript(() => {
    // The visit count leaves out a browser that is driven by a program, and a beacon is not handed to `route`.
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    // Its body goes on as text: `route` is not told what a Blob holds.
    navigator.sendBeacon = (url, body) => {
      const headers = { "content-type": body instanceof Blob ? body.type : "text/plain;charset=UTF-8" };
      void new Response(body).text().then((text) => fetch(url, { method: "POST", body: text, headers, keepalive: true })).catch(() => {});
      return true;
    };
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== SITE) {
      elsewhere.push(url.host);
      day.elsewhere.push(url.host);
      return route.abort();
    }
    if (request.method() === "POST" && ["/api/events", "/api/field-speed"].includes(url.pathname)) counted.push(url.pathname);
    try {
      const cookies = (await context.cookies(url.href)).map(({ name, value }) => `${name}=${value}`).join("; ");
      const got = await askFront(day.front.address, {
        method: request.method(), path: `${url.pathname}${url.search}`, body: request.postDataBuffer(),
        headers: { ...request.headers(), "cf-connecting-ip": from, "sec-fetch-site": "same-origin", ...(cookies ? { cookie: cookies } : {}), ...(request.method() === "GET" ? {} : { origin: SITE }) },
      });
      for (const line of got.headers["set-cookie"] ?? []) {
        const { gone, cookie } = readCookie(line);
        await (gone ? context.clearCookies({ name: cookie.name }) : context.addCookies([cookie]));
      }
      const headers = Object.fromEntries(Object.entries(got.headers).filter(([name]) => !NOT_PASSED.includes(name)).map(([name, value]) => [name, String(value)]));
      await route.fulfill({ status: got.status, headers, body: got.body });
    } catch {
      await route.abort().catch(() => {}); // The page went away meanwhile.
    }
  });
  if (day.traces) await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  /** Opens an address. Redirects are followed here: the browser would look the next address up outside. */
  const go = (target: string) => step(`the page ${target.split("#")[0]}`, 120_000, async () => {
    let url = new URL(target, SITE);
    for (let hops = 0; ; hops += 1) {
      const { status, headers } = await askFront(day.front.address, { method: "GET", path: `${url.pathname}${url.search}`, headers: { accept: "text/html", "cf-connecting-ip": from } });
      if (status < 300 || status > 399) break;
      if (hops === 5) throw new Error(`${target}: redirected without end`);
      url = redirectTo(url, headers.location ?? "", day.front.address);
    }
    const answer = await page.goto(url.href, { waitUntil: "load", timeout: 60_000 });
    if (answer && answer.status() !== 200) throw new Error(`${url.pathname} answers ${answer.status()}`);
  });
  return {
    page, context, elsewhere, counted, go,
    /** Opens a page and answers the question about counting, as a person has to before the page is free. */
    async open(target: string, count: "yes" | "no" = "no", ready?: () => Promise<unknown>) {
      await go(target);
      await ready?.();
      const panel = page.locator("[data-measurement-panel]");
      await panel.getByRole("button", { name: MEASUREMENT_TEXTS[locale as Locale][count === "yes" ? "yesBoth" : "noBoth"], exact: true }).click();
      await step("the stored answer about counting", 35_000, () => panel.waitFor({ state: "detached" })); // It goes only once the answer is stored.
      const stored = (await context.cookies(SITE)).filter(({ name }) => name.startsWith("yula_count_")).map(({ value }) => value);
      if (stored.length !== 2 || stored.some((value) => value !== count)) throw new Error(`the answer about counting was not kept: ${stored.join() || "nothing"}`);
    },
    /** Something went wrong here: what the page showed and did is kept beside the report. */
    async keep(name: string) {
      if (day.traces) await within("the trace", 60_000, context.tracing.stop({ path: path.join(day.traces, `${name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}.zip`) })).catch(() => {});
    },
    /** Without a step: also after the act was given up. */
    close: () => within("the end of a browser", 30_000, context.close()),
  };
}
export type Person = Awaited<ReturnType<typeof openPerson>>;

type Wanted = { intent?: string; productSlug?: string };
/** Fills in the contact, consulting or studio form as it stands on the page. */
export async function fillLead(page: Page, email: string, { intent, productSlug }: Wanted = {}): Promise<void> {
  const form = page.locator("main form");
  await form.locator("button[type=submit]:not([disabled])").waitFor();
  await form.locator('[name="name"]').fill("Nobody (rehearsal)");
  await form.locator('[name="email"]').fill(email);
  if (intent) await form.locator('[name="intent"]').selectOption(intent);
  if (productSlug) await form.locator('[name="productSlug"]').selectOption(productSlug);
  const studio = form.locator('[name="problem"]');
  if (await studio.count()) {
    await studio.fill(LONG);
    for (const select of await form.locator("select").all()) await select.selectOption({ index: 1 });
  } else await form.locator('[name="message"]').fill(LONG);
  await form.locator('[name="consent"]').check();
}
export const pressSend = (page: Page) => page.locator("main form button[type=submit]").click();
/** The number on the page after a sent form, or the sentence of the form when there is none. */
export async function readLeadAnswer(page: Page): Promise<{ receipt: string; said: string; address: string }> {
  const receipt = page.locator("main bdi").filter({ hasText: /^YL-[0-9A-F]{8}$/ });
  const error = page.locator('main form :is([role="alert"], [role="status"]) a[href^="mailto:"]');
  await receipt.or(error).first().waitFor({ timeout: 45_000 });
  if (await receipt.count()) return { receipt: await receipt.first().innerText(), said: "", address: "" };
  return { receipt: "", said: (await error.first().locator("..").innerText()).trim(), address: await error.first().innerText() };
}
