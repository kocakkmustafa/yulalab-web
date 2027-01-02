import { SEND_TIMEOUT_MS } from "@/server/mail-budget";
import type { MailIdentity } from "@/server/mail-identity";
import { base64, headerAddress, plainTextMail } from "@/server/mail-plain-text";
import { fetchFailure, MailNotSentError, MailProviderRejectionError } from "@/server/mail-provider";
import { SES_HOST, signedHeaders, type SesMailSettings } from "@/server/mail-ses-auth";
import type { MailTransport } from "@/server/mail-types";

/**
 * The sender for Amazon SES, API version 2: the reserve beside Google (docs/operations/mail-ses.md).
 *
 * ⚠️ No mail has been sent through it: the tests answer in Amazon's place, with the errors its documentation names.
 *
 * It gets the same finished mail as Google does. "Accepted" is all it says here: a mail that comes back is a message in the
 * mailbox of the sender address. The number of the queue row stays here.
 */
const SEND_PATH = "/v2/email/outbound-emails";

/** The name of an error: without what stands around it, without "Exception", in small letters. */
const plainName = (value: unknown) =>
  typeof value === "string" ? value.replace(/^.*#/, "").replace(/:.*$/, "").replace(/Exception$/, "").toLowerCase() : "";

/** Name of the error, and whether Amazon says that an address of ours is not set up. Its sentence is compared, never passed on: it names addresses. */
async function said(response: Response): Promise<{ name: string; unverified: boolean }> {
  type Body = { __type?: unknown; code?: unknown; message?: unknown; Message?: unknown };
  let body: Body | null | undefined;
  try {
    body = await response.json() as Body | null;
  } catch {
    // The header can still name it.
  }
  const sentence = body?.message ?? body?.Message;
  return {
    name: plainName(response.headers.get("x-amzn-errortype") ?? body?.__type ?? body?.code),
    unverified: typeof sentence === "string" && sentence.startsWith("Email address is not verified"),
  };
}

const LIMIT = new Set(["toomanyrequests", "throttling", "throttled", "limitexceeded", "requestlimitexceeded"]);
/** Trouble with our account that comes as 400. As 401 and 403 it is known by its number. */
const ACCOUNT = new Set([
  "accountsuspended", "sendingpaused", "mailfromdomainnotverified", "accessdenied", "notauthorized", "optinrequired", "invalidclienttokenid",
  "unrecognizedclient", "invalidsignature", "signaturedoesnotmatch", "incompletesignature", "missingauthenticationtoken", "expiredtoken", "requestexpired",
]);

/** What Amazon's answer means in the words of mail-provider.ts. */
async function refusal(response: Response): Promise<Error> {
  const { status } = response;
  // After an error of its own Amazon may have taken the mail all the same, and it has no number by which it would notice a second one.
  if (status === 408 || status >= 500) return new Error(`the mail provider's answer leaves the outcome open: ${status}`);
  if (status < 400) return new MailProviderRejectionError(503); // Sent elsewhere: not followed.
  const { name, unverified } = await said(response);
  // "Limit reached" and "too fast" come as 429 and also as 400: both wait and cost no attempt.
  if (status === 429 || LIMIT.has(name)) return new MailProviderRejectionError(429);
  // The address of the call is fixed, so 404 is something missing in the account. A sender that is not set up, and every
  // stranger while the account may only write to itself ("sandbox"), come as a refused mail: no mail may pay for that.
  if (status === 404 || ACCOUNT.has(name) || (name === "messagerejected" && unverified)) return new MailProviderRejectionError(403);
  return new MailProviderRejectionError(status);
}

export function sesTransport(
  settings: SesMailSettings,
  identity: MailIdentity,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = SEND_TIMEOUT_MS,
): MailTransport {
  return {
    configured: true,
    async send(message, options) {
      let body: string;
      try {
        body = JSON.stringify({
          FromEmailAddress: headerAddress(identity.fromEmail),
          Destination: { ToAddresses: [headerAddress(message.to)] },
          Content: { Raw: { Data: base64(new TextEncoder().encode(plainTextMail(identity, message))) } },
          // The public texts say so. Said with every mail, so that no setting of the account turns it on.
          ConfigurationOverrides: { Tracking: { OpenTrackingEnabled: "DISABLED", ClickTrackingEnabled: "DISABLED" } },
        });
      } catch {
        throw new MailNotSentError(400);
      }
      const limit = AbortSignal.timeout(timeoutMs);
      const signal = options?.signal ? AbortSignal.any([options.signal, limit]) : limit;
      const headers = await signedHeaders(settings, SEND_PATH, body, Date.now());
      // The queue has given this send up: it must not leave after all.
      if (signal.aborted) throw new MailNotSentError(503);
      let response: Response;
      try {
        response = await fetchImpl(`https://${SES_HOST}${SEND_PATH}`, { method: "POST", redirect: "manual", headers, body, signal });
      } catch (error) {
        const failure = fetchFailure(error);
        // Its own words are not passed on: the request it speaks of carries the key's name and the signature.
        throw failure instanceof MailNotSentError ? failure : new Error("no answer from the mail provider: the outcome is open");
      }
      if (!response.ok) throw await refusal(response);
    },
  };
}
