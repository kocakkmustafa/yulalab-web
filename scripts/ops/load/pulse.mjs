/**
 * Measuring only, never for main. Once a second, on Linux: how much processor time the runtime, the tool, the database and the
 * machine around them took (`steal`: what the host of this machine gave to somebody else), and the memory of the Worker.
 * With `squeeze` the runtime gets a tenth less processor time than it just needed, for a while: it is stopped for a part of
 * every 20 ms. Nothing of the site, the wire or the database is touched by that.
 */
import { appendFileSync, readdirSync, readFileSync } from "node:fs";

const TICK_MS = 10; // Linux counts processor time in hundredths of a second.
const PERIOD_MS = 20;
const LEFT = 0.9;
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const numbers = (stat) => {
  const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return Number(rest[11]) + Number(rest[12]);
};
const nameOf = (stat) => stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));

/** Processor time so far, in ticks: by the name of the program, by thread of the runtime, and of the whole machine. */
function taken(proc) {
  const byName = {};
  const threads = {};
  const runtime = [];
  for (const pid of readdirSync(proc).filter((one) => /^\d+$/.test(one))) {
    const stat = read(`${proc}/${pid}/stat`);
    if (!stat) continue;
    const name = nameOf(stat);
    byName[name] = (byName[name] ?? 0) + numbers(stat);
    if (name !== "workerd") continue;
    runtime.push(Number(pid));
    let tasks = [];
    try { tasks = readdirSync(`${proc}/${pid}/task`); } catch { /* ended meanwhile */ }
    for (const task of tasks) {
      const one = read(`${proc}/${pid}/task/${task}/stat`);
      if (one) threads[task] = numbers(one);
    }
  }
  const [user, nice, system, idle, wait, irq, soft, steal] = read(`${proc}/stat`).split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
  return { at: performance.now(), byName, threads, runtime, machine: { busy: user + nice + system + irq + soft, idle, wait, steal } };
}

/** `begun()`: when the visitors started, or null. `squeeze`: [from, to] in seconds after that, or null. */
export function startPulse(file, { begun, memory, squeeze, proc = "/proc" }) {
  if (process.platform !== "linux" && proc === "/proc") return;
  let last = taken(proc);
  const recent = [];
  let share = 1;
  let stopped = [];
  const wake = () => { for (const pid of stopped) try { process.kill(pid, "SIGCONT"); } catch { /* gone */ } stopped = []; };
  process.on("exit", wake);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const press = async () => {
    while (share < 1) {
      const from = performance.now();
      stopped = last.runtime;
      for (const pid of stopped) try { process.kill(pid, "SIGSTOP"); } catch { /* gone */ }
      await sleep((1 - share) * PERIOD_MS);
      wake();
      // What the timer slept too long is given back in the part that runs.
      await sleep((performance.now() - from) * share / (1 - share));
    }
  };
  setInterval(async () => {
    const now = taken(proc);
    const ms = now.at - last.at;
    const cores = (after, before) => Math.round(((after - (before ?? 0)) * TICK_MS * 1_000) / ms) / 1_000;
    const seconds = begun() === null ? null : (now.at - begun()) / 1_000;
    const busiest = Math.max(0, ...Object.entries(now.threads).map(([id, ticks]) => (id in last.threads ? cores(ticks, last.threads[id]) : 0)));
    const line = {
      second: seconds === null ? null : Math.round(seconds), share: Math.round(share * 100) / 100, runtimeThread: busiest,
      programs: Object.fromEntries(Object.entries(now.byName).map(([name, ticks]) => [name, cores(ticks, last.byName[name])]).filter(([, used]) => used >= 0.01)),
      machine: Object.fromEntries(Object.entries(now.machine).map(([name, ticks]) => [name, cores(ticks, last.machine[name])])),
    };
    last = now;
    if (share === 1 && seconds !== null && seconds > 65) recent.push(busiest);
    if (recent.length > 40) recent.shift();
    if (squeeze && seconds !== null) {
      const inside = seconds >= squeeze[0] && seconds < squeeze[1];
      if (inside && share === 1 && recent.length) {
        share = Math.min(0.95, Math.max(0.1, LEFT * recent.reduce((sum, one) => sum + one, 0) / recent.length));
        void press();
      } else if (!inside) share = 1;
    }
    appendFileSync(file, `${JSON.stringify({ ...line, usedMb: Math.round((await memory()).used / 1_048_576) })}\n`);
  }, 1_000);
}
