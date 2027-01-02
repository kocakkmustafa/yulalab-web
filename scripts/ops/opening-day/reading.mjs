#!/usr/bin/env node
/**
 * One walk of every address of the opening day, with a report (YL-050, 086, 087, 088, 089). docs/operations/opening-day.md
 * It joins what opening-reading.mjs and verify-switch.mjs already ask, and adds every page of the sitemap in every language,
 * the page a link in our mails leads to, and the ages of the timed jobs as the alarm judges them (job-alarm.mjs).
 * No form is sent and no link of a mail is used: GET, and two POSTs with an empty body that the site refuses for its shape.
 *
 *   node scripts/ops/opening-day/reading.mjs <origin> --expect-sha <40-hex> [--out <report.md>] [--live]
 *
 * An address on this computer needs nothing more. One of our own names is asked only with --live; any other address never.
 * YULA_HEALTH_SECRET opens the ages of the jobs; it goes to <origin> only and is never printed. Without it they are NOT READ.
 * After a move the old host can still answer for a while (verify-switch.mjs). Such a row is neither red nor green: the walk is not
 * decided, and the health secret is then not sent at all. Only a server error of the new host is red also then.
 * Exit 0 all as expected, 1 a row differs, 3 not decided or something was not read, 64 wrong use.
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readForms, readHealth, readIntake } from "../../opening-reading.mjs";
import { isOldHost, isOwnName, LOCALES, verify } from "../../verify-switch.mjs";
import { siteStates } from "../job-alarm.mjs";

/** What one walk is made of, and the rows of the plan each part speaks for. */
export const GROUPS = {
  addresses: { title: "Critical addresses, headers, version", rows: "YL-050, YL-086" },
  pages: { title: "Every page of the sitemap, 14 languages", rows: "YL-086, YL-088" },
  forms: { title: "Contact, consulting and studio form, 14 languages", rows: "YL-086, YL-087" },
  deletion: { title: "Deletion requests, 3 products x 14 languages", rows: "YL-087" },
  link: { title: "The page a link in our mails leads to, 14 languages", rows: "YL-087" },
  intake: { title: "The server takes what a form sends", rows: "YL-086, YL-087" },
  jobs: { title: "Database, mail and deletion", rows: "YL-077, YL-089" },
};
/** What no address answers: it stays with a person, and no report of this tool is green about it. */
export const BY_HAND = [
  "the same walk from a second network",
  "the panel of the host: errors, processor limit, requests and quota of the day",
  "the log of the mail timer and of the deletion timer",
  "the last backup and its age",
  "one real message, one real deletion request and the mails they bring",
  "the 3D opening in a browser with a graphics card, and the four tasks",
];

/**
 * @typedef {{ path: string, want: string, got: string, problems: string[], oldHost?: boolean }} Row
 * @typedef {{ id: string, rows: Row[], notRead?: string }} Group
 * @typedef {{ fetchImpl?: typeof fetch, expectSha?: string, secret?: string }} ReadOptions
 */

/** Null when this address may be asked, otherwise the reason. @param {string} origin @param {boolean} [live] */
export function refusal(origin, live = false) {
  if (/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/?$/.test(origin)) return null;
  if (!isOwnName(origin)) return "only this computer or one of our own names, with https and nothing after the name";
  return live ? null : "this is a live address: say so with --live";
}

const at = (/** @type {string} */ locale, /** @type {string} */ path) => (locale === "en" ? path : path === "/" ? `/${locale}` : `/${locale}${path}`);

/** @param {string} origin @param {string} path @param {typeof fetch} fetchImpl */
async function get(origin, path, fetchImpl, headers = {}) {
  try {
    const answer = await fetchImpl(new URL(path, origin), { redirect: "manual", headers: { accept: "text/html", "accept-language": "tr", ...headers }, signal: AbortSignal.timeout(20_000) });
    return { status: String(answer.status), headers: answer.headers, body: await answer.text() };
  } catch (error) {
    return { status: "ERR", headers: new Headers(), body: "", failed: `request failed: ${error instanceof Error ? error.name : "unknown"}` };
  }
}

/** A few at a time, in order. @template T, R @param {readonly T[]} all @param {(one: T) => Promise<R>} work @returns {Promise<R[]>} */
async function several(all, work, width = 6) {
  /** @type {R[]} */
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    for (let i = next++; i < all.length; i = next++) out[i] = await work(all[i]);
  }));
  return out;
}

/** The pages of the sitemap by language, each without its language. @param {string} xml */
export function pagesOf(xml) {
  /** @type {Map<string, Set<string>>} */
  const found = new Map(LOCALES.map((locale) => [locale, new Set()]));
  for (const [, address] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const { pathname } = new URL(address);
    const locale = LOCALES.find((one) => pathname === `/${one}` || pathname.startsWith(`/${one}/`)) ?? "en";
    found.get(locale)?.add(locale === "en" ? pathname : pathname.slice(locale.length + 1) || "/");
  }
  return found;
}

/** Every page opens in its language, and no language has a page less than the others. @param {string} origin @returns {Promise<Row[]>} */
export async function readPages(origin, { fetchImpl = fetch } = {}) {
  const map = await get(origin, "/sitemap.xml", fetchImpl);
  // Its list would be that of the old site.
  if (isOldHost(map.headers)) return [{ path: "/sitemap.xml", want: "200", got: map.status, problems: [] }];
  const pages = pagesOf(map.body);
  const all = [...new Set([...pages.values()].flatMap((one) => [...one]))].sort();
  const problems = map.failed ? [map.failed] : [
    ...(map.status === "200" ? [] : [`status ${map.status} != 200`]),
    ...(all.length > 20 ? [] : [`only ${all.length} pages`]),
    ...[...pages].flatMap(([locale, own]) => all.filter((path) => !own.has(path)).map((path) => `${locale} lacks ${path}`)).slice(0, 5),
  ];
  const rows = await several([...pages].flatMap(([locale, own]) => [...own].map((path) => ({ locale, path }))), async ({ locale, path }) => {
    const got = await get(origin, at(locale, path), fetchImpl);
    return { path: at(locale, path), want: "200", got: got.status, problems: got.failed ? [got.failed] : [
      ...(got.status === "200" ? [] : [`status ${got.status} != 200`]),
      ...(got.body.includes(`<html lang="${locale}"`) ? [] : [`no <html lang="${locale}">`]),
      ...(/<h1[\s>]/.test(got.body) ? [] : ["no heading"]),
    ] };
  });
  return [{ path: "/sitemap.xml", want: "200", got: map.status, problems }, ...rows];
}

/** The page behind the link of a proof mail, opened without a link: it must be there, and neither kept nor found by a search. @param {string} origin @returns {Promise<Row[]>} */
export function readLinkPages(origin, { fetchImpl = fetch } = {}) {
  return several(LOCALES, async (locale) => {
    const path = at(locale, "/data-request/verify");
    const got = await get(origin, path, fetchImpl);
    const says = (/** @type {string} */ name, /** @type {string} */ word) => (got.headers.get(name) ?? "").includes(word) ? [] : [`${name} lacks ${word}`];
    return { path, want: "200", got: got.status, problems: got.failed ? [got.failed] : [
      ...(got.status === "200" ? [] : [`status ${got.status} != 200`]),
      ...(got.body.includes(`<html lang="${locale}"`) ? [] : [`no <html lang="${locale}">`]),
      ...says("cache-control", "no-store"), ...says("x-robots-tag", "noindex"), ...says("referrer-policy", "no-referrer"),
    ] };
  });
}

/** The same states as the alarm, so that the reading and the alarm can never disagree about what is late. @param {string} origin @param {string} secret @returns {Promise<Row>} */
export async function readAlarmView(origin, secret, { fetchImpl = fetch } = {}) {
  const got = await get(origin, "/api/health/jobs", fetchImpl, { authorization: `Bearer ${secret}`, accept: "application/json" });
  let answer = null;
  try {
    answer = got.status === "200" ? JSON.parse(got.body) : null;
  } catch { /* no usable answer, which siteStates says itself */ }
  const problems = siteStates(answer).filter(({ state }) => state === "bad").map(({ key, detail }) => `alarm "${key}": ${detail}`);
  return { path: "/api/health/jobs, as the alarm judges it", want: "200", got: got.status, problems };
}

/**
 * One part of the walk; its rows that the old host answered are marked. Each part asks an address once, so the mark is of that answer.
 * @param {string} origin @param {typeof fetch} fetchImpl @param {(fetchImpl: typeof fetch) => Promise<Row[]>} read @returns {Promise<Row[]>}
 */
async function marked(origin, fetchImpl, read) {
  const old = new Set();
  const rows = await read(async (input, init) => {
    const answer = await fetchImpl(input, init);
    if (isOldHost(answer.headers)) old.add(String(input));
    return answer;
  });
  return rows.map((row) => old.has(new URL(row.path.split(", ")[0], origin).href) ? { ...row, oldHost: true } : row);
}

/** The whole walk. @param {string} origin @param {ReadOptions} [options] @returns {Promise<Group[]>} */
export async function readDay(origin, { fetchImpl = fetch, expectSha, secret } = {}) {
  const plain = (/** @type {{ check: { path: string, status: number }, status: number | string, problems: string[], oldHost?: boolean }[]} */ rows) =>
    rows.map(({ check, status, problems, oldHost }) => ({ path: check.path, want: String(check.status), got: String(status), problems, ...(oldHost ? { oldHost } : {}) }));
  const part = (/** @type {(fetchImpl: typeof fetch) => Promise<Row[]>} */ read) => marked(origin, fetchImpl, read);
  const addresses = plain(await verify(origin, { fetchImpl, expectSha }));
  const [pages, forms, link, intake] = await Promise.all([
    part((ask) => readPages(origin, { fetchImpl: ask })), part((ask) => readForms(origin, { fetchImpl: ask }).then(plain)),
    part((ask) => readLinkPages(origin, { fetchImpl: ask })), part((ask) => readIntake(origin, { fetchImpl: ask }).then(plain)),
  ]);
  const deletes = (/** @type {Row} */ { path }) => path.includes("/delete-account/");
  const old = [addresses, pages, forms, link, intake].flat().some(({ oldHost }) => oldHost);
  const notRead = old ? "the old host still answers" : secret ? undefined : "YULA_HEALTH_SECRET is not set";
  // Of the two health rows only the database: the jobs are judged by the alarm's own limits and by nothing else.
  const jobs = notRead || !secret ? [] : [
    ...await part((ask) => readHealth(origin, secret, { fetchImpl: ask }).then((rows) => plain(rows).filter(({ path }) => path === "/api/health/deep"))),
    ...await part(async (ask) => [await readAlarmView(origin, secret, { fetchImpl: ask })]),
  ];
  return [
    { id: "addresses", rows: addresses }, { id: "pages", rows: pages }, { id: "forms", rows: forms.filter((one) => !deletes(one)) },
    { id: "deletion", rows: forms.filter(deletes) }, { id: "link", rows: link }, { id: "intake", rows: intake },
    { id: "jobs", rows: jobs, ...(notRead ? { notRead } : {}) },
  ];
}

/**
 * Red wins over not read, and a part without a row was not read. While the old host answers, a row that differs at the new one can
 * still be on its way (the version before, no answer yet): named, but only a server error is red then. @param {Group[]} groups
 */
export function verdict(groups) {
  const red = groups.flatMap(({ id, rows }) => rows.filter(({ problems, oldHost }) => problems.length && !oldHost).map((row) => ({ group: id, ...row })));
  const notRead = Object.keys(GROUPS).filter((id) => !groups.some((one) => one.id === id && one.rows.length && !one.notRead));
  const oldHost = groups.flatMap(({ rows }) => rows.filter((row) => row.oldHost).map(({ path }) => path));
  const failed = red.some(({ got }) => Number(got) >= 500);
  return { result: failed || (red.length && !oldHost.length) ? "red" : oldHost.length ? "old host" : notRead.length ? "not read" : "green", red, notRead, oldHost };
}
export const EXIT = { green: 0, red: 1, "old host": 3, "not read": 3 };

const cell = (/** @type {string} */ text) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");
/** @param {Group[]} groups @param {{ origin: string, commit?: string, at: string }} about */
export function report(groups, { origin, commit, at: when }) {
  const { result, red, oldHost } = verdict(groups);
  return [
    `# Opening day, one walk: ${result === "old host" ? "NOT DECIDED" : result.toUpperCase()}`,
    `${origin}, commit ${commit ?? "not stated"}, ${when}. No form was sent.`,
    ["| Part | Rows of the plan | Asked | As expected |", "| --- | --- | --- | --- |",
      ...groups.map(({ id, rows, notRead }) => `| ${GROUPS[/** @type {keyof typeof GROUPS} */ (id)].title} | ${GROUPS[/** @type {keyof typeof GROUPS} */ (id)].rows} | ${rows.length} | ${notRead ? `NOT READ: ${notRead}` : rows.filter((row) => !row.problems.length && !row.oldHost).length} |`)].join("\n"),
    ...(oldHost.length ? [`## Answered by the old host: ${oldHost.length}\n\nThey say nothing about the new one and are no reason for a way back. Ask later, or from another network.\n\n${oldHost.slice(0, 20).map((path) => `- ${path}`).join("\n")}`] : []),
    ...(red.length ? [[result === "red" ? "## Red" : "## Differs at the new host, not decided yet", "", "| Address | Want | Got | What differs |", "| --- | --- | --- | --- |", ...red.map((one) => `| ${cell(one.path)} | ${one.want} | ${one.got} | ${cell(one.problems.join("; "))} |`)].join("\n")] : []),
    `## Not asked here, by a person\n\n${BY_HAND.map((one) => `- ${one}`).join("\n")}`,
  ].join("\n\n") + "\n";
}

async function main() {
  const usage = "usage: node scripts/ops/opening-day/reading.mjs <origin> --expect-sha <40-hex> [--out <report.md>] [--live]";
  let given;
  try {
    given = parseArgs({ allowPositionals: true, options: { "expect-sha": { type: "string" }, out: { type: "string" }, live: { type: "boolean" } } });
  } catch {
    console.error(usage);
    return 64;
  }
  const { values, positionals: [origin, ...more] } = given;
  const commit = values["expect-sha"];
  const no = origin && refusal(origin, values.live);
  if (!origin || more.length || no || !/^[0-9a-f]{40}$/.test(commit ?? "")) {
    console.error(no || usage);
    return 64;
  }
  const groups = await readDay(origin, { expectSha: commit, secret: process.env.YULA_HEALTH_SECRET });
  const text = report(groups, { origin, commit, at: new Date().toISOString() });
  if (values.out) writeFileSync(values.out, text);
  console.log(text);
  return EXIT[/** @type {keyof typeof EXIT} */ (verdict(groups).result)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((code) => { process.exitCode = code; });
