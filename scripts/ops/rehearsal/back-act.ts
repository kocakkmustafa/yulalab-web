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

export async function actOneBack(day: Day, before: readonly string[] | null, asked?: readonly [later: string, before: string]): Promise<Notes> {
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
  // The stand-in of the narrow test has no such address; there nobody asks for two commits.
  if (asked) say("the two versions are the two commits asked for", asked[0] !== asked[1] && commits.join() === asked.join(), `${commits.join(", then ")}; asked for ${asked.join(", then ")}`);
  else into.lines.push(`Started from the code, not from a build; the versions name as their commit: ${commits.map((sha) => sha ?? "none").join(", then ")}.`);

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
  const flow = traffic(day, 48, 2.5);
  let alone: [number, number] = [0, 0];
  let forward = Infinity;
  try {
    await wait(1_600);
    await someoneAccepted(flow, into);
    const back = await change(later, earlier);
    await wait(ALONE_MS);
    alone = [back, performance.now()];
    await counted(day, into, "the version before serves", { moving: true });
    forward = await change(earlier, later);
    await flow.all;
  } finally {
    await stopTimer();
    box.delay(0);
  }
  const missed = flow.sent.filter(({ word }) => word !== "accepted");
  say("back and forward in the middle of traffic: everybody was accepted", flow.sent.length === 48 && !missed.length, `${flow.sent.length - missed.length} of ${flow.sent.length}${missed.length ? `, else ${missed.map(({ kind, word }) => `${kind} ${word}`).join(", ")}` : ""}`);
  const there = flow.sent.filter(({ at }) => at > alone[0] && at < alone[1]);
  say("the version before took messages and data requests while it served alone", ["contact", "request"].every((kind) => there.some((one) => one.kind === kind && one.word === "accepted")), there.map(({ kind }) => kind).join(", ") || "none");
  const after = flow.sent.filter(({ at, word }) => at > forward && word === "accepted").length;
  say("people were still sending when the later version was alone again", after > 0, `${after} accepted after the change forward`);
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
    box.delay(3_000);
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
    // Somebody whose answer got lost in the change sends the same again: one record (counted below), no second mail.
    const again = await day.submit("request", { key: mailed.key });
    await day.emptyQueue();
    say(`${title}: the same request sent once more makes no second mail`, again.word === "accepted" && day.mailTo(mailed.key).length === 1, `${again.word}; arrived ${day.mailTo(mailed.key).length}`);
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

  // Nobody knows whether these two mails left. The other version holds the note, also after a quarter of an hour, and sends the
  // proof mail once more with the same link, as one version alone does (mail-acts.ts).
  for (const [from, to] of [[later, earlier], [earlier, later]]) {
    front.show(from.address);
    box.fault("cut-off");
    const lead = await day.submit("contact");
    const request = await day.submit("request");
    const open = [await run(day), await run(day)]; // A run stops after an open outcome.
    box.fault(null);
    day.twice.add((await rowOf(day, request.key)).id);
    const got = () => [day.mails.filter(leadNote(receiptOf(day, lead.key))).length, day.mailTo(request.key).length].join();
    const read = [got()];

    front.show(to.address);
    const same = await day.submit("contact", { key: lead.key });
    const early = await run(day);
    read.push(got());
    await minutesPass(day, 20);
    const next = await run(day);
    read.push(got());
    const handled = await byHand(day, "it is there", (await rowOf(day, lead.key)).id);
    const calm = await run(day);
    read.push(got());
    const title = `left open by ${from.name}`;
    say(`${title}: ${to.name} sends nothing at once`, open.every(({ body }) => body.uncertain === 1) && early.body.held === 1 && early.body.retrying === 1 && read[0] === "1,1" && read[1] === "1,1", `${open.map(says).join(" | ")} | ${says(early)}; arrived ${read[0]}, then ${read[1]}`);
    say(`${title}: after a quarter of an hour ${to.name} still holds the note and sends the proof mail again with the same link`, next.body.held === 1 && next.body.delivered === 1 && read[2] === "1,2" && new Set(day.mailTo(request.key).map(linkIn)).size === 1, `${says(next)}; arrived ${read[2]}`);
    say(`${title}: settled by hand it is over`, handled === 1 && calm.status === 200 && read[3] === "1,2", `${handled} row, ${says(calm)}; arrived ${read[3]}`);
    say(`${title}: the same message sent once more to ${to.name} has the same number`, same.word === "accepted" && (JSON.parse(same.body) as { receiptId?: unknown }).receiptId === receiptOf(day, lead.key), same.word);
  }
  await counted(day, into, "at the end");
  quiet(day, into, new RegExp(`${STAND_IN.source}|"class":"(?:mail_provider|unknown|connection_failed)"[^}]*"route":"/api/mail"|queued mail is held`));
  return into;
}
