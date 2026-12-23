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

/** Signed by the provider over the time stamp and the exact body. Anything odd is "no". */
export function mailEventsSigned(key: KeyObject, { signature, timestamp }: MailEventsProof, body: string): boolean {
  if (!/^\d{1,12}$/.test(timestamp)) return false;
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
