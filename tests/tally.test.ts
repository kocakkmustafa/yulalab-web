import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { validateDatabaseRoleConfiguration } from "@/server/db";
import { NoPlaceError } from "@/server/places";
import { count, countingClosed, resetTally } from "@/server/tally";

/** YL-092: the way to the login for counting, without a database. With one: tally-login-db and tally-servers-db. */
const at = (user: string) => `postgres://${user}@127.0.0.1:1/none`;
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetTally();
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("YULA_DATABASE_SCHEMA", "t_tally_unit");
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", at("forms"));
  vi.stubEnv("YULA_MAIL_DATABASE_URL", at("mail"));
  vi.stubEnv("YULA_TALLY_DATABASE_URL", at("tally"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("open with an address of its own", () => {
  expect(countingClosed()).toBeNull();
  expect(log).not.toHaveBeenCalled();
});

it.each([
  ["no address", "", "missing_role_database_url"],
  ["no address at all", "forms", "invalid_role_database_url"],
  ["the login of the forms", at("forms"), "shared_role_database_identity"],
  ["the login of the mail", at("mail"), "shared_role_database_identity"],
])("closed with %s, with the reason once in the log and never the address; the forms stay as they are", (_name, address, reason) => {
  vi.stubEnv("YULA_TALLY_DATABASE_URL", address);
  expect([countingClosed(), countingClosed()]).toEqual(["no_counting_login", "no_counting_login"]);
  expect(log.mock.calls).toEqual([["counting is closed, the login for it is not usable:", reason]]);
  for (const role of ["intake", "mail"] as const) expect(validateDatabaseRoleConfiguration(role).ready, role).toBe(true);
});

it.each([
  ["timeout exceeded when trying to connect", undefined], ["Query read timeout", undefined], ["Connection terminated unexpectedly", undefined],
  ["made up", "ECONNREFUSED"], ["made up", "EPIPE"], ["made up", "28P01"], ["made up", "08006"], ["made up", "57P01"],
])("a login or connection that fails (%s, %s) is told, and then this server asks nothing for two seconds", async (message, code) => {
  await expect(count(async () => { throw Object.assign(new Error(message), { code }); })).rejects.toThrow(message);
  await expect(count(async () => "counted")).rejects.toBeInstanceOf(NoPlaceError);
});

it("when the database has no connection left, this server asks nothing for two seconds; another fault makes no pause", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const work = vi.fn(async () => "counted");
  const fails = (code: string) => count(async () => { throw Object.assign(new Error("made up"), { code }); });
  await expect(fails("57014")).rejects.toThrow("made up");
  await expect(count(async () => { throw new Error("made up"); })).rejects.toThrow("made up");
  expect(await count(work)).toBe("counted");
  await expect(fails("53300")).rejects.toBeInstanceOf(NoPlaceError);
  vi.setSystemTime(Date.now() + 1_999);
  await expect(count(work)).rejects.toBeInstanceOf(NoPlaceError);
  expect(work).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 1);
  expect(await count(work)).toBe("counted");
});
