#!/usr/bin/env node
/**
 * YL-041: compares the speed of two states of the site, measured one after the other on one machine.
 * Used by .github/workflows/speed-compare.yml (started by hand). The measuring itself is scripts/lighthouse.mjs, unchanged.
 *
 *   machine --out <file>                 writes what this machine is (processor, cores, memory, image)
 *   applied --out <dir> [--runs 1]       run inside a built state: phone runs with the slow line and processor really
 *                                        applied (lighthouse.mjs only models them); "/" is asked for in Turkish, and so are
 *                                        the Turkish pages of the other sets: what is said of "/" here holds for them
 *                                        <dir>/applied-<n> with a modelled-<n> beside it: three modelled phone runs of
 *                                        "/" go there too. lighthouse.mjs only asks for "/tr", which leads to "/" and
 *                                        so costs one more request
 *   http2 --out <dir> [--runs 1]         the modelled phone runs once more, over HTTP/2, a newer kind of connection
 *                                        (speed-http2.mjs). Rows of their own: they never replace "modelled"
 *   routes                               prints the pages of the set that lighthouse.mjs opens itself, for its --routes
 *   traced --out <dir>                   run inside a built state: one modelled phone run per page with the recording of the
 *                                        browser kept beside it, to look into a surprise. Never part of the numbers
 *   built --out <file> --expect 0|1      run inside a built state: writes which switches of the new look it was really built with;
 *                                        exit 1 when NEXT_PUBLIC_JOURNEY_PAGES is not the expected one or the scroll scene is on
 *   compare --root <dir> [--runs 9] [--applied-runs 3] [--taps-runs 3] [--http2-runs 3] [--opening on|off] [--out <dir>]
 *       <root>/<old|new>/machine.json, built.json, <root>/<old|new>/<modelled|applied|http2|taps>-<n>/raw/*.json (taps: speed-taps.mjs)
 *
 * SPEED_SET=projects (YL-104) takes the product list instead of the usual pages; speed-taps.mjs reads it too.
 *
 * The limits are the ones of the roadmap; a difference between the states gets no limit of its own: median, smallest and
 * largest value are shown, and whether the two ranges touch. The modelled largest paint has two levels some 500 ms apart
 * (see the document), so the table also says how many runs kept the limit and whether the median is sure.
 * The largest paint on the phone is judged by "applied" and "http2", both; the "modelled" one assumes HTTP/1.1, the older kind
 * of connection, and stands beside them for comparison. Every other number of every kind of run is judged as before.
 * Exit 1 when a run is missing, the machines differ, a limit that decides is not met in the new state, or the first view of a page
 * is not decided because one of the two kinds has no value.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyRun, extractRun, LIGHTHOUSE_VERSION, measureCell, median, THRESHOLDS } from "./lighthouse.mjs";
import { SET, SETS } from "./speed-taps.mjs";

export const STATES = ["old", "new"];
/** What has to be measured: a page that failed in BOTH states leaves no report and must still be missed. */
const pages = (preset, routes) => routes.map((asked) => ({ preset, asked }));
export const pagesOf = (set) => {
  const { routes, listed, desktop, scenarios } = SETS[set];
  return {
    modelled: [...pages("mobile", routes), ...(desktop ? pages("desktop", listed) : [])],
    applied: pages("mobile", routes),
    http2: pages("mobile", routes),
    taps: pages("mobile", scenarios.map((s) => s.asked)),
  };
};
export const PAGES = pagesOf("site");
const MACHINE_KEYS = ["processor", "cores", "memoryMiB", "system", "image", "imageVersion"];

/** key, title, digits, limit: {max} or {min}; no limit = shown only. */
export const NUMBERS = [
  { key: "performance", title: "Performance", digits: 0, min: (preset) => THRESHOLDS[preset].performance },
  { key: "accessibility", title: "Accessibility", digits: 0, min: (preset) => THRESHOLDS[preset].accessibility },
  { key: "lcp", title: "LCP ms", digits: 0, max: () => 2500 },
  { key: "cls", title: "CLS", digits: 3, max: () => 0.1 },
  { key: "tbt", title: "TBT ms", digits: 0 },
  { key: "htmlKb", title: "HTML KB", digits: 1, max: () => 40 },
  { key: "fontKb", title: "Fonts KB", digits: 1 },
  { key: "scriptKb", title: "Scripts KB", digits: 1 },
  { key: "inp", title: "Slowest tap or key ms", digits: 0, max: () => 200, taps: true },
];
/** The largest paint calculated for HTTP/1.1 on the phone is kept for comparison; everything else with a limit decides. */
export const decides = (kind, preset, key) => !(kind === "modelled" && preset === "mobile" && key === "lcp");
/** The kinds of run that judge the largest paint on the phone, both of them. */
const FIRST_VIEW = ["applied", "http2"];
const numbersOf = (kind) => NUMBERS.filter((n) => Boolean(n.taps) === (kind === "taps"));
/** A run counts only with every number that has a limit; otherwise a limit could stay unjudged unseen. */
const valid = (r) => numbersOf(r.kind).filter((n) => n.min || n.max).every((n) => Number.isFinite(r[n.key]));

export function machineOf({ cpus = os.cpus(), total = os.totalmem(), env = process.env, system = `${os.platform()} ${os.arch()}` } = {}) {
  return {
    processor: cpus[0]?.model?.trim() || null,
    cores: cpus.length,
    memoryMiB: Math.round(total / 1024 ** 2),
    system,
    image: env.ImageOS ?? null,
    imageVersion: env.ImageVersion ?? null,
  };
}

/** The switches of the new look in a built state: what the build recorded, and whether the list in the HTML is the new one. */
export function builtWith(dir = process.cwd()) {
  const env = JSON.parse(readFileSync(path.join(dir, ".next/required-server-files.json"), "utf8")).config?.env ?? {};
  const shown = readFileSync(path.join(dir, ".next/server/app/en/projects.html"), "utf8").includes('data-journey="projects"') ? "1" : "0";
  const recorded = env.NEXT_PUBLIC_JOURNEY_PAGES ?? "0"; // a state from before the switch has no such line
  return { NEXT_PUBLIC_JOURNEY_PAGES: recorded === shown ? shown : `${recorded}, but the page shows ${shown}`, NEXT_PUBLIC_JOURNEY_SCENE: env.NEXT_PUBLIC_JOURNEY_SCENE ?? "0" };
}

export const asExpected = (built, pagesSwitch) => built?.NEXT_PUBLIC_JOURNEY_PAGES === pagesSwitch && built?.NEXT_PUBLIC_JOURNEY_SCENE === "0";

/**
 * The first view of every phone page of the rows: "NOT MET" when one of the two kinds is over the limit, "not decided" when one
 * has no value (the modelled figure never stands in for it), "met, not sure" when a median could lie on the other side.
 */
export function firstViews(rows) {
  const pages = [...new Set(rows.filter((r) => r.preset === "mobile" && r.kind !== "taps").map((r) => r.asked))];
  return pages.map((asked) => {
    const [applied, http2] = FIRST_VIEW.map((kind) => rows.find((r) => r.kind === kind && r.preset === "mobile" && r.asked === asked)?.numbers.find((n) => n.key === "lcp"));
    const both = [applied, http2];
    const state = both.some((n) => n?.met === false) ? "NOT MET"
      : both.some((n) => typeof n?.met !== "boolean") ? "not decided"
        : both.every((n) => n.verdict === "sure") ? "met" : "met, not sure";
    return { asked, state, applied: applied?.new?.median ?? null, http2: http2?.new?.median ?? null };
  });
}

/** What makes a complete and comparable run red: the limits that decide and are not met, and the first views not decided. */
export const failures = (result) => [
  ...result.rows.flatMap((r) => r.numbers.filter((n) => n.met === false).map((n) => `${r.kind} ${r.preset} ${r.asked}: ${NUMBERS.find((x) => x.key === n.key).title} ${n.limit}`)),
  ...result.firstViews.filter((v) => v.state === "not decided").map((v) => `${v.asked}: first view not decided`),
];

/** Why the two states must not be compared; an empty list = same machine. An unknown processor is never "the same". */
export function machineDifferences(old, fresh) {
  if (!old || !fresh) return ["machine record missing"];
  const out = MACHINE_KEYS.filter((k) => old[k] !== fresh[k]).map((k) => `${k}: ${old[k]} / ${fresh[k]}`);
  if (!old.processor || !fresh.processor) out.push("processor unknown");
  return out;
}

/** One Lighthouse report -> the numbers of NUMBERS, the page asked for and the page shown. */
export function readReport(lhr) {
  const items = lhr.audits?.["network-requests"]?.details?.items;
  const kb = (wanted) => (items ? items.filter(wanted).reduce((sum, i) => sum + (i.transferSize ?? 0), 0) / 1024 : null);
  const asked = new URL(lhr.requestedUrl).pathname;
  const shown = new URL(lhr.finalDisplayedUrl ?? lhr.requestedUrl).pathname;
  return {
    asked, shown,
    preset: lhr.configSettings?.formFactor === "desktop" ? "desktop" : "mobile",
    ...extractRun(lhr),
    htmlKb: kb((i) => i.resourceType === "Document" && i.statusCode === 200 && new URL(i.url).pathname === shown),
    fontKb: kb((i) => i.resourceType === "Font"),
    scriptKb: kb((i) => i.resourceType === "Script"),
  };
}

export function summary(values) {
  const nums = values.filter((v) => Number.isFinite(v));
  return nums.length ? { median: median(nums), low: Math.min(...nums), high: Math.max(...nums), count: nums.length } : null;
}

/** true / false, or null when there is no limit or no number. */
export function limitMet(number, preset, value) {
  if (!Number.isFinite(value)) return null;
  if (number.min) return value >= number.min(preset);
  if (number.max) return value <= number.max(preset);
  return null;
}

/**
 * The values between which the median of all possible runs lies with at least 95 % certainty, whatever the values look
 * like (sign test: the k-th smallest and the k-th largest). null with fewer than six values: they cannot say it.
 */
export function medianRange(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const n = sorted.length;
  let k = 0;
  for (let i = 0, term = 0.5 ** n, sum = term; i < n / 2 && sum <= 0.025; i += 1, term = (term * (n - i + 1)) / i, sum += term) k = i + 1;
  return k ? { from: sorted[k - 1], to: sorted[n - k] } : null;
}

/** Whether the median lies on one side of the limit with 95 % certainty. */
export function verdict(number, preset, values) {
  if (!number.min && !number.max) return "-";
  const range = medianRange(values);
  if (!range) return "too few runs";
  return limitMet(number, preset, range.from) === limitMet(number, preset, range.to) ? "sure" : "not sure";
}

/**
 * reports: [{state, kind, ...readReport()}]. expected: {modelled, applied} valid runs per page and state.
 * Every page of `wanted` must be complete in both states; anything else is listed in `missing`.
 * @param {any[]} reports
 * @param {{old: any, new: any}} machines
 * @param {Record<string, number>} expected
 * @param {Record<string, Array<{preset: string, asked: string}>>} [wanted]
 */
export function compare(reports, machines, expected, wanted = PAGES) {
  const cells = new Map();
  for (const kind of Object.keys(expected)) {
    for (const page of wanted[kind]) cells.set(`${kind}|${page.preset}|${page.asked}`, { kind, ...page, shown: new Set(), old: [], new: [] });
  }
  for (const r of reports) {
    const id = `${r.kind}|${r.preset}|${r.asked}`;
    if (!cells.has(id)) throw new Error(`page not on the list: ${id}`);
    cells.get(id).shown.add(r.shown);
    if (valid(r)) cells.get(id)[r.state].push(r);
  }
  const missing = [];
  const rows = [...cells.values()].map((cell) => {
    for (const state of STATES) {
      if (cell[state].length !== expected[cell.kind]) missing.push(`${cell.kind} ${cell.preset} ${cell.asked} ${state}: ${cell[state].length} of ${expected[cell.kind]} runs`);
    }
    const numbers = numbersOf(cell.kind).map((n) => {
      const values = cell.new.map((r) => r[n.key]);
      const [old, fresh] = STATES.map((s) => summary(cell[s].map((r) => r[n.key])));
      return {
        key: n.key, old, new: fresh,
        rangesTouch: old && fresh ? old.low <= fresh.high && fresh.low <= old.high : null,
        limit: n.min ? `>= ${n.min(cell.preset)}` : n.max ? `<= ${n.max(cell.preset)}` : null,
        met: decides(cell.kind, cell.preset, n.key) ? limitMet(n, cell.preset, fresh?.median) : null,
        ...(decides(cell.kind, cell.preset, n.key) ? {} : { forComparison: limitMet(n, cell.preset, fresh?.median) }),
        kept: n.min || n.max ? values.filter((v) => limitMet(n, cell.preset, v)).length : null,
        verdict: verdict(n, cell.preset, values),
      };
    });
    return { kind: cell.kind, preset: cell.preset, asked: cell.asked, shown: [...cell.shown].sort(), numbers };
  });
  const differences = machineDifferences(machines.old, machines.new);
  return { comparable: differences.length === 0, differences, missing, machines, rows, firstViews: firstViews(rows) };
}

/** @param {any} result @param {string} [opening] @param {{set?: string, built?: Record<string, any>}} [look] */
export function toMarkdown(result, opening = "", { set = "site", built = {} } = {}) {
  const list = set === "projects";
  const part = /^products-(\d)$/.exec(set)?.[1];
  const measured = list ? "product list with the new look off (old) and on (new)" : `${part ? `product pages and contact (part ${part} of 4), ` : ""}old and new state`;
  const lines = [`## Speed, ${measured}${opening ? `, 3D opening ${opening}` : ""}`, ""];
  if (opening === "on") {
    lines.push("This machine has no graphics card. The site then shows its plain page: the 3D file is not fetched and no scene runs.",
      "These numbers say nothing about the speed of the 3D scene. That needs a machine with a graphics card.", "");
  }
  for (const state of STATES) if (built[state]) lines.push(`Built with (${state}): ${Object.entries(built[state]).map(([name, value]) => `${name}=${value}`).join(", ")}`, "");
  if (list) {
    lines.push("One commit measured against itself: old = today's list, new = the new look.", "");
  }
  const m = result.machines.new;
  if (m) lines.push(`Machine: ${m.processor}, ${m.cores} cores, ${m.memoryMiB} MiB, ${m.system}, image ${m.image} ${m.imageVersion}`, "");
  if (!result.comparable) lines.push(`**NOT COMPARABLE**: ${result.differences.join("; ")}`, "");
  if (result.missing.length) lines.push(`**INCOMPLETE**: ${result.missing.join("; ")}`, "");
  const failed = failures(result);
  if (failed.length) lines.push(`**NOT MET OR NOT DECIDED** (new state): ${failed.join("; ")}`, "");
  if (result.firstViews.length) {
    const ms = (value) => (value === null ? "not measured" : `${value.toFixed(0)} ms`);
    lines.push("First view on the phone: the largest paint of the new state with the line really slowed down (applied) and calculated over HTTP/2 (http2); both have to be at most 2500 ms.", "",
      "| Page | First view | applied | http2 |", "|---|---|---|---|",
      ...result.firstViews.map((v) => `| ${v.asked} | ${v.state} | ${ms(v.applied)} | ${ms(v.http2)} |`), "",
      "The modelled largest paint on the phone assumes HTTP/1.1. It stands in the table below for comparison and decides nothing.", "");
  }
  lines.push("Median (smallest to largest). The limit is judged on the median of the new state. Kept: new runs within the limit. Sure: the median lies on this side of the limit with 95 % certainty.", "",
    "| Runs | Device | Page | Number | Old | New | Ranges touch | Limit | New state | Kept | Sure |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const row of result.rows) {
    const page = row.shown.every((s) => s === row.asked) ? row.asked : `${row.asked} (shown: ${row.shown.join(", ")})`;
    row.numbers.forEach((n) => {
      const { title, digits } = NUMBERS.find((x) => x.key === n.key);
      const show = (s) => (s ? `${s.median.toFixed(digits)} (${s.low.toFixed(digits)} to ${s.high.toFixed(digits)})` : "-");
      const touch = !result.comparable || n.rangesTouch === null ? "-" : n.rangesTouch ? "yes" : "no";
      lines.push(`| ${row.kind} | ${row.preset} | ${page} | ${title} | ${show(n.old)} | ${show(n.new)} | ${touch} | ${n.limit ?? "-"} | ${typeof n.forComparison === "boolean" ? `for comparison: ${n.forComparison ? "within" : "over"}` : n.met === null ? "-" : n.met ? "met" : "NOT MET"} | ${n.kept === null || !n.new ? "-" : `${n.kept} of ${n.new.count}`} | ${n.verdict} |`);
    });
  }
  return lines.join("\n") + "\n";
}

export function loadReports(root) {
  const reports = [];
  for (const state of STATES) {
    const dir = path.join(root, state);
    if (!existsSync(dir)) continue;
    for (const set of readdirSync(dir).sort()) {
      const kind = /^(modelled|applied|http2|taps)-\d+$/.exec(set)?.[1];
      const raw = path.join(dir, set, "raw");
      if (!kind || !existsSync(raw)) continue;
      for (const file of readdirSync(raw).sort()) {
        // lighthouse.mjs keeps a run that failed under "-failed" and its warm-up under "-warmup": evidence, not a number.
        if (!/(?<!-failed|-warmup)\.json$/.test(file)) continue;
        const report = JSON.parse(readFileSync(path.join(raw, file), "utf8"));
        reports.push({ state, kind, ...(kind === "taps" ? { preset: "mobile", ...report } : readReport(report)) });
      }
    }
  }
  return reports;
}

// ---- command line ---------------------------------------------------------
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

async function waitReady(url) {
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    try {
      if ((await fetch(url, { redirect: "manual" })).status < 500) return;
    } catch {}
  }
  throw new Error(`server not ready: ${url}`);
}

/** Waits for the word of this very process, not for an open port: another program could hold the port. */
const said = (child) => new Promise((done, failed) => {
  child.stdout.once("data", done);
  child.once("exit", (code) => failed(new Error(`speed-http2.mjs ended before it was ready (exit ${code})`)));
});

/** <dir>/applied-2 -> <dir>/modelled-2, null for any other name */
export const modelledBeside = (dir) =>
  /^applied-\d+$/.test(path.basename(dir)) ? path.join(path.dirname(dir), path.basename(dir).replace("applied", "modelled")) : null;

async function applied({ traced = false, http2 = false } = {}) {
  const plain = "http://localhost:4192";
  const base = http2 ? "https://localhost:4193" : plain;
  const out = path.resolve(arg("out"));
  const { routes } = SETS[SET];
  const turkish = [SETS[SET].turkish].flat();
  const sets = [{ raw: path.join(out, "raw"), routes, runs: Number(arg("runs", "1")), method: traced || http2 ? "simulate" : "devtools" }];
  const modelled = modelledBeside(out);
  if (modelled && existsSync(modelled)) sets.push({ raw: path.join(modelled, "raw"), routes: turkish, runs: 3, method: "simulate" });
  for (const { raw } of sets) mkdirSync(raw, { recursive: true });
  const server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-p", "4192"], { stdio: "ignore" });
  let front;
  try {
    await waitReady(`${plain}/tr`);
    if (http2) {
      front = spawn(process.execPath, [fileURLToPath(new URL("./speed-http2.mjs", import.meta.url)), "4193", "4192"], { stdio: ["ignore", "pipe", "inherit"] });
      await said(front);
    }
    for (const { raw, route, runs, method } of sets.flatMap((s) => s.routes.map((route) => ({ ...s, route })))) {
      const runOnce = (slot, attempt) => {
        const name = `${route.replace(/\W+/g, "") || "root"}-mobile-${slot}${attempt > 1 ? `-r${attempt - 1}` : ""}`;
        const file = path.join(raw, `${name}.json`);
        rmSync(file, { force: true });
        const args = ["--yes", `lighthouse@${LIGHTHOUSE_VERSION}`, `${base}${route}`, "--output=json", `--output-path=${file}`, `--throttling-method=${method}`,
          "--only-categories=performance,accessibility", "--quiet", `--chrome-flags=--headless=new --no-sandbox${http2 ? " --ignore-certificate-errors" : ""}`];
        if (traced) args.push("--save-assets");
        if (turkish.includes(route)) args.push(`--extra-headers=${JSON.stringify({ "Accept-Language": "tr" })}`);
        const { status } = spawnSync("npx", args, { stdio: ["ignore", "ignore", "inherit"], timeout: 180_000 });
        let report = null;
        try { report = JSON.parse(readFileSync(file, "utf8")); } catch {}
        if (status !== 0) {
          rmSync(file, { force: true });
          if (report) writeFileSync(path.join(raw, `${name}-failed.json`), JSON.stringify(report));
        }
        return status === 0 && !report ? { ok: false, retry: false, status, reason: "no report" } : classifyRun({ status, report });
      };
      measureCell({ runsPer: runs, runOnce, log: console.error, label: `${route} ${method}${http2 ? " http2" : ""}` });
    }
  } finally {
    front?.kill("SIGTERM");
    server.kill("SIGTERM");
  }
}

function runCompare() {
  const root = path.resolve(arg("root"));
  const out = path.resolve(arg("out", root));
  const kept = (state, name) => {
    const file = path.join(root, state, name);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  };
  const built = { old: kept("old", "built.json"), new: kept("new", "built.json") };
  const result = compare(loadReports(root), { old: kept("old", "machine.json"), new: kept("new", "machine.json") }, { modelled: Number(arg("runs", "9")), applied: Number(arg("applied-runs", "3")), taps: Number(arg("taps-runs", "3")), http2: Number(arg("http2-runs", "3")) }, pagesOf(SET));
  if (SET === "projects" && !(asExpected(built.old, "0") && asExpected(built.new, "1"))) {
    result.comparable = false;
    result.differences.push("the two states were not built with the new look off (old) and on (new)");
  }
  writeFileSync(path.join(out, "comparison.json"), JSON.stringify({ ...result, built }, null, 2) + "\n");
  const text = toMarkdown(result, arg("opening", ""), { set: SET, built });
  writeFileSync(path.join(out, "comparison.md"), text);
  console.log(text);
  process.exitCode = result.comparable && result.missing.length === 0 && failures(result).length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  if (command === "routes") console.log(SETS[SET].listed.join(","));
  else if (command === "machine") writeFileSync(path.resolve(arg("out")), JSON.stringify(machineOf(), null, 2) + "\n");
  else if (command === "applied") await applied();
  else if (command === "http2") await applied({ http2: true });
  else if (command === "traced") await applied({ traced: true });
  else if (command === "built") {
    const built = builtWith();
    writeFileSync(path.resolve(arg("out")), JSON.stringify(built, null, 2) + "\n");
    console.log(JSON.stringify(built));
    process.exitCode = asExpected(built, arg("expect")) ? 0 : 1;
  } else if (command === "compare") runCompare();
  else {
    console.error("speed-compare: routes | machine | applied | http2 | traced | built | compare");
    process.exitCode = 2;
  }
}
