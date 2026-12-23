/**
 * YL-041: HTTP/2 over TLS in front of `next start`, for the rows "http2" of the speed comparison.
 *
 * `next start` speaks HTTP/1.1 only, so a browser opens a connection of its own for nearly every file. Every host that
 * serves this site to visitors speaks HTTP/2 or HTTP/3: one connection for all files. The certificate is made for this
 * run, for `localhost` only, and is thrown away. It runs as a process of its own (node scripts/speed-http2.mjs <port>
 * <target>): speed-compare.mjs stands still while Lighthouse runs and could answer nothing. Used by scripts/speed-compare.mjs; docs/operations/speed-comparison.md.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Headers that belong to one connection and must not be passed on (RFC 9113, 8.2.2). */
const OWN_TO_CONNECTION = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "host"]);

export const passedOn = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith(":") && !OWN_TO_CONNECTION.has(name.toLowerCase())));

function certificate() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "speed-http2-"));
  try {
    const [key, cert] = ["key.pem", "cert.pem"].map((name) => path.join(dir, name));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost"], { stdio: "ignore" });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Answers https://localhost:<port> with what http://localhost:<target> says, byte for byte. */
export async function http2Front(port, target) {
  const server = http2.createSecureServer(certificate(), (request, response) => {
    const ask = http.request({ host: "localhost", port: target, path: request.url, method: request.method, headers: { ...passedOn(request.headers), host: `localhost:${target}` } }, (answer) => {
      response.writeHead(answer.statusCode, passedOn(answer.headers));
      answer.pipe(response);
    });
    ask.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.pipe(ask);
  });
  await new Promise((ready, failed) => { server.once("error", failed); server.listen(port, "localhost", ready); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await http2Front(Number(process.argv[2]), Number(process.argv[3]));
  console.log("ready");
}
