import type { MailMessage, MailTransport } from "@/server/mail-types";

/**
 * YL-061b: in-memory mail provider; nothing leaves the process. It records what it ACCEPTED by
 * outbox id (the job id). `loseNextResponse`: accept, then lose the answer (the uncertain case).
 */
export function syntheticMailProvider(options: { whileSending?: () => Promise<unknown>; withLookup?: boolean } = {}) {
  const attempts: MailMessage[] = [];
  const lookups: string[] = [];
  const state = { loseNextResponse: false, lookupFails: false };
  const deliveredTo = (outboxId: string) => attempts.filter((m) => m.outboxId === outboxId).length;
  const transport: MailTransport = {
    configured: true,
    async send(message) {
      await options.whileSending?.();
      attempts.push(message);
      if (!state.loseNextResponse) return;
      state.loseNextResponse = false;
      throw new TypeError("network connection lost after the provider accepted the message");
    },
  };
  if (options.withLookup !== false) {
    transport.reconcile = async (outboxId) => {
      lookups.push(outboxId);
      if (state.lookupFails) throw new Error("provider lookup unavailable");
      return deliveredTo(outboxId) > 0 ? "accepted" : "not_accepted";
    };
  }
  return { transport, state, attempts, lookups, deliveredTo };
}
