#!/usr/bin/env node
/**
 * The reading of the full opening (YL-050, YL-089): what is read on the day, each with what must be seen. Nothing is
 * written or sent: GET requests, and two POSTs with an empty body, which an open intake refuses for its shape and a closed
 * one with 503. It takes over the address list of verify-switch.mjs and adds the forms in every language, the deletion
 * addresses, the intake and the health answers.
 *
 *   node scripts/opening-reading.mjs <origin> [--expect-sha <40-hex>]
 *
 * The health answers need the health secret in YULA_HEALTH_SECRET; it is sent to <origin> only and never printed. Without
 * it those rows are NOT READ, which is never green. Exit 0 all as expected, 1 a row differs, 3 nothing differs but a row
 * was not read, 64 wrong use. Panels, logs, the backup, the outside watch and a second network stay with a person.
 */
import { pathToFileURL } from "node:url";
import pages from "./opening-pages.json" with { type: "json" };
import { formatTable, LOCALES, verify } from "./verify-switch.mjs";

/** English has no prefix. */
const pageAt = (locale, path) => (locale === "en" ? path : `/${locale}${path}`);

/** Minutes a mail may wait before somebody has to look (docs/operations/job-alarms.md). */
export const WAITING_LIMIT = 30;

/** What differs in the answer of /api/health/jobs. */
export function jobProblems(json) {
  const { mail, purge } = json?.jobs ?? {};
  if (json?.ok !== true || !mail || !purge) return ["no ages of the jobs"];
  return [
    ...(mail.waiting === null || mail.waiting <= WAITING_LIMIT ? [] : [`a mail waits ${mail.waiting} minutes`]),
    ...(mail.held === null ? [] : ["a mail is held"]),
    ...(purge.overdue === null ? [] : ["a row is past its deletion date"]),
  ];
}

const row = (path, want, status, problems, location = "") => ({ check: { path, status: want }, status, location, problems });

async function ask(origin, path, headers, fetchImpl, body) {
  try {
    const answer = await fetchImpl(new URL(path, origin), { method: body === undefined ? "GET" : "POST", body, redirect: "manual", headers: { "accept-language": "tr", ...headers }, signal: AbortSignal.timeout(20_000) });
    return { status: answer.status, location: answer.headers.get("location") ?? "", body: await answer.text() };
  } catch (error) {
    return { status: "ERR", location: "", body: "", failed: error instanceof Error ? error.name : "unknown" };
  }
}

/** Every form in every language, and the address that only leads away. */
export async function readForms(origin, { fetchImpl = fetch } = {}) {
  const rows = [];
  for (const locale of LOCALES) {
    for (const { path } of pages.forms) {
      const at = pageAt(locale, path);
      const got = await ask(origin, at, { accept: "text/html" }, fetchImpl);
      const problems = got.failed ? [`request failed: ${got.failed}`] : [
        ...(got.status === 200 ? [] : [`status ${got.status} != 200`]),
        ...(got.body.includes(`<html lang="${locale}"`) ? [] : [`no <html lang="${locale}">`]),
        ...(/<form[\s>]/.test(got.body) ? [] : ["no form"]),
      ];
      rows.push(row(at, 200, got.status, problems));
    }
    const at = pageAt(locale, pages.away.path);
    const got = await ask(origin, at, {}, fetchImpl);
    const problems = got.status === 308 && got.location === pages.away.location ? [] : [`want 308 to ${pages.away.location}`];
    rows.push(row(at, 308, got.status, problems, got.location));
  }
  return rows;
}

/** Whether the server takes what a form sends. The page can show a form while the server's switch is off. */
export async function readIntake(origin, { fetchImpl = fetch } = {}) {
  const rows = [];
  for (const purpose of ["lead", "data_request"]) {
    const path = `/api/challenge?purpose=${purpose}`;
    const got = await ask(origin, path, {}, fetchImpl);
    rows.push(row(path, 200, got.status, got.status === 200 ? [] : ["the check against robots is off"]));
  }
  for (const path of ["/api/leads", "/api/data-request"]) {
    const got = await ask(origin, path, { "content-type": "application/json", "sec-fetch-site": "same-origin" }, fetchImpl, "{}");
    rows.push(row(path, 400, got.status, got.status === 400 ? [] : [got.status === 503 ? "the intake is closed" : "want 400, the empty body refused"]));
  }
  return rows;
}

/** The two answers behind the health secret: the database, and the ages of the timed jobs. */
export async function readHealth(origin, secret, { fetchImpl = fetch } = {}) {
  const rows = [];
  for (const [path, judge] of [["/api/health/deep", (json) => (json?.ok === true ? [] : ["the database does not answer"])], ["/api/health/jobs", jobProblems]]) {
    const got = await ask(origin, path, { authorization: `Bearer ${secret}` }, fetchImpl);
    let json;
    try {
      json = JSON.parse(got.body);
    } catch {
      json = undefined;
    }
    const problems = got.failed ? [`request failed: ${got.failed}`] : [...(got.status === 200 ? [] : [`status ${got.status}${json?.status ? ` ${json.status}` : ""}`]), ...judge(json)];
    rows.push(row(path, 200, got.status, problems));
  }
  return rows;
}

async function main(argv) {
  const [origin, flag, sha, ...more] = argv;
  if (!origin || !/^https?:\/\/[^/?#]+\/?$/.test(origin) || more.length || (flag !== undefined && (flag !== "--expect-sha" || !/^[0-9a-f]{40}$/.test(sha ?? "")))) {
    console.error("usage: node scripts/opening-reading.mjs <origin> [--expect-sha <40-hex>]");
    return 64;
  }
  const secret = process.env.YULA_HEALTH_SECRET;
  const rows = [...await verify(origin, { expectSha: sha }), ...await readForms(origin), ...await readIntake(origin), ...(secret ? await readHealth(origin, secret) : [])];
  console.log(formatTable(rows));
  if (rows.some((one) => one.problems.length)) return 1;
  if (secret) return 0;
  console.log("NOT READ: /api/health/deep and /api/health/jobs (YULA_HEALTH_SECRET is not set)");
  return 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
