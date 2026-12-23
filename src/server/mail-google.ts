import { SEND_TIMEOUT_MS } from "@/server/mail-budget";
import { ownText } from "@/server/mail-content";
import { base64, base64url, forgetGoogleToken, googleAccessToken, type GoogleMailSettings } from "@/server/mail-google-auth";
import type { MailIdentity } from "@/server/mail-identity";
import { fetchFailure, MailNotSentError, MailProviderRejectionError } from "@/server/mail-provider";
import type { MailMessage, MailTransport } from "@/server/mail-types";

/**
 * The sender for Google Workspace through the Gmail API (YL-094, docs/operations/mail-google.md).
 *
 * ⚠️ No mail has been sent through it: the tests answer in Google's place, with the errors its documentation shows.
 *
 * Google keeps no templates for us, so every mail is our own text, as plain text. "Accepted" is all it says: there is no
 * report about the delivery, and a mail that comes back lands in the mailbox. The number of the queue row stays here.
 */
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
/** Shorter than the least time a started send gets (`MIN_SEND_MS`): a slow key check ends as "not sent", not as "unknown". */
const TOKEN_TIMEOUT_MS = 3_000;

const CONTROL_OR_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** One plain address: no list, no name, no quoting, nothing that starts another header. */
const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z0-9-]{2,63}$/;

const utf8 = new TextEncoder();

/** Words in a header (RFC 2047): plain ASCII as it is, anything else in pieces of whole characters, one per line. */
export function headerWords(value: string): string {
  if (!value.trim() || CONTROL_OR_LINE.test(value)) throw new Error("mail header is invalid");
  if (value.length <= 60 && /^[A-Za-z0-9 ]+$/.test(value)) return value;
  const pieces: string[] = [];
  let piece = "";
  for (const character of value) {
    // 45 bytes are 60 characters in base64; with its frame a piece stays below the 75 the standard allows.
    if (utf8.encode(piece + character).length > 45) {
      pieces.push(piece);
      piece = "";
    }
    piece += character;
  }
  return [...pieces, piece].map((part) => `=?UTF-8?B?${base64(utf8.encode(part))}?=`).join("\r\n ");
}

/** A domain in other letters goes in its ASCII form (`xn--`), which is the same domain. */
function headerAddress(value: string): string {
  const [, name, domain] = /^([^@]+)@([\p{L}\p{M}\p{N}.-]+)$/u.exec(value) ?? [];
  const address = domain && /\P{ASCII}/u.test(domain) ? `${name}@${new URL(`https://${domain}`).hostname}` : value;
  if (!ADDRESS.test(address)) throw new Error("mail address is invalid");
  return address;
}

/** The finished mail. The body goes as base64, so no line of it can be read as a header or as the end of the mail. */
export function plainTextMail(identity: MailIdentity, message: MailMessage): string {
  const { subject, text } = ownText(message);
  const body = base64(utf8.encode(text.replace(/\r\n?|\n/g, "\r\n")));
  return [
    `From: ${headerWords(identity.fromName)} <${headerAddress(identity.fromEmail)}>`,
    `Reply-To: ${headerAddress(identity.replyToEmail)}`,
    `To: ${headerAddress(message.to)}`,
    `Subject: ${headerWords(subject)}`,
    "Auto-Submitted: auto-generated",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    ...(body.match(/.{1,76}/g) ?? []),
    "",
  ].join("\r\n");
}

/** The code words of an error answer, without `_` and in small letters. Never its sentences: they can name the person. */
async function reasons(response: Response): Promise<string[]> {
  try {
    const { error } = await response.json() as { error?: { status?: unknown; errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] } };
    return [error?.status, ...[...(error?.errors ?? []), ...(error?.details ?? [])].map((one) => one?.reason)]
      .filter((one) => typeof one === "string")
      .map((one) => one.replaceAll("_", "").toLowerCase());
  } catch {
    return [];
  }
}

const LIMIT = new Set(["dailylimitexceeded", "userratelimitexceeded", "ratelimitexceeded", "limitexceeded", "quotaexceeded", "resourceexhausted"]);

/** What Google's answer means in the words of mail-provider.ts. */
async function refusal(response: Response): Promise<Error> {
  const { status } = response;
  // Google's 500 and 503 do not say whether the mail was taken, and a mail has no number by which it would notice a second one.
  if (status === 408 || status >= 500) return new Error(`the mail provider's answer leaves the outcome open: ${status}`);
  if (status < 400) return new MailProviderRejectionError(503); // Sent elsewhere: not followed.
  const said = await reasons(response);
  // "Limit reached" and "too fast" come as 429 and also as 403: both wait and cost no attempt.
  if (status === 429 || (status === 403 && said.some((one) => LIMIT.has(one)))) return new MailProviderRejectionError(429);
  // The address of the call is fixed, so 404 is the user, and an unmet precondition is a user without a mailbox: our account.
  if (status === 404 || (status === 400 && said.includes("failedprecondition"))) return new MailProviderRejectionError(403);
  return new MailProviderRejectionError(status);
}

export function googleTransport(
  settings: GoogleMailSettings,
  identity: MailIdentity,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = SEND_TIMEOUT_MS,
): MailTransport {
  return {
    configured: true,
    async send(message, options) {
      let raw: string;
      try {
        raw = base64url(plainTextMail(identity, message));
      } catch {
        throw new MailNotSentError(400);
      }
      const within = (ms: number) => (options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
      const whole = within(timeoutMs);
      const token = await googleAccessToken(settings, fetchImpl, within(Math.min(timeoutMs, TOKEN_TIMEOUT_MS)));
      // The queue has given this send up: it must not leave after all.
      if (whole.aborted) throw new MailNotSentError(503);
      let response: Response;
      try {
        response = await fetchImpl(SEND_URL, {
          method: "POST",
          redirect: "manual",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ raw }),
          signal: whole,
        });
      } catch (error) {
        const failure = fetchFailure(error);
        // Its own words are not passed on: the request it speaks of carries the token.
        throw failure instanceof MailNotSentError ? failure : new Error("no answer from the mail provider: the outcome is open");
      }
      if (response.ok) return;
      // Never tried again here: the queue decides, and the next mail asks for a new token.
      if (response.status === 401) forgetGoogleToken();
      throw await refusal(response);
    },
  };
}
