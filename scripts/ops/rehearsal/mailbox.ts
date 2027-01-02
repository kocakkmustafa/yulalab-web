/**
 * YL-110: the mail senders of the site, pretended on this computer, under one shape: SendGrid from the load tool, Google with
 * its token address and its send address (src/server/mail-google.ts), and Amazon SES (src/server/mail-ses.ts). The keys of
 * Google and Amazon are made for each run and never printed. The answers have the form of its documentation; nothing here was read from the real service.
 */
import { createHash, createHmac, createVerify, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { MailProvider } from "../../../src/data/mail-provider-switch";
import { SEND_TIMEOUT_MS } from "../../../src/server/mail-budget";
import { wait } from "../load/driver";
import { type HandedMail, startProvider } from "../load/stand";

export type Sender = MailProvider;
/** The one that takes over in a rehearsal: Google after SendGrid, and Google and its reserve each after the other. */
export const otherThan = (sender: Sender): Sender => (sender === "google" ? "ses" : "google");

/** `about`: what ties a mail without a queue id to its row, see `keysOfQueue` in stage.ts. */
export type Mail = { via: Sender; id: string; about: string; to: string; from: string; subject: string; text: string; html: string; template: string; data: Record<string, unknown> };
export const readMail = (mail: HandedMail): Mail => {
  const [person] = mail.personalizations;
  const part = (type: string) => mail.content?.find((one) => one.type === type)?.value ?? "";
  return {
    via: "sendgrid", id: person.custom_args.yulalab_outbox_id, about: "", to: person.to.map(({ email }) => email).join(","), from: `${mail.from.name} <${mail.from.email}>`,
    subject: mail.subject ?? "", text: part("text/plain"), html: part("text/html"), template: mail.template_id ?? "", data: person.dynamic_template_data ?? {},
  };
};

/** Google and Amazon get a whole mail and no number of ours. The values of the lead note are read from its words. */
export function readWholeMail(via: "google" | "ses", raw: Buffer): Mail {
  const [head, body, ...more] = raw.toString("latin1").split("\r\n\r\n");
  const lines = head.replaceAll("\r\n ", "").split("\r\n").map((line) => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)] as const);
  const only = (name: string) => {
    const found = lines.filter(([one]) => one === name);
    if (found.length !== 1) throw new Error(`a mail with ${found.length} lines "${name}"`);
    return found[0][1].replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_all, part: string) => Buffer.from(part, "base64").toString("utf8"));
  };
  if (more.length || only("Content-Type") !== "text/plain; charset=UTF-8" || only("Content-Transfer-Encoding") !== "base64") throw new Error("a mail of another form");
  const [to, text] = [only("To"), Buffer.from(body, "base64").toString("utf8").replaceAll("\r\n", "\n")];
  const [, receiptId] = /^Referans: (\S+)$/m.exec(text) ?? [];
  const [, intent] = /^Konu: ([^]*?)\n\n/m.exec(text) ?? [];
  const [, number] = /^Talep numarası: (\S+)$/m.exec(text) ?? [];
  return {
    via, id: "", about: receiptId ?? (number ? `note ${number}` : text.includes("#token=") ? `request ${to}` : "nothing we know"),
    to, from: only("From"), subject: only("Subject"), text, html: "", template: "", data: receiptId ? { receiptId, intent } : {},
  };
}

export type Fault = "token-refused" | "token-silent" | "limit" | "too-fast" | "account" | "refused" | "broken" | "slow" | "late" | "cut-off";
/** Slow is within the time the site gives a send, twice in one run; late is after it. */
const [SLOW_MS, LATE_MS] = [SEND_TIMEOUT_MS * 0.4, SEND_TIMEOUT_MS + 500];

/** One pretended sender. `fault("refused")` is for one mail, every other fault stays until `fault(null)`. */
export type Box = {
  sender: Sender; settings: Record<string, string>; asked: () => number;
  /** Mails it was asked to take; `asked` counts Google's token address too. */
  tried: () => number;
  delay: (ms: number) => void; fault: (fault: Fault | null) => void;
  /** Nobody can be reached, or the service says so in a way that is certainly "not taken". */
  away: (on: boolean) => Promise<void>;
  /** The access tokens it gave out stop working. Only Google has them. */
  forgetTokens: () => void;
  /** Pieces of the key and every token, to look for them in what the site prints. They are never printed themselves. */
  secrets: () => string[];
  /** Mails or statements it could not read. */
  unread: () => number;
  stop: () => Promise<void>;
};

async function sendgridBox(onMail: (mail: Mail) => void): Promise<Box> {
  const provider = await startProvider((mail) => onMail(readMail(mail)));
  const { state } = provider;
  const STATUS: Partial<Record<Fault, number>> = { "too-fast": 429, account: 401, broken: 503 };
  return {
    sender: "sendgrid", settings: { LOAD_PROVIDER_URL: provider.url }, asked: () => state.asked, tried: () => state.asked, stop: provider.stop,
    delay: (ms) => { state.delayMs = ms; },
    fault(fault) {
      Object.assign(state, { status: fault ? STATUS[fault] ?? 202 : 202, next: fault === "refused" ? [400] : [], cut: fault === "cut-off", delayMs: fault === "slow" ? SLOW_MS : fault === "late" ? LATE_MS : 0 });
    },
    away: async (on) => { state.status = on ? 503 : 202; },
    forgetTokens: () => {}, secrets: () => [], unread: () => 0,
  };
}

type Said = { code: number; body: unknown; afterMs?: number } | "silence" | "cut";
/** The pretended service behind one port of this computer. What it cannot read is counted and refused. */
async function serve(state: { asked: number; unread: number }, answer: (request: http.IncomingMessage, text: string) => Said, unreadable: Said) {
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    state.asked += 1;
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let said: Said;
      try {
        said = answer(request, Buffer.concat(chunks).toString("utf8"));
      } catch {
        state.unread += 1;
        said = unreadable; // Not a mail or a statement that can be read.
      }
      if (said === "silence") return;
      if (said === "cut") return void request.socket.destroy();
      const { code, body, afterMs = 0 } = said;
      setTimeout(() => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body)), afterMs);
    });
  });
  const listen = (port: number) => new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
  const shut = () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  await listen(0);
  return { port: (server.address() as AddressInfo).port, listen, shut };
}

const USER = "rehearsal-sender@example.com";
const ACCOUNT = "rehearsal@rehearsal-only.iam.gserviceaccount.com";
/** An error as Google writes one. The words are ours: the site must never repeat them. */
const wrong = (code: number, status: string, reason: string) => ({ code, body: { error: { code, status, message: `made-up words about ${USER}`, errors: [{ domain: "global", reason }] } } });

async function googleBox(onMail: (mail: Mail) => void): Promise<Box> {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const tokens = new Set<string>();
  const given: string[] = [];
  const state = { fault: null as Fault | null, delayMs: 0, asked: 0, tried: 0, unread: 0 };
  const part = (text = "") => JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as Record<string, unknown>;

  /** The statement is checked as Google does it: signature, account, user, permission, address and time. */
  const signed = (form: string): boolean => {
    const asked = new URLSearchParams(form);
    const [head, claims, signature] = (asked.get("assertion") ?? "").split(".");
    const { iss, sub, scope, aud, exp } = part(claims);
    return asked.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" && part(head).kid === "rehearsal-key"
      && createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(publicKey, signature, "base64url")
      && iss === ACCOUNT && sub === USER && scope === "https://www.googleapis.com/auth/gmail.send" && aud === "https://oauth2.googleapis.com/token" && Number(exp) > Date.now() / 1_000;
  };
  const answer = (request: http.IncomingMessage, text: string): Said => {
    if (request.url === "/token") {
      if (state.fault === "token-silent") return "silence";
      if (state.fault === "token-refused" || !signed(text)) return { code: 400, body: { error: "invalid_grant", error_description: `made-up words about ${USER}` } };
      const token = `ya29.${randomUUID()}`;
      tokens.add(token);
      given.push(token.slice(0, 30));
      return { code: 200, body: { access_token: token, expires_in: 3_599, token_type: "Bearer" } };
    }
    if (request.url !== "/gmail/v1/users/me/messages/send") return wrong(404, "NOT_FOUND", "notFound");
    state.tried += 1;
    if (!tokens.has((request.headers.authorization ?? "").replace("Bearer ", ""))) return wrong(401, "UNAUTHENTICATED", "authError");
    switch (state.fault) {
      case "limit": return wrong(403, "PERMISSION_DENIED", "dailyLimitExceeded");
      case "too-fast": return wrong(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded");
      case "account": return wrong(403, "PERMISSION_DENIED", "forbidden");
      case "broken": return wrong(503, "UNAVAILABLE", "backendError");
      case "refused": state.fault = null; return wrong(400, "INVALID_ARGUMENT", "invalidArgument");
    }
    onMail(readWholeMail("google", Buffer.from((JSON.parse(text) as { raw: string }).raw, "base64url")));
    if (state.fault === "cut-off") return "cut";
    return { code: 200, body: { id: randomUUID() }, afterMs: state.fault === "slow" ? SLOW_MS : state.fault === "late" ? LATE_MS : state.delayMs };
  };
  const { port, listen, shut } = await serve(state, answer, wrong(400, "INVALID_ARGUMENT", "invalidArgument"));
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const pieces = pem.split("\n").slice(1, -2).join("").match(/.{30}/g) ?? [];
  return {
    sender: "google", asked: () => state.asked, tried: () => state.tried, stop: shut,
    settings: {
      LOAD_GOOGLE_URL: `http://127.0.0.1:${port}`, MAIL_GOOGLE_USER: USER,
      MAIL_GOOGLE_KEY: JSON.stringify({ type: "service_account", client_email: ACCOUNT, private_key_id: "rehearsal-key", private_key: pem }),
    },
    delay: (ms) => { state.delayMs = ms; },
    fault: (fault) => { state.fault = fault; },
    // Not its 503: with Google that leaves open whether the mail was taken (the fault "broken").
    // The pause: the site has to notice that its open connection is gone, or the next mail breaks off on it, which is "cut-off".
    away: (on) => (on ? shut().then(() => wait(200)) : listen(port)),
    forgetTokens: () => tokens.clear(), secrets: () => [...pieces, ...given], unread: () => state.unread,
  };
}

const SES_HOST = "email.eu-central-1.amazonaws.com";
/** An error as Amazon writes one. The words are ours, but for the one sentence the site compares. */
const refusedBy = (code: number, type: string, message = `made-up words about ${USER}`) => ({ code, body: { __type: type, message } });

async function sesBox(onMail: (mail: Mail) => void): Promise<Box> {
  const keyId = `AKIA${randomBytes(8).toString("hex").toUpperCase()}`;
  const secret = randomBytes(30).toString("base64");
  const state = { fault: null as Fault | null, delayMs: 0, asked: 0, unread: 0 };
  const mac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  /** The signature is made again as Amazon does it: key, day, place, service, headers and body, and not older than five minutes. */
  const signed = ({ headers, url }: http.IncomingMessage, text: string): boolean => {
    const time = String(headers["x-amz-date"]);
    const at = Date.parse(time.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
    const scope = `${time.slice(0, 8)}/eu-central-1/ses/aws4_request`;
    const request = `POST\n${url}\n\ncontent-type:${headers["content-type"]}\nhost:${SES_HOST}\nx-amz-date:${time}\n\ncontent-type;host;x-amz-date\n${sha(text)}`;
    const key = scope.split("/").reduce<string | Buffer>((made, part) => mac(made, part), `AWS4${secret}`);
    const signature = mac(key, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${sha(request)}`).toString("hex");
    return Math.abs(Date.now() - at) < 300_000
      && headers.authorization === `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=content-type;host;x-amz-date, Signature=${signature}`;
  };
  const answer = (request: http.IncomingMessage, text: string): Said => {
    if (request.method !== "POST" || request.url !== "/v2/email/outbound-emails") return refusedBy(404, "NotFoundException");
    if (!signed(request, text)) return refusedBy(403, "InvalidSignatureException");
    switch (state.fault) {
      case "limit": return refusedBy(400, "ThrottlingException", "Daily message quota exceeded.");
      case "too-fast": return refusedBy(429, "TooManyRequestsException", "Maximum sending rate exceeded.");
      case "account": return refusedBy(400, "SendingPausedException");
      case "broken": return refusedBy(503, "ServiceUnavailable");
      case "refused": state.fault = null; return refusedBy(400, "MessageRejected");
    }
    const asked = JSON.parse(text) as { FromEmailAddress: string; Destination: { ToAddresses: string[] }; Content: { Raw: { Data: string } }; ConfigurationOverrides: { Tracking: Record<string, string> } };
    const mail = readWholeMail("ses", Buffer.from(asked.Content.Raw.Data, "base64"));
    // The addresses it goes by are the ones a person reads, and nothing is followed.
    if (asked.Destination.ToAddresses.join() !== mail.to || !mail.from.endsWith(`<${asked.FromEmailAddress}>`)) throw new Error("a mail for somebody else");
    if (Object.values(asked.ConfigurationOverrides.Tracking).join() !== "DISABLED,DISABLED") throw new Error("a mail that is followed");
    onMail(mail);
    if (state.fault === "cut-off") return "cut";
    return { code: 200, body: { MessageId: randomUUID() }, afterMs: state.fault === "slow" ? SLOW_MS : state.fault === "late" ? LATE_MS : state.delayMs };
  };
  const { port, listen, shut } = await serve(state, answer, refusedBy(400, "BadRequestException"));
  return {
    sender: "ses", asked: () => state.asked, tried: () => state.asked, stop: shut,
    settings: { LOAD_SES_URL: `http://127.0.0.1:${port}`, MAIL_SES_KEY_ID: keyId, MAIL_SES_SECRET_KEY: secret },
    delay: (ms) => { state.delayMs = ms; },
    fault: (fault) => { state.fault = fault; },
    away: (on) => (on ? shut().then(() => wait(200)) : listen(port)), // As with Google: its 503 leaves the outcome open.
    forgetTokens: () => {}, secrets: () => [secret.slice(0, 20), secret.slice(20), keyId], unread: () => state.unread,
  };
}

/** What every pretended sender needs at the site, as on the day: the ones the switch does not name must never be asked. */
export const settingsOf = (boxes: Record<Sender, Box>): Record<string, string> => Object.assign({}, ...Object.values(boxes).map(({ settings }) => settings));
export const stopBoxes = (boxes: Record<Sender, Box>) => Promise.all(Object.values(boxes).map(({ stop }) => stop()));

export async function startBoxes(onMail: (mail: Mail) => void): Promise<Record<Sender, Box>> {
  return { sendgrid: await sendgridBox(onMail), google: await googleBox(onMail), ses: await sesBox(onMail) };
}
