/**
 * The access to Amazon SES (docs/operations/mail-ses.md): every request is signed with the secret key of one user that may
 * only send (AWS Signature Version 4). Only standard web calls, so it runs in a Cloudflare Worker as well. No token is asked
 * for first.
 *
 * The secret key leaves this file in no error, no log line and no request: only a signature made with it does.
 */
export const SES_MAIL_ENV = Object.freeze({
  keyId: "MAIL_SES_KEY_ID",
  secret: "MAIL_SES_SECRET_KEY",
} as const);

/**
 * Frankfurt. Fixed here on purpose, as the sender itself is: the public texts say where the data lies, and that must be where
 * it goes. The domain and the limits at Amazon belong to one region: another one here needs both set up there, and new texts.
 */
export const SES_REGION = "eu-central-1";
export const SES_HOST = `email.${SES_REGION}.amazonaws.com`;

export type SesMailSettings = Readonly<{ keyId: string; secret: string }>;
export type SesMailSetup =
  | Readonly<{ ready: true; value: SesMailSettings }>
  /** Names of settings, never a value. */
  | Readonly<{ ready: false; problems: readonly string[] }>;

/** A lasting key of a user. A passing one (`ASIA…`) needs a third value and ends by itself: refused here, not at night. */
const KEY_ID = /^AKIA[A-Z0-9]{12,124}$/;
const SECRET = /^[A-Za-z0-9+/]{40}$/;

export function sesMailSetup(env: Readonly<Record<string, string | undefined>> = process.env): SesMailSetup {
  const { keyId: idName, secret: secretName } = SES_MAIL_ENV;
  const [keyId, secret] = [env[idName]?.trim(), env[secretName]?.trim()];
  const problems = [
    ...(!keyId ? [idName] : KEY_ID.test(keyId) ? [] : [`INVALID_${idName}`]),
    ...(!secret ? [secretName] : SECRET.test(secret) ? [] : [`INVALID_${secretName}`]),
  ];
  return keyId && secret && problems.length === 0 ? { ready: true, value: { keyId, secret } } : { ready: false, problems };
}

const utf8 = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
const digest = async (text: string) => hex(await crypto.subtle.digest("SHA-256", utf8.encode(text)));

async function keyed(key: Uint8Array<ArrayBuffer> | ArrayBuffer, text: string): Promise<ArrayBuffer> {
  const made = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", made, utf8.encode(text));
}

/** The headers of a POST with a JSON body to `path` at SES. They hold for a few minutes and for this body only. */
export async function signedHeaders({ keyId, secret }: SesMailSettings, path: string, body: string, now: number): Promise<Record<string, string>> {
  const time = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = [time.slice(0, 8), SES_REGION, "ses", "aws4_request"];
  const sent = { "content-type": "application/json", "x-amz-date": time };
  // In the order of the alphabet, as the signature asks for it. `host` is written by the call itself.
  const signed = Object.entries({ ...sent, host: SES_HOST }).sort(([a], [b]) => (a < b ? -1 : 1));
  const names = signed.map(([name]) => name).join(";");
  const request = ["POST", path, "", ...signed.map(([name, value]) => `${name}:${value}`), "", names, await digest(body)].join("\n");
  const statement = ["AWS4-HMAC-SHA256", time, scope.join("/"), await digest(request)].join("\n");
  let key: Uint8Array<ArrayBuffer> | ArrayBuffer = utf8.encode(`AWS4${secret}`);
  for (const part of scope) key = await keyed(key, part);
  const signature = hex(await keyed(key, statement));
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope.join("/")}, SignedHeaders=${names}, Signature=${signature}` };
}
