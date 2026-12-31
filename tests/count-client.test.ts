import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { countClient } from "../scripts/ops/count-client";

/** The three reports open the database with one login and one set of rules: an address may never weaken the check of the server. */
const WEAKER = ["sslmode=disable", "sslmode=no-verify", "sslmode=prefer", "sslmode=require&sslmode=disable", "uselibpqcompat=true&sslmode=require", "ssl=0", "ssl=true"];
const open = (address: string, schema = "yula") => {
  vi.stubEnv("YULA_COUNT_DATABASE_URL", address);
  vi.stubEnv("YULA_DATABASE_SCHEMA", schema);
  return countClient() as unknown as { ssl: false | { rejectUnauthorized?: boolean }; host: string };
};
afterEach(() => { vi.unstubAllEnvs(); });

describe("the connection of the reports", () => {
  it("checks the server of every address that is not this machine", () => {
    for (const part of ["", "?sslmode=require", "?sslmode=verify-ca", "?sslmode=verify-full", "?application_name=report"]) {
      const { ssl, host } = open(`postgres://nobody@db.invalid/x${part}`);
      expect([host, Boolean(ssl), ssl && ssl.rejectUnauthorized !== false], part).toEqual(["db.invalid", true, true]);
    }
    expect(open("postgres://nobody@127.0.0.1/x").ssl).toBe(false);
  });

  it("refuses an address that turns this check off or names a second server, without repeating it", () => {
    for (const part of WEAKER) expect(() => open(`postgres://nobody@db.invalid/x?${part}`), part).toThrow(new RangeError("the address turns the check of the server off"));
    for (const host of ["db.invalid", "localhost"]) {
      expect(() => open(`postgres://nobody@${host}/x?host=127.0.0.1`), host).toThrow(new RangeError("the address names a second server"));
    }
    for (const [address, schema] of [["", "yula"], ["postgres://nobody@db.invalid/x", ""], ["postgres://nobody@db.invalid/x", "a b"], ["postgres://nobody@db.invalid/x", "yula,public"]]) {
      expect(() => open(address, schema), schema).toThrow(new TypeError("address or schema missing"));
    }
  });

  it.each(["visit-report.ts", "field-speed-report.ts", "purge-count-report.ts"])("%s keeps these rules and says no address", async (file) => {
    const run = (part: string) => promisify(execFile)(process.execPath, ["--import", "tsx", `scripts/ops/${file}`], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: { ...process.env, YULA_COUNT_DATABASE_URL: `postgres://nobody@db.invalid/x?${part}`, YULA_DATABASE_SCHEMA: "yula" },
    }).then(() => { throw new Error("it must fail"); }, ({ code, stdout, stderr }) => ({ code, stdout, stderr }) as { code: number; stdout: string; stderr: string });
    // .invalid never resolves: whoever tries to connect fails with another name than RangeError.
    for (const part of ["sslmode=no-verify", "host=127.0.0.1"]) {
      const { code, stdout, stderr } = await run(part);
      expect([code, stdout], part).toEqual([1, ""]);
      expect(stderr, part).toContain("RangeError no-code");
      expect(stderr, part).not.toMatch(/invalid|nobody|127\.0/);
    }
    expect((await run("sslmode=verify-full")).stderr).not.toContain("RangeError");
  }, 60_000);
});
