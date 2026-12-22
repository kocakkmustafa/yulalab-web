/**
 * ALTCHA server side (WEB-059 P2): a self-hosted proof-of-work that tells a
 * browser doing work from a script posting for free. No third-party service,
 * no cookie, no tracking: the challenge is stateless (signed), verification is
 * local, and the only thing stored is a digest that marks a solution as spent.
 *
 * Library: altcha-lib 2.10.0 (MIT), default (v2) protocol, PBKDF2/SHA-256. The
 * widget (`altcha` 3.x, P3) speaks the same protocol. See
 * raporlar/WEB-059/lisans.md for licences and sources.
 *
 * What this is NOT: it does not identify a person, and a patient attacker can
 * pay the CPU cost. It raises the price of each submission from "free" to a
 * measurable amount of work, and with request-gate.ts (per-address counters)
 * and the mail budget it bounds what one machine can push through. The cost
 * constants below are a starting point to be tuned on low-end phones (device
 * test, H1) — they are constants on purpose so tuning is a one-line change.
 *
 * Secret handling: `ALTCHA_HMAC_KEY` is a server-only environment value, at
 * least 32 bytes, entered by the founder (never in the repository, never a
 * default, never NEXT_PUBLIC_*). `ALTCHA_ENABLED` empty or `0` is OFF: no
 * challenge is issued and nothing is required. `1` without a good key, or any
 * other value, is a fault and the forms refuse (503). The signing
 * secret is derived from it per purpose, so the raw key never signs directly.
 * Rotation: set the new key as ALTCHA_HMAC_KEY and keep the old one in
 * ALTCHA_HMAC_KEY_PREVIOUS until outstanding challenges (5 minutes) expire.
 */
import { createHmac } from "node:crypto";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import type { Pool } from "pg";
import { checkSwitch, logInvalidSwitch } from "@/server/intake-switches";
import { claimOnce, OnceClaimUnavailableError } from "@/server/once-claim";

export const ALTCHA_ALGORITHM = "PBKDF2/SHA-256";
/** PBKDF2 iterations per attempt. */
export const ALTCHA_COST = 5_000;
export const ALTCHA_KEY_LENGTH = 32;
/** The derived key must start with this hex prefix: ~256 attempts on average. */
export const ALTCHA_KEY_PREFIX = "00";
/** A challenge is good for five minutes, then the widget asks for a new one. */
export const ALTCHA_TTL_SECONDS = 300;
export const ALTCHA_PURPOSES = ["lead", "data_request"] as const;
export type AltchaPurpose = (typeof ALTCHA_PURPOSES)[number];

/** How far the clocks of the issuing and the verifying server may differ. */
const ISSUE_SKEW_SECONDS = 60;
/**
 * Spent-solution rows outlive the challenge by this much. They are deleted by
 * the DATABASE clock (row rule of migration 0009, purge of 0010), so a database
 * ahead of a web server would otherwise forget a proof that server still
 * accepts (YL-072b). A quarter of an hour covers any clock that is kept at all.
 */
const REPLAY_GRACE_SECONDS = 900;
const REPLAY_SCOPE = "altcha_used";
const MIN_KEY_BYTES = 32;
/** A real payload is ~600 bytes of base64; this only stops oversize input early. */
const MAX_PAYLOAD_CHARS = 4_096;

type AltchaFault = "invalid_flag" | "missing_key" | "short_key";
export type AltchaConfig =
  | { enabled: true; secrets: string[] }
  | { enabled: false; reason: "flag_off" | AltchaFault };

function signingSecret(key: string): string {
  return createHmac("sha256", key).update("yulalab:altcha:challenge:v1").digest("hex");
}

/** Reads the environment; never throws, never logs a value. */
export function altchaConfig(env: Record<string, string | undefined> = process.env): AltchaConfig {
  const flag = checkSwitch("ALTCHA_ENABLED", env);
  if (flag !== "on") return { enabled: false, reason: flag === "off" ? "flag_off" : "invalid_flag" };
  const current = env.ALTCHA_HMAC_KEY;
  if (!current) return { enabled: false, reason: "missing_key" };
  const keys = [current];
  if (env.ALTCHA_HMAC_KEY_PREVIOUS) keys.push(env.ALTCHA_HMAC_KEY_PREVIOUS);
  // A key that is too short is worse than none: it would look configured.
  if (keys.some((key) => Buffer.byteLength(key, "utf8") < MIN_KEY_BYTES)) {
    return { enabled: false, reason: "short_key" };
  }
  return { enabled: true, secrets: keys.map(signingSecret) };
}

export function altchaEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return altchaConfig(env).enabled;
}

/**
 * The flag is ON but the key cannot sign (absent or shorter than 32 bytes), or
 * the flag holds a value that is neither on nor off (intake-switches.ts).
 * This is an operator mistake, and answering it by quietly behaving as "off"
 * would let forms run unprotected while everyone believes the check is live.
 * Routes answer it with 503 and a log line; flag off stays a plain "off".
 */
export function altchaMisconfiguration(
  env: Record<string, string | undefined> = process.env,
): AltchaFault | null {
  const config = altchaConfig(env);
  if (config.enabled || config.reason === "flag_off") return null;
  return config.reason;
}

/** Fixed text on purpose: only the reason constant, never a key or any length. */
export function logAltchaMisconfiguration(reason: AltchaFault): void {
  if (reason === "invalid_flag") return logInvalidSwitch("ALTCHA_ENABLED");
  console.error(`altcha misconfigured: ALTCHA_ENABLED=1 but ${reason}; refusing requests (503)`);
}

export function isAltchaPurpose(value: unknown): value is AltchaPurpose {
  return typeof value === "string" && (ALTCHA_PURPOSES as readonly string[]).includes(value);
}

export type AltchaChallenge = Awaited<ReturnType<typeof createChallenge>>;

/**
 * A fresh signed challenge for one purpose. Stateless: nothing is stored.
 * The purpose is inside the signed parameters, so a challenge fetched for one
 * form cannot be spent on another.
 */
export async function createAltchaChallenge(
  purpose: AltchaPurpose,
  { env = process.env, now = new Date() }: { env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<AltchaChallenge> {
  const config = altchaConfig(env);
  if (!config.enabled) throw new Error("altcha disabled");
  return createChallenge({
    algorithm: ALTCHA_ALGORITHM,
    cost: ALTCHA_COST,
    keyLength: ALTCHA_KEY_LENGTH,
    keyPrefix: ALTCHA_KEY_PREFIX,
    deriveKey,
    expiresAt: Math.floor(now.getTime() / 1000) + ALTCHA_TTL_SECONDS,
    data: { purpose },
    hmacSignatureSecret: config.secrets[0],
  });
}

export type AltchaResult =
  | { ok: true }
  | { ok: false; reason: "disabled" | "missing" | "invalid" | "expired" | "replayed" | "unavailable" };

const PARAMETER_KEYS = new Set([
  "algorithm",
  "cost",
  "data",
  "expiresAt",
  "keyLength",
  "keyPrefix",
  "nonce",
  "salt",
]);
const HEX = /^[0-9a-f]+$/;

type ParsedPayload = {
  parameters: Record<string, unknown> & { expiresAt: number };
  signature: string;
  counter: number;
  derivedKey: string;
};

/** The widget posts base64(JSON); plain JSON is accepted too (tests, other clients). */
function decode(raw: string): unknown {
  const text = raw.trimStart().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  return JSON.parse(text);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Strict shape and parameter check BEFORE any cryptography. The signature
 * already pins every parameter, but a verifier that works only because a
 * signature happens to hold is one config change from accepting a weak
 * challenge: algorithm, cost and prefix must be exactly what we issue.
 */
function parse(raw: string, purpose: AltchaPurpose): ParsedPayload | null {
  let value: unknown;
  try {
    value = decode(raw);
  } catch {
    return null;
  }
  if (!isObject(value) || !isObject(value.challenge) || !isObject(value.solution)) return null;
  const { parameters, signature } = value.challenge;
  const { counter, derivedKey } = value.solution;
  if (!isObject(parameters) || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (Object.keys(parameters).some((key) => !PARAMETER_KEYS.has(key))) return null;
  if (
    parameters.algorithm !== ALTCHA_ALGORITHM ||
    parameters.cost !== ALTCHA_COST ||
    parameters.keyLength !== ALTCHA_KEY_LENGTH ||
    parameters.keyPrefix !== ALTCHA_KEY_PREFIX ||
    typeof parameters.nonce !== "string" ||
    !HEX.test(parameters.nonce) ||
    parameters.nonce.length > 64 ||
    typeof parameters.salt !== "string" ||
    !HEX.test(parameters.salt) ||
    parameters.salt.length > 64 ||
    typeof parameters.expiresAt !== "number" ||
    !Number.isInteger(parameters.expiresAt) ||
    !isObject(parameters.data) ||
    parameters.data.purpose !== purpose ||
    Object.keys(parameters.data).length !== 1
  ) {
    return null;
  }
  if (
    typeof counter !== "number" ||
    !Number.isInteger(counter) ||
    counter < 0 ||
    counter > 0xffff_ffff ||
    typeof derivedKey !== "string" ||
    derivedKey.length !== ALTCHA_KEY_LENGTH * 2 ||
    !HEX.test(derivedKey)
  ) {
    return null;
  }
  return {
    parameters: parameters as ParsedPayload["parameters"],
    signature,
    counter,
    derivedKey,
  };
}

/**
 * Verifies a submitted proof for `purpose` and spends it.
 *
 * Order is cheapest first, database last: shape → expiry → signature +
 * re-derivation (one PBKDF2) → single-use claim. A garbage or unsigned payload
 * never reaches the database, and only a genuine solution can be claimed.
 *
 * The result carries a reason for logs and tests; routes should answer every
 * "not ok" except `unavailable` with the same generic refusal.
 */
export async function verifyAltchaPayload(
  raw: unknown,
  purpose: AltchaPurpose,
  db: Pick<Pool, "connect">,
  { env = process.env, now = new Date() }: { env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<AltchaResult> {
  const config = altchaConfig(env);
  if (!config.enabled) return { ok: false, reason: "disabled" };
  if (raw === undefined || raw === null || raw === "") return { ok: false, reason: "missing" };
  if (typeof raw !== "string" || raw.length > MAX_PAYLOAD_CHARS) return { ok: false, reason: "invalid" };

  const payload = parse(raw, purpose);
  if (!payload) return { ok: false, reason: "invalid" };

  const nowSeconds = now.getTime() / 1000;
  if (payload.parameters.expiresAt < nowSeconds) return { ok: false, reason: "expired" };
  // Never issued: a signed challenge cannot outlive our TTL (+ skew).
  if (payload.parameters.expiresAt > nowSeconds + ALTCHA_TTL_SECONDS + ISSUE_SKEW_SECONDS) {
    return { ok: false, reason: "invalid" };
  }

  let verified = false;
  for (const secret of config.secrets) {
    let result;
    try {
      result = await verifySolution({
        challenge: { parameters: payload.parameters as never, signature: payload.signature },
        solution: { counter: payload.counter, derivedKey: payload.derivedKey } as never,
        deriveKey,
        hmacSignatureSecret: secret,
      });
    } catch {
      return { ok: false, reason: "invalid" };
    }
    if (result.expired) return { ok: false, reason: "expired" };
    if (result.verified) {
      verified = true;
      break;
    }
  }
  if (!verified) return { ok: false, reason: "invalid" };

  try {
    const ttl = Math.ceil(payload.parameters.expiresAt - nowSeconds) + REPLAY_GRACE_SECONDS;
    const first = await claimOnce(db, REPLAY_SCOPE, payload.signature, ttl, { now });
    return first ? { ok: true } : { ok: false, reason: "replayed" };
  } catch (error) {
    if (error instanceof OnceClaimUnavailableError) return { ok: false, reason: "unavailable" };
    throw error;
  }
}
