import type { MailMessage } from "@/server/mail-types";
import { RENDER_PERSON_MAIL } from "@/server/process-mails";
import { renderStaffNotice } from "@/server/staff-notice";
import { isTimerNote, renderTimerNote } from "@/server/timer-note";

/**
 * The words of every mail in the queue, whoever sends it (YL-094: moved out of mail-sendgrid.ts). The values are checked
 * here, so an unknown language, a foreign link or a missing value is refused before any provider is asked.
 */
export type OwnText = Readonly<{ subject: string; text: string; html?: string }>;

function requiredValue(message: MailMessage, key: string): string {
  const value = message.data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("mail template data is invalid");
  }
  return value;
}

/** The values a mail may carry, and no other one of the queued row. */
export function mailValues(message: MailMessage): Record<string, string> {
  switch (message.eventType) {
    case "data_request_staff_notice":
      return {}; // renderStaffNotice reads the values itself.
    case "lead_internal_route": {
      if (isTimerNote(message.data)) return {}; // renderTimerNote reads the values itself.
      const base = {
        receiptId: requiredValue(message, "receiptId"),
        route: requiredValue(message, "route"),
        intent: requiredValue(message, "intent"),
      };
      // The summary mail reuses the provider's template of the single note: `intent` already carries the
      // whole human sentence (count + any warning line), so it reads correctly
      // today; `count` and `warning` are extra, for a template that wants them.
      if (message.data.digest !== true) return base;
      return {
        ...base,
        count: requiredValue(message, "count"),
        ...(typeof message.data.warning === "string" && message.data.warning
          ? { warning: message.data.warning }
          : {}),
      };
    }
    case "data_request_verification":
      return {
        requestType: requiredValue(message, "requestType"),
        verificationUrl: requiredValue(message, "verificationUrl"),
      };
  }
}

const LONGEST_VALUE = 2_000;

/** One line without control characters and direction marks: a queued value cannot start a line of its own in the note. */
function oneLine(value: string): string {
  const line = value.toWellFormed().replace(/\p{Bidi_Control}/gu, "").replace(/[\p{Cc}\p{Z}]+/gu, " ").trim();
  if (!line || line.length > LONGEST_VALUE) throw new Error("mail template data is invalid");
  return line;
}

/** The note to our own inbox about a contact message, or the summary of several. No name, no address, no message. */
function leadNote(message: MailMessage, values: Record<string, string>): OwnText {
  const [receiptId, route, intent] = [values.receiptId, values.route, values.intent].map(oneLine);
  if (message.data.digest === true) {
    return {
      subject: "Siteden toplu bildirim",
      text: [intent.replaceAll(" · ", "\n"), "Yula Lab"].join("\n\n") + "\n",
    };
  }
  return {
    subject: `Yeni iletişim mesajı: ${receiptId}`,
    text: [
      "Siteden yeni bir mesaj geldi. Ad, e-posta adresi ve mesaj bu postada bilerek yok; kayıtta referans numarasının yanındadır.",
      [`Referans: ${receiptId}`, `Etiket: ${route}`, `Konu: ${intent.replaceAll(" · ", "\n")}`].join("\n"),
      "Yula Lab",
    ].join("\n\n") + "\n",
  };
}

/** Our own text of a mail. A provider without stored templates sends nothing else. */
export function ownText(message: MailMessage, values: Record<string, string> = mailValues(message)): OwnText {
  switch (message.eventType) {
    case "data_request_staff_notice":
      return renderStaffNotice(message.data);
    case "lead_internal_route":
      return isTimerNote(message.data) ? renderTimerNote(message.data) : leadNote(message, values);
    case "data_request_verification":
      return RENDER_PERSON_MAIL[message.eventType](message.locale, values, message.displayLocale);
  }
}
