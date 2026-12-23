import { SEND_TIMEOUT_MS } from "@/server/mail-budget";
import { mailValues, ownText, type OwnText } from "@/server/mail-content";
import type { MailIdentity } from "@/server/mail-identity";
import {
  fetchFailure,
  MailNotSentError,
  MailProviderRejectionError,
} from "@/server/mail-provider";
import { templateFor } from "@/server/mail-templates";
import type { MailMessage, MailTransport } from "@/server/mail-types";
import { siteMailTextEnabled } from "@/server/process-mails";
import { isTimerNote } from "@/server/timer-note";

/**
 * The SendGrid transport (WEB-069 slice 2: moved out of mail.ts unchanged).
 * The API key is read in `mailTransport` (mail-transport.ts) and travels only in the
 * `authorization` header of `sendgridTransport`; errors carry the HTTP status
 * and nothing else. What holds for every provider is in mail-provider.ts.
 */

/**
 * SendGrid.
 *
 * ⚠️ THE PROVIDER CALL ITSELF IS UNVERIFIED. No mail has been sent through
 * this function. Sending needs an API key and SPF/DKIM/DMARC on the domain,
 * both founder gates, so "SendGrid accepts this request shape" is a claim
 * this session cannot make. What IS covered by tests is the part that can
 * hurt: a non-2xx must throw rather than count as delivered, and the API key
 * must not travel in an error. `fetchImpl` is injected for exactly that.
 */
export function sendgridTransport(
  apiKey: string,
  identity: MailIdentity,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = SEND_TIMEOUT_MS,
): MailTransport {
  return {
    configured: true,
    async send(message, options) {
      const request = prepared(apiKey, identity, message);
      const response = await fetchImpl("https://api.sendgrid.com/v3/mail/send", {
        method: "POST",
        // A fetch that HANGS rather than rejecting would hold this row's
        // transaction until the platform kills the function — `attempts` is
        // never incremented, so the MAX_ATTEMPTS budget covers rejections
        // but not hangs, and `ORDER BY created_at` hands the same row back
        // first on every later run. That is a poison row that blocks the
        // whole queue, deterministically and invisibly.
        signal: options?.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
        ...request,
      }).catch((error: unknown) => {
        throw fetchFailure(error);
      });
      if (!response.ok) {
        // Status only. The provider echoes the recipient address back in its
        // error bodies, and this throw reaches a log.
        throw new MailProviderRejectionError(response.status);
      }
    },
  };
}

/** Headers and body, checked before anything is sent: a bad key counts as 401, bad template data as 400. */
function prepared(apiKey: string, identity: MailIdentity, message: MailMessage) {
  const headers = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
  try {
    new Headers(headers);
  } catch {
    throw new MailNotSentError(401);
  }
  let data: Record<string, string>;
  let own: OwnText | undefined;
  try {
    data = mailValues(message);
    own = siteText(message, data);
  } catch {
    throw new MailNotSentError(400);
  }
  return {
    headers,
    body: JSON.stringify({
      personalizations: [{
        to: [{ email: message.to }],
        custom_args: { yulalab_outbox_id: message.outboxId, ...(message.sendMark ? { yulalab_send: message.sendMark } : {}) },
        ...(own ? {} : { dynamic_template_data: data }),
      }],
      from: { email: identity.fromEmail, name: identity.fromName },
      reply_to: { email: identity.replyToEmail },
      // Without our own text the template is chosen by event and rendered by the provider.
      ...(own
        ? {
            subject: own.subject,
            content: [{ type: "text/plain", value: own.text }, ...(own.html ? [{ type: "text/html", value: own.html }] : [])],
          }
        : { template_id: providerTemplate(message) }),
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
    }),
  };
}

function providerTemplate({ eventType, locale }: MailMessage): string {
  if (eventType === "data_request_staff_notice") throw new Error("this mail has no template at the provider");
  return templateFor(eventType, locale);
}

/**
 * A mail to a person always passes the shared template first, so an unknown
 * language, a foreign link or a missing text is refused in both modes. Until
 * the switch is on it is not sent: the words are the provider's stored template.
 */
function siteText(message: MailMessage, data: Record<string, string>): OwnText | undefined {
  const timerNote = message.eventType === "lead_internal_route" && isTimerNote(message.data);
  if (message.eventType === "lead_internal_route" && !timerNote) return undefined; // Our own inbox, not a person outside.
  const mail = ownText(message, data);
  return timerNote || message.eventType === "data_request_staff_notice" || siteMailTextEnabled() ? mail : undefined;
}
