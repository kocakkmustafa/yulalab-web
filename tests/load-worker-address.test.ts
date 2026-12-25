import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { devArguments } from "../scripts/ops/load/worker-arguments.mjs";

/**
 * YL-092: what a browser says about itself has to reach the Worker of a rehearsal as it was sent: the forms refuse another
 * `Origin`. Asked of the real runtime with the very arguments of worker-site.mjs, by a Worker that repeats what it got.
 */
const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => resolve(port));
  });
});
let out: string;
let port: number;
let server: ChildProcess;

beforeAll(async () => {
  out = mkdtempSync(path.join(tmpdir(), "yl092-address-"));
  port = await freePort();
  const config = path.join(out, "wrangler.json");
  writeFileSync(path.join(out, "echo.mjs"), "export default { fetch: (request) => Response.json({ url: request.url, origin: request.headers.get('origin'), referer: request.headers.get('referer') }, { headers: { location: 'https://yulalab.com/en' } }) };\n");
  writeFileSync(config, JSON.stringify({ name: "echo", main: "echo.mjs", compatibility_date: "2026-12-01" }));
  server = spawn(process.execPath, [
    path.resolve(import.meta.dirname, "../node_modules/wrangler/bin/wrangler.js"), ...devArguments({ port, inspectorPort: await freePort(), state: path.join(out, "state"), config }),
  ], { cwd: out, env: { PATH: process.env.PATH, HOME: out, CI: "1", WRANGLER_SEND_METRICS: "false" } as unknown as NodeJS.ProcessEnv });
  let log = "";
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => (log += chunk));
  await vi.waitFor(() => { expect(log).toContain("Ready on"); }, { timeout: 60_000, interval: 200 });
}, 90_000);
afterAll(async () => {
  if (server.exitCode === null) {
    const ended = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGINT");
    await ended;
  }
  rmSync(out, { recursive: true, force: true });
}, 30_000);

const ask = (headers: Record<string, string>) => new Promise<{ body: Record<string, string>; location?: string }>((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path: "/en/contact?a=1", agent: false, signal: AbortSignal.timeout(20_000), headers }, (answer) => {
    let text = "";
    answer.setEncoding("utf8").on("data", (part: string) => { text += part; }).on("end", () => resolve({ body: JSON.parse(text) as Record<string, string>, location: answer.headers.location }));
  }).on("error", reject);
});

it("a visitor's own address reaches the Worker as it was sent, and the page is one of https", async () => {
  const { body } = await ask({ host: "yulalab.com", origin: "https://yulalab.com", referer: "https://yulalab.com/en/contact" });
  expect(body).toEqual({ url: "https://yulalab.com/en/contact?a=1", origin: "https://yulalab.com", referer: "https://yulalab.com/en/contact" });
});
it("another address stays another one", async () => {
  expect((await ask({ host: "yulalab.com", origin: "https://yulalab.com.example.com" })).body.origin).toBe("https://yulalab.com.example.com");
  expect((await ask({ host: "yulalab.com", origin: "https://example.com" })).body.origin).toBe("https://example.com");
});
