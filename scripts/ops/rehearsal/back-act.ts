/**
 * YL-092, act 8: one version back while the forms are open, and forward again (docs/operations/cloudflare-rollback.md).
 * Two versions of two commits run side by side on one database. People send without a pause, the mail timer calls without
 * a pause, and for a while both versions answer in turn, as they do at the host. Afterwards, one at a time: what one
 * version began, the other ends, in both directions.
 */
import { wait } from "../load/driver";
import { counted, finished, mailTimer, noteAbout, type Notes, quiet, someoneAccepted, STAND_IN, theRequest, traffic } from "./acts";
import { byHand, leadNote, minutesPass, receiptOf, rowOf, run, says } from "./mail-acts";
import { check } from "./record";
import { type Day, linkIn, tokenIn } from "./stage";

/** Of the version that waits or serves. The host took 15 to 20 s for a change; here the turns are shorter and more. */
const TURNS_MS = 2_000;
const ALONE_MS = 4_000;
type Version = { name: string; address: string };

export async function actOneBack(day: Day, before: readonly string[] | null): Promise<Notes> {
  const into = day.notes;
  const say = (name: string, ok: boolean, read: unknown) => void into.checks.push(check(name, ok, read));
  if (!before) {
    say("the version before takes over", false, "not walked: no build of the version before was given");
    return into;
  }
  const { box, front } = day;
  day.storeCompletionKey();
  const later: Version = { name: "the later version", address: (await day.start()).address };
  const earlier: Version = { name: "the version before", address: (await day.start({}, before)).address };
  const commits: (string | null)[] = [];
  for (const { address } of [later, earlier]) {
    front.show(address);
    const { status, body } = await day.driver.send("read", "/version.json", { good: () => true });
    commits.push(status === 200 ? String((JSON.parse(body) as { sha: unknown }).sha) : null);
  }
  // The stand-in of the narrow test has no such address; there the caller says which two it started.
  if (commits.some(Boolean)) say("the two versions are of two commits", new Set(commits).size === 2 && commits.every((sha) => /^[0-9a-f]{40}$/.test(sha ?? "")), commits.join(", then "));
  else into.lines.push("Neither version names its commit: started from the code, not from a build.");

  /** Both answer in turn, then `to` alone. Gives the moment from which only `to` is at work. */
  const change = async (from: Version, to: Version) => {
    for (const until = performance.now() + TURNS_MS; performance.now() < until;) for (const { address } of [to, from]) {
      front.show(address);
      await wait(50);
    }
    front.show(to.address);
    await finished(day, from.address);
    return performance.now();
  };
  front.show(later.address);
  box.delay(300);
  const stopTimer = mailTimer(day);
  const flow = traffic(day, 48, 3);
  let alone: [number, number] = [0, 0];
  try {
    await wait(1_600);
    await someoneAccepted(flow, into);
    const back = await change(later, earlier);
    await wait(ALONE_MS);
    alone = [back, performance.now()];
    await counted(day, into, "the version before serves", { moving: true });
    await change(earlier, later);
    await flow.all;
  } finally {
    await stopTimer();
    box.delay(0);
  }
  const missed = flow.sent.filter(({ word }) => word !== "accepted");
  say("back and forward in the middle of traffic: everybody was accepted", flow.sent.length === 48 && !missed.length, `${flow.sent.length - missed.length} of ${flow.sent.length}${missed.length ? `, else ${missed.map(({ kind, word }) => `${kind} ${word}`).join(", ")}` : ""}`);
  const there = flow.sent.filter(({ at }) => at > alone[0] && at < alone[1]);
  say("the version before took messages and data requests while it served alone", ["contact", "request"].every((kind) => there.some((one) => one.kind === kind && one.word === "accepted")), there.map(({ kind }) => kind).join(", ") || "none");
  say("nothing waits after it", await day.emptyQueue() === 0, `${day.mails.length} mails arrived`);
  await counted(day, into, "forward again");

  /** What `from` began, `to` ends; and both run the timer at the same moment. */
  const cross = async (from: Version, to: Version, when = "") => {
    const title = `begun by ${from.name}, ended by ${to.name}${when}`;
    front.show(from.address);
    const mailed = await day.submit("request");
    await day.emptyQueue();
    const queued = await day.submit("request");
    // `to` sends the waiting mail, slowly; meanwhile the timer calls `from`.
    box.delay(1_500);
    front.show(to.address);
    const first = run(day);
    first.catch(() => {}); // Told below.
    for (const until = performance.now() + 10_000; !(await rowOf(day, queued.key)).started; await wait(20)) if (performance.now() > until) throw new Error("waited 10 s for a mail to be on its way");
    front.show(from.address);
    const second = await run(day);
    const sending = await first;
    box.delay(0);
    say(`${title}: one runner, although the timer calls both`, sending.body.delivered === 1 && second.body.busy === true && !second.body.delivered && day.mailTo(queued.key).length === 1, `${says(sending)} | ${second.status}: busy ${String(second.body.busy)}, delivered ${String(second.body.delivered)}; arrived ${day.mailTo(queued.key).length}`);

    front.show(to.address);
    const words: string[] = [];
    for (const { key } of [mailed, queued]) words.push(await day.confirm(tokenIn(linkIn(day.mailTo(key)[0] ?? { text: "", data: {} }))));
    say(`${title}: the links work`, words.every((word) => word === '{"verified":true}'), words.join(", "));
    const left = await day.emptyQueue();
    const ends: string[] = [];
    for (const { key } of [mailed, queued]) {
      const { id } = await theRequest(day, key);
      ends.push(`${day.mails.filter(noteAbout(id)).length} note, ${(await day.complete(id, "lifeos")).body}`);
    }
    say(`${title}: one note to us each, and closed`, left === 0 && ends.every((end) => end.startsWith("1 note") && end.includes('"completed":true')), `${ends.join(" | ")}; ${left} waiting`);
    await counted(day, into, title);
  };
  await cross(later, earlier);
  await cross(earlier, later);
  // The same once the login of the forms has lost its right to change a request (second step of 0023).
  const taken = day.takeRequestRights();
  say("the second step of 0023 went through", taken.ok, taken.said);
  await cross(later, earlier, ", after the second step of 0023");
  await cross(earlier, later, ", after the second step of 0023");

  // Nobody knows whether this note left: the other version must not send it again.
  for (const [from, to] of [[later, earlier], [earlier, later]]) {
    front.show(from.address);
    box.fault("cut-off");
    const lead = await day.submit("contact");
    const open = await run(day);
    box.fault(null);
    front.show(to.address);
    const next = await run(day);
    const arrived = () => day.mails.filter(leadNote(receiptOf(day, lead.key))).length;
    const before = arrived();
    await minutesPass(day, 20); // mail-recovery.md settles nothing younger than a quarter of an hour.
    const handled = await byHand(day, "it is there", (await rowOf(day, lead.key)).id);
    const calm = await run(day);
    say(`a note ${from.name} left open is held by ${to.name}, not sent again, and settled by hand`, open.body.uncertain === 1 && next.body.held === 1 && before === 1 && handled === 1 && calm.status === 200 && arrived() === 1, `${says(open)} | ${says(next)} | ${handled} row, ${says(calm)}; arrived ${arrived()}`);
  }
  await counted(day, into, "at the end");
  quiet(day, into, new RegExp(`${STAND_IN.source}|"class":"(?:mail_provider|unknown|connection_failed)"[^}]*"route":"/api/mail"|queued mail is held`));
  return into;
}
