import { spawn } from "node:child_process";
import { expect, test } from "@playwright/test";

/**
 * YL-078: the control error on a real production server (`next start` of the built site), not in a unit test. The start
 * hook writes the fixed line with class and release; with reports off, or with the window closed, the same build writes
 * nothing and answers all the same. The made-up person in the error is in no log. No page is opened.
 */
const PORT = Number(process.env.YULA_E2E_PORT ?? "4173") + 60;

/** Starts a server of its own, asks it once, stops it, and returns everything it wrote. */
async function serve(env: Record<string, string>): Promise<{ status: number; release: string | null; log: string }> {
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    env: { ...process.env, NODE_ENV: "production", ERROR_REPORTS_ENABLED: "", ERROR_REPORTS_CONTROL_UNTIL: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ended = new Promise((resolve) => server.once("exit", resolve));
  let log = "";
  server.stdout.on("data", (part) => (log += part));
  server.stderr.on("data", (part) => (log += part));
  try {
    let status = 0;
    await expect(async () => {
      status = (await fetch(`http://127.0.0.1:${PORT}/api/health`)).status;
    }, "the server answers").toPass({ timeout: 45_000 });
    const { sha } = await (await fetch(`http://127.0.0.1:${PORT}/version.json`)).json();
    return { status, release: sha, log };
  } finally {
    server.kill();
    await ended;
  }
}

const inHalfAnHour = () => new Date(Date.now() + 30 * 60_000).toISOString().replace(/\.\d+/, "");
const reports = (log: string) => log.split("\n").filter((line) => line.includes("server_error"));

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

test("the control error of a production server: fixed class, release, no made-up data", async () => {
  const { status, release, log } = await serve({ ERROR_REPORTS_ENABLED: "1", ERROR_REPORTS_CONTROL_UNTIL: inHalfAnHour() });
  expect(status).toBe(200);
  expect(reports(log).length).toBeGreaterThan(0);
  for (const line of reports(log)) {
    const { time, ...fixed } = JSON.parse(line);
    // The release is the one this very build publishes (null where the build knew no commit).
    expect(fixed).toEqual({ event: "server_error", class: "control", route: "other", release });
    expect(Date.parse(time)).toBeGreaterThan(0);
  }
  expect(log).not.toMatch(/control\.person|example\.com|token of/);
});

test("switched off, or after the window, the same build writes no report and answers", async () => {
  const silent: Record<string, string>[] = [
    { ERROR_REPORTS_CONTROL_UNTIL: inHalfAnHour() },
    { ERROR_REPORTS_ENABLED: "1", ERROR_REPORTS_CONTROL_UNTIL: "2026-01-01T00:00:00Z" },
  ];
  for (const env of silent) {
    const { status, log } = await serve(env);
    expect(status).toBe(200);
    expect(log).toMatch(/Next\.js/); // the log is really read
    expect(reports(log)).toEqual([]);
    expect(log).not.toMatch(/control\.person|example\.com|token of/);
  }
});
