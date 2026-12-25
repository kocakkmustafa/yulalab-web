import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSE_LIMIT_MS, currentDatabaseScope, withDatabase } from "@/server/database-scope";
import { getPool, resetPool } from "@/server/db";

/* YL-092: who may use the database and when it is closed. The real runtime: database-scope-worker.test.ts. */
const root = path.resolve(import.meta.dirname, "..");
const onWorker = () => vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
/** Never connected: a pool opens nothing before its first query. */
function configure() {
  vi.stubEnv("YULA_DATABASE_SCHEMA", "t_none");
  vi.stubEnv("YULA_INTAKE_DATABASE_URL", "postgres://intake_scope@127.0.0.1:9/x");
  vi.stubEnv("YULA_MAIL_DATABASE_URL", "postgres://mail_scope@127.0.0.1:9/x");
  vi.stubEnv("YULA_PURGE_DATABASE_URL", "");
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("every caller", () => {
  const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && file !== path.join("server", "db.ts"))
    .map((file) => ({ file, code: readFileSync(path.join(root, "src", file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "") }))
    .filter(({ code }) => /\bgetPool\(/.test(code));

  it("is a route whose handler runs in withDatabase", () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const { file, code } of files) {
      // The two counting routes share one way (tally.ts), which wraps itself.
      if (file === path.join("server", "tally.ts")) {
        expect(code.replace(/withDatabase\(async \(\) => \{[\s\S]*?^ {4}\}\)/m, ""), file).not.toMatch(/\bgetPool\(/);
        continue;
      }
      expect(file).toMatch(/^app\/api\/.+\/route\.ts$/);
      // Each piece from one `withDatabase(async` to the end of that block holds all uses of the pool.
      const outside = code
        .replace(/^export const (GET|POST) = withDatabase\(async [\s\S]*?^\}\);$/gm, "")
        .replace(/^ {4}after\(withDatabase\(async [\s\S]*?^ {4}\}\)\);$/gm, "");
      expect(outside, file).not.toMatch(/\bgetPool\(/);
      expect(code, file).not.toMatch(/\bafter\((?!withDatabase\()/);
    }
  });
});

describe("where connections end with the request", () => {
  it("one request has one pool for each role, the next request has others, and all are closed", async () => {
    configure();
    onWorker();
    const request = withDatabase(async () => {
      const [a, b, mail] = [await getPool("intake"), await getPool("intake"), await getPool("mail")];
      expect(a).toBe(b);
      expect(mail).not.toBe(a);
      return [a, mail];
    });
    const [one, two] = await Promise.all([request(), request()]);
    expect(new Set([...one, ...two]).size).toBe(4);
    for (const pool of [...one, ...two]) expect((pool as Pool & { ended: boolean }).ended).toBe(true);
  });

  it("closes after an error and hands the error on", async () => {
    configure();
    onWorker();
    let pool: Pool | undefined;
    await expect(withDatabase(async () => {
      pool = await getPool("intake");
      throw new Error("route failed");
    })()).rejects.toThrow("route failed");
    expect((pool as Pool & { ended: boolean }).ended).toBe(true);
  });

  it("refuses a caller without a scope, and one that comes after the end", async () => {
    configure();
    onWorker();
    await expect(getPool("intake")).rejects.toThrow("database used outside withDatabase");
    let late: Promise<Pool> | undefined;
    let go = () => {};
    await withDatabase(async () => {
      late = new Promise<void>((resolve) => { go = resolve; }).then(() => getPool("intake"));
      late.catch(() => {});
    })();
    go();
    await expect(late).rejects.toThrow("scope of this request is closed");
  });

  it("does not wait longer than the limit for a silent connection, and then cuts it", async () => {
    onWorker();
    vi.useFakeTimers();
    const listeners = new Map<string, (client: unknown) => void>();
    const client = { end: vi.fn(async () => {}) };
    const silent = { on: (event: string, listener: (client: unknown) => void) => listeners.set(event, listener), end: () => new Promise(() => {}) };
    let done = false;
    const request = withDatabase(async () => {
      currentDatabaseScope()!.pool("one", () => silent as unknown as Pool);
      listeners.get("connect")!(client);
    })().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(CLOSE_LIMIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await request;
    expect(client.end).toHaveBeenCalledTimes(1);
  });
});

it("under Node the pool stays shared between requests", async () => {
  configure();
  const request = withDatabase(async () => {
    expect(currentDatabaseScope()).toBeUndefined();
    return getPool("intake");
  });
  expect(await request()).toBe(await request());
  await resetPool("intake");
});
