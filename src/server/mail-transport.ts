import { MAIL_PROVIDER, type MailProvider } from "@/data/mail-provider-switch";
import { googleTransport } from "@/server/mail-google";
import { googleMailSetup } from "@/server/mail-google-auth";
import { resolveMailIdentity } from "@/server/mail-identity";
import { mailProviderKey, unconfiguredTransport } from "@/server/mail-provider";
import { sendgridTransport } from "@/server/mail-sendgrid";
import { sesTransport } from "@/server/mail-ses";
import { sesMailSetup } from "@/server/mail-ses-auth";
import type { MailTransport } from "@/server/mail-types";

/**
 * The transport this deployment actually has: the one the switch names, or none. A missing setting of that one is "not
 * set up"; the other provider never takes its place.
 *
 * Unconfigured unless the transport chain is present: key and sender.
 * Templates gate individual event types, not this. `LEADS_ENABLED` gates only
 * new admission: durable rows accepted before intake closes must still drain,
 * otherwise a rollback abandons work the site already promised to process.
 */
export function mailTransport(fetchImpl: typeof fetch = fetch, provider: MailProvider = MAIL_PROVIDER): MailTransport {
  const identity = resolveMailIdentity().transport;
  if (!identity.ready) return unconfiguredTransport();
  if (provider === "google") {
    const setup = googleMailSetup();
    return setup.ready ? googleTransport(setup.value, identity.value, fetchImpl) : unconfiguredTransport();
  }
  if (provider === "ses") {
    const setup = sesMailSetup();
    return setup.ready ? sesTransport(setup.value, identity.value, fetchImpl) : unconfiguredTransport();
  }
  const apiKey = mailProviderKey();
  // Templates are NOT checked here. They gate one event type at a time via
  // isDeliverable, so a missing template blocks that type and leaves the
  // others delivering, rather than taking the whole transport down.
  return apiKey ? sendgridTransport(apiKey, identity.value, fetchImpl) : unconfiguredTransport();
}
