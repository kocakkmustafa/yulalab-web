"use client";

import { useCallback, useEffect, useRef } from "react";
import type { AltchaPurpose, ProofOutcome } from "@/lib/forms/altcha-client";

/**
 * A proof is good for five minutes on the server (`ALTCHA_TTL_SECONDS`, 300).
 * Anything older than this is thrown away and re-solved rather than sent to a
 * guaranteed 403: a person can sit on a half-filled form for longer than that.
 */
export const PROOF_MAX_AGE_MS = 240_000;

type Pending = { promise: Promise<ProofOutcome>; controller: AbortController };

/** After a failed round a mere focus waits this long before it asks again; a submit always asks. */
const RETRY_PAUSE_MS = 5_000;

/**
 * Warm-up and single use of an ALTCHA proof for one form.
 *
 * `warm()` is called on the first real interaction (focus in a field). It
 * loads the solver by dynamic import — the code is not in the page's own
 * script, so a visitor who only reads the page never downloads it — asks for a
 * challenge and starts solving while the person types.
 *
 * `take()` is called at submit. It returns the payload to send, or undefined
 * when the server is not issuing challenges (flag off) or the attempt failed:
 * the form then sends as before and the server decides. A proof is spent by
 * one submission, so `take()` clears it; the next focus warms a fresh one.
 */
export function useAltchaProof(purpose: AltchaPurpose) {
  const pending = useRef<Pending | null>(null);
  /** The server answered "no challenges" once: stop asking for this page's life. */
  const off = useRef(false);
  const mounted = useRef(true);
  const failedAt = useRef(-Infinity);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, []);

  const start = useCallback((): Pending => {
    const controller = new AbortController();
    const promise = import("@/lib/forms/altcha-client")
      .then((mod) => mod.requestProof(purpose, { signal: controller.signal }))
      .catch((): ProofOutcome => ({ kind: "failed" }))
      .then((outcome) => {
        if (outcome.kind === "off") off.current = true;
        // Not kept: the next focus or submit asks again, the server may be back by then.
        if (outcome.kind === "failed" && pending.current === entry) {
          pending.current = null;
          failedAt.current = Date.now();
        }
        return outcome;
      });
    const entry = { promise, controller };
    pending.current = entry;
    return entry;
  }, [purpose]);

  const warm = useCallback(() => {
    if (off.current || pending.current || !mounted.current) return;
    // Moving through the fields must not use up the limit of a server that is refusing.
    if (Date.now() - failedAt.current < RETRY_PAUSE_MS) return;
    start();
  }, [start]);

  const takeAsync = useCallback(
    async (signal?: AbortSignal): Promise<string | undefined> => {
      const wait = async (entry: Pending): Promise<ProofOutcome> => {
        if (!signal) return entry.promise;
        if (signal.aborted) return { kind: "failed" };
        return Promise.race([
          entry.promise,
          new Promise<ProofOutcome>((resolve) =>
            signal.addEventListener("abort", () => resolve({ kind: "failed" }), { once: true }),
          ),
        ]);
      };
      let entry = pending.current ?? start();
      pending.current = null;
      let outcome = await wait(entry);
      if (outcome.kind === "proof" && Date.now() - outcome.solvedAt > PROOF_MAX_AGE_MS) {
        entry = start();
        pending.current = null;
        outcome = await wait(entry);
      }
      return outcome.kind === "proof" ? outcome.payload : undefined;
    },
    [start],
  );

  const take = useCallback(
    (signal?: AbortSignal): string | undefined | Promise<string | undefined> => {
      // Known flag-off: nothing to wait for, so no yield. The submit path is
      // then exactly what it was before ALTCHA existed, synchronous start included.
      if (off.current) return undefined;
      return takeAsync(signal);
    },
    [takeAsync],
  );

  /**
   * Forget everything learned about the server: the "no challenges" latch and
   * any proof in flight. A form calls this after the server REFUSED a submission
   * (403 or 503). The latch is set by a single `/api/challenge` 503, which is
   * also what a deploy or a brief outage answers; without a reset one transient
   * 503 would make every later submission of this page go out without a proof
   * and be refused for good. The next focus warms a fresh round.
   */
  const reset = useCallback(() => {
    off.current = false;
    failedAt.current = -Infinity;
    pending.current?.controller.abort();
    pending.current = null;
  }, []);

  return { warm, take, reset };
}
