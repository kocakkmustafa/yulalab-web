import { describe, expect, it, vi } from "vitest";
import { createChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import {
  CHALLENGE_PATH,
  encodePayload,
  readChallenge,
  requestProof,
  solveChallenge,
  type SignedChallenge,
} from "@/lib/forms/altcha-client";
import { createAltchaChallenge, verifyAltchaPayload, type AltchaPurpose } from "@/server/altcha";
import { onceKey } from "@/server/once-claim";

/**
 * WEB-127: the browser solver against the REAL server verifier.
 *
 * The client is a second implementation of altcha-lib's `solveChallenge`
 * (WebCrypto PBKDF2, no dependency). The thing worth proving is not that it
 * runs but that what it produces is accepted by `verifyAltchaPayload` — the
 * strict parser, the signature check, the re-derivation, the purpose binding
 * and the single-use claim. Only the database is replaced: a ledger keyed the
 * same way as the real one (onceKey), so a replay is still a replay.
 */

// Not secrets: throwaway strings that exist only inside this test file.
const ENV = { ALTCHA_ENABLED: "1", ALTCHA_HMAC_KEY: "test-only-altcha-client-key-0123456789abcdef-0123456789" };
const PURPOSES: AltchaPurpose[] = ["lead", "data_request"];

function fakeLedger() {
  const spent = new Set<string>();
  const client = {
    query: async (_sql: string, params?: unknown[]) => {
      if (!params) return { rowCount: 0 };
      const key = String(params[0]);
      if (spent.has(key)) return { rowCount: 0 };
      spent.add(key);
      return { rowCount: 1 };
    },
    release: () => undefined,
  };
  return { spent, db: { connect: async () => client } as never };
}

const challengeResponse = (challenge: unknown) =>
  new Response(JSON.stringify(challenge), { status: 200, headers: { "content-type": "application/json" } });

async function proofFor(purpose: AltchaPurpose, batch?: number) {
  const fetchImpl = vi.fn<typeof fetch>(async () => challengeResponse(await createAltchaChallenge(purpose, { env: ENV })));
  const outcome = await requestProof(purpose, { fetchImpl, batch });
  if (outcome.kind !== "proof") throw new Error(`expected a proof, got ${outcome.kind}`);
  return { outcome, fetchImpl };
}

describe("browser solver ↔ server verifier", () => {
  it.each(PURPOSES)("a proof for %s is accepted once and refused on replay", async (purpose) => {
    const { outcome, fetchImpl } = await proofFor(purpose);
    const ledger = fakeLedger();

    expect(await verifyAltchaPayload(outcome.payload, purpose, ledger.db, { env: ENV })).toEqual({ ok: true });
    expect(ledger.spent.size).toBe(1);
    expect(await verifyAltchaPayload(outcome.payload, purpose, ledger.db, { env: ENV })).toEqual({
      ok: false,
      reason: "replayed",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      `${CHALLENGE_PATH}?purpose=${purpose}`,
      expect.objectContaining({ method: "GET", cache: "no-store", credentials: "omit" }),
    );
  }, 60_000);

  it("a proof cannot be spent on the other form", async () => {
    const { outcome } = await proofFor("lead");
    const ledger = fakeLedger();
    expect(await verifyAltchaPayload(outcome.payload, "data_request", ledger.db, { env: ENV })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(ledger.spent.size).toBe(0);
  }, 60_000);

  it("a tampered solution is refused before anything is spent", async () => {
    const { outcome } = await proofFor("lead");
    const payload = JSON.parse(atob(outcome.payload)) as { solution: { counter: number } };
    payload.solution.counter += 1;
    const ledger = fakeLedger();
    expect(await verifyAltchaPayload(btoa(JSON.stringify(payload)), "lead", ledger.db, { env: ENV })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(ledger.spent.size).toBe(0);
  }, 60_000);

  it("finds the same counter whatever the batch width", async () => {
    const challenge = (await createAltchaChallenge("lead", { env: ENV })) as SignedChallenge;
    const wide = await solveChallenge(challenge, { batch: 8 });
    const narrow = await solveChallenge(challenge, { batch: 1 });
    expect(wide).toEqual(narrow);
    expect(wide.derivedKey.startsWith(challenge.parameters.keyPrefix)).toBe(true);
  }, 60_000);

  it("the payload is base64 of exactly the two documented members", async () => {
    const challenge = (await createAltchaChallenge("lead", { env: ENV })) as SignedChallenge;
    const decoded = JSON.parse(atob(encodePayload(challenge, { counter: 7, derivedKey: "00".repeat(32) }))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(decoded).sort()).toEqual(["challenge", "solution"]);
    expect(Object.keys(decoded.challenge as object).sort()).toEqual(["parameters", "signature"]);
    expect(decoded.solution).toEqual({ counter: 7, derivedKey: "00".repeat(32) });
  });
});

describe("what the client agrees to work on", () => {
  async function valid(): Promise<SignedChallenge> {
    return (await createAltchaChallenge("lead", { env: ENV })) as SignedChallenge;
  }
  const withParameters = (base: SignedChallenge, change: Record<string, unknown>) => ({
    signature: base.signature,
    parameters: { ...base.parameters, ...change },
  });

  it("accepts what the server issues", async () => {
    expect(readChallenge(await valid())).not.toBeNull();
  });

  it.each([
    ["another algorithm", { algorithm: "PBKDF2/SHA-512" }],
    ["a cost over the ceiling", { cost: 50_001 }],
    ["a zero cost", { cost: 0 }],
    ["a fractional cost", { cost: 10.5 }],
    ["a key longer than the ceiling", { keyLength: 65 }],
    ["an overlong prefix (an unbounded search)", { keyPrefix: "0000000000" }],
    ["an empty prefix", { keyPrefix: "" }],
    ["a non-hex prefix", { keyPrefix: "zz" }],
    ["a non-hex nonce", { nonce: "not-hex!" }],
    ["an odd-length salt", { salt: "abc" }],
    ["an overlong nonce", { nonce: "ab".repeat(33) }],
  ])("refuses %s", async (_name, change) => {
    expect(readChallenge(withParameters(await valid(), change))).toBeNull();
  });

  it.each([null, "x", [], {}, { parameters: {} }, { parameters: null, signature: "a" }])(
    "refuses a malformed document: %j",
    (value) => {
      expect(readChallenge(value)).toBeNull();
    },
  );
});

describe("requestProof outcomes", () => {
  it("503 means the server issues no challenges: off, nothing solved", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: "challenge_unavailable" }), { status: 503 }));
    expect(await requestProof("lead", { fetchImpl })).toEqual({ kind: "off" });
  });

  it.each([400, 429, 500, 502])("%i is a failure, not an off switch", async (status) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("{}", { status }));
    expect(await requestProof("lead", { fetchImpl })).toEqual({ kind: "failed" });
  });

  it("a network error, a non-JSON body and a refused challenge are failures", async () => {
    expect(await requestProof("lead", { fetchImpl: vi.fn<typeof fetch>(async () => { throw new TypeError("offline"); }) })).toEqual({
      kind: "failed",
    });
    expect(await requestProof("lead", { fetchImpl: vi.fn<typeof fetch>(async () => new Response("<html>", { status: 200 })) })).toEqual({
      kind: "failed",
    });
    const heavy = await createChallenge({
      algorithm: "PBKDF2/SHA-256",
      cost: 1_000_000,
      keyLength: 32,
      keyPrefix: "00",
      deriveKey,
      hmacSignatureSecret: "x".repeat(32),
    });
    expect(await requestProof("lead", { fetchImpl: vi.fn<typeof fetch>(async () => challengeResponse(heavy)) })).toEqual({
      kind: "failed",
    });
  });

  it("gives up at its deadline instead of working forever", async () => {
    // A 4-hex prefix is ~65 000 attempts on average: far beyond a 1 ms budget.
    const hard = await createChallenge({
      algorithm: "PBKDF2/SHA-256",
      cost: 5_000,
      keyLength: 32,
      keyPrefix: "ffff",
      deriveKey,
      hmacSignatureSecret: "x".repeat(32),
    });
    const outcome = await requestProof("lead", {
      fetchImpl: vi.fn<typeof fetch>(async () => challengeResponse(hard)),
      timeoutMs: 1,
      batch: 1,
    });
    expect(outcome).toEqual({ kind: "failed" });
  });

  it.each([
    ["the request", () => new Promise<Response>(() => undefined)],
    ["the body", async () => new Response(new ReadableStream({ start() {} }), { status: 200 })],
  ])("a server that never finishes %s is a failure after ten seconds, not an endless wait (YL-072)", async (_label, answer) => {
    vi.useFakeTimers();
    try {
      let outcome: unknown = "waiting";
      void requestProof("lead", { fetchImpl: vi.fn<typeof fetch>(answer) }).then((value) => { outcome = value; });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(outcome).toBe("waiting");
      await vi.advanceTimersByTimeAsync(2);
      expect(outcome).toEqual({ kind: "failed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("an aborted request is a failure and stops the work", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      controller.abort();
      return challengeResponse(await createAltchaChallenge("lead", { env: ENV }));
    });
    expect(await requestProof("lead", { fetchImpl, signal: controller.signal })).toEqual({ kind: "failed" });
  });

  it("the ledger key for a proof is the one the server derives from the signature", async () => {
    // Guards the fake above: it must stay keyed like the real ledger.
    const { outcome } = await proofFor("lead");
    const ledger = fakeLedger();
    await verifyAltchaPayload(outcome.payload, "lead", ledger.db, { env: ENV });
    const signature = (JSON.parse(atob(outcome.payload)) as { challenge: { signature: string } }).challenge.signature;
    expect([...ledger.spent]).toEqual([onceKey("altcha_used", signature)]);
  }, 60_000);
});
