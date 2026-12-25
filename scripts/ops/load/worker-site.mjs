/**
 * YL-092: the finished Worker build of this checkout (`.open-next`) in the place of `next start`, for the rehearsal and the
 * load tool: `startSite(settings, [<this file>])`. It runs the committed entry and profile in the real Workers runtime of
 * `wrangler dev`, without login, account or deploy, and tells the parent process what local-only.cjs tells it under Node:
 * the port it holds, times of the database, memory, and what tried to leave.
 *
 * The way out: worker-stage.mjs sends the mail providers' addresses to the pretended ones and refuses the rest; a database
 * elsewhere, and a build that holds settings of a file, are refused before the start. Around all of it lies the wall of
 * `walled()` on a Mac and, on GitHub, a network namespace without a road. This file itself sends nothing: the way to the
 * database is the wire of stand.ts, the question to the inspector goes through driver.ts, and the inspector's socket is
 * opened on this computer whatever the inspector answers (target.ts).
 *
 * The site's own log lines are passed on as they are; what wrangler itself says is not the site's word and is left out.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";
import { copyBuild } from "../../cloudflare-local.mjs";
import { startPulse } from "./pulse.mjs";
import { devArguments } from "./worker-arguments.mjs";

register(); // The two files that may send are TypeScript, and this process is plain Node.
const { createDriver } = await import("./driver.ts");
const { startWire } = await import("./stand.ts");
const { inspectorSocket } = await import("./target.ts");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const port = Number(process.argv.at(-1));
/** Of this process, not of the site. */
const NOT_SETTINGS = /^(PATH|HOME|TMPDIR|NODE_ENV|NODE_CHANNEL_\w+|NEXT_TELEMETRY_DISABLED|PWD|SHLVL|_|__CF\w*)$/;
const DATABASES = ["YULA_INTAKE_DATABASE_URL", "YULA_MAIL_DATABASE_URL", "YULA_PURGE_DATABASE_URL", "YULA_TALLY_DATABASE_URL"];
const BLOCKED = "stage: an address outside this computer was refused";

const listen = (server) => new Promise((resolve, reject) => {
  server.once("error", reject).listen(0, "127.0.0.1", () => resolve(server.address().port));
});
const freePort = async () => {
  const probe = net.createServer();
  const free = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return free;
};
// local-only.cjs is loaded into this process too. Its refusals count; its memory and times are not the site's.
const send = process.send?.bind(process);
process.send = (message) => (message.kind === "blocked" ? send(message) : true);
const tell = (message) => { if (process.connected) send(message); };
/** The step of the start that is under way; startSite() names it when it gives up. `null`: the site is up. */
let waitingFor = "";
const now = (what) => { waitingFor = what; if (what) tell({ kind: "waiting", what }); };
/** What wrangler said before it was ready. */
const early = [];

let samples = [];
const wires = new Map();
/** The driver is inside the bundle, so its times are read on the way to the database. */
async function timedWay(address) {
  const { hostname, port: database } = new URL(address);
  if (!["127.0.0.1", "localhost"].includes(hostname)) throw new Error("a database on this computer only");
  const there = Number(database || 5432);
  if (!wires.has(there)) wires.set(there, await startWire(there, (kind, ms) => samples.push([kind, ms])));
  return Object.assign(new URL(address), { hostname: "127.0.0.1", port: String(wires.get(there).port) }).toString();
}

/** What V8 says about the Worker, asked through the inspector that `wrangler dev` offers. */
async function openInspector(inspectorPort) {
  const driver = createDriver(`http://127.0.0.1:${inspectorPort}`, { run: "inspector" });
  const [target] = JSON.parse((await driver.send("read", "/json")).body);
  driver.close();
  const socket = new WebSocket(inspectorSocket(inspectorPort, target.webSocketDebuggerUrl), { headers: { Origin: "http://localhost" } });
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("no inspector")); });
  const open = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    if (data.startsWith('{"method":"HeapProfiler.')) return;
    const message = JSON.parse(data);
    open.get(message.id)?.(message.result);
    open.delete(message.id);
  };
  return (method, params = {}) => new Promise((resolve) => {
    open.set(id += 1, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

/** Of all processes of the runtime. Reported only, no limit reads it; 0 where the wall of a Mac forbids the question. */
function residentBytes(from) {
  try {
    const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/));
    const family = new Set([String(from)]);
    for (let size = 0; size !== family.size;) {
      size = family.size;
      for (const [pid, parent] of rows) if (family.has(parent)) family.add(pid);
    }
    return rows.filter(([pid, , , ...name]) => family.has(pid) && name.join(" ").includes("workerd")).reduce((sum, [, , rss]) => sum + Number(rss) * 1_024, 0);
  } catch {
    return 0;
  }
}

// The real path: the late texts of the server part are not found through a link, and the temporary folder of a Mac is one.
const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "yl-worker-site-"));
let child;
let ending = false;
function end(code) {
  if (ending) return;
  ending = true;
  // Without the settings: wrangler lists each one with its value.
  if (waitingFor !== null) console.error(["worker site: ended before it was up; the last words of wrangler:", ...early.filter((line) => !line.startsWith("env.")).slice(-8)].join("\n"));
  for (const { connections } of wires.values()) console.log(`stage: ${connections.all} database connections, at most ${connections.most} at once`);
  const gone = () => { rmSync(dir, { recursive: true, force: true }); process.exit(code); };
  if (!child || child.exitCode !== null) return gone();
  child.once("exit", gone);
  try { process.kill(-child.pid, "SIGTERM"); } catch { gone(); }
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ } gone(); }, 3_000);
}
process.on("SIGTERM", () => end(0)).on("SIGINT", () => end(0)).on("disconnect", () => end(0));

async function main() {
  if (!(port >= 1024) || !process.connected) throw new Error("started by startSite() only");
  now("the copy of the build");
  copyBuild(dir, { entry: "stage-entry.mjs", profile: "production" });
  // A page that lies ready as a file never reaches the Worker. This copy says so in the word the driver knows from Next.
  appendFileSync(path.join(dir, ".open-next/assets/_headers"), "\n/*\n  x-nextjs-cache: HIT\n");
  // OpenNext writes what an `.env` file held into the build, and the site takes from there whatever a run leaves unset.
  const baked = readFileSync(path.join(dir, ".open-next/cloudflare/next-env.mjs"), "utf8");
  if (baked.replace(/export const \w+ = \{\};?/g, "").trim()) throw new Error("the build holds settings of an .env file; build again without it");
  copyFileSync(path.join(here, "worker-stage.mjs"), path.join(dir, "worker-stage.mjs"));
  writeFileSync(path.join(dir, "stage-entry.mjs"), 'import "./worker-stage.mjs";\nimport site from "./scripts/cloudflare-worker.mjs";\nexport default site;\n');
  const settings = Object.fromEntries(Object.entries(process.env).filter(([name]) => !NOT_SETTINGS.test(name)));
  for (const name of DATABASES) if (settings[name]) settings[name] = await timedWay(settings[name]);
  const file = path.join(dir, "wrangler.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...config, vars: { ...config.vars, ...settings } }));

  now("wrangler to say that it is ready");
  const inspectorPort = await freePort();
  child = spawn(process.execPath, [
    path.join(root, "node_modules/wrangler/bin/wrangler.js"), ...devArguments({ port, inspectorPort, state: path.join(dir, "state"), config: file }),
  ], {
    cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CLOUDFLARE_CF_FETCH_ENABLED: "false" },
  });
  child.once("exit", (code) => end(code ?? 1));

  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  let up = false;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const raw of lines) {
        // eslint-disable-next-line no-control-regex
        const line = raw.replace(/\u001b\[[0-9;]*m/g, "").replace(/^\s*[✘▲]\s*\[(?:ERROR|WARNING)\]\s*/, "").trim();
        if (!line) continue;
        if (!up) {
          // Before that wrangler lists every setting with its value.
          early.push(line.slice(0, 80));
          if (line.includes("Ready on")) { up = true; ready(); }
        } else if (line === BLOCKED) tell({ kind: "blocked" });
        // Wrangler's line for each request; a bare 500 is the one answer the site never gives by itself.
        else if (!/^\[wrangler:\w+\]/.test(line) || / 500 /.test(line)) console.log(line);
      }
    });
  }
  await started; // How long is for startSite() to say: it alone knows since when.

  now("the inspector of the runtime");
  const inspect = await openInspector(inspectorPort);
  const memory = async () => {
    const heap = await inspect("Runtime.getHeapUsage");
    return { used: heap.usedSize + (heap.backingStorageSize ?? 0), rss: residentBytes(child.pid) };
  };
  setInterval(() => {
    const taken = samples;
    samples = [];
    void memory().then((now) => tell({ kind: "sample", ...now, samples: taken }));
  }, 1_000);
  let begun = null;
  if (process.env.LOAD_PULSE) startPulse(process.env.LOAD_PULSE, { begun: () => begun, memory, squeeze: process.env.LOAD_SQUEEZE ? process.env.LOAD_SQUEEZE.split("-").map(Number) : null });
  process.on("message", (message) => {
    if (message !== "collect") return;
    // The runtime leaves "collectGarbage" without an answer; a snapshot collects first. Its content is thrown away.
    void inspect("HeapProfiler.enable").then(() => inspect("HeapProfiler.takeHeapSnapshot")).then(memory).then((now) => { begun ??= performance.now(); tell({ kind: "collected", ...now }); });
  });
  now(null);
  tell({ kind: "listening", port });
}
main().catch((error) => { console.error(`worker site: ${error.message}`); end(1); });
