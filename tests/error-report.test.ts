import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestError, register } from "@/instrumentation";
import {
  classifyError,
  errorName,
  errorReportsEnabled,
  raiseControlError,
  REPORT_ROUTES,
  reportError,
  sqlState,
  withholdErrorDetails,
} from "@/server/error-report";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHA = "a1".repeat(20);
const hook = onRequestError as Parameters<typeof raiseControlError>[0];
const named = (name: string, extra: object = {}) => Object.assign(new Error("private text"), { name, ...extra });

let lines: unknown[][];
beforeEach(() => {
  lines = [];
  for (const method of ["error", "warn", "log", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the report line", () => {
  it("holds four values and the fixed event word, nothing else", () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "1");
    vi.stubEnv("YULA_BUILD_SHA", SHA);
    reportError(named("error", { code: "23514", detail: "private text" }), "/api/leads/route");
    expect(lines).toHaveLength(1);
    const line = JSON.parse(String(lines[0][0]));
    expect(line).toEqual({
      event: "server_error", class: "database_error", release: SHA, route: "/api/leads",
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
    });
  });

  it.each([undefined, "", "0", "true", " 1", "on"])("writes nothing while the switch is %j", (value) => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", value);
    reportError(new Error("x"), "/api/leads");
    expect(errorReportsEnabled()).toBe(false);
    expect(lines).toEqual([]);
  });

  it("a real address, a query or an unknown route becomes other; a malformed release becomes null", () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "1");
    vi.stubEnv("YULA_BUILD_SHA", "someone@example.com");
    for (const route of ["/en/contact?email=someone@example.com", "/en/projects/lifeos", "/api/leads?x=1", null, { a: 1 }]) reportError(new Error("x"), route);
    for (const [line] of lines) expect(JSON.parse(String(line))).toMatchObject({ route: "other", release: null });
    expect(lines).toHaveLength(5);
  });

  it("knows exactly the pages and routes of src/app", () => {
    const patterns = readdirSync(path.join(ROOT, "src/app"), { recursive: true, encoding: "utf8" })
      .filter((file) => /(^|\/)(page\.tsx|route\.ts)$/.test(file))
      .map((file) => `/${file.replace(/\/?(page\.tsx|route\.ts)$/, "")}`);
    expect([...REPORT_ROUTES].sort()).toEqual(patterns.sort());
  });

  it("never throws, whatever it is given", () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "1");
    const hostile = new Proxy(new Error("x"), { get: () => { throw new Error("private text"); } });
    expect(() => reportError(hostile, "/api/leads")).not.toThrow();
    vi.mocked(console.error).mockImplementation(() => { throw new Error("log is gone"); });
    expect(() => reportError(new Error("x"), "/api/leads")).not.toThrow();
  });
});

describe("the fixed classes", () => {
  it.each([
    [named("error", { code: "57P01" }), "database_error"],
    [named("Error", { code: "ECONNREFUSED" }), "connection_failed"],
    [new Error("Connection terminated unexpectedly"), "connection_failed"],
    [new Error("timeout exceeded when trying to connect"), "connection_failed"],
    [new TypeError("fetch failed"), "connection_failed"],
    [named("RequestGateUnavailableError"), "intake_check_down"],
    [named("Error", { code: "EPERM" }), "unknown"],
    [named("Error", { code: "EPIPE" }), "connection_failed"],
    [named("TimeoutError"), "timeout"],
    [named("MailDrainTimeoutError"), "timeout"],
    [named("MailProviderRejectionError"), "mail_provider"],
    [new TypeError("private text"), "code_error"],
    [named("Someone Private"), "unknown"],
    ["private text", "unknown"],
    [null, "unknown"],
  ])("%#: %s", (error, expected) => {
    expect(classifyError(error)).toBe(expected);
  });

  it("knows every error name the server code gives", () => {
    const dir = path.join(ROOT, "src/server");
    const names = readdirSync(dir).flatMap((file) => readFileSync(path.join(dir, file), "utf8").match(/(?<=")[A-Z]\w+Error(?=")/g) ?? []);
    expect(names).toContain("MailLeaseLostError");
    expect(names.filter((name) => errorName(named(name)) === "other")).toEqual([]);
  });

  it("prints only names and codes from the fixed forms", () => {
    expect(errorName(named("Someone Private"))).toBe("other");
    expect(errorName(new RangeError("x"))).toBe("RangeError");
    expect(errorName({ name: "Error" })).toBe("unknown");
    expect(sqlState({ code: "23505" })).toBe("23505");
    expect(sqlState({ code: "someone@example.com" })).toBeNull();
    expect(sqlState({ code: 23505 })).toBeNull();
  });
});

describe("the console of a production server", () => {
  it("passes text and numbers, withholds every object, and wraps only once", () => {
    const seen: unknown[][] = [];
    const target = { ...console, error: (...args: unknown[]) => void seen.push(args) } as Console;
    withholdErrorDetails(target);
    const wrapped = target.error;
    withholdErrorDetails(target);
    expect(target.error).toBe(wrapped);
    target.error("fixed text", 7, null, undefined, new TypeError("private text"), { mail: "private text" }, () => "private text");
    expect(seen).toEqual([["fixed text", 7, null, undefined, "[TypeError, details withheld]", "[object withheld]", "[object withheld]"]]);
  });

  it("is left alone outside production", () => {
    const before = console.error;
    register();
    expect(console.error).toBe(before);
  });
});

describe("the control error", () => {
  it("is seen exactly once with the switch on, without its made-up personal data", async () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "1");
    await raiseControlError(hook);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(String(lines[0][0]))).toMatchObject({ class: "control", route: "/api/health" });
    expect(String(lines[0][0])).not.toMatch(/control\.person|example\.com|203\.0\.113/);
  });

  it("is not seen at all with the switch off", async () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "");
    await raiseControlError(hook);
    expect(lines).toEqual([]);
  });

  it("is refused in production", async () => {
    vi.stubEnv("ERROR_REPORTS_ENABLED", "1");
    vi.stubEnv("NODE_ENV", "production");
    await expect(raiseControlError(hook)).rejects.toThrow(/refused in production/);
    expect(lines).toEqual([]);
  });

  it("the command writes one line, none with the switch off, and fails in production", () => {
    const run = (env: Record<string, string>) =>
      spawnSync(path.join(ROOT, "node_modules/.bin/tsx"), [path.join(ROOT, "scripts/ops/control-error.ts")], {
        cwd: ROOT, encoding: "utf8", env: { ...process.env, NODE_ENV: "development", ERROR_REPORTS_ENABLED: "", ...env },
      });
    const on = run({ ERROR_REPORTS_ENABLED: "1" });
    expect(on.stdout + on.stderr).toMatch(/^\{"event":"server_error","class":"control",[^\n]*\}\n$/);
    const off = run({});
    expect([off.status, off.stdout + off.stderr]).toEqual([0, ""]);
    const production = run({ NODE_ENV: "production", ERROR_REPORTS_ENABLED: "1" });
    expect(production.status).not.toBe(0);
    expect(production.stderr).not.toContain("server_error");
  }, 60_000);
});

describe("a database connection that breaks while idle", () => {
  it("is one fixed line, not an uncaught exception with the connection in it", async () => {
    vi.stubEnv("YULA_DATABASE_SCHEMA", "yula_test");
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", "postgres://idle_role:private@localhost:1/none");
    const { getPool, resetPool } = await import("@/server/db");
    const pool = getPool("intake");
    const lost = named("error", { code: "57P01", client: { password: "private" } });
    expect(() => pool.emit("error", lost, {} as never)).not.toThrow();
    expect(lines).toEqual([["idle database connection lost", "error"]]);
    await resetPool("intake");
  });
});
