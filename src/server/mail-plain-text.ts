import { ownText } from "@/server/mail-content";
import type { MailIdentity } from "@/server/mail-identity";
import type { MailMessage } from "@/server/mail-types";

/**
 * The finished mail of a provider that takes a whole mail: Google (mail-google.ts) and Amazon SES (mail-ses.ts). Our own
 * text, as plain text. Every value is checked here, before any provider is asked.
 */
const utf8 = new TextEncoder();

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export const base64url = (text: string) =>
  base64(utf8.encode(text)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

const CONTROL_OR_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** One plain address: no list, no name, no quoting, nothing that starts another header. */
const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z0-9-]{2,63}$/;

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
export function headerAddress(value: string): string {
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
