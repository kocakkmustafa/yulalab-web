import { fetchFailure, MailNotSentError } from "@/server/mail-provider";

/**
 * The access to the Gmail API (YL-094, docs/operations/mail-google.md): a service account signs a short statement with
 * its private key and gets an access token for it. Only standard web calls, so it runs in a Cloudflare Worker as well.
 *
 * The key and the token leave this file in no error and no log line. The token stays in the memory of this process.
 */
export const GOOGLE_MAIL_ENV = Object.freeze({
  /** The whole key file of the service account, as Google hands it out (JSON). */
  key: "MAIL_GOOGLE_KEY",
  /** The Workspace user in whose name the mails are sent. The address in the mail is `YULA_MAIL_FROM`. */
  user: "MAIL_GOOGLE_USER",
} as const);

/** The one permission: sending. It reads no mail, no folder and no address book. */
export const GOOGLE_MAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
/** Fixed here on purpose: the key file names an address too, but a changed file must not send the statement elsewhere. */
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type GoogleMailSettings = Readonly<{ account: string; keyId: string; privateKey: string; user: string }>;
export type GoogleMailSetup =
  | Readonly<{ ready: true; value: GoogleMailSettings }>
  /** Names of settings, never a value. */
  | Readonly<{ ready: false; problems: readonly string[] }>;

const ACCOUNT = /^[A-Za-z0-9._-]{1,100}@[A-Za-z0-9.-]{1,150}\.gserviceaccount\.com$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,100}$/;
const PRIVATE_KEY = /^\s*-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+?)\s*-----END PRIVATE KEY-----\s*$/;
const USER = /^[A-Za-z0-9._+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/;

function readKeyFile(text: string): Omit<GoogleMailSettings, "user"> | null {
  let file: Record<string, unknown> | null;
  try {
    file = JSON.parse(text);
  } catch {
    return null; // The error of JSON.parse quotes the text.
  }
  if (typeof file !== "object" || file === null || file.type !== "service_account") return null;
  const { client_email: account, private_key_id: keyId, private_key: pem } = file;
  if (typeof account !== "string" || typeof keyId !== "string" || typeof pem !== "string") return null;
  const privateKey = PRIVATE_KEY.exec(pem)?.[1].replace(/\s+/g, "");
  return ACCOUNT.test(account) && KEY_ID.test(keyId) && privateKey ? { account, keyId, privateKey } : null;
}

export function googleMailSetup(env: Readonly<Record<string, string | undefined>> = process.env): GoogleMailSetup {
  const { key: keyName, user: userName } = GOOGLE_MAIL_ENV;
  const [text, user] = [env[keyName]?.trim(), env[userName]?.trim()];
  const key = text ? readKeyFile(text) : null;
  const problems = [
    ...(!text ? [keyName] : key ? [] : [`INVALID_${keyName}`]),
    ...(!user ? [userName] : USER.test(user) ? [] : [`INVALID_${userName}`]),
  ];
  return key && user && problems.length === 0 ? { ready: true, value: { ...key, user } } : { ready: false, problems };
}

const utf8 = new TextEncoder();

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export const base64url = (text: string) =>
  base64(utf8.encode(text)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

async function signedStatement({ account, keyId, privateKey, user }: GoogleMailSettings, now: number): Promise<string> {
  const issued = Math.floor(now / 1000);
  const statement = [
    { alg: "RS256", typ: "JWT", kid: keyId },
    { iss: account, sub: user, scope: GOOGLE_MAIL_SCOPE, aud: TOKEN_URL, iat: issued, exp: issued + 600 },
  ].map((part) => base64url(JSON.stringify(part))).join(".");
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(privateKey), (c) => c.charCodeAt(0)), algorithm, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign(algorithm, key, utf8.encode(statement)));
  return `${statement}.${base64(signature).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

/** Of this process only. `owner`: another key or user never gets the token of the one before. */
let kept: Readonly<{ owner: string; token: string; until: number }> | null = null;

/** Google refused it, or a test starts over: the next mail asks for a new one. */
export function forgetGoogleToken(): void {
  kept = null;
}

/** The token is not used in its last minute, so it does not end between here and Google. */
const LAST_MINUTE_MS = 60_000;

/**
 * A token for sending. Nothing of the mail has left at this point, so EVERY failure here is a certain "not sent": 401 when
 * Google refuses the key, the user or the permission, 429 when it is asked too often, 503 for everything else, silence too.
 */
export async function googleAccessToken(settings: GoogleMailSettings, fetchImpl: typeof fetch, signal: AbortSignal): Promise<string> {
  const now = Date.now();
  const owner = [settings.account, settings.keyId, settings.user].join("\n");
  if (kept && kept.owner === owner && now < kept.until) return kept.token;
  kept = null;

  let assertion: string;
  try {
    assertion = await signedStatement(settings, now);
  } catch {
    throw new MailNotSentError(401); // Not a usable private key.
  }
  let answer: { access_token?: unknown; expires_in?: unknown } | null;
  try {
    const response = await fetchImpl(TOKEN_URL, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
      signal,
    });
    if (!response.ok) {
      const { status } = response;
      throw new MailNotSentError(status === 429 ? 429 : status >= 400 && status < 500 && status !== 408 ? 401 : 503);
    }
    answer = await response.json();
  } catch (error) {
    const failure = fetchFailure(error);
    throw failure instanceof MailNotSentError ? failure : new MailNotSentError(503);
  }
  const { access_token: token, expires_in: seconds } = answer ?? {};
  // A token with a line break would be quoted by the error about a bad header.
  if (typeof token !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(token) || typeof seconds !== "number" || !(seconds > 0)) {
    throw new MailNotSentError(503);
  }
  kept = { owner, token, until: now + Math.min(seconds, 3600) * 1000 - LAST_MINUTE_MS };
  return token;
}
