#!/usr/bin/env node
/**
 * YL-052f: prints what set-completion-key.sql stores for the staff credential in DATA_REQUEST_COMPLETION_SECRET:
 * sha256(proof), where proof = sha256("yulalab:data-request-completion:" + credential) is what the site sends (completionProof in
 * src/server/data-requests.ts; tests/data-request-functions.test.ts holds the two together). The printed value opens nothing.
 * A digest protects only what cannot be guessed, so a short credential is refused: use `openssl rand -hex 32`.
 */
import { createHash } from "node:crypto";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const credential = process.env.DATA_REQUEST_COMPLETION_SECRET ?? "";
if (credential.length < 32 || new Set(credential).size < 8 || credential !== credential.trim()) {
  console.error("DATA_REQUEST_COMPLETION_SECRET is not set, shorter than 32 characters, too simple, or has a blank at an end");
  process.exitCode = 3;
} else {
  process.stdout.write(sha256(sha256(`yulalab:data-request-completion:${credential}`)));
}
