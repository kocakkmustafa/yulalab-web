import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { SETTINGS } from "../scripts/ops/cut-over-list.mjs";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { googleTransport } from "@/server/mail-google";
import { forgetGoogleToken, googleMailSetup } from "@/server/mail-google-auth";
import { sesTransport } from "@/server/mail-ses";
import { sesMailSetup } from "@/server/mail-ses-auth";
import { answerOf, neither, reason, solvedBefore, staysHeld, traffic } from "../scripts/ops/rehearsal/acts";
import { FAULTS } from "../scripts/ops/rehearsal/mail-acts";
import { type Mail, readMail, startBoxes, stopBoxes } from "../scripts/ops/rehearsal/mailbox";
import { senderIn, withSender } from "../scripts/ops/rehearsal/run";
import {
  ACTS, type Count, countRecords, emptyRow, joinReports, judgeCount, judgePaths, type Kept, OWN_SITE, PATHS, pathsCsv, type PathRow, type Report, resultOf, type Told, toMarkdown, verdict,
} from "../scripts/ops/rehearsal/record";
import { askFront, HIDDEN, hideIn, linkIn, pagePath, readCookie, redirectTo, saidBy, startFront, tokenIn } from "../scripts/ops/rehearsal/stage";
import { BUILD, CLOSED, halfSetsOf, OLDEST_WAY_BACK, orderOf, RESTING_BUILD, SENDER_SETTINGS, STAY_OFF } from "../scripts/ops/rehearsal/switches";

/** YL-080: when the opening rehearsal is red. Nothing here starts a site. */
const rows = (): PathRow[] => PATHS.flatMap(({ id, form }, p) => SUPPORTED_LOCALES.map((locale, l) => {
  const row = emptyRow(p * SUPPORTED_LOCALES.length + l + 1, id, locale, pagePath(locale, `/delete-account/${id}`));
  return form
    ? { ...row, target: "form", accepted: "ok", number: `n-${row.nr}`, mail: "m", link: "l", confirmed: "c", note: "n", action: "200", answer: "0 mails", status: "closed" }
    : { ...row, target: "308 elsewhere" };
}));
const redOf = (checks: { name: string; ok: boolean }[]) => checks.filter(({ ok }) => !ok).map(({ name }) => name);

describe("the 42 paths", () => {
  it("42 rows: 28 delivered here, 14 shown their own site and not called a delivery", () => {
    const all = rows();
    expect(all).toHaveLength(42);
    expect(redOf(judgePaths(all))).toEqual([]);
    expect(all.filter((row) => resultOf(row) === "delivered")).toHaveLength(28);
    expect(all.filter((row) => resultOf(row) === OWN_SITE)).toHaveLength(14);
  });
  it.each<[string, (all: PathRow[]) => void]>([
    ["every product and language once", (all) => void all.pop()],
    ["every product and language once", (all) => void (all[0].locale = "en")],
    ["no row with an open step", (all) => void (all[3].note = "")],
    ["no row with an open step", (all) => void (all[41].accepted = "a link is no delivery")],
    ["every request has its own number", (all) => void (all[1].number = all[0].number)],
    ["no red row", (all) => void all[2].faults.push("the proof mail is in another language")],
  ])("red: %s", (name, spoil) => {
    const all = rows();
    spoil(all);
    expect(redOf(judgePaths(all))).toContain(name);
  });
});

describe("lost records", () => {
  const told: Told[] = [{ key: "a", said: "accepted", receipt: "YL-1" }, { key: "b", said: "accepted" }, { key: "c", said: "closed" }, { key: "d", said: "again" }];
  const kept: Kept[] = [{ key: "a", receipt: "YL-1", mails: ["1"], missing: [] }, { key: "b", mails: ["2", "3"], missing: [] }];
  const sent = new Map([["1", 1], ["2", 1], ["3", 1]]);
  const red = (count: Count, moving = false) => redOf(judgeCount("x", count, { moving })).map((name) => name.slice(3));

  it("nothing is red when the three sides agree", () => {
    expect(countRecords(told, kept, sent)).toMatchObject({ told: 4, accepted: 2, closed: 1, again: 1, kept: 2, lost: 0, mails: 3 });
    expect(red(countRecords(told, kept, sent))).toEqual([]);
  });
  it.each<[string, () => Count]>([
    ["lost records", () => countRecords(told, kept.slice(0, 1), new Map([["1", 1]]))],
    ["half answers", () => countRecords([...told, { key: "e", said: "half" }], kept, sent)],
    ["wrong numbers", () => countRecords([{ ...told[0], receipt: "YL-2" }, ...told.slice(1)], kept, sent)],
    ["doubled records", () => countRecords(told, [...kept, kept[0]], sent)],
    ["records without a part", () => countRecords(told, [{ ...kept[0], missing: ["consent"] }, kept[1]], sent)],
    ["mails sent twice", () => countRecords(told, kept, new Map([...sent, ["1", 2]]))],
  ])("a difference of one is red, also while people send: %s", (name, count) => {
    expect(red(count())).toEqual([name]);
    expect(red(count(), true)).toEqual([name]);
  });
  it("a record kept although it was refused, or a mail that never left, is red once it is quiet", () => {
    const refused = countRecords(told, [...kept, { key: "c", mails: [], missing: [] }], sent);
    expect([red(refused, true), red(refused)]).toEqual([[], ["records nobody was told about"]]);
    const waiting = countRecords(told, kept, new Map([["1", 1], ["2", 1]]));
    expect([red(waiting, true), red(waiting)]).toEqual([[], ["mails that never left"]]);
  });
  it("a proof mail with an open outcome has to be there exactly twice, and only that one", () => {
    const times = (n: number) => red(countRecords(told, kept, new Map([...sent, ["2", n]]), new Set(["2"])));
    expect([times(1), times(2), times(3)]).toEqual([["mails sent twice"], [], ["mails sent twice"]]);
    expect(red(countRecords(told, kept, new Map([...sent, ["1", 2], ["2", 2]]), new Set(["2"])))).toEqual(["mails sent twice"]);
  });
  it("a mail that belongs to no record is red once it is quiet", () => {
    const stray = countRecords(told, kept, new Map([...sent, ["9", 1]]));
    expect([red(stray, true), red(stray)]).toEqual([[], ["mails without a record"]]);
  });
  it("a count of nothing proves nothing", () => {
    expect(red(countRecords([], [], new Map()))).toEqual(["something was counted"]);
  });
});

describe("our note after the mail sender was away", () => {
  it.each<[boolean, "google" | "sendgrid", boolean]>([
    [true, "google", true], [true, "sendgrid", false], [false, "google", false], [false, "sendgrid", false],
  ])("Workers runtime %s, sender %s: held for a person %s", (worker, sender, held) => {
    expect(staysHeld({ worker, sender })).toBe(held);
  });
});

describe("the report", () => {
  const report = (): Report => ({
    startedAt: "2026-12-23T00:00:00.000Z", commit: null, build: "b", sender: "google (the commit says sendgrid)", paths: rows(),
    acts: ACTS.map((id) => ({ id, title: id, seconds: 1, checks: [{ name: "one", ok: true, says: "yes" }], counts: { end: countRecords([{ key: "a", said: "accepted" }], [{ key: "a", mails: [], missing: [] }], new Map()) }, lines: [] })),
  });
  it("passes only with every act walked, and adds up what was lost", () => {
    expect(verdict(report())).toEqual({ passed: true, lost: 0, red: [], notMeasured: [] });
    const short = report();
    short.acts.pop();
    expect(verdict(short)).toMatchObject({ passed: false, red: ["one-back: not walked"] });
    const lost = report();
    lost.acts[1].counts.end.lost = 1;
    expect(verdict(lost).lost).toBe(1);
  });
  describe("walked in parts (YL-092)", () => {
    const partOf = (...ids: string[]): Report => ({ ...report(), part: ids, paths: ids.includes("paths") ? rows() : [], acts: report().acts.filter(({ id }) => ids.includes(id)) });
    const both = () => [partOf("staff", "closing", "half-sets"), partOf("paths", "forms", "mail-faults", "other-sender", "one-back")];
    it("a part is judged by its own acts and says so; the parts together are the whole report in its order", () => {
      expect(both().map((one) => verdict(one).red)).toEqual([[], []]);
      expect(toMarkdown(both()[0]).split("\n")[0]).toBe("# Opening rehearsal, only staff, closing, half-sets: PASSED");
      const broken = partOf("staff", "closing");
      broken.acts.pop();
      expect(verdict(broken).red).toEqual(["closing: not walked"]);
      expect(joinReports(both(), report().commit)).toEqual(report());
    });
    it("a part that is missing is red, and nothing else is ever joined", () => {
      expect(verdict(joinReports(both().slice(0, 1), report().commit)).red).toEqual(["paths: not walked", "forms: not walked", "mail-faults: not walked", "other-sender: not walked", "one-back: not walked"]);
      expect(() => joinReports([], null)).toThrow("no part");
      expect(() => joinReports(both(), "f".repeat(40))).toThrow("not of the commit asked for");
      expect(() => joinReports([...both(), partOf("staff")], report().commit)).toThrow("in two parts");
      for (const name of ["commit", "build", "sender"] as const) expect(() => joinReports([both()[0], { ...both()[1], [name]: "other" }], report().commit)).toThrow(`another ${name}`);
    });
  });
  it("says what was not measured, in the first line and by itself, and never as a green check", () => {
    const made = report();
    made.acts[1].notMeasured = ["3D scene"];
    const text = toMarkdown(made);
    expect(text.split("\n")[0]).toBe("# Opening rehearsal: PASSED, without: 3D scene");
    expect(text).toContain("- 3D scene: not measured here");
    expect(text).toContain("Mail sender: google (the commit says sendgrid)."); // Which of the two kinds was walked.
    expect(text).not.toMatch(/\| ok \|.*3D scene/);
  });
  it("names what the browser waited for", () => {
    expect(reason(new Error("locator.click: Timeout 30000ms exceeded.\nCall log:\n\u001b[2m  - waiting for locator('main form button')\u001b[22m\n\u001b[2m  - element is not stable\u001b[22m\n")))
      .toBe("locator.click: Timeout 30000ms exceeded. > waiting for locator('main form button') > element is not stable");
    expect(reason("x")).toBe("x");
  });
  it("writes one line per path, and a sign inside a cell does not break the table", () => {
    const made = report();
    made.paths[0].accepted = 'a | b "c"\nd';
    const lines = toMarkdown(made).split("\n").filter((line) => /^\| \d+ \|/.test(line));
    expect(lines).toHaveLength(42);
    expect(new Set(lines.map((line) => line.replaceAll("\\|", "").split("|").length)).size).toBe(1);
    expect(pathsCsv(made.paths)).toContain('"a | b ""c""\nd"');
  });
});

describe.each(["sendgrid", "google", "ses"] as const)("the switches, mail sender %s", (sender) => {
  const ORDER = orderOf(sender);
  const HALF_SETS = halfSetsOf(sender);
  const known = new Set(SETTINGS.map(({ name }: { name: string }) => name));
  it("knows every switch of the day, and none the day does not know", () => {
    const outside = ["NEXT_PUBLIC_W8_EXPERIENCE", "YULA_BUILD_SHA"]; // Of the build, not of the list of the day.
    const named = ORDER.flatMap(({ name, needs }) => [name, ...needs]);
    expect(named.filter((name) => !known.has(name) && !outside.includes(name))).toEqual([]);
    const switches = SETTINGS.filter(({ place, kind }: { place: string; kind: string }) => place === "file" && kind === "switch").map(({ name }: { name: string }) => name);
    expect(switches.filter((name: string) => !ORDER.some((step) => step.name === name) && !(name in STAY_OFF))).toEqual([]);
    expect(Object.keys(STAY_OFF).filter((name) => ORDER.some((step) => step.name === name))).toEqual([]);
  });
  it("asks for the settings of this sender and of no other, and takes each away once", () => {
    const own = SENDER_SETTINGS[sender];
    const foreign = Object.entries(SENDER_SETTINGS).flatMap(([name, settings]) => (name === sender ? [] : settings));
    const needs = ORDER.flatMap((step) => step.needs);
    expect(own.filter((name) => !needs.includes(name))).toEqual([]);
    expect(foreign.filter((name) => needs.includes(name))).toEqual([]);
    for (const name of own) expect(HALF_SETS.filter(({ change }) => name in change && change[name] === undefined)).toHaveLength(1);
  });
  it("puts what a switch needs before it", () => {
    const at = (name: string) => ORDER.findIndex((step) => step.name === name);
    for (const [i, { name, needs }] of ORDER.entries()) for (const need of needs) if (at(need) >= 0) expect(at(need), `${need} before ${name}`).toBeLessThan(i);
    expect(at("ALTCHA_ENABLED")).toBeLessThan(at("LEADS_ENABLED"));
    expect(at("REQUEST_GATE_ENABLED")).toBeLessThan(at("LEADS_ENABLED"));
    expect(at("LEADS_ENABLED")).toBeLessThan(at("MAIL_CRON_SECRET"));
  });
  it("builds with every switch the build reads, and closes with two of them", () => {
    expect(ORDER.filter(({ read }) => read !== "run").map(({ name }) => name).sort()).toEqual(Object.keys(BUILD).sort());
    expect(Object.entries(RESTING_BUILD).filter(([name, value]) => BUILD[name] !== value)).toEqual(Object.entries(CLOSED));
    expect(new Set(HALF_SETS.map(({ id }) => id)).size).toBe(HALF_SETS.length);
    for (const { id, change } of HALF_SETS) for (const name of Object.keys(change)) expect(ORDER.some((step) => step.name === name || step.needs.includes(name)), `${id} ${name}`).toBe(true);
  });
});

describe("what a person was told", () => {
  it.each([
    [201, "{}", "accepted", "accepted"], [202, "{}", "accepted", "accepted"],
    [503, '{"error":"not_accepting_submissions"}', "closed", "closed"], [503, '{"error":"studio_not_accepting_submissions"}', "closed", "closed"],
    [503, '{"error":"storage_unavailable"}', "unavailable", "again"], [429, "{}", "refused", "again"], [403, '{"error":"challenge"}', "refused", "again"],
    [200, "{}", "half", "half"], [500, "", "half", "half"], [502, "", "half", "half"], [0, "", "half", "half"], [503, "", "half", "half"], [403, '{"error":"origin"}', "half", "half"],
  ])("%i %s: %s", (status, body, word, told) => {
    expect(saidBy(status, body)).toEqual({ word, told });
  });
});

/** YL-110: main was red once with "6 accepted, 13 closed of 20", and nobody could say what the twentieth had been told. */
describe("a closing names the request that got neither answer", () => {
  it.each<[string, Parameters<typeof answerOf>[0], string]>([
    ["the site's own word", { status: 503, body: '{"error":"storage_unavailable"}', proof: 200 }, "503 storage_unavailable, check against robots 200"],
    ["an answer of the front", { status: 502, body: "", proof: 200 }, "502 without a word of the site, check against robots 200"],
    ["a broken connection", { status: 0, body: "", error: "connection", proof: 200 }, "no answer (connection), check against robots 200"],
    ["no answer in time, after a check that broke off", { status: 0, body: "", error: "timeout", proof: "connection" }, "no answer (timeout), check against robots connection"],
    ["never a longer piece of the body", { status: 400, body: '{"error":"a sentence with nobody@example.com"}', proof: 200 }, "400 without a word of the site, check against robots 200"],
  ])("%s", (_, got, says) => {
    expect(answerOf(got)).toBe(says);
  });
  it("says when it was sent and answered, on either side of the change, and is silent about the others", () => {
    const one = { kind: "contact", says: "503 storage_unavailable, check against robots 200" } as const;
    const sent = [
      { ...one, from: 1_000, at: 1_100, word: "accepted" }, { ...one, from: 1_400, at: 2_600, word: "unavailable" }, { ...one, from: 2_100, at: 2_200, word: "closed" },
    ];
    expect(neither(sent, 2_000)).toBe("; contact unavailable: 503 storage_unavailable, check against robots 200, sent 600 ms before the change, answered 600 ms after it");
    expect(neither([sent[0], sent[2]], 2_000)).toBe("");
  });
  it("four of five have done the check before they send, each for the form they send; every fifth does it on the spot", async () => {
    const asked: string[] = [];
    const solved = await solvedBefore({ solve: async (kind) => { asked.push(kind); return { from: "nobody", altcha: kind, proof: 200 }; } }, 20);
    expect(solved.map((one, i) => (one ? "" : i)).filter(String)).toEqual([2, 7, 12, 17]);
    expect(asked).toHaveLength(16);
    expect(solved.slice(3, 11).map((one) => one?.altcha)).toEqual(["request", "contact", "request", "studio", undefined, "contact", "request", "studio"]);
  });
});

describe("people who send while something is switched", () => {
  it("each sends with the check they have done, and with none when they do it on the spot", async () => {
    const sent: unknown[][] = [];
    const day = { submit: async (kind: string, { solved }: { solved?: { from: string } }) => { sent.push([kind, solved?.from]); return { word: "accepted", status: 202, body: "", proof: 200 }; } };
    const flow = traffic(day as unknown as Parameters<typeof traffic>[0], 4, 1_000, [{ from: "first", proof: 200 }, { from: "second", proof: 200 }, undefined, { from: "fourth", proof: 200 }]);
    await flow.all;
    expect(sent).toEqual([["contact", "first"], ["request", "second"], ["studio", undefined], ["request", "fourth"]]);
    expect(flow.sent).toHaveLength(4);
  });
});

describe("the mailbox", () => {
  const link = `https://yulalab.com/ar/data-request/verify#token=${"a".repeat(104)}`;
  const handed = { personalizations: [{ to: [{ email: "a@example.com" }], custom_args: { yulalab_outbox_id: "1" }, dynamic_template_data: { url: link } }], from: { email: "f", name: "F" } } as const;
  it("reads our own mail and a stored one", () => {
    const own = readMail({ ...handed, personalizations: [{ to: [{ email: "a@example.com" }], custom_args: { yulalab_outbox_id: "1" } }], subject: "s", content: [{ type: "text/plain", value: `x ${link}` }, { type: "text/html", value: "<p>" }] });
    expect(own).toMatchObject({ id: "1", to: "a@example.com", from: "F <f>", subject: "s", html: "<p>", template: "" });
    expect([linkIn(own), linkIn(readMail({ ...handed, personalizations: [handed.personalizations[0]] as never, template_id: "d-1" })), tokenIn(link)]).toEqual([link, link, "a".repeat(104)]);
    expect(linkIn({ text: "no link", data: {} })).toBe("");
  });
});

describe("the pretended Google", () => {
  const identity = { fromEmail: "yula@yulalab.com", fromName: "Yula Läb", replyToEmail: "reply@yulalab.com" };
  const link = `https://yulalab.com/ar/data-request/verify#token=${"a".repeat(104)}`;
  const proof = { eventType: "data_request_verification", to: "a@example.com", locale: "en", displayLocale: "ar", data: { requestType: "delete", verificationUrl: link.replace("/ar/", "/en/") } };
  /** The site's own sender, led to the pretended one as local-only.cjs does it. */
  async function open() {
    forgetGoogleToken(); // Of the test before.
    const mails: Mail[] = [];
    const boxes = await startBoxes((mail) => mails.push(mail));
    const setup = googleMailSetup(boxes.google.settings);
    if (!setup.ready) throw new Error("not set up");
    const at = boxes.google.settings.LOAD_GOOGLE_URL;
    const lead = (input: string | URL | Request, init?: RequestInit) => fetch(new URL(new URL(String(input)).pathname, at), init);
    const send = (value = setup.value) => googleTransport(value, identity as never, lead as typeof fetch).send(proof as never);
    return { mails, box: boxes.google, send, value: setup.value, stop: () => stopBoxes(boxes) };
  }
  it("takes a mail of the site's own sender, reads it as a person would, and refuses another key, user or token", async () => {
    const one = await open();
    try {
      await one.send();
      expect(one.mails).toMatchObject([{ via: "google", id: "", about: "request a@example.com", to: "a@example.com", from: "Yula Läb <yula@yulalab.com>", html: "" }]);
      expect(linkIn(one.mails[0])).toBe(link);
      one.box.forgetTokens();
      await expect(one.send()).rejects.toMatchObject({ status: 401 }); // The access token of before.
      await expect(one.send({ ...one.value, user: "somebody@example.com" })).rejects.toMatchObject({ status: 401 });
      const other = await open();
      await other.stop();
      await expect(one.send({ ...one.value, privateKey: other.value.privateKey })).rejects.toMatchObject({ status: 401 });
      expect(one.mails).toHaveLength(1);
      await one.send();
      expect(one.mails).toHaveLength(2);
      await one.box.away(true);
      await expect(one.send()).rejects.toMatchObject({ status: 503 });
      await one.box.away(false);
      await one.send();
      expect(one.mails).toHaveLength(3);
    } finally {
      await one.stop();
    }
  });
  it("shows no line of the site that holds a piece of the key, a token or an address", async () => {
    const one = await open();
    try {
      await one.send();
      const { private_key: pem } = JSON.parse(one.box.settings.MAIL_GOOGLE_KEY) as { private_key: string };
      const bare = pem.split("\n").slice(1, -2).join("");
      const token = one.box.secrets().at(-1)!;
      for (const line of [`x ${bare}`, `x ${bare.slice(200, 300)}`, `Bearer ${token}`, "to a@example.com", "-----BEGIN PRIVATE KEY"]) expect(hideIn(line, one.box.secrets()) === HIDDEN).toBe(true);
      expect(hideIn("mail drain aborted", one.box.secrets())).toBe("mail drain aborted");
    } finally {
      await one.stop();
    }
  });
  it("has every fault for Google, and says for the others which one has no counterpart", () => {
    expect(new Set(FAULTS.map(({ fault }) => fault)).size).toBe(FAULTS.length);
    expect(FAULTS.filter(({ google }) => typeof google !== "string")).toEqual([]);
    expect(FAULTS.filter(({ sendgrid }) => typeof sendgrid !== "string").map(({ fault }) => fault)).toEqual(["token-refused", "token-silent", "limit"]);
    expect(FAULTS.filter(({ ses }) => typeof ses !== "string").map(({ fault }) => fault)).toEqual(["token-refused", "token-silent"]);
  });
});

describe("the pretended Amazon", () => {
  const identity = { fromEmail: "yula@yulalab.com", fromName: "Yula Läb", replyToEmail: "reply@yulalab.com" };
  const link = `https://yulalab.com/ar/data-request/verify#token=${"a".repeat(104)}`;
  const proof = { eventType: "data_request_verification", to: "a@example.com", locale: "en", displayLocale: "ar", data: { requestType: "delete", verificationUrl: link.replace("/ar/", "/en/") } };
  async function open() {
    const mails: Mail[] = [];
    const boxes = await startBoxes((mail) => mails.push(mail));
    const setup = sesMailSetup(boxes.ses.settings);
    if (!setup.ready) throw new Error("not set up");
    /** `change`: what reaches Amazon is not what was signed. */
    const send = (value = setup.value, change: (body: string) => string = (body) => body) => {
      const lead = (input: string | URL | Request, init?: RequestInit) => fetch(new URL(new URL(String(input)).pathname, boxes.ses.settings.LOAD_SES_URL), { ...init, body: change(String(init?.body)) });
      return sesTransport(value, identity as never, lead as typeof fetch).send(proof as never);
    };
    return { mails, box: boxes.ses, send, value: setup.value, stop: () => stopBoxes(boxes) };
  }
  it("takes a mail of the site's own sender, reads it as a person would, and refuses another key, a changed mail and an old signature", async () => {
    const one = await open();
    try {
      await one.send();
      expect(one.mails).toMatchObject([{ via: "ses", id: "", about: "request a@example.com", to: "a@example.com", from: "Yula Läb <yula@yulalab.com>", html: "" }]);
      expect(linkIn(one.mails[0])).toBe(link);
      const other = [...one.value.secret].reverse().join("");
      await expect(one.send({ ...one.value, secret: other })).rejects.toMatchObject({ status: 403 });
      await expect(one.send({ ...one.value, keyId: `${one.value.keyId}A` })).rejects.toMatchObject({ status: 403 });
      await expect(one.send(one.value, (body) => `${body} `)).rejects.toMatchObject({ status: 403 });
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 600_000 });
      const late = one.send(one.value, (body) => { vi.useRealTimers(); return body; });
      await expect(late).rejects.toMatchObject({ status: 403 });
      expect(one.mails).toHaveLength(1);
      await one.box.away(true);
      await expect(one.send()).rejects.toMatchObject({ status: 503 });
      await one.box.away(false);
      await one.send();
      expect(one.mails).toHaveLength(2);
      expect(one.box.unread()).toBe(0);
    } finally {
      vi.useRealTimers();
      await one.stop();
    }
  });
  it("shows no line of the site that holds a piece of the key or its name", async () => {
    const one = await open();
    try {
      const { secret, keyId } = one.value;
      for (const line of [`x ${secret}`, `x ${secret.slice(0, 25)}`, `x ${secret.slice(15)}`, `Credential=${keyId}/x`]) expect(hideIn(line, one.box.secrets()) === HIDDEN).toBe(true);
      expect(hideIn("mail drain aborted", one.box.secrets())).toBe("mail drain aborted");
    } finally {
      await one.stop();
    }
  });
});

describe("the mail switch of a checkout", () => {
  const file = readFileSync(path.resolve(import.meta.dirname, "../src/data/mail-provider-switch.ts"), "utf8");
  it("is read and written in the file as it stands, and nowhere else in it", () => {
    expect(senderIn(file)).toBe(MAIL_PROVIDER);
    for (const sender of ["google", "ses", "sendgrid"] as const) {
      const text = withSender(file, sender);
      expect(senderIn(text)).toBe(sender);
      expect(withSender(text, MAIL_PROVIDER)).toBe(file);
    }
    for (const broken of ["", `${file}${file}`, file.replaceAll('"', "'")]) expect(() => senderIn(broken)).toThrow("names no sender");
  });
});

describe("the front", () => {
  const listen = async (answer: http.RequestListener) => {
    const server = http.createServer(answer);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
  };
  it("lets the version that got a request answer it, also after the change, and shows only this computer", async () => {
    let finish = () => {};
    const old = await listen((_, answer) => { finish = () => void answer.end("old"); });
    const next = await listen((_, answer) => void answer.end("new"));
    const front = await startFront();
    try {
      expect((await fetch(front.address)).status).toBe(502);
      front.show(old.address);
      const first = fetch(front.address).then((answer) => answer.text());
      await expect.poll(() => front.busy(old.address)).toBe(1);
      front.show(next.address);
      expect(await (await fetch(`${front.address}//elsewhere.example/x`)).text()).toBe("new");
      finish();
      expect(await first).toBe("old");
      await expect.poll(() => front.busy(old.address)).toBe(0);
      for (const away of ["https://yulalab.com", "http://example.com:80", "https://127.0.0.1:1"]) expect(() => front.show(away)).toThrow("this computer only");
    } finally {
      await front.stop();
      await old.stop();
      await next.stop();
    }
  });
});

describe("the browser's way to the front", () => {
  const front = "http://127.0.0.1:4000";
  it("keeps the part behind # over a redirect of ours, and goes nowhere else", () => {
    const from = new URL("https://yulalab.com/tr/data-request/verify#token=1");
    for (const to of ["/data-request/verify", `${front}/data-request/verify`, "https://yulalab.com/data-request/verify"]) expect(redirectTo(from, to, front).href).toBe("https://yulalab.com/data-request/verify#token=1");
    for (const to of ["https://links.yulalab.com/", "//elsewhere.example/x", "https://yulalab.com.example/"]) expect(() => redirectTo(from, to, front)).toThrow("redirected to");
  });
  it("reads the cookies of an answer as a browser does", () => {
    const { gone, cookie } = readCookie("yula_count_visits=yes; Path=/; Max-Age=60; SameSite=Lax; Domain=yulalab.com; Secure");
    expect(gone).toBe(false);
    expect(cookie).toMatchObject({ name: "yula_count_visits", value: "yes", domain: ".yulalab.com", path: "/", secure: true, httpOnly: false, sameSite: "Lax" });
    expect(cookie.expires).toBeGreaterThan(Date.now() / 1_000 + 50);
    expect(readCookie("a=b=c; HttpOnly; SameSite=Strict").cookie).toMatchObject({ value: "b=c", domain: "yulalab.com", expires: -1, httpOnly: true, sameSite: "Strict" });
    expect(readCookie("a=; Max-Age=0").gone).toBe(true);
  });
  it("asks under the real name, sends the body whole, and follows nothing", async () => {
    const server = http.createServer((asked, answer) => {
      asked.setEncoding("utf8");
      let text = "";
      asked.on("data", (part: string) => { text += part; }).on("end", () => answer.writeHead(303, { location: "/next", "set-cookie": ["a=1", "b=2"] }).end(`${asked.headers.host} ${asked.headers["accept-encoding"]} ${text}`));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const got = await askFront(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { method: "POST", path: "/x", headers: { "accept-encoding": "gzip" }, body: Buffer.from("ş=1") });
      expect([got.status, got.headers["set-cookie"], got.body.toString()]).toEqual([303, ["a=1", "b=2"], "yulalab.com undefined ş=1"]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// Each starts a program of its own: a second of work, and on a busy computer more than the usual five of waiting.
describe("the command, started as the workflow starts it", { timeout: 60_000 }, () => {
  const run = (...words: string[]) => spawnSync(process.execPath, ["--import", "tsx", "scripts/ops/rehearsal/run.ts", ...words], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8" });
  const lines = (settings: Readonly<Record<string, string>>) => Object.entries(settings).map(([name, value]) => `${name}=${value}\n`).join("");
  it.each([[["build"], BUILD], [["build", "resting"], RESTING_BUILD]] as const)("%j prints its settings and nothing else", (words, settings) => {
    const { status, stdout, stderr } = run(...words);
    expect([status, stdout, stderr]).toEqual([0, lines(settings), ""]);
  });
  it.each([["walk"], ["sender", "Google"]])("an unknown word is red: %s %s", (...words) => {
    expect(run(...words)).toMatchObject({ status: 1, stderr: expect.stringContaining(`usage: run.ts ${words[0] === "sender" ? "sender" : "build"}`) });
  });
  it("names the sender and leaves the switch of the commit alone", () => {
    expect(run("sender", "commit")).toMatchObject({ status: 0, stdout: expect.stringMatching(new RegExp(`^mail sender ${MAIL_PROVIDER}, the commit says (?:google|ses|sendgrid)\n$`)) });
  });
});

it("YL-092: the page of the way back names the commit the act is walked with", () => {
  expect(OLDEST_WAY_BACK).toMatch(/^[0-9a-f]{40}$/);
  const page = readFileSync(path.resolve(import.meta.dirname, "../docs/operations/cloudflare-rollback.md"), "utf8");
  const section = page.slice(page.indexOf("## 5. With open forms"));
  expect(section.match(/\b[0-9a-f]{40}\b/g)).toEqual([OLDEST_WAY_BACK, OLDEST_WAY_BACK]);
});
