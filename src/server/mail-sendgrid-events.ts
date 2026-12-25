import { type KeyObject, verify } from "node:crypto";
import type { MailEvent } from "@/server/mail-types";

/**
 * SendGrid's signed reports about accepted mails (YL-063; moved out of staff-notice.ts and the route by YL-094): the
 * headers of the signature, what is signed, and the words of an event. Everything after this file knows `MailEvent` only.
 */

export type MailEventsProof = Readonly<{ signature: string; timestamp: string }>;

/** Read before the body, so that a call without a signature costs nothing. */
export function mailEventsProof(headers: Headers): MailEventsProof | null {
  const signature = headers.get("x-twilio-email-event-webhook-signature");
  const timestamp = headers.get("x-twilio-email-event-webhook-timestamp");
  return signature && timestamp ? { signature, timestamp } : null;
}

/**
 * The provider repeats a bundle for up to 24 hours after the event and does not say whether a repeat is signed anew (its pages, read
 * 2026-12-25). Twice that, and the same the other way for a clock that is wrong.
 */
export const MAIL_EVENTS_MAX_AGE_SECONDS = 48 * 60 * 60;

/** Signed by the provider over the time stamp (seconds) and the exact body, and not long ago. Anything odd is "no". */
export function mailEventsSigned(key: KeyObject, { signature, timestamp }: MailEventsProof, body: string, now: Date): boolean {
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (!(Math.abs(now.getTime() / 1000 - Number(timestamp)) <= MAIL_EVENTS_MAX_AGE_SECONDS)) return false;
  try {
    return verify("sha256", Buffer.from(timestamp + body, "utf8"), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

const OUTBOX_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A time stamp as the database writes it: the marker we gave the provider with the mail (MailMessage.sendMark). */
const SEND_MARK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/;

/** The provider reports the whole account. Only final answers about rows of our queue are kept; addresses are not read. */
export function readMailEvents(body: string): MailEvent[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((entry: unknown): MailEvent[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { yulalab_outbox_id: outboxId, yulalab_send: mark, event } = entry as Record<string, unknown>;
    const kind = event === "delivered" ? "delivered" : event === "bounce" || event === "dropped" ? "refused" : null;
    if (!kind || typeof outboxId !== "string" || !OUTBOX_ID.test(outboxId)
      || typeof mark !== "string" || !SEND_MARK.test(mark)) return [];
    return [{ outboxId, kind, mark }];
  });
}
