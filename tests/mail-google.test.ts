import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { mailTransport, type MailMessage } from "@/server/mail";
import { MIN_SEND_MS } from "@/server/mail-budget";
import { ownText } from "@/server/mail-content";
import { googleTransport } from "@/server/mail-google";
import { forgetGoogleToken, GOOGLE_MAIL_ENV, googleMailSetup, type GoogleMailSettings } from "@/server/mail-google-auth";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV, type MailIdentity } from "@/server/mail-identity";
import { headerWords, plainTextMail } from "@/server/mail-plain-text";
import { MailNotSentError, MailProviderRejectionError } from "@/server/mail-provider";

/**
 * YL-094: the sender for Google Workspace. The test answers in Google's place and makes its own key; no request leaves
 * this process, and no address or key here is a real one.
 */
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const ACCOUNT = "made-up@made-up-project.iam.gserviceaccount.com";
const USER = "sender@example.org";
const KEY_FILE = { type: "service_account", client_email: ACCOUNT, private_key_id: "key-1", private_key: PEM, token_uri: "https://evil.example/token" };
const TOKEN = "ya29.made-up-token";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const IDENTITY = { fromEmail: "from@example.org", fromName: "Yula Lab", replyToEmail: "reply@example.org" } as unknown as MailIdentity;
const PERSON = "ada.person@example.com";
const LINK = `https://yulalab.com/en/data-request/verify#token=${"ca".repeat(52)}`;

const env = (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value); };
const settings = (change: Record<string, unknown> = {}, user = USER): GoogleMailSettings => {
  const setup = googleMailSetup({ [GOOGLE_MAIL_ENV.key]: JSON.stringify({ ...KEY_FILE, ...change }), [GOOGLE_MAIL_ENV.user]: user });
  if (!setup.ready) throw new Error("the settings of the test are not usable");
  return setup.value;
};
const lead = (data: Record<string, unknown> = {}): MailMessage => ({
  outboxId: "11111111-1111-1111-1111-111111111111", eventType: "lead_internal_route", to: PERSON, locale: "tr", displayLocale: null,
  data: { receiptId: "YL-1", route: "studio", intent: "studio", ...data },
});
const verification = (displayLocale: string | null, change: Partial<MailMessage> = {}): MailMessage => ({
  ...lead(), eventType: "data_request_verification", locale: "en", displayLocale, data: { requestType: "access", verificationUrl: LINK }, ...change,
});

type Call = { url: string; init: RequestInit };
type Answer = (call: Call) => Response | Promise<Response>;
const tokenAnswer = (token: unknown = TOKEN, seconds: unknown = 3599) => () => Response.json({ access_token: token, expires_in: seconds, token_type: "Bearer" });
/** Google, made up: every call is written down. */
function google({ token = tokenAnswer(), send = () => Response.json({ id: "1" }) }: { token?: Answer; send?: Answer } = {}) {
  const calls: Call[] = [];
  const answers = { token, send };
  const fetchImpl = (async (target: string, init: RequestInit) => {
    const call = { url: target, init };
    calls.push(call);
    init.signal?.throwIfAborted();
    if (target === TOKEN_URL) return answers.token(call);
    if (target === SEND_URL) return answers.send(call);
    throw new Error(`unexpected address ${target}`);
  }) as unknown as typeof fetch;
  const to = (address: string) => calls.filter(({ url }) => url === address);
  return { calls, answers, fetchImpl, tokens: () => to(TOKEN_URL), sends: () => to(SEND_URL) };
}
const refused = (status: number, body: unknown = {}) => () => Response.json(body, { status });
const reason = (code: number, word: string) => ({ error: { code, message: `about ${PERSON}`, errors: [{ message: `about ${PERSON}`, domain: "usageLimits", reason: word }] } });
const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
};
/** The mail as Google would read it. */
function read(raw: string) {
  const mail = Buffer.from(raw, "base64url").toString("latin1");
  const cut = mail.indexOf("\r\n\r\n");
  const lines = mail.slice(0, cut).replace(/\r\n /g, "").split("\r\n");
  const words = (value: string) => value.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8"));
  const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(":")), words(line.slice(line.indexOf(":") + 2))]));
  return { mail, names: lines.map((line) => line.slice(0, line.indexOf(":"))), headers, text: Buffer.from(mail.slice(cut), "base64").toString("utf8") };
}
const sent = (call: Call) => read((JSON.parse(String(call.init.body)) as { raw: string }).raw);
const HEADERS = ["From", "Reply-To", "To", "Subject", "Auto-Submitted", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"];

const logged: string[] = [];
beforeEach(() => {
  forgetGoogleToken();
  logged.length = 0;
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
});
afterEach(() => {
  expect(logged).toEqual([]);
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

describe("which sender", () => {
  const identity = () => { for (const key of ["fromEmail", "fromName", "replyToEmail"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]); };
  const both = () => { identity(); env({ SENDGRID_API_KEY: "SG.made-up", [GOOGLE_MAIL_ENV.key]: JSON.stringify(KEY_FILE), [GOOGLE_MAIL_ENV.user]: USER }); };

  it("is the one the switch names and no other, with the settings of both there", async () => {
    both();
    const seen: string[] = [];
    const transport = mailTransport((async (target: string) => { seen.push(target); return target === TOKEN_URL ? tokenAnswer()() : new Response(null, { status: 202 }); }) as unknown as typeof fetch);
    // Our own text at both senders, so that no template id is needed here.
    const data = { requestId: "11111111-1111-1111-1111-111111111111", requestType: "access", product: null, receivedAt: "2026-01-01T00:00:00Z", pageLanguage: null };
    await transport.send({ ...lead(), eventType: "data_request_staff_notice", data });
    if (MAIL_PROVIDER === "google") expect(seen).toEqual([TOKEN_URL, SEND_URL]);
    else expect(seen).toEqual([expect.stringMatching(/^https:\/\/api\.sendgrid\.com\//)]);
  });

  it("Google, when it is chosen and both settings are there", async () => {
    both();
    const other = google();
    const transport = mailTransport(other.fetchImpl, "google");
    expect(transport.configured).toBe(true);
    await transport.send(lead());
    expect(other.calls.map(({ url }) => url)).toEqual([TOKEN_URL, SEND_URL]);
  });

  it.each([
    ["no key", { [GOOGLE_MAIL_ENV.key]: "" }], ["no user", { [GOOGLE_MAIL_ENV.user]: " " }], ["a broken key file", { [GOOGLE_MAIL_ENV.key]: "{" }],
    ["no sender address", { [MAIL_IDENTITY_ENV.fromEmail]: "" }],
  ])("chosen, but %s: not set up, nothing leaves, and the other sender does not take over", async (_name, change) => {
    both();
    env(change);
    const other = google();
    const transport = mailTransport(other.fetchImpl, "google");
    expect(transport.configured).toBe(false);
    await expect(transport.send(lead())).rejects.toThrow("mail transport is not configured");
    expect(other.calls).toEqual([]);
  });

  it("names the settings that are missing or not usable, never a value", () => {
    const { key, user } = GOOGLE_MAIL_ENV;
    const problems = (text: string | undefined, name: string | undefined) => {
      const setup = googleMailSetup({ [key]: text, [user]: name });
      return setup.ready ? [] : setup.problems;
    };
    const file = (change: Record<string, unknown>) => JSON.stringify({ ...KEY_FILE, ...change });
    expect(problems(file({}), USER)).toEqual([]);
    expect(problems(undefined, undefined)).toEqual([key, user]);
    for (const text of ["x", "null", "[]", file({ type: "authorized_user" }), file({ client_email: "ada@example.com" }), file({ client_email: `${ACCOUNT}\n` }),
      file({ private_key_id: "a b" }), file({ private_key: "secret" }), file({ private_key: PEM.replaceAll("PRIVATE KEY", "RSA PRIVATE KEY") }), file({ private_key: 5 })]) {
      expect(problems(text, USER), text.slice(0, 40)).toEqual([`INVALID_${key}`]);
    }
    for (const name of ["sender", "a@b", `${USER}\r\nBcc: x@example.org`, `${USER}, x@example.org`, `Sender <${USER}>`]) expect(problems(file({}), name), name).toEqual([`INVALID_${user}`]);
  });
});

describe("the access", () => {
  const post = (call: Call) => new URLSearchParams(String(call.init.body));
  const part = (assertion: string, index: number) => JSON.parse(Buffer.from(assertion.split(".")[index], "base64url").toString("utf8")) as Record<string, unknown>;

  it("asks with a statement signed by the key, for sending only, in the name of the user, at a fixed address", async () => {
    const other = google();
    const before = Math.floor(Date.now() / 1000);
    await googleTransport(settings(), IDENTITY, other.fetchImpl).send(lead());
    const [call] = other.tokens();
    expect(call.init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(post(call).get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const assertion = post(call).get("assertion")!;
    expect(part(assertion, 0)).toEqual({ alg: "RS256", typ: "JWT", kid: "key-1" });
    const claims = part(assertion, 1);
    expect(claims).toEqual({ iss: ACCOUNT, sub: USER, scope: "https://www.googleapis.com/auth/gmail.send", aud: TOKEN_URL, iat: claims.iat, exp: Number(claims.iat) + 600 });
    expect(Number(claims.iat)).toBeGreaterThanOrEqual(before);
    const [head, body, signature] = assertion.split(".");
    expect(verify("sha256", Buffer.from(`${head}.${body}`), pair.publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    const [send] = other.sends();
    expect(new Headers(send.init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(send.init).toMatchObject({ method: "POST", redirect: "manual" });
  });

  it("keeps the token for the next mails and asks anew before it ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const other = google();
    const transport = googleTransport(settings(), IDENTITY, other.fetchImpl);
    await transport.send(lead());
    vi.setSystemTime(Date.now() + 3_538_000);
    await transport.send(lead());
    expect(other.tokens()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2_000);
    await transport.send(lead());
    expect(other.tokens()).toHaveLength(2);
  });

  it("never keeps one longer than an hour, whatever the answer says", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const other = google({ token: tokenAnswer(TOKEN, 1e9) });
    const transport = googleTransport(settings(), IDENTITY, other.fetchImpl);
    await transport.send(lead());
    vi.setSystemTime(Date.now() + 3_600_000);
    await transport.send(lead());
    expect(other.tokens()).toHaveLength(2);
  });

  it("another key, account or user never gets the token of the one before", async () => {
    const other = google();
    const others = [settings(), settings({ private_key_id: "key-2" }), settings({ client_email: `other${ACCOUNT}` }), settings({}, "second@example.org")];
    for (const one of others) await googleTransport(one, IDENTITY, other.fetchImpl).send(lead());
    expect(other.tokens()).toHaveLength(4);
  });

  it("a token that the send refuses is thrown away, and the same mail is not tried again here", async () => {
    const other = google({ send: refused(401) });
    const transport = googleTransport(settings(), IDENTITY, other.fetchImpl);
    expect(await failure(transport.send(lead()))).toMatchObject({ status: 401, accountLevel: true });
    expect(other.sends()).toHaveLength(1);
    other.answers.send = () => Response.json({});
    await transport.send(lead());
    expect(other.tokens()).toHaveLength(2);
  });

  it.each<[string, Answer, number]>([
    ["refuses the key", refused(400, { error: "invalid_grant", error_description: `about ${USER}` }), 401],
    ["refuses the permission", refused(401, { error: "unauthorized_client" }), 401],
    ["is asked too often", refused(429), 429],
    ["is down", refused(500), 503],
    ["answers late", refused(408), 503],
    ["sends us elsewhere", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), 503],
    ["never answers", () => { throw new TypeError(`fetch failed ${ACCOUNT}`); }, 503],
    ["answers with something else", () => new Response("<html>"), 503],
    ["answers with nothing", () => Response.json(null), 503],
    ["gives no token", () => Response.json({}), 503],
    ["gives a token with a line break", tokenAnswer(`${TOKEN}\r\nx: y`), 503],
    ["gives a token without an end", tokenAnswer(TOKEN, "soon"), 503],
  ])("when the key check %s, the mail has certainly not left", async (_name, token, status) => {
    const other = google({ token });
    const error = await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send(lead()));
    expect(error).toBeInstanceOf(MailNotSentError);
    expect(error).toMatchObject({ status, ambiguous: false, transient: true });
    expect(other.sends()).toEqual([]);
  });

  it("a key that cannot sign is trouble with our account, before anybody is asked", async () => {
    const other = google();
    const broken = settings({ private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n" });
    expect(await failure(googleTransport(broken, IDENTITY, other.fetchImpl).send(lead()))).toMatchObject({ status: 401, accountLevel: true });
    expect(other.calls).toEqual([]);
  });
});

describe("what an answer means", () => {
  const send = async (answer: Answer) => {
    const other = google({ send: answer });
    const error = await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send(lead()));
    expect(other.sends()).toHaveLength(1);
    return error;
  };

  it.each<[string, Answer]>([
    ["429", refused(429)],
    ...["dailyLimitExceeded", "userRateLimitExceeded", "rateLimitExceeded", "limitExceeded", "quotaExceeded"].map((word): [string, Answer] => [`403 ${word}`, refused(403, reason(403, word))]),
    ["403 RATE_LIMIT_EXCEEDED in the details", refused(403, { error: { status: "PERMISSION_DENIED", details: [{ reason: "RATE_LIMIT_EXCEEDED" }] } })],
    ["403 RESOURCE_EXHAUSTED", refused(403, { error: { status: "RESOURCE_EXHAUSTED" } })],
  ])("limit reached or too fast waits and costs no attempt: %s", async (_name, answer) => {
    expect(await send(answer)).toMatchObject({ name: "MailProviderRejectionError", status: 429, transient: true, accountLevel: false, ambiguous: false });
  });

  it.each<[string, Answer]>([
    ["401", refused(401)], ["403 without a reason", refused(403)], ["403 that is no JSON", () => new Response("no", { status: 403 })],
    ["403 domainPolicy", refused(403, reason(403, "domainPolicy"))], ["404, the user is unknown", refused(404)],
    ["400, the user has no mailbox", refused(400, reason(400, "failedPrecondition"))], ["400 FAILED_PRECONDITION", refused(400, { error: { status: "FAILED_PRECONDITION" } })],
  ])("trouble with our account stops the run: %s", async (_name, answer) => {
    expect(await send(answer)).toMatchObject({ accountLevel: true, transient: true, ambiguous: false });
  });

  it("this one mail refused costs an attempt", async () => {
    for (const status of [400, 413, 422]) expect(await send(refused(status, reason(status, "invalidArgument")))).toMatchObject({ status, transient: false, ambiguous: false });
  });

  it("sent elsewhere: not followed, costs no attempt", async () => {
    expect(await send(() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }))).toMatchObject({ status: 503, transient: true, ambiguous: false });
  });

  it.each<[string, Answer]>([
    ["408", refused(408)], ["500", refused(500)], ["502", refused(502)], ["503", refused(503)], ["504", refused(504)],
    ["a connection that breaks", () => { throw Object.assign(new TypeError(`fetch failed ${TOKEN}`), { cause: { code: "ECONNRESET" } }); }],
  ])("the outcome is unknown, and that is never said to be a refusal: %s", async (_name, answer) => {
    const error = await send(answer);
    expect(error).not.toBeInstanceOf(MailProviderRejectionError);
    expect(error.message).toContain("open");
  });

  it("no answer in time is unknown, too", async () => {
    const other = google({ send: ({ init }) => new Promise((_ok, no) => { init.signal!.addEventListener("abort", () => no(init.signal!.reason)); }) });
    await googleTransport(settings(), IDENTITY, google().fetchImpl).send(lead());
    const error = await failure(googleTransport(settings(), IDENTITY, other.fetchImpl, 30).send(lead()));
    expect(other.sends()).toHaveLength(1);
    expect(error).not.toBeInstanceOf(MailProviderRejectionError);
    expect(error.message).toContain("open");
  });

  it("a connection that never came about is certainly not sent", async () => {
    expect(await send(() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); })).toBeInstanceOf(MailNotSentError);
  });

  it("a send that the queue gave up during the key check does not leave after all", async () => {
    const giveUp = new AbortController();
    const other = google({ token: () => { giveUp.abort(); return tokenAnswer()(); } });
    expect(await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send(lead(), { signal: giveUp.signal }))).toBeInstanceOf(MailNotSentError);
    expect(other.sends()).toEqual([]);
  });

  it("a silent key check ends before the least time a send gets, as certainly not sent", async () => {
    // Only a limit below that least time ever runs out here.
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms < MIN_SEND_MS ? real(20) : new AbortController().signal));
    const other = google({ token: ({ init }) => new Promise((_ok, no) => { init.signal!.addEventListener("abort", () => no(init.signal!.reason)); }) });
    expect(await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send(lead()))).toBeInstanceOf(MailNotSentError);
    expect(other.sends()).toEqual([]);
  });

  it("no error carries the key, the token, an address, the link or Google's words", async () => {
    const words = `${PERSON} ${USER} ${ACCOUNT} ${TOKEN} ${LINK} ${PEM}`;
    const answers: Answer[] = [...[400, 401, 403, 404, 429, 500, 503].map((status) => refused(status, { error: { message: words, status: words } })), () => { throw new Error(words); }];
    for (const side of ["token", "send"] as const) {
      for (const answer of answers) {
        forgetGoogleToken();
        const error = await failure(googleTransport(settings(), IDENTITY, google({ [side]: answer }).fetchImpl).send(verification("tr")));
        const all = [String(error), error.stack, JSON.stringify(error), String(error.cause)].join("\n");
        for (const secret of [PERSON, USER, ACCOUNT, TOKEN, LINK, PEM, PEM.split("\n")[1]]) expect(all).not.toContain(secret);
        expect(error.cause).toBeUndefined();
      }
    }
  });
});

describe("the mail", () => {
  it("has exactly these headers, a plain text, and nothing of the queue", async () => {
    const other = google();
    await googleTransport(settings(), IDENTITY, other.fetchImpl).send(verification("tr", { sendMark: "mark-1" }));
    const { mail, names, headers, text } = sent(other.sends()[0]);
    expect(names).toEqual(HEADERS);
    expect(headers).toMatchObject({ From: "Yula Lab <from@example.org>", "Reply-To": "reply@example.org", To: PERSON, "Content-Type": "text/plain; charset=UTF-8" });
    expect(text).toContain(LINK.replace("/en/", "/tr/"));
    expect(text).not.toMatch(/(?<!\r)\n/);
    for (const hidden of [lead().outboxId, "mark-1"]) expect(mail + text).not.toContain(hidden);
    for (const line of mail.split("\r\n")) expect(line).toMatch(/^[\x20-\x7e]{0,78}$/);
  });

  it.each([...SUPPORTED_LOCALES])("comes whole in the language of the page: %s", (locale) => {
    const message = verification(locale);
    const wanted = ownText(message);
    const { names, headers, text } = read(Buffer.from(plainTextMail(IDENTITY, message)).toString("base64url"));
    expect(names).toEqual(HEADERS);
    expect(headers.Subject).toBe(wanted.subject);
    expect(text).toBe(wanted.text.replaceAll("\n", "\r\n"));
    expect(text).toContain(LINK.replace("/en/", `/${locale}/`));
    if (locale === "ar") expect(text).toMatch(/\p{Script=Arabic}/u);
    if (locale !== "en") expect(wanted.subject).not.toBe(ownText(verification("en")).subject);
  });

  it("a long subject is cut between characters, each piece within the length a header allows", () => {
    const long = "Doğrulanmış talep 🙂 確認メール تأكيد ".repeat(6).trim();
    const lines = headerWords(long).split("\r\n ");
    expect(lines.length).toBeGreaterThan(3);
    const parts = lines.map((line) => { expect(line.length).toBeLessThanOrEqual(75); return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(/^=\?UTF-8\?B\?(.+)\?=$/.exec(line)![1], "base64")); });
    expect(parts.join("")).toBe(long);
    expect(headerWords("=?UTF-8?B?QmNj?=")).not.toContain("QmNj?=");
  });

  it("no value can start a header: line breaks and other control characters are refused", () => {
    for (const bad of ["a\nBcc: x@example.org", "a\r\nBcc: x@example.org", "a\rb", "a\u0000b", "a\u0085b", "a b", "a b", " "]) expect(() => headerWords(bad), JSON.stringify(bad)).toThrow("mail header is invalid");
  });

  it.each([
    `${PERSON}\r\nBcc: x@example.org`, `${PERSON}\n`, `${PERSON}, x@example.org`, `${PERSON};x@example.org`, `Ada <${PERSON}>`, `"a b"@example.org`, "ädä@example.org", `${PERSON} (x)`, "",
  ])("an address that is not one plain address is refused before anybody is asked: %j", async (to) => {
    const other = google();
    const error = await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send({ ...lead(), to }));
    expect(error).toBeInstanceOf(MailNotSentError);
    expect(error).toMatchObject({ status: 400, transient: false });
    expect(other.calls).toEqual([]);
  });

  it("a domain in other letters goes in its ASCII form", () => {
    const to = (address: string) => /^To: (.*)$/m.exec(plainTextMail(IDENTITY, { ...lead(), to: address }))![1].trim();
    expect(to("ada@çiçek.example")).toBe("ada@xn--iek-1lab.example");
    expect(to("ada+a@例え.example")).toBe("ada+a@xn--r8jz45g.example");
    for (const bad of ["ada@çiçek.example\nBcc: x@example.org", "ada@çiçek.example/x@example.org", "ada@x@çiçek.example", "ada, b@çiçek.example"]) expect(() => to(bad), bad).toThrow("mail address is invalid");
  });

  it("the sender's own name and addresses are checked the same way", () => {
    for (const change of [{ fromName: "Yula\r\nBcc: x@example.org" }, { fromEmail: `${IDENTITY.fromEmail}>\r\nX: y` }, { replyToEmail: "a@example.org, b@example.org" }]) {
      expect(() => plainTextMail({ ...IDENTITY, ...change } as MailIdentity, lead())).toThrow(/is invalid$/);
    }
  });

  it("a link to another site is refused", async () => {
    const other = google();
    const foreign = verification("en", { data: { requestType: "access", verificationUrl: "https://evil.example/verify#token=1" } });
    expect(await failure(googleTransport(settings(), IDENTITY, other.fetchImpl).send(foreign))).toMatchObject({ status: 400 });
    expect(other.calls).toEqual([]);
  });
});

describe("the note to ourselves", () => {
  it("says what the record is found by, and that the message is not in it", () => {
    const { subject, text } = ownText(lead({ receiptId: "YL-7", intent: "studio · website", name: "Ada", email: PERSON, message: "Hello" }));
    expect(subject).toBe("Yeni iletişim mesajı: YL-7");
    expect(text).toContain("Referans: YL-7\nEtiket: studio\nKonu: studio\nwebsite\n");
    for (const hidden of ["Ada", PERSON, "Hello"]) expect(text).not.toContain(hidden);
  });

  it("the summary carries its sentence, one part per line", () => {
    const { subject, text } = ownText(lead({ digest: true, count: "3", intent: "3 mesaj bekliyor · bütçe dolu" }));
    expect(subject).toBe("Siteden toplu bildirim");
    expect(text).toBe("3 mesaj bekliyor\nbütçe dolu\n\nYula Lab\n");
  });

  it("a queued value cannot start a line or turn the direction of the text", () => {
    const { subject, text } = ownText(lead({ receiptId: "YL-1\r\nBcc: x@example.org‮", route: "a b" }));
    expect(subject).toBe("Yeni iletişim mesajı: YL-1 Bcc: x@example.org");
    expect(text).toContain("\nEtiket: a b\n");
    expect(() => ownText(lead({ intent: "x".repeat(2_001) }))).toThrow("mail template data is invalid");
    expect(() => ownText(lead({ route: "‮" }))).toThrow("mail template data is invalid");
  });
});
