import { createHmac } from "node:crypto";

/*
 * The seal of a confirmation link, apart from the rest of data-request-token.ts: the load tool seals its made-up links with it
 * in plain Node, where nobody knows the short name `@/`. So this file takes nothing from the site.
 */
export const MIN_SECRET_BYTES = 32;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export class DataRequestTokenConfigurationError extends Error {
  constructor() {
    super("data-request token keyring is not configured safely");
    this.name = "DataRequestTokenConfigurationError";
  }
}

export function isDataRequestToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

/**
 * YL-092: a link says by itself that it is one of ours, so the site asks the database only about those. The end in it is no
 * promise: the row alone decides (24 hours from the mail). It is the last moment at which the row could still say yes, and
 * comes from the row, so every mail of one request holds the same link.
 */
const LINK_AFTER_QUEUE_MS = 25 * 60 * 60 * 1000;
export const linkSeal = (token: string, end: string, secret: string) =>
  createHmac("sha256", secret).update(`yulalab:data-request-link:v1:${token}:${end}`).digest("hex").slice(0, 32);

/** `queueExpiresAt`: after that no mail leaves for the row any more. `secret`: the key the row was made with. */
export function sealDataRequestLink(token: string, queueExpiresAt: Date, secret: string): string {
  if (!isDataRequestToken(token)) throw new TypeError("invalid data-request token");
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) throw new DataRequestTokenConfigurationError();
  const seconds = Math.ceil((queueExpiresAt.getTime() + LINK_AFTER_QUEUE_MS) / 1000);
  if (!(seconds > 0 && seconds <= 0xffff_ffff)) throw new TypeError("invalid data-request link end");
  const end = seconds.toString(16).padStart(8, "0");
  return `${token}${end}${linkSeal(token, end, secret)}`;
}
