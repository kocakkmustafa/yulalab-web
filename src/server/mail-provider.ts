import type { MailTransport } from "@/server/mail-types";

/**
 * What holds for every mail provider (YL-094): how a sender says "refused", "never sent" and "not set up". Any other
 * error, and a rejection that is `ambiguous`, means "the outcome is unknown": the mail is held, only a verification mail
 * is sent again, a limited number of times (mail.ts). A provider that says "limit reached" with another status than 429
 * is translated by its sender.
 */

/** The variable with the key of SendGrid: the general code under `src/server` names it only here. Google: mail-google-auth.ts. */
export const MAIL_PROVIDER_KEY_ENV = "SENDGRID_API_KEY";

export function mailProviderKey(): string | undefined {
  return process.env[MAIL_PROVIDER_KEY_ENV]?.trim() || undefined;
}

/** A returned HTTP rejection, unlike a lost response or send timeout. */
export class MailProviderRejectionError extends Error {
  constructor(readonly status: number) {
    super(`the mail provider rejected the message: ${status}`);
    this.name = "MailProviderRejectionError";
  }

  /**
   * The provider's own rate limit or outage (429, 5xx): it did NOT take the
   * message and says nothing about the message itself, so it must not spend
   * the row's retry budget (WEB-059 P4b review N-1/N-3): an hour of provider
   * trouble would otherwise kill every waiting request for good. A 4xx about
   * the message (bad address, bad template) still spends it.
   */
  get transient(): boolean {
    return this.status === 429 || this.status >= 500 || this.accountLevel;
  }

  /**
   * 401/402/403: the provider refuses OUR account (key, credit, sender
   * identity), whatever the message. Nothing can be sent until the founder
   * fixes it, so no row may spend an attempt on it either: the run stops and
   * the rows wait (P4b review follow-up).
   */
  get accountLevel(): boolean {
    return this.status === 401 || this.status === 402 || this.status === 403;
  }

  /**
   * 408 and 5xx other than 500/503 (502, 504, 52x) can come from a gateway in front of the provider, after the
   * provider took the mail: not a refusal, the outcome is unknown (YL-061c2).
   */
  get ambiguous(): boolean {
    return this.status === 408 || (this.status > 500 && this.status !== 503);
  }
}

/** The request never left this process: as certain as a refusal, and handled like the given status. */
export class MailNotSentError extends MailProviderRejectionError {}

/** Name lookup or connection failed, so no byte of the request was sent. Anything else stays uncertain. */
const NEVER_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

/** What a failed `fetch` to a provider means: certainly not sent, or the error itself, which stays uncertain. */
export function fetchFailure(error: unknown): unknown {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && NEVER_CONNECTED.has(code) ? new MailNotSentError(503) : error;
}

export function unconfiguredTransport(): MailTransport {
  return {
    configured: false,
    async send() {
      throw new Error("mail transport is not configured");
    },
  };
}
