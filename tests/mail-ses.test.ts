import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { mailTransport, type MailMessage } from "@/server/mail";
import { ownText } from "@/server/mail-content";
import { GOOGLE_MAIL_ENV } from "@/server/mail-google-auth";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV, type MailIdentity } from "@/server/mail-identity";
import { MailNotSentError, MailProviderRejectionError } from "@/server/mail-provider";
import { sesTransport } from "@/server/mail-ses";
import { SES_MAIL_ENV, sesMailSetup, signedHeaders, type SesMailSettings } from "@/server/mail-ses-auth";

/** The sender for Amazon SES. The test answers in Amazon's place; no request leaves this process, and no key or address here is a real one. */
const KEY_ID = ["AKIA", "MADEUP", "MADEUP"].join("");
const SECRET = "made+up/".repeat(5);
const SETTINGS: SesMailSettings = { keyId: KEY_ID, secret: SECRET };
const SEND_URL = "https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails";
const IDENTITY = { fromEmail: "from@example.org", fromName: "Yula Lab", replyToEmail: "reply@example.org" } as unknown as MailIdentity;
const PERSON = "ada.person@example.com";
const LINK = `https://yulalab.com/en/data-request/verify#token=${"ca".repeat(52)}`;

const lead = (data: Record<string, unknown> = {}): MailMessage => ({
  outboxId: "11111111-1111-1111-1111-111111111111", eventType: "lead_internal_route", to: PERSON, locale: "tr", displayLocale: null,
  data: { receiptId: "YL-1", route: "studio", intent: "studio", ...data },
});
const verification = (displayLocale: string | null, change: Partial<MailMessage> = {}): MailMessage => ({
  ...lead(), eventType: "data_request_verification", locale: "en", displayLocale, data: { requestType: "access", verificationUrl: LINK }, ...change,
});

type Call = { url: string; init: RequestInit };
type Answer = (call: Call) => Response | Promise<Response>;
const accepted: Answer = () => Response.json({ MessageId: "made-up" });
/** Amazon, made up: every call is written down. */
function amazon(answer: Answer = accepted) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    init.signal?.throwIfAborted();
    return answer({ url, init });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl, send: (message = lead(), options?: { signal: AbortSignal }, ms?: number) => sesTransport(SETTINGS, IDENTITY, fetchImpl, ms).send(message, options) };
}
/** The name in the body, as SES writes it, or in the header, as its gateway does. */
const refused = (status: number, type = "", message = `about ${PERSON}`): Answer => () => Response.json({ __type: type, message }, { status });
const named = (status: number, type: string): Answer => () => new Response("{}", { status, headers: { "x-amzn-ErrorType": `${type}:http://internal.example/` } });
const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
};
type Body = { FromEmailAddress: string; Destination: object; Content: { Raw: { Data: string } }; ConfigurationOverrides: object };
const bodyOf = ({ init }: Call) => JSON.parse(String(init.body)) as Body;
/** The mail as Amazon would read it. */
function sent(call: Call) {
  const [head, text] = Buffer.from(bodyOf(call).Content.Raw.Data, "base64").toString("latin1").split("\r\n\r\n");
  const words = (value: string) => value.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8"));
  return { head: words(head.replaceAll("\r\n ", "")).split("\r\n"), text: Buffer.from(text, "base64").toString("utf8") };
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); });
});
afterEach(() => {
  expect(logged).toEqual([]);
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});

describe("which sender", () => {
  const every = () => {
    for (const key of ["fromEmail", "fromName", "replyToEmail"] as const) vi.stubEnv(MAIL_IDENTITY_ENV[key], APPROVED_MAIL_IDENTITY[key]);
    for (const [name, value] of Object.entries({ SENDGRID_API_KEY: "SG.made-up", [GOOGLE_MAIL_ENV.key]: "{}", [GOOGLE_MAIL_ENV.user]: "a@example.org", [SES_MAIL_ENV.keyId]: KEY_ID, [SES_MAIL_ENV.secret]: SECRET })) vi.stubEnv(name, value);
  };

  it("Amazon, when it is chosen and both settings are there", async () => {
    every();
    const other = amazon();
    const transport = mailTransport(other.fetchImpl, "ses");
    expect(transport.configured).toBe(true);
    await transport.send(lead());
    expect(other.calls.map(({ url }) => url)).toEqual([SEND_URL]);
  });

  it.each([
    ["no key id", { [SES_MAIL_ENV.keyId]: "" }], ["no secret key", { [SES_MAIL_ENV.secret]: " " }], ["a secret key cut short", { [SES_MAIL_ENV.secret]: SECRET.slice(1) }],
    ["no sender address", { [MAIL_IDENTITY_ENV.fromEmail]: "" }],
  ])("chosen, but %s: not set up, nothing leaves, and no other sender takes over", async (_name, change) => {
    every();
    for (const [name, value] of Object.entries(change)) vi.stubEnv(name, value);
    const other = amazon();
    const transport = mailTransport(other.fetchImpl, "ses");
    expect(transport.configured).toBe(false);
    await expect(transport.send(lead())).rejects.toThrow("mail transport is not configured");
    expect(other.calls).toEqual([]);
  });

  it("no other sender falls back on Amazon", () => {
    every();
    vi.stubEnv("SENDGRID_API_KEY", "");
    vi.stubEnv(GOOGLE_MAIL_ENV.key, "");
    for (const name of ["google", "sendgrid"] as const) expect(mailTransport(amazon().fetchImpl, name).configured).toBe(false);
  });

  it("names the settings that are missing or not usable, never a value", () => {
    const { keyId, secret } = SES_MAIL_ENV;
    const problems = (id: string | undefined, key: string | undefined) => {
      const setup = sesMailSetup({ [keyId]: id, [secret]: key });
      return setup.ready ? [] : setup.problems;
    };
    expect(problems(` ${KEY_ID} `, `${SECRET}\n`)).toEqual([]);
    expect(problems(undefined, "")).toEqual([keyId, secret]);
    // A passing key would end by itself; the other ones are cut, doubled or another kind of value.
    for (const id of [`ASIA${KEY_ID.slice(4)}`, KEY_ID.toLowerCase(), "AKIA", `${KEY_ID}/x`, `${KEY_ID}\r\nx: y`]) expect(problems(id, SECRET), id).toEqual([`INVALID_${keyId}`]);
    for (const key of [SECRET.slice(1), SECRET + SECRET, `${SECRET.slice(1)}!`, `${SECRET.slice(0, 20)} ${SECRET.slice(21)}`]) expect(problems(KEY_ID, key), key).toEqual([`INVALID_${secret}`]);
  });
});

describe("the signature", () => {
  it("is the one Amazon's own library makes for the same request", async () => {
    // Made once with @smithy/signature-v4 (the signer inside the AWS SDK for JavaScript 3.1200.0), outside this repository.
    const headers = await signedHeaders(SETTINGS, "/v2/email/outbound-emails", '{"a":"ğ"}', Date.parse("2027-01-02T03:04:05.678Z"));
    expect(headers).toEqual({
      "content-type": "application/json", "x-amz-date": "20270102T030405Z",
      authorization: `AWS4-HMAC-SHA256 Credential=${KEY_ID}/20270102/eu-central-1/ses/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=1d79b607bd0c10debb3f616b9e8e86b8a3cd88975d70c0fe8ac5f6c0682dae24`,
    });
  });

  it("goes with every mail anew, to the fixed address, and the secret key is not in the request", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-02T03:04:05Z") });
    const other = amazon();
    await other.send();
    vi.setSystemTime(Date.parse("2027-01-03T00:00:00Z"));
    await other.send();
    const all = other.calls.map(({ init }) => new Headers(init.headers));
    expect(all.map((one) => one.get("x-amz-date"))).toEqual(["20270102T030405Z", "20270103T000000Z"]);
    expect(all[1].get("authorization")).toContain("/20270103/eu-central-1/");
    for (const { url, init } of other.calls) {
      expect(url).toBe(SEND_URL);
      expect(init).toMatchObject({ method: "POST", redirect: "manual" });
      expect(JSON.stringify(init)).not.toContain(SECRET);
    }
  });
});

describe("what an answer means", () => {
  const send = async (answer: Answer) => {
    const other = amazon(answer);
    const error = await failure(other.send());
    expect(other.calls).toHaveLength(1);
    return error;
  };

  it.each<[string, Answer]>([
    ["429", refused(429)], ["429 TooManyRequestsException", refused(429, "TooManyRequestsException")],
    ["400 ThrottlingException", refused(400, "ThrottlingException", "Daily message quota exceeded.")], ["400 Throttling", refused(400, "Throttling")],
    ["400 LimitExceededException", refused(400, "LimitExceededException")], ["403 with a limit", refused(403, "com.amazonaws.ses#ThrottlingException")],
    ["400, named in the header", named(400, "ThrottlingException")],
  ])("limit reached or too fast waits and costs no attempt: %s", async (_name, answer) => {
    expect(await send(answer)).toMatchObject({ name: "MailProviderRejectionError", status: 429, transient: true, accountLevel: false, ambiguous: false });
  });

  it.each<[string, Answer]>([
    ["401", refused(401)], ["403", refused(403, "AccessDeniedException")], ["403 that is no JSON", () => new Response("no", { status: 403 })],
    ...["InvalidSignatureException", "SignatureDoesNotMatch", "UnrecognizedClientException", "InvalidClientTokenId", "RequestExpired", "AccountSuspendedException", "SendingPausedException", "MailFromDomainNotVerifiedException"]
      .map((type): [string, Answer] => [`400 ${type}`, refused(400, type)]),
    ["400, named in the header", named(400, "SendingPausedException")], ["404", refused(404, "NotFoundException")],
    ["an address of ours is not set up, or the account may not write to strangers yet", refused(400, "MessageRejected", `Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: ${PERSON}`)],
  ])("trouble with our account stops the run: %s", async (_name, answer) => {
    expect(await send(answer)).toMatchObject({ accountLevel: true, transient: true, ambiguous: false });
  });

  it.each<[string, Answer, number]>([
    ["400 MessageRejected", refused(400, "MessageRejected"), 400], ["400 BadRequestException", refused(400, "BadRequestException", "Email address is not verified."), 400],
    ["400 without a name", refused(400), 400], ["400 that is no JSON", () => new Response("<html>", { status: 400 }), 400], ["400 null", () => Response.json(null, { status: 400 }), 400],
    ["413", refused(413), 413],
  ])("this one mail refused costs an attempt: %s", async (_name, answer, status) => {
    expect(await send(answer)).toMatchObject({ status, transient: false, ambiguous: false });
  });

  it("sent elsewhere: not followed, costs no attempt", async () => {
    expect(await send(() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }))).toMatchObject({ status: 503, transient: true, ambiguous: false });
  });

  it.each<[string, Answer]>([
    ["408", refused(408)], ["500", refused(500, "InternalFailure")], ["502", refused(502)], ["503", refused(503, "ServiceUnavailable")], ["504", refused(504)],
    ["a connection that breaks", () => { throw Object.assign(new TypeError(`fetch failed ${PERSON}`), { cause: { code: "ECONNRESET" } }); }],
  ])("the outcome is unknown, and that is never said to be a refusal: %s", async (_name, answer) => {
    const error = await send(answer);
    expect(error).not.toBeInstanceOf(MailProviderRejectionError);
    expect(error.message).toContain("open");
  });

  it("no answer in time is unknown, too", async () => {
    const other = amazon(({ init }) => new Promise((_ok, no) => { init.signal!.addEventListener("abort", () => no(init.signal!.reason)); }));
    const error = await failure(other.send(lead(), undefined, 30));
    expect(other.calls).toHaveLength(1);
    expect(error).not.toBeInstanceOf(MailProviderRejectionError);
    expect(error.message).toContain("open");
  });

  it("a connection that never came about, and a send the queue gave up before it began, are certainly not sent", async () => {
    expect(await send(() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); })).toBeInstanceOf(MailNotSentError);
    const other = amazon();
    expect(await failure(other.send(lead(), { signal: AbortSignal.abort() }))).toBeInstanceOf(MailNotSentError);
    expect(other.calls).toEqual([]);
  });

  it("no error carries the key, the signature, an address, the link or Amazon's words", async () => {
    const words = `${PERSON} ${KEY_ID} ${SECRET} ${LINK} AWS4-HMAC-SHA256`;
    const answers: Answer[] = [...[400, 401, 403, 404, 429, 500, 503].map((status) => refused(status, words, words)), refused(400, "MessageRejected", `Email address is not verified. ${words}`), () => { throw new Error(words); }];
    for (const answer of answers) {
      const error = await failure(amazon(answer).send(verification("tr")));
      const all = [String(error), error.stack, JSON.stringify(error), String(error.cause)].join("\n");
      for (const secret of [PERSON, KEY_ID, SECRET, LINK, "AWS4", "not verified"]) expect(all).not.toContain(secret);
      expect(error.cause).toBeUndefined();
    }
  });
});

describe("the mail", () => {
  it("goes to one address, is not followed, and carries nothing of the queue", async () => {
    const other = amazon();
    await other.send(verification("tr", { sendMark: "mark-1" }));
    const body = bodyOf(other.calls[0]);
    expect(Object.keys(body)).toEqual(["FromEmailAddress", "Destination", "Content", "ConfigurationOverrides"]);
    expect(body).toMatchObject({
      FromEmailAddress: "from@example.org", Destination: { ToAddresses: [PERSON] },
      ConfigurationOverrides: { Tracking: { OpenTrackingEnabled: "DISABLED", ClickTrackingEnabled: "DISABLED" } },
    });
    const { head, text } = sent(other.calls[0]);
    expect(head).toEqual(expect.arrayContaining(["From: Yula Lab <from@example.org>", "Reply-To: reply@example.org", `To: ${PERSON}`, "Auto-Submitted: auto-generated", "Content-Type: text/plain; charset=UTF-8"]));
    for (const hidden of [lead().outboxId, "mark-1"]) expect(`${JSON.stringify(body)}${head.join()}${text}`).not.toContain(hidden);
  });

  it.each([...SUPPORTED_LOCALES])("comes whole in the language of the page: %s", async (locale) => {
    const other = amazon();
    await other.send(verification(locale));
    const wanted = ownText(verification(locale));
    const { head, text } = sent(other.calls[0]);
    expect(head).toContain(`Subject: ${wanted.subject}`);
    expect(text).toBe(wanted.text.replaceAll("\n", "\r\n"));
    expect(text).toContain(LINK.replace("/en/", `/${locale}/`));
  });

  it("an address in other letters is the same one in both places", async () => {
    const other = amazon();
    await other.send({ ...lead(), to: "ada@çiçek.example" });
    expect(bodyOf(other.calls[0]).Destination).toEqual({ ToAddresses: ["ada@xn--iek-1lab.example"] });
    expect(sent(other.calls[0]).head).toContain("To: ada@xn--iek-1lab.example");
  });

  it.each([
    ["two addresses", { to: `${PERSON}, x@example.org` }], ["a line break", { to: `${PERSON}\r\nBcc: x@example.org` }], ["a name", { to: `Ada <${PERSON}>` }],
    ["a link to another site", verification("en", { data: { requestType: "access", verificationUrl: "https://evil.example/verify#token=1" } })],
  ])("%s is refused before anybody is asked", async (_name, change) => {
    const other = amazon();
    const error = await failure(other.send({ ...lead(), ...change }));
    expect(error).toBeInstanceOf(MailNotSentError);
    expect(error).toMatchObject({ status: 400, transient: false });
    expect(other.calls).toEqual([]);
  });
});
