// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { PROOF_MAX_AGE_MS, useAltchaProof } from "@/lib/forms/use-altcha-proof";
import type { ProofOutcome } from "@/lib/forms/altcha-client";

/**
 * WEB-127: the lifetime rules of a proof, with the solver replaced by a
 * controlled one so time is exact instead of "after about 200 ms".
 */
const requestProof = vi.fn<(purpose: string, options: { signal: AbortSignal }) => Promise<ProofOutcome>>();
vi.mock("@/lib/forms/altcha-client", () => ({
  requestProof: (purpose: string, options: { signal: AbortSignal }) => requestProof(purpose, options),
}));

let counter = 0;
const solved = (): Promise<ProofOutcome> =>
  Promise.resolve({ kind: "proof", payload: `proof-${++counter}`, solvedAt: Date.now() });

beforeEach(() => {
  counter = 0;
  requestProof.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Lets the dynamic import and the stubbed solve settle. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("useAltchaProof", () => {
  it("loads nothing until warm(): rendering a form asks for no proof", async () => {
    renderHook(() => useAltchaProof("lead"));
    await settle();
    expect(requestProof).not.toHaveBeenCalled();
  });

  it("warm() starts one round for its purpose, however many fields are focused", async () => {
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("data_request"));
    result.current.warm();
    result.current.warm();
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(1);
    expect(requestProof.mock.calls[0][0]).toBe("data_request");
  });

  it("a fresh proof is handed over as it is", async () => {
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await settle();
    expect(await result.current.take()).toBe("proof-1");
    expect(requestProof).toHaveBeenCalledTimes(1);
  });

  it("a proof that sat past its useful life is replaced, never sent", async () => {
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await settle();
    const real = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(real + PROOF_MAX_AGE_MS + 1_000);
    expect(await result.current.take()).toBe("proof-2");
    expect(requestProof).toHaveBeenCalledTimes(2);
  });

  it("the age limit sits inside the server's five minutes", () => {
    expect(PROOF_MAX_AGE_MS).toBeLessThan(300_000);
  });

  it("take() spends the proof: the next take solves a new one", async () => {
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    expect(await result.current.take()).toBe("proof-1");
    expect(await result.current.take()).toBe("proof-2");
    expect(requestProof).toHaveBeenCalledTimes(2);
  });

  it("warm() after a take prepares the retry's proof", async () => {
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await result.current.take();
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(2);
    expect(await result.current.take()).toBe("proof-2");
    expect(requestProof).toHaveBeenCalledTimes(2);
  });

  it("'off' is remembered: take() answers synchronously and nothing more is requested", async () => {
    requestProof.mockResolvedValue({ kind: "off" });
    const { result } = renderHook(() => useAltchaProof("lead"));
    expect(await result.current.take()).toBeUndefined();
    expect(result.current.take()).toBeUndefined(); // not a promise
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(1);
  });

  it("a failed round gives undefined (the server decides) and the next warm() tries again", async () => {
    requestProof.mockResolvedValueOnce({ kind: "failed" }).mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    expect(await result.current.take()).toBeUndefined();
    result.current.warm();
    expect(await result.current.take()).toBe("proof-1");
  });

  it("a failed round is not kept: a submit much later tries again instead of going out without a proof (YL-072)", async () => {
    requestProof.mockResolvedValueOnce({ kind: "failed" }).mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm(); // the connection was gone for a moment
    await settle();
    expect(await result.current.take()).toBe("proof-1");
    expect(requestProof).toHaveBeenCalledTimes(2);
  });

  it("after a failed round moving through the fields does not ask again at once", async () => {
    requestProof.mockResolvedValueOnce({ kind: "failed" }).mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await settle();
    const clock = vi.spyOn(Date, "now");
    const failed = Date.now();
    clock.mockReturnValue(failed + 1_000);
    result.current.warm();
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(failed + 6_000);
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  it("reset() forgets a stale 'off': one transient 503 must not disable proofs for the page's life", async () => {
    // First round: /api/challenge answered 503 (deploy, brief outage) -> "off".
    requestProof.mockResolvedValueOnce({ kind: "off" });
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    expect(await result.current.take()).toBeUndefined();
    // Latched: nothing more is requested and take() stays synchronous.
    result.current.warm();
    await settle();
    expect(requestProof).toHaveBeenCalledTimes(1);
    expect(result.current.take()).toBeUndefined();

    // The server then refused the proofless submission (403/503): the form resets.
    result.current.reset();

    // The next focus asks again and the proof is handed over.
    result.current.warm();
    expect(await result.current.take()).toBe("proof-1");
    expect(requestProof).toHaveBeenCalledTimes(2);
  });

  it("reset() aborts a round in flight and leaves no stale proof behind", async () => {
    let first!: AbortSignal;
    requestProof.mockImplementationOnce((_purpose, options) => {
      first = options.signal;
      return new Promise<ProofOutcome>(() => undefined);
    });
    requestProof.mockImplementation(solved);
    const { result } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await settle();
    expect(first.aborted).toBe(false);
    result.current.reset();
    expect(first.aborted).toBe(true);
    result.current.warm();
    expect(await result.current.take()).toBe("proof-1");
  });

  it("an aborted submit stops waiting for the work", async () => {
    requestProof.mockImplementation(() => new Promise<ProofOutcome>(() => undefined)); // never settles
    const { result } = renderHook(() => useAltchaProof("lead"));
    const controller = new AbortController();
    const waiting = result.current.take(controller.signal);
    await settle();
    controller.abort();
    expect(await waiting).toBeUndefined();
  });

  it("unmounting aborts the round in flight", async () => {
    let signal!: AbortSignal;
    requestProof.mockImplementation((_purpose, options) => {
      signal = options.signal;
      return new Promise<ProofOutcome>(() => undefined);
    });
    const { result, unmount } = renderHook(() => useAltchaProof("lead"));
    result.current.warm();
    await settle();
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });
});
