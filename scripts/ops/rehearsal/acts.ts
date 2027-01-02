/**
 * YL-080: five acts of the opening rehearsal (docs/operations/opening-rehearsal.md); the two about mail are in mail-acts.ts. Each gets a day of its own and
 * says what it read; what is red is decided in record.ts. Without a browser the steps of a page are left out: only the
 * narrow test does that, the command always has one.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Browser } from "@playwright/test";
import { VERIFICATION_COPY } from "../../../src/data/verification-copy";
import { type Locale, SUPPORTED_LOCALES } from "../../../src/i18n/locales";
import { ALARM_REPO, FakeGithub, SITE_REPO, TOKENS } from "../../../tests/helpers/fake-github";
import { runAlarm } from "../job-alarm.mjs";
import { SELF } from "../job-heartbeat.mjs";
import { madeUpAddress, wait } from "../load/driver";
import { byRecoveryPage } from "../load/stand";
import type { Mail } from "./mailbox";
import { type Act, check, type Check, emptyRow, judgeCount, judgePaths, PATHS, type PathRow } from "./record";
import {
  type Day, fillLead, HEALTH_SECRET, HIDDEN, type Kind, linkIn, openPerson, pagePath, type Person, pressSend, readLeadAnswer, SITE, STAFF, tokenIn,
} from "./stage";
import { CLOSED, halfSetsOf } from "./switches";

const ROOT = path.resolve(import.meta.dirname, "../../..");
type Texts = { leadForm: { errors: { closed: string } }; accountDeletion: { sentTitle: string; errors: { closed: string } }; studio: { form: { errors: { closed: string }; closedTitle: string } } };
const texts = new Map<string, Texts>();
export const textsOf = (locale: string): Texts => {
  if (!texts.has(locale)) texts.set(locale, JSON.parse(readFileSync(path.join(ROOT, `messages/${locale}.json`), "utf8")) as Texts);
  return texts.get(locale)!;
};
/** The three languages of the business forms and of closing: Turkish, English, and one written from the right. */
export const THREE = ["tr", "en", "ar"] as const;
/** What went wrong, with the last things the browser waited for: "timeout" alone does not say which button it was. */
export const reason = (error: unknown) => {
  // eslint-disable-next-line no-control-regex
  const lines = (error instanceof Error ? error.message : String(error)).replace(/\u001b\[[0-9;]*m/g, "").split("\n").map((line) => line.replace(/^[\s-]+/, "").trim()).filter((line) => line && !/^=+|^Call log/.test(line));
  return [...lines.slice(0, 2), ...lines.slice(2).slice(-3)].join(" > ").slice(0, 600);
};

export type Notes = Pick<Act, "checks" | "counts" | "lines" | "notMeasured">;
export const notes = (): Notes => ({ checks: [], counts: {}, lines: [] });
export async function counted(day: Day, into: Notes, at: string, options?: { moving?: boolean }) {
  const count = await day.count();
  into.counts[at] = count;
  into.checks.push(...judgeCount(at, count, options));
}
/** The stand-in of the narrow test has no work after an answer; the built site never says this. */
export const STAND_IN = /mail run after a verified data request could not start/;
/** After every act: nothing tried to leave, only its own sender was asked, and the site reported no error of its own beyond the ones the act makes. */
export function quiet(day: Day, into: Notes, expected: RegExp = STAND_IN, { oneSender = true } = {}) {
  const boxes = Object.values(day.boxes);
  for (const one of boxes) {
    if (one === day.box || (one === day.otherBox && !oneSender)) continue;
    into.checks.push(check(`another sender (${one.sender}) was never asked`, one.asked() === 0, one.asked()));
  }
  const unread = boxes.reduce((sum, one) => sum + one.unread(), 0);
  into.checks.push(check("the pretended senders could read everything they got", unread === 0, `${unread} not`));
  const open = day.log().filter((line) => line.endsWith(HIDDEN)).length;
  into.checks.push(check("no key, address or word of the sender in the log of the site", open === 0, `${open} lines`));
  into.checks.push(check("nothing tried to leave this computer", day.blocked() === 0, day.blocked()));
  into.checks.push(check("no page asked another address", day.elsewhere.length === 0, [...new Set(day.elsewhere)].join(", ") || "none"));
  const errors = day.log().filter((line) => /error|fail|refus|fault|misconfigured|aborted|could not|exhausted|waited|held|expired|lost/i.test(line) && !expected.test(line));
  into.checks.push(check("no error in the log of the site", errors.length === 0, errors.slice(0, 5).join(" || ") || "none"));
}

/** Minutes pass by moving the mark of the started mails, not the clock. */
export const minutesPass = (day: Day, minutes: number) =>
  day.database.admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 minute' * $1 WHERE delivered_at IS NULL", [minutes]);

export const byHand = (day: Day, what: Parameters<typeof byRecoveryPage>[2], id: string) => byRecoveryPage(day.database.mail, day.on.YULA_DATABASE_SCHEMA, what, [id]);

type Run = { status: number; body: Record<string, unknown> };
export async function run(day: Day): Promise<Run> {
  const { status, body } = await day.mailRun();
  return { status, body: body ? JSON.parse(body) as Record<string, unknown> : {} };
}
export const says = ({ status, body }: Run) => `${status}: ${["delivered", "transient", "failed", "uncertain", "held", "retrying", "remaining"].map((name) => `${name} ${String(body[name])}`).join(", ")}`;

/**
 * The Workers runtime says `Network connection lost.` both for a mail that never left and for one cut off after sending, and
 * Google's address closed is exactly that. There the mail that was tried stays held until a person settles it
 * (docs/operations/mail-recovery.md). SendGrid's 503 is a clear "not taken", and Node names a connection that never was.
 */
export const staysHeld = ({ worker, sender }: Pick<Day, "worker" | "sender">) => worker && sender === "google";

const emailOf = async (day: Day, id: string) => (await day.database.admin.query<{ email: string }>("SELECT email FROM data_requests WHERE id::text = $1", [id])).rows[0]?.email ?? "";
export const requestOf = async (day: Day, email: string) => (await day.database.admin.query<{ id: string; state: string; done: boolean; product: string; locale: string }>(
  "SELECT id::text, verification_state AS state, completed_at IS NOT NULL AS done, product, display_locale AS locale FROM data_requests WHERE email = $1", [email])).rows;
/** The one request of this person. Without it the act ends, and says what the site answered to the form. */
export async function theRequest(day: Pick<Day, "database" | "told">, email: string) {
  const rows = await requestOf(day as Day, email);
  if (rows.length !== 1) throw new Error(`${rows.length} requests stored for one person; the form was answered "${day.told.findLast(({ key }) => key === email)?.said ?? "nothing"}"`);
  return rows[0];
}
export const noteAbout = (id: string) => (mail: Mail) => mail.text.includes(`Talep numarası: ${id}`);

/** A proof mail in our own words of this language. */
const inWordsOf = (mail: Mail, locale: Locale) => mail.subject === VERIFICATION_COPY[locale].title && mail.text.includes(VERIFICATION_COPY[locale].intro);

/** One deletion request from its page to its end. Every cell is what was read; a difference is a fault of the row. */
async function walkDeletion(day: Day, browser: Browser, row: PathRow): Promise<void> {
  const locale = row.locale as Locale;
  const product = PATHS.find(({ id }) => id === row.product)!;
  const want = (ok: boolean, fault: string) => { if (!ok) row.faults.push(fault); };
  const email = `rehearsal-${row.product}-${locale.toLowerCase()}@example.com`;
  const person = await openPerson(browser, day, { locale, from: madeUpAddress(100 + row.nr) });
  const { page } = person;
  try {
    await person.open(row.start);
    want(await page.locator("html").getAttribute("lang") === locale, "the page is in another language");
    const box = page.locator(`[data-account-deletion-request][data-product="${row.product}"]`);
    row.target = await box.count() ? "/api/data-request, form on the page" : "";
    await box.locator("form button[type=submit]:not([disabled])").waitFor();
    await box.locator('[name="email"]').fill(email);
    await box.locator("form button[type=submit]").click();
    await box.locator("[data-account-deletion-sent] h3").waitFor({ timeout: 45_000 });
    row.accepted = await box.locator("[data-account-deletion-sent] h3").innerText();
    day.told.push({ key: email, said: "accepted" });
    want(row.accepted === textsOf(locale).accountDeletion.sentTitle, "the page thanks in another language");

    await day.mailRun();
    const mail = await day.waitForMail(({ to }) => to === email);
    if (!mail) throw new Error("no proof mail");
    // Google gets plain text, which names no language: it is read from the words.
    const mailLocale = day.sender !== "sendgrid" ? SUPPORTED_LOCALES.filter((one) => inWordsOf(mail, one)).join(" or ") || "no language of ours"
      : /<html[^>]* lang="([^"]+)"/.exec(mail.html)?.[1] ?? `template ${mail.template}`;
    row.mail = `${mail.to}, ${mailLocale}: ${mail.subject}`;
    want(mailLocale === locale && mail.subject === VERIFICATION_COPY[locale].title, "the proof mail is in another language");
    const link = linkIn(mail);
    row.link = link.replace(/#token=[0-9a-f]{104}$/, "#token");
    want(link.startsWith(`${SITE}/${locale}/data-request/verify#token=`), "the link leads elsewhere");
    if (day.sender !== "sendgrid") want(!mail.html && mail.text.split("#token=").length === 2, "the plain mail does not hold one link");
    else want(mail.html.includes(link), "the two parts of the mail hold different links");

    await person.go(link);
    want(await page.locator("html").getAttribute("lang") === locale, "the confirmation page is in another language");
    await page.locator("#verify").click();
    await page.locator('#status:not([aria-busy="true"]):not(:empty)').waitFor();
    row.confirmed = (await page.locator("#status").innerText()).trim();
    want(row.confirmed === VERIFICATION_COPY[locale].verified, "not confirmed");

    const record = await theRequest(day, email);
    const note = await day.waitForMail(noteAbout(record.id)); // By itself, without waiting for the timer.
    if (!note) throw new Error("no note to us");
    row.number = /Talep numarası: (\S+)/.exec(note.text)?.[1] ?? "";
    const said = /Ürün: (.+)/.exec(note.text)?.[1] ?? "";
    const language = /Sayfa dili: (\S+)/.exec(note.text)?.[1] ?? "";
    row.note = `${note.to}: ${said}, ${language}`;
    want(note.to === STAFF[row.product as "lifeos" | "motion"], "the note went to somebody else");
    want(said === product.noteSays && language === locale, "the note names another product or language");
    want(!note.text.includes(email), "the note shows the person's address");

    const done = await day.complete(row.number, row.product);
    row.action = `${done.status} ${done.body}`;
    want(done.status === 200 && done.body === '{"completed":true,"proof":true}', "the request could not be closed");
    const [after] = await requestOf(day, email);
    row.status = `${after.state}, ${after.done ? "closed" : "open"}, ${after.product}, ${after.locale}`;
    want(after.state === "verified" && after.done && after.product === row.product && after.locale === locale, "the record says something else");
    row.answer = `${day.mailTo(email).length - 1} mails by the site, our side writes by hand`;
    want(day.mailTo(email).length === 1, "the person got another mail");
  } catch (error) {
    row.faults.push(reason(error));
    await person.keep(`path ${row.nr} ${row.start}`);
  } finally {
    await person.close();
  }
}

/** Act 1: the 42 paths. */
export async function actPaths(day: Day, browser: Browser, rows: PathRow[]): Promise<Notes> {
  const into = day.notes;
  day.storeCompletionKey();
  day.front.show((await day.start()).address);
  for (const product of PATHS) for (const locale of SUPPORTED_LOCALES) {
    const row = emptyRow(rows.length + 1, product.id, locale, pagePath(locale, `/delete-account/${product.id}`));
    rows.push(row);
    if (product.form) {
      await walkDeletion(day, browser, row);
      continue;
    }
    const answer = await fetch(`${day.front.address}${row.start}`, { redirect: "manual", headers: { "cf-connecting-ip": madeUpAddress(100 + row.nr) } });
    row.target = `${answer.status} ${answer.headers.get("location") ?? "no address"}`;
    if (row.target !== "308 https://www.braavolabs.com/legal/account-deletion") row.faults.push("leads elsewhere");
  }
  await day.emptyQueue();
  into.checks.push(...judgePaths(rows));
  await counted(day, into, "at the end");
  quiet(day, into);
  return into;
}

const TOPICS = [
  { page: "/contact", intent: "product", productSlug: "ostinato", topic: "product" },
  { page: "/contact", intent: "studio", topic: "studio" },
  { page: "/contact", intent: "partnership", topic: "partnership" },
  { page: "/contact", intent: "press", topic: "press" },
  { page: "/contact", intent: "privacy", topic: "privacy" },
  { page: "/consulting", topic: "partnership" },
  { page: "/studio", topic: "studio" },
] as const;

/** A sent business form: its number on the page, in the record and in the note to us. */
async function leadArrived(day: Day, email: string, receipt: string, topic: string, locale: string): Promise<Check> {
  const { rows } = await day.database.admin.query<{ intent: string; locale: string }>("SELECT intent, display_locale AS locale FROM leads WHERE email = $1", [email]);
  await day.mailRun();
  const note = await day.waitForMail((mail) => mail.data.receiptId === receipt);
  const read = `${receipt}, record ${rows.map((row) => `${row.intent} ${row.locale}`).join(" + ") || "none"}, note ${note ? `${note.to}: ${String(note.data.intent)}` : "none"}`;
  const ok = /^YL-[0-9A-F]{8}$/.test(receipt) && rows.length === 1 && rows[0].intent === topic && rows[0].locale === locale
    && note?.to === STAFF.leads && String(note.data.intent).includes(topic) && !JSON.stringify(note).includes(email);
  return check("", ok, read);
}

/**
 * Act 2: from the opening page to a form with and without a yes to counting, then every topic in three languages.
 * `scene`: this computer has a graphics card, so the opening must be the 3D scene. Without one the site shows the same page
 * without it (.github/ci/README.md, "hardware-WebGL"); that is walked, and the scene stands in the report as not measured.
 * `files`: the pages lie ready as files, as on Cloudflare. A link then loads the whole new page (a decision of 2026-12-16,
 * scripts/cloudflare-static-config.mjs); from `next start` the page changes in place, and nothing else will do.
 */
export async function actForms(day: Day, browser: Browser, scene: boolean, files = false): Promise<Notes> {
  const into = day.notes;
  if (!scene) into.notMeasured = ["3D scene"];
  day.front.show((await day.start()).address);
  const number = async (sql: string) => Number((await day.database.admin.query<{ n: string }>(sql)).rows[0].n);
  const visits = () => number("SELECT count(*) AS n FROM attributions");
  const speeds = () => number("SELECT coalesce(sum(hits), 0) AS n FROM field_speed_counts");

  for (const count of ["no", "yes"] as const) {
    const email = `rehearsal-opening-${count}@example.com`;
    const name = `from the opening page to the contact form, "${count}" to counting`;
    const from = performance.now();
    const person = await openPerson(browser, day, { locale: "en", from: madeUpAddress(200 + (count === "yes" ? 1 : 0)) });
    const { page } = person;
    try {
      const journey = page.locator('[data-yula-experience="true"]');
      await person.open("/", count, async () => {
        await journey.and(page.locator('[data-experience-mounted="true"]')).waitFor({ timeout: 90_000 });
        await journey.and(page.locator('[data-loader-visible="false"]')).waitFor({ timeout: 90_000 });
      });
      // The scene stands in the layout, not inside the page (SceneHost.tsx).
      const drawn = await page.locator('[data-scene-host="true"][data-scene-ready="true"] canvas').count() > 0;
      const flat = await journey.getAttribute("data-experience-fallback") === "true";
      into.checks.push(check(`"${count}": the opening is ${scene ? "the 3D scene" : "the page for a computer without a graphics card"}`, scene ? drawn && !flat : flat && !drawn, `scene ${drawn ? "drawn" : "not drawn"}, page without a scene ${flat ? "shown" : "not shown"}`));
      const link = page.locator('[data-site-footer="true"] a[href="/contact"]:visible').first();
      await link.scrollIntoViewIfNeeded();
      await day.steps.step("a mark on the opening page", 30_000, () => page.evaluate(() => { document.documentElement.dataset.leaves = "1"; }));
      await Promise.all([page.waitForURL(/:\/\/[^/]+\/contact$/, { waitUntil: "commit", timeout: 90_000 }), link.click({ noWaitAfter: true })]);
      // The page that leaves already shows the new form while it fades out, and takes it away again.
      const inPlace = page.locator('main [data-route-entry="nav"] form');
      const loaded = page.locator('html:not([data-leaves]) main [data-route-entry="initial"] form'); // A new document: the mark is gone.
      await (files ? inPlace.or(loaded) : inPlace).waitFor({ timeout: 90_000 });
      into.lines.push(`"${count}": the link to the form ${await inPlace.count() ? "changes the page in place" : "loads the new page whole"}.`);
      await fillLead(page, email, { intent: "product", productSlug: "lifeos" });
      await pressSend(page);
      const { receipt } = await readLeadAnswer(page);
      day.told.push({ key: email, said: "accepted", receipt });
      into.checks.push({ ...await leadArrived(day, email, receipt, "product", "en"), name });
      const putAway = async () => {
        await day.steps.step("the page that is put away", 30_000, () => page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        }));
        await wait(1_500);
      };
      await putAway();
      // The speed belongs to a page opened after the yes, and is sent when that page is put away. The site keeps one of
      // three values, drawn by lot, and nothing if this visit does not have that one: so a few visits.
      for (let visit = 0; count === "yes" && visit < 8 && await speeds() === 0; visit += 1) {
        await person.go("/projects");
        await page.locator("#main-content h1").first().waitFor();
        await wait(1_000);
        await putAway();
      }
      const read = [await visits(), await speeds()];
      into.checks.push(check(`"${count}": visits and speed values`, count === "no" ? person.counted.length === 0 && read.every((n) => n === 0) : read.every((n) => n > 0), `${person.counted.length} messages left the page, stored ${read.join(" and ")}`));
      into.checks.push(check(`"${count}": the pages asked nobody else`, person.elsewhere.length === 0, [...new Set(person.elsewhere)].join(", ") || "nobody"));
    } catch (error) {
      into.checks.push(check(name, false, reason(error)));
      await person.keep(name);
    } finally {
      await person.close();
      into.lines.push(`${name}: ${Math.round((performance.now() - from) / 1_000)} s`);
    }
  }

  for (const [t, one] of TOPICS.entries()) for (const [l, locale] of THREE.entries()) {
    const email = `rehearsal-topic-${t}-${locale}@example.com`;
    const name = `${pagePath(locale, one.page)}${"intent" in one ? `, ${one.intent}` : ""}`;
    const person = await openPerson(browser, day, { locale, from: madeUpAddress(210 + t * THREE.length + l) });
    try {
      await person.open(pagePath(locale, one.page));
      const right = await person.page.locator("html").getAttribute("lang") === locale;
      await fillLead(person.page, email, "intent" in one ? one : {});
      await pressSend(person.page);
      const answer = await readLeadAnswer(person.page);
      day.told.push({ key: email, said: answer.receipt ? "accepted" : "half", ...(answer.receipt ? { receipt: answer.receipt } : {}) });
      const arrived = await leadArrived(day, email, answer.receipt, one.topic, locale);
      into.checks.push({ name, ok: arrived.ok && right, says: right ? answer.said || arrived.says : "the page is in another language" });
    } catch (error) {
      into.checks.push(check(name, false, reason(error)));
      await person.keep(name);
    } finally {
      await person.close();
    }
  }
  await day.emptyQueue();
  await counted(day, into, "at the end");
  quiet(day, into);
  return into;
}

/** Act 3: our side. Notes, a mail provider that is away for a while, and a mail timer that stands still. */
export async function actStaff(day: Day): Promise<Notes> {
  const into = day.notes;
  const say = (name: string, ok: boolean, says: unknown) => void into.checks.push(check(name, ok, says));
  day.storeCompletionKey();
  day.front.show((await day.start()).address);

  const first = await day.submit("request");
  await day.mailRun();
  await day.box.away(true);
  const request = await theRequest(day, first.key);
  const confirmed = await day.confirm(tokenIn(linkIn(day.mailTo(first.key)[0] ?? { text: "", data: {} })));
  const second = await day.submit("request");
  const lead = await day.submit("contact");
  await wait(1_000);
  const away = await day.mailRun();
  const early = day.mails.filter((mail) => noteAbout(request.id)(mail) || mail.to === second.key || mail.to === STAFF.leads).length;
  say("the mail provider is away: the timer turns red, nothing counts as sent", away.status === 503 && early === 0, `${away.status}, ${early} sent, link ${confirmed}`);
  await counted(day, into, "while the mail provider is away", { moving: true });
  await day.box.away(false);
  if (staysHeld(day)) {
    // The proof mail that was tried goes again by itself after a quarter of an hour; our note that was tried never does.
    await minutesPass(day, 20);
    await day.emptyQueue();
    const still = await run(day);
    const unsent = day.mails.filter(noteAbout(request.id)).length;
    say("the provider is back: the held note to us does not leave by itself, and the alarm stays on", still.status === 503 && still.body.held === 1 && still.body.delivered === 0 && unsent === 0, `${says(still)}; ${unsent} notes to us`);
    const { rows } = await day.database.admin.query<{ id: string }>("SELECT id::text FROM event_outbox WHERE event_type = 'data_request_staff_notice' AND delivered_at IS NULL");
    const released = rows.length === 1 ? await byHand(day, "release it", rows[0].id) : 0;
    say("a person releases it as mail-recovery.md says", released === 1, `${released} of ${rows.length} held notes`);
  }
  const left = await day.emptyQueue();
  const notesToUs = day.mails.filter(noteAbout(request.id));
  say("the provider is back: the note to us leaves once", notesToUs.length === 1 && notesToUs[0].to === STAFF.lifeos, notesToUs.map(({ to }) => to).join(", ") || "none");
  say("the provider is back: proof mail and lead note leave once", day.mailTo(second.key).length === 1 && day.mails.filter((mail) => mail.to === STAFF.leads).length === 1, `${left} still waiting, lead ${lead.word}`);
  const wrong = await day.complete(request.id, "motion");
  say("our side cannot close it under the wrong product", wrong.body.includes('"completed":false'), `${wrong.status} ${wrong.body}`);
  const done = await day.complete(request.id, "lifeos");
  const again = await day.complete(request.id, "lifeos");
  say("our side closes it once", done.body.includes('"completed":true') && again.body.includes('"completed":false'), `${done.body} then ${again.body}`);

  // The timer stands still. Forty minutes pass by moving the age of the waiting mail, not the clock.
  const github = new FakeGithub(new Date());
  const alarm = async () => {
    const code = await runAlarm({
      root: ROOT, repo: SITE_REPO, token: TOKENS.site, now: github.now, watched: [], sleep: async () => undefined, log: () => undefined, error: () => undefined,
      env: { YULA_JOBS_BASE_URL: SITE, YULA_HEALTH_SECRET: HEALTH_SECRET, YULA_ALARM_REPOSITORY: ALARM_REPO, YULA_ALARM_TOKEN: TOKENS.alarm },
      fetchImpl: (input: string | URL | Request, init?: RequestInit) => (String(input).startsWith(SITE) ? fetch(String(input).replace(SITE, day.front.address), init) : github.fetch(input, init)),
    } as unknown as Parameters<typeof runAlarm>[0]);
    await github.runRelay();
    return code;
  };
  github.addRun(github.siteRuns, SELF, "success");
  await github.runWatch();
  await alarm();
  const calm = [...github.mailbox];
  await day.submit("contact");
  await day.database.admin.query("UPDATE event_outbox SET created_at = created_at - interval '40 minutes' WHERE delivered_at IS NULL");
  await alarm();
  const rung = github.mailbox.slice(calm.length);
  say("the timer stands still: our person is told once", calm.length === 0 && rung.length === 1, `before ${calm.length}, then ${rung.join(" | ") || "nothing"}`);
  await alarm();
  await day.emptyQueue();
  const quietAgain = await alarm();
  github.now = new Date(+github.now + 13 * 60 * 60_000);
  await alarm();
  const closed = github.mailbox.slice(calm.length + rung.length);
  say("the timer runs again: the mail leaves, one word that it is well", closed.length === 1 && github.open().length === 0, `${closed.join(" | ") || "nothing"} (exit ${quietAgain})`);
  await counted(day, into, "at the end");
  // The sender was away: that one report belongs here. A held mail is reported by every run, and the Workers runtime names no reason.
  const held = staysHeld(day) ? `|"class":"unknown"[^}]*"route":"/api/mail"|queued mail is held` : "";
  quiet(day, into, new RegExp(`${STAND_IN.source}|"class":"mail_provider"${held}`));
  return into;
}

type Sent = { /** When it was sent, and when its answer was there. */ from: number; at: number; word: string; kind: Kind; says: string };
/** What came back in place of "accepted" or "closed": the state, the site's own word for it, and what the check against robots had answered. */
export const answerOf = ({ status, body, error, proof }: Pick<Awaited<ReturnType<Day["submit"]>>, "status" | "body" | "proof"> & { error?: string }) => {
  const code = /^\{"error":"([a-z_]{1,40})"/i.exec(body)?.[1];
  return `${error ? `no answer (${error})` : `${status} ${code ?? "without a word of the site"}`}, check against robots ${proof}`;
};
/** Names every request that got neither of the two answers of a closing, with its time around the change: a red says by itself what it was. */
export const neither = (sent: readonly Sent[], shown: number) => sent.filter(({ word }) => word !== "accepted" && word !== "closed").map((one) => {
  const [from, at] = [one.from, one.at].map((time) => `${Math.abs(Math.round(time - shown))} ms ${time < shown ? "before" : "after"}`);
  return `; ${one.kind} ${one.word}: ${one.says}, sent ${from} the change, answered ${at} it`;
}).join("");
/** The old version ends what it has begun; one that never ends is a fault, not a reason to wait for ever. */
export async function finished(day: Day, address: string) {
  for (const until = performance.now() + 60_000; day.front.busy(address); await wait(20)) if (performance.now() > until) throw new Error(`waited a minute for ${day.front.busy(address)} answers of the version that goes`);
}
const kindOf = (i: number) => (["contact", "request", "studio", "request"] as const)[i % 4];
/**
 * YL-110: people who have done the check against robots before they send. Outside each does it on a device of their own; here
 * five a second would keep one and a half processors of the site's own computer busy (0.3 s each), and a slow one then turns
 * forms away for want of time, not because of the change. Every fifth does it on the spot, one
 * of them 0.2 s before the change comes at its earliest.
 */
export async function solvedBefore(day: Pick<Day, "solve">, count: number) {
  const solved: (Awaited<ReturnType<Day["solve"]>> | undefined)[] = [];
  for (let i = 0; i < count; i += 1) solved.push(i % 5 === 2 ? undefined : await day.solve(kindOf(i)));
  return solved;
}
/** People who send at a steady pace while something is switched. */
export function traffic(day: Day, count: number, perSecond: number, solved: Awaited<ReturnType<typeof solvedBefore>> = []) {
  const sent: Sent[] = [];
  const all = (async () => {
    const from = performance.now();
    const running: Promise<unknown>[] = [];
    for (let i = 0; i < count; i += 1) {
      await wait(from + (i * 1_000) / perSecond - performance.now());
      const kind = kindOf(i);
      const begun = performance.now();
      running.push(day.submit(kind, { locale: THREE[i % THREE.length], solved: solved[i] }).then((got) => { sent.push({ from: begun, at: performance.now(), word: got.word, kind, says: answerOf(got) }); }));
    }
    await Promise.all(running);
  })();
  all.catch(() => {}); // Told to whoever waits for it.
  return { sent, all };
}
/** On a busy computer the first answer can take longer than the pause before a change; a change before it would show nothing. */
export async function someoneAccepted({ sent }: { sent: readonly { word: string }[] }, into: Notes) {
  const from = performance.now();
  while (!sent.some(({ word }) => word === "accepted") && performance.now() < from + 15_000) await wait(20);
  const waited = Math.round(performance.now() - from);
  into.lines.push(sent.some(({ word }) => word === "accepted") ? `The change waited ${waited} ms longer for the first accepted form.` : `No form was accepted in ${waited} ms before the change.`);
}
/** The mail timer in fast motion, so that mails are on their way while the forms close. */
export function mailTimer(day: Day) {
  let on = true;
  const loop = (async () => { while (on) { await day.mailRun(); await wait(400); } })();
  loop.catch(() => {}); // Told to whoever stops it.
  return async () => { on = false; await loop; };
}

type Open = { person: Person; what: string; locale: string; key: string; press: () => Promise<{ said: string; address: string; kept: boolean }> };
/** A form somebody has already filled in when it closes. */
async function openForm(day: Day, browser: Browser, page: "/contact" | "/studio" | "/delete-account/motion", locale: string): Promise<Open> {
  const person = await openPerson(browser, day, { locale, from: day.from() });
  const key = day.person();
  const form = person.page.locator("main form");
  await person.open(pagePath(locale, page));
  if (page === "/delete-account/motion") {
    await form.locator("button[type=submit]:not([disabled])").waitFor();
    await form.locator('[name="email"]').fill(key);
  } else await fillLead(person.page, key);
  const press = async () => {
    await pressSend(person.page);
    const { said, address, receipt } = await readLeadAnswer(person.page).catch((error: unknown) => ({ said: reason(error), address: "", receipt: "" }));
    const t = textsOf(locale);
    const closed = page === "/contact" ? t.leadForm.errors.closed : page === "/studio" ? t.studio.form.errors.closed : t.accountDeletion.errors.closed;
    day.told.push(receipt ? { key, said: "accepted", receipt } : { key, said: said.startsWith(closed) && address.endsWith("@yulalab.com") ? "closed" : "half" });
    return { said, address, kept: await form.locator('[name="email"]').inputValue().catch(() => "") === key };
  };
  return { person, what: pagePath(locale, page), locale, key, press };
}

/** Changes the version visitors meet, as a host does: the old one finishes what it has begun. */
async function change(day: Day, into: Notes, title: string, old: { address: string; stop: () => Promise<void> }, next: { address: string; readyAfter: number }, flow: ReturnType<typeof traffic>) {
  const shown = performance.now();
  day.front.show(next.address);
  await flow.all;
  await finished(day, old.address);
  const after = flow.sent.filter(({ at }) => at > shown);
  const late = after.filter(({ word }) => word === "accepted").map(({ at }) => at - shown);
  const refused = after.filter(({ word }) => word === "closed").map(({ at }) => at - shown);
  await wait(1_500); // What it still does after its last answer: a mail on its way.
  await old.stop();
  into.lines.push(`${title}: new version ready after ${Math.round(next.readyAfter)} ms; last request still accepted ${Math.round(Math.max(0, ...late))} ms after the change, first closed answer after ${Math.round(Math.min(...refused, Infinity))} ms. Times of this computer, not of the host.`);
  return shown;
}

/** Act 4: closing by switch and by the resting version, both in the middle of traffic, and opening again after each. */
export async function actClosing(day: Day, browser: Browser | null, resting: readonly string[] | null): Promise<Notes> {
  const into = day.notes;
  const say = (name: string, ok: boolean, says: unknown) => void into.checks.push(check(name, ok, says));
  day.storeCompletionKey();
  let site = await day.start();
  day.front.show(site.address);

  const ways = [
    { title: "closed by switch, no build", begin: () => day.start(CLOSED), page: "still shows the form" },
    ...(resting ? [{ title: "closed by the resting version", begin: () => day.start(CLOSED, resting), page: "shows no form" }] : []),
  ];
  if (!resting) say("closed by the resting version", false, "not walked: no resting build was given");
  for (const [w, way] of ways.entries()) {
    const openOnes: Open[] = [];
    try {
      // First of all: it takes ten seconds in which nobody sends, as long as the site keeps an idle connection to the database.
      const solved = await solvedBefore(day, 20);
      // Before: one request whose link is opened only after closing, and forms filled in but not sent.
      const early = await day.submit("request");
      await day.mailRun();
      const link = tokenIn(linkIn(day.mailTo(early.key)[0] ?? { text: "", data: {} }));
      if (browser) for (const locale of THREE) for (const page of ["/contact", "/studio", "/delete-account/motion"] as const) openOnes.push(await openForm(day, browser, page, locale));
      await counted(day, into, `${way.title}: before`, { moving: true });

      // The closed version is made ready first, as a host does; so the change itself falls into the traffic.
      const asked = performance.now();
      const next = await way.begin();
      const readyAfter = performance.now() - asked;
      day.box.delay(300);
      const stopTimer = mailTimer(day);
      const flow = traffic(day, 20, 5, solved);
      let shown = 0;
      try {
        await wait(1_600);
        await someoneAccepted(flow, into);
        shown = await change(day, into, way.title, site, { address: next.address, readyAfter }, flow);
        site = next;
      } finally {
        await stopTimer();
        day.box.delay(0);
      }
      const words = flow.sent.map(({ word }) => word);
      say(`${way.title}: accepted before, closed after, nothing between`, words.includes("accepted") && words.includes("closed") && words.length === 20 && words.every((word) => word === "accepted" || word === "closed"),
        `${words.filter((word) => word === "accepted").length} accepted, ${words.filter((word) => word === "closed").length} closed of ${words.length}${neither(flow.sent, shown)}`);
      const refusal = JSON.parse((await day.submit("request")).body) as { contact?: string };
      say(`${way.title}: the closed answer names a mail address`, refusal.contact?.endsWith("@yulalab.com") === true, refusal.contact ?? "none");
      await counted(day, into, `${way.title}: just closed`, { moving: true });

      for (const one of openOnes) {
        const read = await one.press();
        say(`${way.title}: ${one.what}, filled in before, sent after`, day.told[day.told.length - 1].said === "closed" && read.kept, `${read.said}${read.kept ? "" : " (the entries are gone)"}`);
      }
      if (browser) for (const locale of THREE) for (const page of ["/contact", "/consulting", "/studio", "/delete-account/lifeos", "/delete-account/motion"]) {
        const person = await openPerson(browser, day, { locale, from: day.from() });
        try {
          await person.open(pagePath(locale, page));
          const forms = await person.page.locator("main form").count();
          const address = person.page.locator('main a[href^="mailto:"][href*="@yulalab.com"]:visible');
          const named = await address.count() ? (await address.first().getAttribute("href"))!.split("?")[0] : "no mail address";
          say(`${way.title}: ${pagePath(locale, page)} ${way.page}`, w === 0 ? forms === 1 : forms === 0 && named !== "no mail address", `${new URL(person.page.url()).pathname}: ${forms} forms, ${named}`);
        } catch (error) {
          say(`${way.title}: ${pagePath(locale, page)} ${way.page}`, false, reason(error));
          await person.keep(`${way.title} ${pagePath(locale, page)}`);
        } finally {
          await person.close();
        }
      }

      const confirmed = await day.confirm(link);
      const request = await theRequest(day, early.key);
      const left = await day.emptyQueue();
      const note = day.mails.filter(noteAbout(request.id));
      const done = await day.complete(request.id, "lifeos");
      say(`${way.title}: a request from before is finished`, confirmed === '{"verified":true}' && note.length === 1 && done.body.includes('"completed":true'), `${confirmed}, ${note.length} note, ${done.body}, ${left} waiting`);
      await counted(day, into, `${way.title}: closed and finished`);

      const mailsBefore = day.mails.length;
      const reopened = await day.start();
      day.front.show(reopened.address);
      await finished(day, site.address);
      await site.stop();
      site = reopened;
      for (let i = 0; i < 3; i += 1) await day.mailRun();
      say(`${way.title}: open again, no mail is repeated`, day.mails.length === mailsBefore, `${day.mails.length - mailsBefore} mails`);
      const newOnes = [await day.submit("contact"), await day.submit("request"), await day.submit("studio")];
      say(`${way.title}: open again, new requests are taken`, newOnes.every(({ word }) => word === "accepted"), newOnes.map(({ word }) => word).join(", "));
      await day.emptyQueue();
      await counted(day, into, `${way.title}: open again`);
    } finally {
      for (const one of openOnes) await one.person.close();
    }
  }
  quiet(day, into);
  return into;
}

/** Act 5: a start with half of the switches, one after the other, and what is caught up on once all are on. */
export async function actHalfSets(day: Day): Promise<Notes> {
  const into = day.notes;
  const say = (name: string, ok: boolean, says: unknown) => void into.checks.push(check(name, ok, says));
  let site: Awaited<ReturnType<Day["start"]>> | undefined;
  const start = async (settings: Readonly<Record<string, string | undefined>>) => {
    const next = await day.start(settings);
    day.front.show(next.address);
    await site?.stop();
    site = next;
  };
  let waiting = "";
  for (const half of halfSetsOf(day.sender)) {
    await start(half.change);
    const lead = await day.submit("contact");
    const studio = await day.submit("studio");
    const request = await day.submit("request");
    const run = await day.mailRun();
    const read = [lead.word, studio.word, request.word, run.status];
    say(`${half.id}: ${half.says}`, read.join() === [half.lead, half.studio, half.request, half.mail].join(), `contact ${lead.word}, studio ${studio.word}, deletion ${request.word}, mail timer ${run.status}`);
    if (half.id === "note-without-address") {
      const mail = day.mailTo(request.key)[0];
      const confirmed = await day.confirm(tokenIn(linkIn(mail ?? { text: "", data: {} })));
      waiting = (await requestOf(day, request.key))[0]?.id ?? "";
      say("note-without-address: the person can confirm all the same, the note waits", confirmed === '{"verified":true}' && !day.mails.some(noteAbout(waiting)), confirmed);
    }
    await counted(day, into, half.id, { moving: true }).then(() => {
      // Nothing was accepted yet in the first sets: that is what they are for.
      const empty = into.checks.findIndex(({ name, ok }) => name === `${half.id}: something was counted` && !ok);
      if (empty >= 0) into.checks.splice(empty, 1);
    });
  }

  await start({ MAIL_SITE_TEXT_ENABLED: undefined });
  await day.emptyQueue();
  for (const [locale, stored] of [["tr", "TR"], ["de", "EN"]] as const) {
    const { key } = await day.submit("request", { locale });
    await day.mailRun();
    const [mail] = day.mailTo(key);
    const link = mail ? linkIn(mail) : "";
    // Google keeps no texts for us: the setting is not read, and what takes the place of the stored mail is our own text.
    if (day.sender !== "sendgrid") say(`own mail text off: ${day.sender} has no stored mails, a ${locale} page gets our own ${locale} text`, !!mail && inWordsOf(mail, locale) && link.startsWith(`${SITE}/${locale}/data-request/verify#token=`), link.split("#")[0] || "no mail");
    else say(`own mail text off: a ${locale} page gets the stored ${stored} mail`, mail?.template === day.on[`SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_${stored}`] && link.startsWith(`${SITE}/${stored.toLowerCase()}/data-request/verify#token=`), link.split("#")[0] || "no mail");
  }
  await start({ DATA_REQUEST_COMPLETION_SECRET: undefined });
  const early = await day.complete(waiting, "lifeos");
  say("closing a request without its permission: refused, the record stays open", early.status !== 200 && (await requestOf(day, await emailOf(day, waiting)))[0]?.done === false, `${early.status} ${early.body}`);

  const purgeKey = "rehearsal-only-purge-0123456789abcdef";
  const before = await day.count();
  await start({ CRON_SECRET: purgeKey });
  const [without, off] = [await day.driver.send("read", "/api/purge", { good: () => true }), await day.driver.send("read", "/api/purge", { headers: { authorization: `Bearer ${purgeKey}` }, good: () => true })];
  say("deletion asked for while it is off: refused", without.status === 401 && off.status === 503 && off.body.includes("purge_disabled"), `${without.status}, then ${off.status} ${off.body}`);
  const dry = spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/purge-count-report.ts"], {
    cwd: ROOT, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH, HOME: process.env.HOME, YULA_COUNT_DATABASE_URL: day.as(day.database.role.count), YULA_DATABASE_SCHEMA: day.on.YULA_DATABASE_SCHEMA } as unknown as NodeJS.ProcessEnv,
  });
  say("deletion as a dry run: every table read, nothing due, nothing deleted", dry.status === 0 && dry.stdout.includes("would take 0 rows") && (await day.count()).kept === before.kept, dry.stdout.split("\n").find((line) => line.startsWith("A deletion now")) ?? `exit ${dry.status}`);

  day.storeCompletionKey();
  await start({});
  const left = await day.emptyQueue();
  say("everything on: what waited has left", left === 0, `${left} waiting`);
  say("everything on: the note that waited has left once", day.mails.filter(noteAbout(waiting)).length === 1, day.mails.filter(noteAbout(waiting)).map(({ to }) => to).join(", ") || "none");
  const done = await day.complete(waiting, "lifeos");
  say("everything on: the open request can be closed", done.body.includes('"completed":true'), `${done.status} ${done.body}`);
  await counted(day, into, "everything on");
  // The three misspelled or missing settings above are named in the log, as they have to be.
  quiet(day, into, new RegExp(`${STAND_IN.source}|altcha misconfigured: ALTCHA_ENABLED=1 but missing_key|intake switch fault: (?:ALTCHA|REQUEST_GATE)_ENABLED must be`));
  return into;
}
