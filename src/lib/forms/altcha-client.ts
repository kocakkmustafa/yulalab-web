/**
 * ALTCHA browser side (WEB-127): fetches a signed challenge and does the work
 * it asks for, then hands back the payload the server verifies
 * (`src/server/altcha.ts`, `altcha-lib` 2.10.0, default v2 protocol).
 *
 * Why this and not the `altcha` widget package (3.7.0, MIT): the widget is a
 * 3.9 MB-unpacked Svelte component whose proof-of-work needs `hash-wasm`
 * (WebAssembly) or blob workers. This site's CSP is `script-src 'self'
 * 'unsafe-inline'` with no `wasm-unsafe-eval` and no `blob:`; the widget would
 * need the policy loosened for a form field. The protocol itself is a few lines
 * of WebCrypto PBKDF2, no dependency, no policy change, no visible widget:
 * nothing to tab into, nothing to read out, nothing for a person to solve.
 *
 * Loaded by dynamic import on the first interaction with a form, never at page
 * load (see `use-altcha-proof.ts`).
 *
 * The protocol, as `altcha-lib` `solveChallenge` defines it:
 *   password = nonce(bytes) || counter(uint32, big-endian)
 *   key      = PBKDF2-HMAC-SHA-256(password, salt(bytes), cost, keyLength)
 *   solved   = hex(key) starts with `keyPrefix`
 * Counters are tried from 0; the answer is {counter, derivedKey}. The payload
 * is base64(JSON{challenge:{parameters,signature}, solution:{counter,derivedKey}}).
 */

export type AltchaPurpose = "lead" | "data_request";

export type ProofOutcome =
  /** A solved, unspent proof. Valid for one submission, for `ALTCHA_TTL` at most. */
  | { kind: "proof"; payload: string; solvedAt: number }
  /** The server does not issue challenges (flag off): send without a proof. */
  | { kind: "off" }
  /** Network error, bad answer or timeout: send without a proof; the server decides. */
  | { kind: "failed" };

export type ChallengeParameters = {
  algorithm: string;
  cost: number;
  keyLength: number;
  keyPrefix: string;
  nonce: string;
  salt: string;
  expiresAt?: number;
  data?: unknown;
};

export type SignedChallenge = { parameters: ChallengeParameters; signature: string };

/** Hard ceilings on what a challenge may ask: a bad answer must not burn a CPU. */
const MAX_COST = 50_000;
const MAX_KEY_BYTES = 64;
const MAX_PREFIX_HEX = 4;
const MAX_HEX = 64;
/** Total time we give a solution, including the challenge request. */
export const SOLVE_TIMEOUT_MS = 45_000;
/** The challenge itself is a small, quick answer: a server that is away must not hold the form on "sending". */
export const CHALLENGE_TIMEOUT_MS = 10_000;
export const CHALLENGE_PATH = "/api/challenge";
const HEX = /^[0-9a-f]+$/i;

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Shape and ceiling check; returns null for anything this client will not work on. */
export function readChallenge(value: unknown): SignedChallenge | null {
  if (!isObject(value) || !isObject(value.parameters) || typeof value.signature !== "string") return null;
  const p = value.parameters;
  if (
    p.algorithm !== "PBKDF2/SHA-256" ||
    typeof p.cost !== "number" ||
    !Number.isInteger(p.cost) ||
    p.cost < 1 ||
    p.cost > MAX_COST ||
    typeof p.keyLength !== "number" ||
    !Number.isInteger(p.keyLength) ||
    p.keyLength < 1 ||
    p.keyLength > MAX_KEY_BYTES ||
    typeof p.keyPrefix !== "string" ||
    p.keyPrefix.length < 1 ||
    p.keyPrefix.length > MAX_PREFIX_HEX ||
    !HEX.test(p.keyPrefix) ||
    p.keyPrefix.length > p.keyLength * 2 ||
    typeof p.nonce !== "string" ||
    p.nonce.length < 2 ||
    p.nonce.length > MAX_HEX ||
    p.nonce.length % 2 !== 0 ||
    !HEX.test(p.nonce) ||
    typeof p.salt !== "string" ||
    p.salt.length < 2 ||
    p.salt.length > MAX_HEX ||
    p.salt.length % 2 !== 0 ||
    !HEX.test(p.salt)
  ) {
    return null;
  }
  return value as SignedChallenge;
}

export class SolveAborted extends Error {}

/**
 * Brute-forces the counter. Attempts run in small batches so the browser's
 * crypto thread pool is used; the lowest matching counter of a batch wins, so a
 * run is deterministic for a given challenge.
 */
export async function solveChallenge(
  challenge: SignedChallenge,
  { signal, timeoutMs = SOLVE_TIMEOUT_MS, batch }: { signal?: AbortSignal; timeoutMs?: number; batch?: number } = {},
): Promise<{ counter: number; derivedKey: string }> {
  const { nonce, salt, cost, keyLength, keyPrefix } = challenge.parameters;
  const nonceBytes = hexToBytes(nonce);
  const saltBytes = hexToBytes(salt);
  const prefix = keyPrefix.toLowerCase();
  const width = Math.max(1, Math.min(8, batch ?? (globalThis.navigator?.hardwareConcurrency || 4)));
  const subtle = globalThis.crypto.subtle;
  const deadline = Date.now() + timeoutMs;

  async function derive(counter: number): Promise<string> {
    const password = new Uint8Array(new ArrayBuffer(nonceBytes.length + 4));
    password.set(nonceBytes, 0);
    new DataView(password.buffer).setUint32(nonceBytes.length, counter, false);
    const key = await subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
    const bits = await subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: cost },
      key,
      keyLength * 8,
    );
    return bytesToHex(new Uint8Array(bits));
  }

  for (let start = 0; start <= 0xffff_ffff; start += width) {
    if (signal?.aborted) throw new SolveAborted("aborted");
    if (Date.now() > deadline) throw new Error("timeout");
    const keys = await Promise.all(Array.from({ length: width }, (_, i) => derive(start + i)));
    const hit = keys.findIndex((key) => key.startsWith(prefix));
    if (hit !== -1) return { counter: start + hit, derivedKey: keys[hit] };
  }
  throw new Error("exhausted");
}

/** base64 of the JSON the server's parser reads. The JSON is ASCII (hex, digits, a purpose). */
export function encodePayload(challenge: SignedChallenge, solution: { counter: number; derivedKey: string }): string {
  return btoa(JSON.stringify({ challenge: { parameters: challenge.parameters, signature: challenge.signature }, solution }));
}

/**
 * One full round: ask for a challenge, solve it, return the payload.
 *
 * The flag-off signal is the server's own: `/api/challenge` answers 503 until
 * `ALTCHA_ENABLED=1` and a key are set. Nothing about the flag is baked into
 * the page, which is cached and would go stale.
 */
export async function requestProof(
  purpose: AltchaPurpose,
  {
    signal,
    fetchImpl = fetch,
    timeoutMs = SOLVE_TIMEOUT_MS,
    batch,
  }: { signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number; batch?: number } = {},
): Promise<ProofOutcome> {
  const deadline = Date.now() + timeoutMs;
  const request = new AbortController();
  const stop = () => request.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Raced as well as aborted: covers the body, and a fetch that does not settle on abort.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stop();
        reject(new Error("timeout"));
      }, Math.min(CHALLENGE_TIMEOUT_MS, timeoutMs));
    });
    const answer = await Promise.race([late, (async () => {
      const response = await fetchImpl(`${CHALLENGE_PATH}?purpose=${encodeURIComponent(purpose)}`, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        signal: request.signal,
      });
      return { status: response.status, body: response.ok ? ((await response.json()) as unknown) : null };
    })()]);
    clearTimeout(timer);
    if (answer.status === 503) return { kind: "off" };
    const challenge = readChallenge(answer.body);
    if (!challenge) return { kind: "failed" };
    const solution = await solveChallenge(challenge, { signal, timeoutMs: deadline - Date.now(), batch });
    return { kind: "proof", payload: encodePayload(challenge, solution), solvedAt: Date.now() };
  } catch {
    return { kind: "failed" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
