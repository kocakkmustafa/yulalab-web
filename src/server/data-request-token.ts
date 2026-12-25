import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ProcessLocale } from "@/i18n/process-locale";
import { mailPageUrl } from "@/server/mail-render";

export const DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV = "DATA_REQUEST_TOKEN_CURRENT_KEY_ID";
export const DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV = "DATA_REQUEST_TOKEN_CURRENT_SECRET";
export const DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV = "DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID";
export const DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV = "DATA_REQUEST_TOKEN_PREVIOUS_SECRET";
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;
/** What the mail carries: the token, until when it can be good at all (seconds, 8 hex digits), and the seal over both. */
const LINK_PATTERN = /^([0-9a-f]{64})([0-9a-f]{8})([0-9a-f]{32})$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MIN_SECRET_BYTES = 32;

export type DataRequestTokenKey = Readonly<{ id: string; secret: string }>;
export type DataRequestTokenKeyring = Readonly<{
  current: DataRequestTokenKey;
  previous?: DataRequestTokenKey;
  byId: ReadonlyMap<string, DataRequestTokenKey>;
}>;

export class DataRequestTokenConfigurationError extends Error {
  constructor() {
    super("data-request token keyring is not configured safely");
    this.name = "DataRequestTokenConfigurationError";
  }
}

function readKey(
  idName: string,
  secretName: string,
  env: NodeJS.ProcessEnv = process.env,
): DataRequestTokenKey | undefined {
  const id = env[idName]?.trim();
  const secret = env[secretName]?.trim();
  if (!id && !secret) return undefined;
  if (!id || !secret || !KEY_ID_PATTERN.test(id) || Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new DataRequestTokenConfigurationError();
  }
  return Object.freeze({ id, secret });
}

export function dataRequestTokenKeyringMissing(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const missing: string[] = [];
  if (!env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV]?.trim()) {
    missing.push(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV);
  }
  const currentSecret = env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV]?.trim();
  if (!currentSecret || Buffer.byteLength(currentSecret, "utf8") < MIN_SECRET_BYTES) {
    missing.push(DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV);
  }
  const previousId = env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV]?.trim();
  const previousSecret = env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV]?.trim();
  if (previousId && !previousSecret) missing.push(DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV);
  if (previousSecret && !previousId) missing.push(DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV);
  return missing;
}

export function dataRequestTokenKeyring(
  env: NodeJS.ProcessEnv = process.env,
): DataRequestTokenKeyring {
  const current = readKey(
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
    env,
  );
  if (!current) throw new DataRequestTokenConfigurationError();
  const previous = readKey(
    DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
    env,
  );
  if (previous?.id === current.id) throw new DataRequestTokenConfigurationError();
  const byId = new Map<string, DataRequestTokenKey>([[current.id, current]]);
  if (previous) byId.set(previous.id, previous);
  return Object.freeze({ current, previous, byId });
}

export function dataRequestTokenKeyForId(
  keyId: string,
  env: NodeJS.ProcessEnv = process.env,
): DataRequestTokenKey | undefined {
  try {
    return dataRequestTokenKeyring(env).byId.get(keyId);
  } catch {
    return undefined;
  }
}

function sign(text: string, requestId: string, secret: string): string {
  if (!UUID_PATTERN.test(requestId)) throw new TypeError("invalid data-request id");
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    throw new DataRequestTokenConfigurationError();
  }
  return createHmac("sha256", secret).update(text).digest("hex");
}

/** The token of one request of one address. `email` is the address exactly as the row holds it (stored normalized). */
export function deriveDataRequestToken(requestId: string, email: string, secret: string): string {
  if (!email) throw new TypeError("invalid data-request address");
  return sign(`yulalab:data-request-verification:v2:${requestId}:${email}`, requestId, secret);
}

/** The first form of the token, without the address. No new request gets one. */
export function deriveFirstDataRequestToken(requestId: string, secret: string): string {
  return sign(`yulalab:data-request-verification:v1:${requestId}`, requestId, secret);
}

/**
 * The token to mail for a stored request, or undefined when the row does not hold the hash of its own token. The first form
 * is taken only under the PREVIOUS key: rows queued before the key was changed still get their mail, and once that key is
 * removed no row can bring the first form back.
 */
export function dataRequestTokenForRow(
  row: { id: string; email: string; tokenHash: string | null },
  keyId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const key = dataRequestTokenKeyForId(keyId, env);
  if (!key) return undefined;
  const token = deriveDataRequestToken(row.id, row.email, key.secret);
  if (tokenHashMatches(token, row.tokenHash)) return token;
  if (dataRequestTokenKeyring(env).previous?.id !== keyId) return undefined;
  const first = deriveFirstDataRequestToken(row.id, key.secret);
  return tokenHashMatches(first, row.tokenHash) ? first : undefined;
}

export function hashDataRequestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isDataRequestToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export function tokenHashMatches(token: string, expectedHash: unknown): boolean {
  if (!isDataRequestToken(token) || typeof expectedHash !== "string" || !TOKEN_PATTERN.test(expectedHash)) {
    return false;
  }
  const actual = Buffer.from(hashDataRequestToken(token), "ascii");
  const expected = Buffer.from(expectedHash, "ascii");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * YL-092: a link says by itself that it is one of ours, so the site asks the database only about those. The end in it is no
 * promise: the row alone decides (24 hours from the mail). It is the last moment at which the row could still say yes, and
 * comes from the row, so every mail of one request holds the same link.
 */
const LINK_AFTER_QUEUE_MS = 25 * 60 * 60 * 1000;
const seal = (token: string, end: string, secret: string) =>
  createHmac("sha256", secret).update(`yulalab:data-request-link:v1:${token}:${end}`).digest("hex").slice(0, 32);

/** `queueExpiresAt`: after that no mail leaves for the row any more. `secret`: the key the row was made with. */
export function sealDataRequestLink(token: string, queueExpiresAt: Date, secret: string): string {
  if (!isDataRequestToken(token)) throw new TypeError("invalid data-request token");
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) throw new DataRequestTokenConfigurationError();
  const seconds = Math.ceil((queueExpiresAt.getTime() + LINK_AFTER_QUEUE_MS) / 1000);
  if (!(seconds > 0 && seconds <= 0xffff_ffff)) throw new TypeError("invalid data-request link end");
  const end = seconds.toString(16).padStart(8, "0");
  return `${token}${end}${seal(token, end, secret)}`;
}

/**
 * The token in a link of ours that has not ended, or null: then the answer is "not confirmed", without the database. Each key counts by
 * itself, so a half-set previous one stops no link of the current one; a link of none throws while a key is not set safely, because it may be one of that key.
 */
export function openDataRequestLink(link: string, now: Date, env: NodeJS.ProcessEnv = process.env): string | null {
  const parts = LINK_PATTERN.exec(link);
  if (!parts) return null;
  const [, token, end, given] = parts;
  const sealedWith = (secret: string) => timingSafeEqual(Buffer.from(seal(token, end, secret), "ascii"), Buffer.from(given, "ascii"));
  let ours = false;
  try {
    const current = readKey(DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV, DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, env);
    ours = !!current && sealedWith(current.secret);
  } catch {
    // Told below, if no other key knows the link.
  }
  ours ||= [...dataRequestTokenKeyring(env).byId.values()].some(({ secret }) => sealedWith(secret));
  return ours && Number.parseInt(end, 16) * 1000 > now.getTime() ? token : null;
}

export function dataRequestVerificationUrl(link: string, locale: ProcessLocale): string {
  if (!LINK_PATTERN.test(link)) throw new TypeError("invalid data-request link");
  return `${mailPageUrl(locale, "/data-request/verify")}#token=${link}`;
}
