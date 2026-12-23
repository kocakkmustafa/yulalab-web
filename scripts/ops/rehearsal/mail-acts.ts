/**
 * YL-110: the two acts about the mail sender. Act 6: every fault the sender can have, one after the other, with somebody
 * sending both forms meanwhile. Act 7: the other sender takes over in the middle of traffic with mails in every state in
 * the queue, and hands back. What has to happen is docs/operations/mail-google.md and mail-recovery.md.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { wait } from "../load/driver";
import { counted, finished, mailTimer, noteAbout, type Notes, notes, quiet, requestOf, someoneAccepted, STAND_IN, traffic } from "./acts";
import type { Fault, Mail, Sender } from "./mailbox";
import { check } from "./record";
import { type Day, linkIn, STAFF, tokenIn } from "./stage";

/**
 * `waits`: certainly not sent, no attempt spent, the next run sends it. `leaves`: sent. `spent`: this one mail is refused
 * and costs an attempt, the others leave. `open`: nobody knows; our own note is held for a person, a proof mail is sent
 * again by itself. A text instead: this sender has no such fault, and why.
 */
type Outcome = "waits" | "leaves" | "spent" | "open";
type Row = { fault: Fault; says: string; arrived?: true } & Record<Sender, Outcome | { none: string }>;
const NO_TOKEN = { none: "SendGrid gives no access token; a key it refuses is the fault \"account\"" };
export const FAULTS: readonly Row[] = [
  { fault: "token-refused", says: "the key is refused when the token is asked for", google: "waits", sendgrid: NO_TOKEN },
  { fault: "token-silent", says: "the token address does not answer", google: "waits", sendgrid: NO_TOKEN },
  { fault: "limit", says: "the limit of the day is reached (403)", google: "waits", sendgrid: { none: "SendGrid says it with 429, the fault \"too-fast\"" } },
  { fault: "too-fast", says: "too many mails (429)", google: "waits", sendgrid: "waits" },
  { fault: "account", says: "the account may not send (401 or 403)", google: "waits", sendgrid: "waits" },
  { fault: "refused", says: "one mail is refused (400)", google: "spent", sendgrid: "spent" },
  { fault: "slow", says: "the send address is slow, within the time", google: "leaves", sendgrid: "leaves" },
  { fault: "late", says: "the mail is taken, the answer comes too late", arrived: true, google: "open", sendgrid: "open" },
  { fault: "cut-off", says: "the mail is taken, the connection breaks before the answer", arrived: true, google: "open", sendgrid: "open" },
  // SendGrid's 503 is a clear "not taken"; Google's leaves it open (src/server/mail-google.ts).
  { fault: "broken", says: "the send address answers 503", google: "open", sendgrid: "waits" },
];

/** What the site says to a link whose mail is not recorded as sent yet (mail-recovery.md). */
const NOT_YET = '{"verified":false}';
/** Error reports the site has written so far. */
const reports = (day: Day) => day.log().filter((line) => line.includes('"event":"server_error"')).length;

type Queued = { id: string; attempts: number; started: boolean; delivered: boolean };
/** The first mail of a form in the queue, by the made-up address of its person. */
async function rowOf(day: Day, key: string): Promise<Queued> {
  const { rows } = await day.database.admin.query<Queued>(`
    SELECT id::text, attempts, send_started_at IS NOT NULL AS started, delivered_at IS NOT NULL AS delivered FROM event_outbox
     WHERE event_type <> 'data_request_staff_notice' AND aggregate_id IN (SELECT id FROM leads WHERE email = $1 UNION ALL SELECT id FROM data_requests WHERE email = $1)`, [key]);
  if (rows.length !== 1) throw new Error(`${rows.length} mails in the queue for one form`);
  return rows[0];
}
/** Minutes pass by moving the mark of the started mails, not the clock. */
const minutesPass = (day: Day, minutes: number) =>
  day.database.admin.query("UPDATE event_outbox SET send_started_at = send_started_at - interval '1 minute' * $1 WHERE delivered_at IS NULL", [minutes]);

/** The words of the operator's page itself, run with the same access: a statement that no longer works is red here. */
async function byHand(day: Day, what: "it is there" | "release it", id: string): Promise<number> {
  const page = readFileSync(path.resolve(import.meta.dirname, "../../../docs/operations/mail-recovery.md"), "utf8");
  const begins = what === "it is there" ? "SET delivered_at = now()," : "SET send_started_at = NULL, attempts = 0\n";
  const found = [...page.matchAll(/```sql\n([^]*?)```/g)].map(([, sql]) => sql).filter((sql) => sql.includes(begins));
  if (found.length !== 1) throw new Error(`mail-recovery.md: ${found.length} statements for "${what}"`);
  const { rowCount } = await day.database.mail.query(found[0].replaceAll("yulalab_private", day.on.YULA_DATABASE_SCHEMA).replace("{<checked ids>}", `{${id}}`));
  return rowCount ?? 0;
}

type Run = { status: number; body: Record<string, unknown> };
async function run(day: Day): Promise<Run> {
  const { status, body } = await day.mailRun();
  return { status, body: body ? JSON.parse(body) as Record<string, unknown> : {} };
}
const says = ({ status, body }: Run) => `${status}: ${["delivered", "transient", "failed", "uncertain", "held", "retrying", "remaining"].map((name) => `${name} ${String(body[name])}`).join(", ")}`;
const leadNote = (receipt: string) => (mail: Mail) => mail.to === STAFF.leads && mail.data.receiptId === receipt;
const receiptOf = (day: Day, key: string) => day.told.find((one) => one.key === key)?.receipt ?? "none";

/** Act 6: the sender has every fault once. Expected each time: honest answers, no mail lost silently, none twice, and the queue goes on. */
export async function actMailFaults(day: Day): Promise<Notes> {
  const into = notes();
  const { box } = day;
  day.storeCompletionKey();
  day.front.show((await day.start()).address);
  await day.submit("contact");
  await day.emptyQueue();

  for (const { fault, says: what, arrived = false, ...expected } of FAULTS) {
    const outcome = expected[day.sender];
    if (typeof outcome !== "string") {
      into.lines.push(`${fault} (${what}): no counterpart. ${outcome.none}.`);
      continue;
    }
    const say = (name: string, ok: boolean, read: unknown) => void into.checks.push(check(`${fault}: ${name}`, ok, read));
    box.fault(fault);
    const lead = await day.submit("contact");
    const request = await day.submit("request");
    say(`${what}; both forms still answer "accepted"`, lead.word === "accepted" && request.word === "accepted", `${lead.word}, ${request.word}`);
    const note = leadNote(receiptOf(day, lead.key));
    const got = () => [day.mails.filter(note).length, day.mailTo(request.key).length];
    const rows = async () => [await rowOf(day, lead.key), await rowOf(day, request.key)];
    if (fault.startsWith("token-")) {
      box.forgetTokens(); // Otherwise the token in the memory of the site would do.
      const old = await run(day);
      say("the old access token is refused: nothing is sent, no attempt spent", old.status === 503 && old.body.transient === 1 && (await rows()).every((row) => !row.attempts && !row.started) && got().join() === "0,0", says(old));
    }
    let calm = reports(day);
    const first = await run(day);

    if (outcome === "leaves") {
      say("the timer is green and both mails arrive once", first.status === 200 && got().join() === "1,1", `${says(first)}; arrived ${got()}`);
    } else if (outcome === "waits") {
      const left = await rows();
      say("the timer turns red after the first try, nothing is sent, no attempt spent", first.status === 503 && first.body.transient === 1 && left.every((row) => !row.attempts && !row.started && !row.delivered) && got().join() === "0,0", `${says(first)}; arrived ${got()}`);
    } else if (outcome === "spent") {
      const both = await rows(); // The queue decides which one goes first and is refused.
      const right = both.every((row, i) => (row.delivered ? got()[i] === 1 : row.attempts === 1 && !row.started && got()[i] === 0));
      say("the timer turns red, this mail costs one attempt, the other one leaves", first.status === 503 && first.body.failed === 1 && right && both.filter(({ delivered }) => delivered).length === 1, `${says(first)}; arrived ${got()}`);
    } else {
      const second = await run(day); // A run stops after an open outcome: the second one takes the other mail.
      const third = await run(day);
      await wait(fault === "late" ? 1_500 : 100);
      const there = arrived ? "1,1" : "0,0";
      say("the timer turns red and names a held mail; nothing is sent again at once", [first, second].every(({ status, body }) => status === 503 && body.uncertain === 1) && third.status === 503 && third.body.held === 1 && third.body.retrying === 1 && got().join() === there, `${says(first)} | ${says(second)} | ${says(third)}; arrived ${got()}`);
      const early = arrived ? await day.confirm(tokenIn(linkIn(day.mailTo(request.key)[0]))) : "no mail yet";
      if (arrived) say("the link of the mail that arrived does not confirm yet, and the answer says so", early === NOT_YET, early);
      box.fault(null);
      const id = (await rowOf(day, request.key)).id;
      if (arrived) day.twice.add(id);
      await minutesPass(day, 20);
      const again = await run(day);
      const proofs = day.mailTo(request.key);
      say("the sender is well again: the proof mail goes again by itself after a quarter of an hour, with the same link; our note stays held", again.status === 503 && again.body.held === 1 && again.body.delivered === 1 && got().join() === (arrived ? "1,2" : "0,1") && new Set(proofs.map(linkIn)).size === 1, `${says(again)}; arrived ${got()}`);
      const confirmed = await day.confirm(tokenIn(linkIn(proofs[0] ?? { text: "", data: {} })));
      say("the person can confirm", confirmed === '{"verified":true}', confirmed);
      const handled = await byHand(day, arrived ? "it is there" : "release it", (await rowOf(day, lead.key)).id);
      say(`a person looks into the inbox and settles the held note as mail-recovery.md says (${arrived ? "it is there" : "release it"})`, handled === 1, `${handled} row`);
    }
    box.fault(null);
    await wait(200); // The last lines of the site about the fault.
    if (outcome !== "leaves") calm = reports(day);
    const left = await day.emptyQueue();
    const last = await run(day);
    await wait(200);
    say(outcome === "leaves" ? "the site reports no error" : "afterwards the site reports no error any more", reports(day) === calm, `${reports(day) - calm} reports`);
    const proofs = outcome === "open" && arrived ? 2 : 1;
    say("afterwards the queue goes on by itself: nothing waits, the timer is green, nothing came twice", left === 0 && last.status === 200 && got().join() === `1,${proofs}`, `${left} waiting, ${says(last)}; arrived ${got()}`);
    await counted(day, into, fault);
  }
  quiet(day, into, new RegExp(`${STAND_IN.source}|"class":"(?:mail_provider|unknown|timeout|connection_failed)"[^}]*"route":"/api/mail"|mail provider refused the account|queued mail is held`));
  return into;
}

/** Act 7: a version with the other sender takes over, and the first one comes back. Nothing in the queue is lost or sent twice. */
export async function actOtherSender(day: Day, other: readonly string[] | null): Promise<Notes> {
  const into = notes();
  const say = (name: string, ok: boolean, read: unknown) => void into.checks.push(check(name, ok, read));
  if (!other) {
    say("the other sender takes over", false, "not walked: no build with the other sender was given");
    return into;
  }
  const { box, otherBox } = day;
  day.storeCompletionKey();
  let site = await day.start();
  day.front.show(site.address);
  /** The version changes in the middle of traffic, as on the host: the old one ends what it has begun. */
  const change = async (command?: readonly string[]) => {
    const next = await day.start({}, command);
    for (const one of [box, otherBox]) one.delay(300);
    const stopTimer = mailTimer(day);
    const flow = traffic(day, 12, 4);
    try {
      await wait(1_600);
      await someoneAccepted(flow);
      day.front.show(next.address);
      await flow.all;
      await finished(day, site.address);
      await wait(1_500); // A mail on its way.
      await site.stop();
      site = next;
    } finally {
      await stopTimer();
      for (const one of [box, otherBox]) one.delay(0);
    }
    return flow.sent.filter(({ word }) => word !== "accepted").length;
  };

  const before = await day.submit("request");
  await day.emptyQueue();
  // An open outcome each for a note and a proof mail, then the limit of the day: two more wait untouched.
  box.fault("cut-off");
  const heldLead = await day.submit("contact");
  await run(day);
  const openRequest = await day.submit("request");
  await run(day);
  box.fault("too-fast");
  const waitingLead = await day.submit("contact");
  const waitingRequest = await day.submit("request");
  const stuck = await run(day);
  say(`${box.sender} has reached its limit: one note is held, one proof mail is open, two mails wait`, stuck.status === 503 && stuck.body.held === 1 && stuck.body.retrying === 1 && stuck.body.transient === 1, says(stuck));
  await counted(day, into, "before the other sender", { moving: true });

  const from = [day.mails.length, box.asked()];
  const missed = await change(other);
  const asked = box.asked();
  await day.mailRun();
  const through = [leadNote(receiptOf(day, waitingLead.key)), (mail: Mail) => mail.to === waitingRequest.key].map((find) => day.mails.filter(find).map(({ via }) => via).join("+") || "none");
  say(`${otherBox.sender} takes over in the middle of traffic: everybody was accepted, what waited leaves through it once`, missed === 0 && through.every((via) => via === otherBox.sender), `${missed} not accepted; the two that waited: ${through.join(", ")}`);
  say(`${box.sender} is asked no more, although its settings are still there`, box.asked() === asked && day.mails.slice(from[0]).every(({ via }) => via === otherBox.sender), `${asked - from[1]} times until the change, ${box.asked() - asked} after it`);
  const { id } = await rowOf(day, openRequest.key);
  day.twice.add(id);
  const link = tokenIn(linkIn(day.mailTo(openRequest.key)[0] ?? { text: "", data: {} }));
  const early = await day.confirm(link);
  await minutesPass(day, 20);
  const resent = await run(day);
  const proofs = day.mailTo(openRequest.key);
  say("the open proof mail goes again through the new sender with the same link; the held note is not sent again", proofs.map(({ via }) => via).join() === [box.sender, otherBox.sender].join() && new Set(proofs.map(linkIn)).size === 1 && day.mails.filter(leadNote(receiptOf(day, heldLead.key))).length === 1 && resent.body.held === 1, `${proofs.map(({ via }) => via).join(", ")}; ${says(resent)}`);

  const late = await day.confirm(link);
  say("the link of that mail does not confirm before it went again, and confirms after it", early === NOT_YET && late === '{"verified":true}', `${early}, then ${late}`);

  // A link of the first sender's days, confirmed now: the note to us leaves through the new one.
  const confirmed = await day.confirm(tokenIn(linkIn(day.mailTo(before.key)[0] ?? { text: "", data: {} })));
  const [request] = await requestOf(day, before.key);
  const handled = await byHand(day, "it is there", (await rowOf(day, heldLead.key)).id);
  const left = await day.emptyQueue();
  const about = day.mails.filter(noteAbout(request.id));
  say("a request from before is finished: confirmed, one note to us, closed", confirmed === '{"verified":true}' && about.length === 1 && about[0].via === otherBox.sender && (await day.complete(request.id, "lifeos")).body.includes('"completed":true'), `${confirmed}, note through ${about.map(({ via }) => via).join("+") || "none"}`);
  say("the held note is settled by hand and nothing waits", handled === 1 && left === 0, `${handled} row, ${left} waiting`);
  await counted(day, into, "with the other sender");

  box.fault(null);
  const [mailsBefore, askedBefore] = [day.mails.length, box.asked()];
  const missedBack = await change();
  const askedOther = otherBox.asked();
  const back = [await day.submit("contact"), await day.submit("request")];
  const waiting = await day.emptyQueue();
  const after = day.mails.slice(mailsBefore);
  say(`back to ${box.sender}: everybody was accepted and new mails leave through it`, missedBack === 0 && waiting === 0 && otherBox.asked() === askedOther && back.every(({ word }) => word === "accepted") && box.asked() > askedBefore && day.mailTo(back[1].key).map(({ via }) => via).join() === box.sender, `${missedBack} not accepted, ${waiting} waiting, ${after.filter(({ via }) => via === otherBox.sender).length} mails through ${otherBox.sender} until the change, ${after.filter(({ via }) => via === box.sender).length} through ${box.sender}`);
  await counted(day, into, "back again");
  quiet(day, into, new RegExp(`${STAND_IN.source}|"class":"(?:mail_provider|unknown|connection_failed)"[^}]*"route":"/api/mail"|queued mail is held`), { oneSender: false });
  return into;
}
