import { DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV, sealDataRequestLink } from "@/server/data-request-token";

/** What a mail would carry for this token, sealed with the key of the test. */
export const linkOf = (token: string, secret = process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] ?? "", queueExpiresAt = new Date(Date.now() + 86_400_000)) =>
  sealDataRequestLink(token, queueExpiresAt, secret);
