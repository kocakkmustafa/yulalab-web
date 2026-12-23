import { SEND_TIMEOUT_MS } from "@/server/mail-budget";
import { resolveMailIdentity, type MailIdentity } from "@/server/mail-identity";
import {
  fetchFailure,
  MailNotSentError,
  MailProviderRejectionError,
  mailProviderKey,
  unconfiguredTransport,
} from "@/server/mail-provider";
import { templateFor } from "@/server/mail-templates";
import type { MailMessage, MailTransport } from "@/server/mail-types";
import { RENDER_PERSON_MAIL, siteMailTextEnabled } from "@/server/process-mails";
import { renderStaffNotice } from "@/server/staff-notice";

/**
 * The SendGrid transport (WEB-069 slice 2: moved out of mail.ts unchanged).
 * The API key is read in `mailTransport` and travels only in the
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
    data = dynamicTemplateData(message);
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

type OwnText = Readonly<{ subject: string; text: string; html?: string }>;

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
  if (message.eventType === "data_request_staff_notice") return renderStaffNotice(message.data);
  if (message.eventType === "lead_internal_route") return undefined; // Our own inbox, not a person outside.
  const mail = RENDER_PERSON_MAIL[message.eventType](message.locale, data, message.displayLocale);
  return siteMailTextEnabled() ? mail : undefined;
}

function requiredTemplateValue(message: MailMessage, key: string): string {
  const value = message.data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("mail template data is invalid");
  }
  return value;
}

function dynamicTemplateData(message: MailMessage): Record<string, string> {
  switch (message.eventType) {
    case "data_request_staff_notice":
      return {}; // siteText reads the values itself.
    case "lead_internal_route": {
      const base = {
        receiptId: requiredTemplateValue(message, "receiptId"),
        route: requiredTemplateValue(message, "route"),
        intent: requiredTemplateValue(message, "intent"),
      };
      // The summary mail reuses this template: `intent` already carries the
      // whole human sentence (count + any warning line), so it reads correctly
      // today; `count` and `warning` are extra, for a template that wants them.
      if (message.data.digest !== true) return base;
      return {
        ...base,
        count: requiredTemplateValue(message, "count"),
        ...(typeof message.data.warning === "string" && message.data.warning
          ? { warning: message.data.warning }
          : {}),
      };
    }
    case "data_request_verification":
      return {
        requestType: requiredTemplateValue(message, "requestType"),
        verificationUrl: requiredTemplateValue(message, "verificationUrl"),
      };
  }
}

/**
 * The transport this deployment actually has.
 *
 * Unconfigured unless the transport chain is present: key and sender.
 * Templates gate individual event types, not this. `LEADS_ENABLED` gates only
 * new admission: durable rows accepted before intake closes must still drain,
 * otherwise a rollback abandons work the site already promised to process.
 */
export function mailTransport(fetchImpl: typeof fetch = fetch): MailTransport {
  const apiKey = mailProviderKey();
  const identity = resolveMailIdentity().transport;
  if (!apiKey || !identity.ready) return unconfiguredTransport();
  // Templates are NOT checked here. They gate one event type at a time via
  // isDeliverable, so a missing template blocks that type and leaves the
  // others delivering, rather than taking the whole transport down.
  return sendgridTransport(apiKey, identity.value, fetchImpl);
}
