/**
 * YL-076: everything a run needs, on this computer only and thrown away afterwards: a PostgreSQL of its own, the
 * pretended mail provider, a wire between site and database that can be slowed or cut, and the built site.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import type { Box, Mail } from "../rehearsal/mailbox";
import type { MailKinds, Mails, Row } from "./evaluate";
import { type Fault, QUOTA_OF_DAY } from "./scenarios";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const run = promisify(execFile);
const listen = (server: net.Server) => new Promise<number>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
});

/** Next reads these by itself; one with a real address or key must never reach the run. */
export function refuseSettingsFiles(root = ROOT): void {
  const found = readdirSync(root).filter((name) => name.startsWith(".env") && name !== ".env.example");
  if (found.length) throw new Error(`load tool: remove ${found.join(", ")} from the worktree first; the run takes no settings from a file`);
}

/** A second wall below `local-only.cjs` where the Mac has it: the kernel refuses everything but this computer. */
export function walled(command: readonly string[], sandbox = existsSync("/usr/bin/sandbox-exec")): string[] {
  const rule = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';
  return sandbox ? ["/usr/bin/sandbox-exec", "-p", rule, ...command] : [...command];
}

/** Where Debian and the machines of GitHub keep `initdb` and `pg_ctl`: not in PATH. The newest first; what PATH names goes before. */
const DEBIAN = "/usr/lib/postgresql";
const postgresPrograms = () => (existsSync(DEBIAN) ? readdirSync(DEBIAN) : []).filter((name) => /^\d+$/.test(name))
  .sort((a, b) => Number(b) - Number(a)).map((name) => path.join(DEBIAN, name, "bin"));

/** `tls`: with a certificate it makes for itself, for a test of the encryption. */
export async function startPostgres({ tls = false } = {}): Promise<{ url: string; stop: () => Promise<void> }> {
  const home = mkdtempSync(path.join(tmpdir(), "yl-load-pg-"));
  const data = path.join(home, "data");
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const env = { PATH: [process.env.PATH, ...postgresPrograms()].join(path.delimiter), HOME: process.env.HOME, LC_ALL: "C" } as unknown as NodeJS.ProcessEnv;
  const stop = async () => {
    await run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { env }).catch(() => {});
    rmSync(home, { recursive: true, force: true });
  };
  try {
    await run("initdb", ["-D", data, "-U", "load", "-A", "trust", "-E", "UTF8", "--no-sync"], { env });
    if (tls) await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-keyout", path.join(data, "server.key"), "-out", path.join(data, "server.crt")], { env });
    if (tls) chmodSync(path.join(data, "server.key"), 0o600);
    await run("pg_ctl", ["-D", data, "-w", "-l", path.join(home, "log"), "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''${tls ? " -c ssl=on" : ""}`, "start"], { env });
  } catch (error) {
    await stop();
    throw error;
  }
  return { url: `postgres://load@127.0.0.1:${port}/postgres`, stop };
}

/** What the site hands to the provider, as far as somebody looks at it. Own texts carry `content`, stored ones a template. */
export type HandedMail = {
  personalizations: [{ to: [{ email: string }]; custom_args: { yulalab_outbox_id: string }; dynamic_template_data?: Record<string, unknown> }];
  from: { email: string; name: string }; subject?: string; template_id?: string; content?: { type: string; value: string }[];
};
/** Accepts what the site would hand to the real provider, and remembers which queue id it accepted; `onMail` sees each accepted mail. */
export async function startProvider(onMail?: (mail: HandedMail) => void) {
  const accepted = new Map<string, number>();
  /** `next`: answers of the next requests, before `status` counts again. `cut`: the mail is taken, its answer never comes. */
  const state = { status: 202, delayMs: 0, asked: 0, next: [] as number[], cut: false };
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    state.asked += 1;
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      setTimeout(() => {
        const status = state.next.shift() ?? state.status;
        if (status === 202) {
          const mail = JSON.parse(Buffer.concat(chunks).toString("utf8")) as HandedMail;
          const id = mail.personalizations[0].custom_args.yulalab_outbox_id;
          accepted.set(id, (accepted.get(id) ?? 0) + 1);
          onMail?.(mail);
        }
        if (state.cut) return void request.socket.destroy();
        response.writeHead(status).end();
      }, state.delayMs);
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, accepted, state, stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

/**
 * Between site and database. `slow` delays every packet to the database, `away` cuts, `lost-commit` keeps the answer to the last COMMIT.
 * `took` hears the times of the database: from a question to PostgreSQL's "ready for the next one". The first of a connection
 * is what a request waits for its connection.
 */
export async function startWire(databasePort: number, took?: (kind: "wait" | "query", ms: number) => void) {
  const state: { mode: "clear" | "slow" | "away" | "lost-commit"; delayMs: number; begun: number } = { mode: "clear", delayMs: 60, begun: 0 };
  const connections = { now: 0, most: 0, all: 0 };
  const open = new Set<Socket>();
  const stuck = new Set<Socket>();
  const server = net.createServer((site) => {
    if (state.mode === "away") return void site.destroy();
    const database = net.connect(databasePort, "127.0.0.1");
    // Each piece goes on at once, as PostgreSQL and pg send theirs (TCP_NODELAY). Without it the second small answer of one trip
    // waits here for the receipt of the first, on Linux up to 40 ms: a time of the tool and not of the site.
    if (process.env.LOAD_WIRE !== "held") for (const one of [site, database]) one.setNoDelay(true);
    connections.all += 1;
    connections.most = Math.max(connections.most, connections.now += 1);
    site.once("close", () => { connections.now -= 1; });
    let kind: "wait" | "query" = "wait";
    let asked: number | null = performance.now();
    let stored = false;
    let silent = false;
    let ready = Promise.resolve(); // Keeps the packets in order while some of them wait.
    site.on("data", (chunk) => {
      asked ??= performance.now();
      const text = chunk.toString("latin1");
      if (text.includes("BEGIN")) state.begun += 1;
      if (text.includes("INSERT INTO event_outbox")) stored = true;
      if (state.mode === "lost-commit" && stored && text.includes("COMMIT")) {
        silent = true;
        stuck.add(site);
      }
      if (text.includes("COMMIT")) stored = false;
      // Measuring only: the way to the database, there and back; the second wire of a Worker run (`took`) adds none.
      const delay = state.mode === "slow" ? state.delayMs : took ? 0 : Number(process.env.LOAD_DISTANCE_MS ?? 0);
      ready = ready.then(() => new Promise<void>((resolve) => {
        const pass = () => { if (!database.destroyed) database.write(chunk); resolve(); };
        if (delay) setTimeout(pass, delay);
        else pass();
      }));
    });
    database.on("data", (chunk) => {
      // ReadyForQuery is the last message of every answer: Z, its length 5, one state.
      if (took && asked !== null && chunk.length >= 6 && chunk.readUInt32BE(chunk.length - 5) === 5 && chunk[chunk.length - 6] === 0x5a) {
        took(kind, performance.now() - asked);
        kind = "query";
        asked = null;
      }
      if (!silent && !site.destroyed) site.write(chunk);
    });
    for (const [one, other] of [[site, database], [database, site]] as const) {
      open.add(one);
      one.on("error", () => {});
      one.on("close", () => { open.delete(one); stuck.delete(one); other.destroy(); });
    }
  });
  const port = await listen(server);
  return {
    port, state, connections,
    set(mode: typeof state.mode) {
      state.mode = mode;
      for (const socket of mode === "away" ? [...open] : mode === "clear" ? [...stuck] : []) socket.destroy();
    },
    stop: () => new Promise<void>((resolve) => { open.forEach((socket) => socket.destroy()); server.close(() => resolve()); }),
  };
}

export type Site = Awaited<ReturnType<typeof startSite>>;
/** The production build as its own process. It gets the settings named here and nothing of this shell. */
export async function startSite(settings: Readonly<Record<string, string>>, command?: readonly string[]) {
  refuseSettingsFiles();
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const [file, ...args] = walled([process.execPath, "--expose-gc", "--require", path.join(import.meta.dirname, "local-only.cjs"),
    ...(command ?? [path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p"]), String(port)]);
  const child: ChildProcess = spawn(file, args, {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ...settings } as unknown as NodeJS.ProcessEnv,
  });
  const seen = { peakMb: 0, queryMs: [] as number[], waitMs: [] as number[], blocked: 0, log: new Map<string, number>() };
  let ended = false;
  let holdsPort = false;
  /** What the start waits for now; the Worker's starter names its own steps (worker-site.mjs). */
  let waitingFor = "the site to say that it holds its port";
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let collected: ((memory: { mb: number; rssMb: number }) => void) | undefined;
  child.on("exit", () => { ended = true; });
  child.on("message", (message: { kind: string; port?: number; what?: string; used: number; rss: number; samples: ["query" | "wait", number][] }) => {
    if (message.kind === "blocked") seen.blocked += 1;
    if (message.kind === "waiting" && message.what) waitingFor = message.what;
    if (message.kind === "listening" && message.port === port) [holdsPort, waitingFor] = [true, "a good answer from /api/health"];
    if (message.kind === "collected") collected?.({ mb: message.used / 1_048_576, rssMb: message.rss / 1_048_576 });
    if (message.kind !== "sample") return;
    seen.peakMb = Math.max(seen.peakMb, message.used / 1_048_576);
    for (const [kind, ms] of message.samples) (kind === "query" ? seen.queryMs : seen.waitMs).push(ms);
  });
  // The site writes only fixed sentences; counted, so that a run of thousands stays readable.
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n").map((text) => text.trim().slice(0, 160)).filter(Boolean)) seen.log.set(line, (seen.log.get(line) ?? 0) + 1);
  });
  const stop = async () => {
    if (ended) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const hard = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await gone;
    clearTimeout(hard);
  };
  const address = `http://127.0.0.1:${port}`;
  const from = performance.now();
  for (;;) {
    // Only once the site itself says that it holds the port: another program could have taken it in between.
    const up = holdsPort && await new Promise<boolean>((resolve) => http.get(`${address}/api/health`, { agent: false, signal: AbortSignal.timeout(5_000) }, (r) => { r.resume(); resolve(r.statusCode === 200); }).on("error", () => resolve(false)));
    if (up && !ended) break;
    const seconds = (performance.now() - from) / 1_000;
    // Time alone counts: a slow computer needs more of it. It ends before the one who waits gives up (120 s), so that no process stays behind.
    if (ended || seconds > 100) {
      const how = ended ? `its process ended by itself (${child.exitCode ?? child.signalCode})` : "given up";
      await stop();
      // Its last lines can arrive after its end.
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      throw new Error(`load tool: the site did not start: ${how} after ${seconds.toFixed(0)} s, waiting for ${waitingFor}\n${[...seen.log.keys()].slice(-12).join("\n")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return {
    address, seen, stop, ended: () => ended,
    collect: () => new Promise<{ mb: number; rssMb: number }>((resolve, reject) => {
      // Asked while nobody visits. In the Workers runtime the answer is a whole snapshot and takes seconds.
      const timer = setTimeout(() => reject(new Error("load tool: no memory figure from the site")), 60_000);
      collected = (memory) => { clearTimeout(timer); resolve(memory); };
      child.send("collect");
    }),
  };
}

/** The one sender the site accepts; the mails go to the pretended provider only. */
const MAIL_FROM = "yula@yulalab.com";
/** Made up: seals the links of the site under test. */
export const LINK_SECRET = "load-test-only-token-secret-0123456789abcdef";

/** The settings of the site's process: forms, counter and proof of work on; every value made up for this process. */
export function siteSettings(database: { url: string; schema: string; role: Record<"intake" | "mail" | "purge" | "tally", string> }, provider: string, now = new Date()) {
  const as = (user: string) => Object.assign(new URL(database.url), { username: user, password: "" }).toString();
  const templates = Object.fromEntries([...readFileSync(path.join(ROOT, ".env.example"), "utf8").matchAll(/^(SENDGRID_TEMPLATE_[A-Z_]+)=(\S+)$/gm)].map((m) => [m[1], m[2]]));
  return {
    base: {
      YULA_PLATFORM: "cloudflare", LEADS_ENABLED: "1", REQUEST_GATE_ENABLED: "1", ALTCHA_ENABLED: "1",
      ALTCHA_HMAC_KEY: "load-test-only-proof-key-0123456789abcdef", YULA_DATABASE_SCHEMA: database.schema,
      YULA_INTAKE_DATABASE_URL: as(database.role.intake), YULA_MAIL_DATABASE_URL: as(database.role.mail), YULA_PURGE_DATABASE_URL: as(database.role.purge),
      YULA_TALLY_DATABASE_URL: as(database.role.tally), ATTRIBUTION_SECRET: "load-test-only-visits-0123456789abcdef",
      DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "load-test", DATA_REQUEST_TOKEN_CURRENT_SECRET: LINK_SECRET,
      MAIL_CRON_SECRET: "load-test-only-mail-secret", SENDGRID_API_KEY: "load-test-not-a-key", LOAD_PROVIDER_URL: provider,
      YULA_MAIL_FROM: MAIL_FROM, YULA_FROM_NAME: "Yula Lab", YULA_REPLY_TO: MAIL_FROM, YULA_LEADS_INTERNAL_ADDRESS: MAIL_FROM,
      ...templates,
    } as Record<string, string>,
    quotaUsedUp: {
      MAIL_QUOTA_ENABLED: "1", MAIL_QUOTA_MONTH: "100", MAIL_QUOTA_MONTH_START: `${now.toISOString().slice(0, 7)}:100`,
      MAIL_QUOTA_OTHER_PRODUCTS_PERCENT: "0", MAIL_QUOTA_TIME_ZONE: "UTC",
    } as Record<string, string>,
    quotaOfDay: { MAIL_QUOTA_ENABLED: "1", MAIL_QUOTA_DAY: String(QUOTA_OF_DAY), MAIL_QUOTA_OTHER_PRODUCTS_PERCENT: "0", MAIL_QUOTA_TIME_ZONE: "UTC" } as Record<string, string>,
  };
}

/** The words of the operator's page itself, run with the same access: a statement that no longer works is red here. */
export async function byRecoveryPage(mail: Pick<Pool, "query">, schema: string, what: "it is there" | "release it", ids: readonly string[]): Promise<number> {
  const page = readFileSync(path.join(ROOT, "docs/operations/mail-recovery.md"), "utf8");
  const begins = what === "it is there" ? "SET delivered_at = now()," : "SET send_started_at = NULL, attempts = 0\n";
  const found = [...page.matchAll(/```sql\n([^]*?)```/g)].map(([, sql]) => sql).filter((sql) => sql.includes(begins));
  if (found.length !== 1) throw new Error(`mail-recovery.md: ${found.length} statements for "${what}"`);
  const { rowCount } = await mail.query(found[0].replaceAll("yulalab_private", schema).replace("{<checked ids>}", `{${ids.join(",")}}`));
  return rowCount ?? 0;
}

/** Queue id by what a mail of Google says about itself: the person of a proof mail, the number of a note or of a message. */
export async function keysOfQueue(admin: Pick<Pool, "query">): Promise<Map<string, string>> {
  const { rows } = await admin.query<{ id: string; about: string }>(`
    SELECT id::text, CASE event_type WHEN 'data_request_verification' THEN 'request ' || (SELECT email FROM data_requests AS one WHERE one.id = aggregate_id)
                                     WHEN 'data_request_staff_notice' THEN 'note ' || aggregate_id ELSE payload_json->>'receiptId' END AS about
      FROM event_outbox`);
  return new Map(rows.map(({ id, about }) => [about, id]));
}
/** Which row of the queue each arrived mail belongs to, and how often it came. One without a row (the summary of Google) stands for itself. */
export async function acceptedOf(admin: Pick<Pool, "query">, mails: readonly Pick<Mail, "id" | "about" | "via">[]): Promise<Map<string, number>> {
  const keys = await keysOfQueue(admin);
  const accepted = new Map<string, number>();
  for (const { id, about, via } of mails) {
    const row = id || keys.get(about) || `${via}: ${about}`;
    accepted.set(row, (accepted.get(row) ?? 0) + 1);
  }
  return accepted;
}

/** Every row of the two forms, by the made-up address, product and receipt it carries. */
export async function readRows(admin: Pick<Pool, "query">): Promise<Row[]> {
  const { rows } = await admin.query<{ key: string; receipt: string | null; parts: boolean }>(`
    SELECT 'contact:' || email || ':' || coalesce(product_slug, '-') AS key,
           'YL-' || upper(left(replace(id::text, '-', ''), 8)) AS receipt,
           (SELECT count(*) FROM lead_consents WHERE lead_id = leads.id) = 1
             AND (SELECT count(*) FROM event_outbox WHERE aggregate_id = leads.id AND event_type = 'lead_internal_route') = 1 AS parts
      FROM leads
    UNION ALL
    SELECT 'request:' || email || ':' || coalesce(product, '-'), NULL,
           (SELECT count(*) FROM event_outbox WHERE aggregate_id = data_requests.id AND event_type = 'data_request_verification') = 1
      FROM data_requests`);
  return rows.map(({ key, receipt, parts }) => ({ key, parts, ...(receipt ? { receipt } : {}) }));
}

export async function readQueue(admin: Pick<Pool, "query">): Promise<{ waiting: number; unknown: number; summary: number; oldestSeconds: number }> {
  const { rows } = await admin.query(`
    SELECT count(*) FILTER (WHERE send_started_at IS NULL AND payload_json->>'deferred' IS DISTINCT FROM 'true')::int AS waiting,
           count(*) FILTER (WHERE send_started_at IS NOT NULL)::int AS unknown,
           count(*) FILTER (WHERE send_started_at IS NULL AND payload_json->>'deferred' = 'true')::int AS summary,
           coalesce(extract(epoch FROM now() - min(created_at)), 0)::float AS "oldestSeconds"
      FROM event_outbox WHERE delivered_at IS NULL`);
  return rows[0];
}
export async function readMails(admin: Pick<Pool, "query">, accepted: ReadonlyMap<string, number>): Promise<Mails> {
  const { waiting, unknown, summary } = await readQueue(admin);
  // What was folded into a summary never leaves by itself, and the place of a data request sent again (YL-092) is no mail.
  const { rows } = await admin.query<{ id: string }>(`SELECT id::text FROM event_outbox WHERE delivered_at IS NOT NULL
    AND payload_json->>'deferred' IS DISTINCT FROM 'true' AND payload_json->>'repeated' IS DISTINCT FROM 'true'`);
  return { lost: rows.filter(({ id }) => !accepted.has(id)).length, accepted: accepted.size, twice: [...accepted.values()].filter((times) => times > 1).length, waiting, unknown, summary };
}

/** Of what kind the accepted mails are. A summary carries the id of a deferred note (SendGrid) or none (Google). */
export async function readMailKinds(admin: Pick<Pool, "query">, accepted: ReadonlyMap<string, number>): Promise<MailKinds> {
  const { rows } = await admin.query<{ id: string; kind: keyof MailKinds }>(`
    SELECT id::text, CASE WHEN event_type <> 'lead_internal_route' THEN 'others'
                          WHEN payload_json->>'deferred' = 'true' OR payload_json ? 'alert' THEN 'summaries' ELSE 'notes' END AS kind FROM event_outbox`);
  const kindOf = new Map(rows.map(({ id, kind }) => [id, kind]));
  const kinds: MailKinds = { notes: 0, summaries: 0, others: 0 };
  for (const [id, times] of accepted) kinds[kindOf.get(id) ?? "summaries"] += times;
  return kinds;
}
/** Mails whose outcome nobody knows. */
export const openMails = async (admin: Pick<Pool, "query">) =>
  (await admin.query<{ id: string }>("SELECT id::text FROM event_outbox WHERE delivered_at IS NULL AND send_started_at IS NOT NULL")).rows.map(({ id }) => id);
export const attemptsSpent = async (admin: Pick<Pool, "query">) =>
  (await admin.query<{ spent: number }>("SELECT coalesce(sum(attempts), 0)::int AS spent FROM event_outbox WHERE delivered_at IS NULL")).rows[0].spent;

type Controls = { wire: Awaited<ReturnType<typeof startWire>>; box: Pick<Box, "sender" | "delay" | "fault">; admin: Pick<Pool, "query"> };
export async function setFault(fault: Fault, on: boolean, { wire, box, admin }: Controls): Promise<void> {
  switch (fault) {
    case "db-slow": return wire.set(on ? "slow" : "clear");
    case "db-away": return wire.set(on ? "away" : "clear");
    case "submit-timeout": return wire.set(on ? "lost-commit" : "clear");
    case "mail-slow": return box.delay(on ? 3_000 : 0);
    case "mail-503": return box.fault(on ? "broken" : null);
    case "mail-limit": return box.fault(on ? (box.sender === "google" ? "limit" : "too-fast") : null);
    // Not the table of the counts: the proof of work keeps its used ones there and would close the form first. The site
    // keeps the day's value once it has read it, so this fault must come before the first submission.
    case "counter-away":
      await admin.query(on ? "ALTER TABLE request_gate_salts RENAME TO request_gate_salts_away" : "ALTER TABLE request_gate_salts_away RENAME TO request_gate_salts");
  }
}
