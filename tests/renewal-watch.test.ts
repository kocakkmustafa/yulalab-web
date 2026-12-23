import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { FILE, RENEW_DAYS, renewal } from "../scripts/ops/renewal-watch.mjs";
import { activeCrons } from "../scripts/ops/job-heartbeat.mjs";

/* YL-110: the daily timer that asks whether security.txt is renewed in time. */
const root = path.resolve(import.meta.dirname, "..");
const text = "Contact: mailto:a@example.test\nExpires: 2027-11-01T00:00:00.000Z\n";
const on = (day: string, file = text) => renewal(file, new Date(`${day}T05:25:00Z`));

it("turns red 42 days before the end and stays red after it", () => {
  expect(on("2027-09-19").red).toBe(false);
  expect(on("2027-09-20")).toEqual({ red: true, line: expect.stringMatching(/ends on 2027-11-01, 41 days left; renew it/) });
  expect(on("2027-10-31").red).toBe(true);
  expect(on("2027-11-02")).toEqual({ red: true, line: expect.stringMatching(/ENDED on 2027-11-01/) });
});

it.each([
  ["no date", "Contact: mailto:a@example.test\n"],
  ["two dates", `${text}Expires: 2028-01-01T00:00:00Z\n`],
  ["a date in other words", "Expires: next year\n"],
  ["a day that does not exist", "Expires: 2027-13-41T00:00:00Z\n"],
  ["30 February", "Expires: 2028-02-30T00:00:00Z\n"],
  ["a second date in small letters", `${text}expires: 2020-01-01T00:00:00Z\n`],
  ["a second date with blanks around it", `${text} Expires : 2020-01-01T00:00:00Z\n`],
  ["a second date in other words", `${text}Expires: next year\n`],
])("%s is red, not silent", (_name, file) => {
  expect(on("2027-01-01", file).red).toBe(true);
});

it("the workflow runs this command every day, and the test of the file has the same limit", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/renewal-watch.yml"), "utf8");
  expect(activeCrons(workflow)).toEqual(["25 5 * * *"]);
  expect(workflow).toContain("- run: node scripts/ops/renewal-watch.mjs\n");
  expect(workflow).not.toMatch(/secrets\.|continue-on-error|^\s+(- )?if:/m);
  expect(readFileSync(path.join(root, "tests/security-txt.test.ts"), "utf8")).toContain(`toBeGreaterThanOrEqual(${RENEW_DAYS})`);
});

it("the command reads the real file and says the same as the function", () => {
  const { red, line } = renewal(readFileSync(path.join(root, FILE), "utf8"));
  const run = spawnSync(process.execPath, ["scripts/ops/renewal-watch.mjs"], { cwd: root, encoding: "utf8" });
  expect([run.status, run.stdout.trim()]).toEqual([red ? 1 : 0, red ? `::error::${line}` : line]);
});

it("the command itself ends red when the file has ended", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renewal-"));
  try {
    writeFileSync(path.join(dir, "ended.txt"), "Expires: 2020-01-01T00:00:00Z\n");
    const run = spawnSync(process.execPath, ["scripts/ops/renewal-watch.mjs", path.join(dir, "ended.txt")], { cwd: root, encoding: "utf8" });
    expect([run.status, run.stdout]).toEqual([1, expect.stringMatching(/^::error::.*ENDED on 2020-01-01/)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
