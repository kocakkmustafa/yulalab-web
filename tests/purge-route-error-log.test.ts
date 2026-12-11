import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WEB-119: the outer catch of /api/purge must log the error class (and a
// SQLSTATE when there is one), never `error.message`: a driver message can
// carry connection details or row values.

const LEAKY = "password=hunter2 host=db.internal.example row=secret@example.com";

async function callWith(thrown: unknown) {
  vi.resetModules();
  vi.doMock("@/server/db", () => ({
    isDatabaseConfigured: () => true,
    getPool: () => {
      throw thrown;
    },
  }));
  const { GET } = await import("@/app/api/purge/route");
  return GET(
    new Request("https://yulalab.com/api/purge", {
      headers: { authorization: "Bearer cron-secret-for-tests" },
    }),
  );
}

describe("GET /api/purge error log", () => {
  let errors: unknown[][];

  beforeEach(() => {
    process.env.CRON_SECRET = "cron-secret-for-tests";
    process.env.YULA_PURGE_ENABLED = "1";
    errors = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
  });

  afterEach(() => {
    delete process.env.CRON_SECRET;
    delete process.env.YULA_PURGE_ENABLED;
    vi.doUnmock("@/server/db");
    vi.restoreAllMocks();
  });

  it("logs the class and no message text", async () => {
    const res = await callWith(new TypeError(LEAKY));
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ purged: null, reason: "purge_failed" });
    const logged = errors.flat().join(" ");
    expect(logged).toContain("purge failed");
    expect(logged).toContain("TypeError");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("db.internal");
    expect(logged).not.toContain("secret@example.com");
  });

  it("adds a SQLSTATE code when the driver error has one, still without text", async () => {
    const error = Object.assign(new Error(LEAKY), { code: "57P01" });
    await callWith(error);
    const logged = errors.flat().join(" ");
    expect(logged).toContain("57P01");
    expect(logged).not.toContain("hunter2");
  });

  it("ignores a code that is not a SQLSTATE shape (could be free text)", async () => {
    const error = Object.assign(new Error("x"), { code: "password=hunter2" });
    await callWith(error);
    const logged = errors.flat().join(" ");
    expect(logged).toContain("no-code");
    expect(logged).not.toContain("hunter2");
  });

  it("logs a placeholder for a thrown non-Error", async () => {
    await callWith(LEAKY);
    const logged = errors.flat().join(" ");
    expect(logged).toContain("unknown");
    expect(logged).not.toContain("hunter2");
  });
});
