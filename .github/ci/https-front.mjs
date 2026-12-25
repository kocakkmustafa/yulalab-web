// YL-088: the production build behind HTTPS on this computer, for the browser tests in WebKit (engines.playwright.config.ts).
// The site tells browsers to upgrade every request to https. Chromium and Firefox leave 127.0.0.1 out of that, WebKit does
// not: over plain http its pages would come without scripts and styles. Usage: node .github/ci/https-front.mjs <port>
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error("https-front: a port from 1024 to 65534");
const plain = port + 1;

const home = mkdtempSync(path.join(tmpdir(), "https-front-"));
const [keyFile, certFile] = [path.join(home, "key"), path.join(home, "cert")];
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
  "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
const [key, cert] = [readFileSync(keyFile), readFileSync(certFile)];
rmSync(home, { recursive: true, force: true });

const site = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(plain)], { stdio: "inherit" });
const front = https.createServer({ key, cert }, (request, response) => {
  const onward = http.request({ host: "127.0.0.1", port: plain, path: request.url, method: request.method, headers: { ...request.headers, "x-forwarded-proto": "https" } }, (answer) => {
    response.writeHead(answer.statusCode, answer.rawHeaders);
    answer.pipe(response);
  });
  // Before the site is up, and when the browser leaves: this one connection ends, nothing else.
  onward.on("error", () => response.destroy());
  response.on("close", () => onward.destroy());
  request.pipe(onward);
});
front.listen(port, "127.0.0.1");

site.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => site.kill(signal));
