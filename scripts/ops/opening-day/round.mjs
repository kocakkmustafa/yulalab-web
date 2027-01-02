#!/usr/bin/env node
/**
 * The 72 hours after the opening as one command (YL-089, with YL-050 and YL-077): the walk of reading.mjs, which holds the
 * states of the alarm too, after 15 minutes, 1, 6, 24 and 72 hours, always on the same commit. docs/operations/opening-day.md
 *
 *   node scripts/ops/opening-day/round.mjs <origin> --expect-sha <40-hex> --record <file.json> [--from <time>] [--once] [--live]
 *
 * It stays until the end. Every reading is written down at once, so after an interruption the same command goes on where the
 * record stands. --once: only the reading that is due now, then it ends. --from: when the version went out (with its zone,
 * 2027-02-01T10:00:00+03:00), for the first start only; without it the clock starts now.
 *
 * A red reading ends the round: after a repair, which is another version, a new record begins at zero. A row without any answer
 * is asked once more after two minutes; a wrong answer is never asked away. A reading that came too late was not taken.
 * While the old host still answers, nothing is decided: the reading is asked again every five minutes as long as it may be late.
 * Exit 0 clean (with --once: this reading is green), 1 red, 3 not complete, not decided or not read, 64 wrong use.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { BY_HAND, EXIT, GROUPS, readDay, refusal, verdict } from "./reading.mjs";

const MINUTE = 60_000;
/** Minutes after the start. `late`: how much later it may still be taken. */
export const READINGS = [
  { name: "15 min", after: 15, late: 15 }, { name: "1 h", after: 60, late: 30 }, { name: "6 h", after: 360, late: 90 },
  { name: "24 h", after: 1440, late: 360 }, { name: "72 h", after: 4320, late: 1440 },
];
export const AGAIN_MINUTES = 2;
export const OLD_HOST_MINUTES = 5;

/**
 * @typedef {{ name: string, at: string, result: string, asked: number, red: string[], notRead: string[], again?: string[] }} Reading
 * @typedef {{ origin: string, commit: string, start: string, readings: Reading[], oldHost?: { name: string, at: string, rows: number }[] }} Round
 */

/** What the record says now. @param {Round} record @param {Date} now */
export function stateOf(record, now) {
  const since = (+now - +new Date(record.start)) / MINUTE;
  const taken = new Map(record.readings.map((one) => [one.name, one]));
  const red = record.readings.find(({ result }) => result === "red");
  const missed = READINGS.filter(({ name, after, late }) => !taken.has(name) && since > after + late).map(({ name }) => name);
  const answered = (/** @type {string} */ name) => record.oldHost?.some((one) => one.name === name) ? `${name} (the old host answered)` : name;
  const open = READINGS.filter(({ name }) => !taken.has(name) && !missed.includes(name));
  const unread = record.readings.filter(({ result }) => result === "not read").map(({ name }) => name);
  const next = red ? undefined : open[0];
  const gaps = [...(missed.length ? [`not taken: ${missed.map(answered).join(", ")}`] : []), ...(unread.length ? [`not read whole: ${unread.join(", ")}`] : [])];
  const says = red ? `RED at ${red.name}. After the repair a new round begins, with a new record.`
    : next ? `RUNNING, next ${next.name} at ${new Date(+new Date(record.start) + next.after * MINUTE).toISOString()}${gaps.length ? `; ${gaps.join("; ")}` : ""}`
      : gaps.length ? `NOT COMPLETE, ${gaps.join("; ")}` : "72 CLEAN HOURS, as far as an address can say";
  return { says, next, due: Boolean(next && since >= next.after), over: !next, exit: red ? 1 : next || gaps.length ? 3 : 0 };
}

/** @param {Round} record @param {Date} now */
export function roundReport(record, now) {
  return [
    `# The 72 hours: ${stateOf(record, now).says}`,
    `${record.origin}, commit ${record.commit}, since ${record.start}.`,
    ["| Reading | Taken | Result | Asked | What |", "| --- | --- | --- | --- | --- |", ...READINGS.map(({ name }) => {
      const one = record.readings.find((reading) => reading.name === name);
      const what = one && [...one.red, ...one.notRead.map((id) => `not read: ${GROUPS[/** @type {keyof typeof GROUPS} */ (id)].title}`), ...(one.again ?? []).map((path) => `answered only when asked again: ${path}`)];
      return one ? `| ${name} | ${one.at} | ${one.result} | ${one.asked} | ${what?.join("; ").replaceAll("|", "\\|") || "-"} |` : `| ${name} | - | - | - | ${record.oldHost?.filter((old) => old.name === name).map(({ at, rows }) => `${at}: ${rows} answers of the old host`).join("; ") || "-"} |`;
    })].join("\n"),
    `## At every reading, by a person\n\n${BY_HAND.map((one) => `- ${one}`).join("\n")}`,
  ].join("\n\n") + "\n";
}

/** @param {{ origin: string, commit: string, file: string, from?: string, once?: boolean, secret?: string, fetchImpl?: typeof fetch,
 *   now?: () => Date, sleep?: (ms: number) => Promise<unknown>, say?: (line: string) => void, read?: typeof readDay }} options @returns {Promise<number>} */
export async function runRound({ origin, commit, file, from, once = false, secret, fetchImpl = fetch, now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), say = console.log, read = readDay }) {
  /** @type {Round} */
  const record = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { origin, commit, start: (from ? new Date(from) : now()).toISOString(), readings: [] };
  if (record.origin !== origin || record.commit !== commit || (from && +new Date(from) !== +new Date(record.start))) {
    say("this record belongs to another address, commit or start: another version begins a new record");
    return 64;
  }
  const keep = () => {
    writeFileSync(`${file}.part`, JSON.stringify(record, null, 2));
    renameSync(`${file}.part`, file);
    writeFileSync(`${file.replace(/\.json$/, "")}.md`, roundReport(record, now()));
  };
  keep();
  for (;;) {
    const state = stateOf(record, now());
    if (state.over || (once && !state.due)) {
      keep();
      say(state.says);
      return state.exit;
    }
    if (!state.due) {
      say(state.says);
      // In short steps by the clock of the computer: one that slept must not add its sleep to the wait.
      while (!stateOf(record, now()).due && stateOf(record, now()).next === state.next) await sleep(MINUTE);
      continue;
    }
    const begun = now();
    const ask = () => read(origin, { expectSha: commit, secret, fetchImpl });
    const { name } = /** @type {{ name: string }} */ (state.next);
    let groups = await ask();
    /** @type {string[]} */
    let again = [];
    const first = verdict(groups);
    // Only broken lines are asked once more: with one wrong answer beside them the reading is red already.
    if (first.result === "red" && first.red.every(({ got }) => got === "ERR")) {
      await sleep(AGAIN_MINUTES * MINUTE);
      groups = await ask();
      again = first.red.map(({ path }) => path);
    }
    const { result, red, notRead, oldHost } = verdict(groups);
    if (result === "old host") {
      // No reading: it stays open, and is missed only when its time is over.
      (record.oldHost ??= []).push({ name, at: begun.toISOString(), rows: oldHost.length });
      keep();
      say(`${name}: NOT DECIDED, ${oldHost.length} answers of the old host. No reason for a way back${red.length ? `; differs at the new one: ${red.slice(0, 5).map(({ path }) => path).join(", ")}` : ""}`);
      if (once) return EXIT[result];
      await sleep(OLD_HOST_MINUTES * MINUTE);
      continue;
    }
    record.readings.push({ name, at: begun.toISOString(), result, asked: groups.reduce((sum, { rows }) => sum + rows.length, 0), red: red.map(({ path, problems }) => `${path}: ${problems.join(", ")}`), notRead, ...(again.length ? { again } : {}) });
    keep();
    say(`${name}: ${result}${red.length ? `, ${red.length} rows: ${red.slice(0, 5).map(({ path, problems }) => `${path}: ${problems.join(", ")}`).join("; ")}` : ""}`);
    if (once) return EXIT[/** @type {keyof typeof EXIT} */ (result)];
  }
}

async function main() {
  const usage = "usage: node scripts/ops/opening-day/round.mjs <origin> --expect-sha <40-hex> --record <file.json> [--from <time with its zone>] [--once] [--live]";
  let given;
  try {
    given = parseArgs({ allowPositionals: true, options: { "expect-sha": { type: "string" }, record: { type: "string" }, from: { type: "string" }, once: { type: "boolean" }, live: { type: "boolean" } } });
  } catch {
    console.error(usage);
    return 64;
  }
  const { values, positionals: [origin, ...more] } = given;
  const { "expect-sha": commit, record: file, from, once, live } = values;
  const no = origin && refusal(origin, live);
  const time = !from || (/T.*(?:Z|[+-]\d\d:\d\d)$/.test(from) && +new Date(from) <= Date.now());
  if (!origin || more.length || no || !commit || !/^[0-9a-f]{40}$/.test(commit) || !file?.endsWith(".json") || !time) {
    console.error(no || usage);
    return 64;
  }
  return runRound({ origin, commit, file, from, once, secret: process.env.YULA_HEALTH_SECRET });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((code) => { process.exitCode = code; });
