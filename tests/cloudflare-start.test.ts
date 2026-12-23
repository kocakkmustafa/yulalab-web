import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer } from "../scripts/cloudflare-start.mjs";

const root = path.resolve(__dirname, "..");
type Load = () => Promise<unknown>;
const prepare = async (_request: Request, _env: unknown, _ctx: unknown, load: Load) => load();

afterEach(() => vi.restoreAllMocks());

describe("server part loaded while the Worker starts (YL-039)", () => {
  it("prepares the runtime first and loads the server part inside it", async () => {
    const order: string[] = [];
    const env = { LIFEOS_DEMO_ENABLED: "1" };
    await startServer({
      env,
      prepare: async (request: Request, given: unknown, _ctx: unknown, load: Load) => {
        expect(request).toBeInstanceOf(Request);
        expect(given).toBe(env);
        order.push("prepare");
        await load();
      },
      load: async () => { order.push("load"); },
    });
    expect(order).toEqual(["prepare", "load"]);
  });

  it.each([
    ["the server part throws", prepare, async () => { throw new TypeError("person@example.com"); }],
    ["the runtime throws", () => { throw new TypeError("person@example.com"); }, async () => {}],
  ])("%s: the start goes on, the log names the kind and not the message", async (_name, ready, load) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(startServer({ env: {}, prepare: ready, load })).resolves.toBeUndefined();
    expect(log.mock.calls).toEqual([["server part did not load at the start: TypeError"]]);
  });

  it("leaves the server part to the first request during the test of the error reports", () => {
    const load = vi.fn();
    expect(startServer({ env: { ERROR_REPORTS_CONTROL_UNTIL: "2026-12-23T12:00Z" }, prepare, load })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("the entry does not wait for it, so a server part that never finishes cannot stop the Worker", () => {
    const entry = readFileSync(path.join(root, "scripts/cloudflare-worker.mjs"), "utf8");
    expect(entry).toMatch(/^startServer\(\{ env, prepare: runWithCloudflareRequestContext, load: /m);
    expect(entry).not.toMatch(/\bawait\b/);
  });
});
