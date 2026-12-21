import type { MailMessage, MailTransport } from "@/server/mail-types";

/**
 * YL-061b: an in-memory mail provider for the delivery tests. Nothing leaves
 * the process. It keeps what a real provider keeps: the set of messages it
 * ACCEPTED, keyed by the outbox id (the job id). `delivered` counts what a
 * person would actually receive, which is what "never send twice" is about.
 *
 * `loseNextResponse`: the provider accepts the next message, but the answer
 * never reaches the drain (a network error after acceptance, the uncertain
 * case). `lookupFails`: the provider cannot be asked right now.
 */
export function syntheticMailProvider(options: { sendDelayMs?: number; withLookup?: boolean } = {}) {
  const accepted = new Map<string, MailMessage>();
  const attempts: MailMessage[] = [];
  const lookups: string[] = [];
  const state = { loseNextResponse: false, lookupFails: false };
  const transport: MailTransport = {
    configured: true,
    async send(message) {
      attempts.push(message);
      if (options.sendDelayMs) await new Promise((resolve) => setTimeout(resolve, options.sendDelayMs));
      accepted.set(`${message.outboxId}#${attempts.length}`, message);
      if (state.loseNextResponse) {
        state.loseNextResponse = false;
        throw new TypeError("network connection lost after the provider accepted the message");
      }
    },
  };
  if (options.withLookup !== false) {
    transport.reconcile = async (outboxId) => {
      lookups.push(outboxId);
      if (state.lookupFails) throw new Error("provider lookup unavailable");
      return [...accepted.values()].some((m) => m.outboxId === outboxId) ? "accepted" : "not_accepted";
    };
  }
  return {
    transport,
    state,
    attempts,
    lookups,
    /** Messages a recipient received, per outbox id. */
    deliveredTo(outboxId: string): number {
      return [...accepted.values()].filter((m) => m.outboxId === outboxId).length;
    },
    get delivered(): number {
      return accepted.size;
    },
  };
}
