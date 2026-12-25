import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { tolerateServerTermination } from "./helpers/pool-termination";

// No database: `new Pool` does not connect until the first query, and "error" is emitted by hand.
const terminated = () => Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });

function make(closing: { value: boolean }) {
  return tolerateServerTermination(new Pool({ connectionString: "postgres://localhost:1/none", max: 1 }), () => closing.value);
}

describe("tolerateServerTermination — only the closing phase and only 57P01 are swallowed (WEB-120)", () => {
  it("57P01 while the tests are running stays a failure (rethrown)", () => {
    const pool = make({ value: false });
    expect(() => pool.emit("error", terminated())).toThrow(/terminating connection/);
  });

  it("57P01 during the closing phase is swallowed", () => {
    const pool = make({ value: true });
    expect(() => pool.emit("error", terminated())).not.toThrow();
  });

  it("another SQLSTATE during the closing phase is rethrown", () => {
    const pool = make({ value: true });
    const lost = Object.assign(new Error("connection failure"), { code: "08006" });
    expect(() => pool.emit("error", lost)).toThrow(/connection failure/);
  });

  it("an error without a code during the closing phase is rethrown", () => {
    const pool = make({ value: true });
    expect(() => pool.emit("error", new Error("socket hang up"))).toThrow(/socket hang up/);
  });

  it("the closing flag is read at emit time, not when the listener is attached", () => {
    const closing = { value: false };
    const pool = make(closing);
    expect(() => pool.emit("error", terminated())).toThrow();
    closing.value = true;
    expect(() => pool.emit("error", terminated())).not.toThrow();
    closing.value = false;
    expect(() => pool.emit("error", terminated())).toThrow();
  });

  it("YL-092: what is rethrown does not carry the connection: an uncaught error is printed whole", () => {
    const pool = make({ value: false });
    const lost = Object.assign(new Error("connection lost"), { client: { connectionParameters: { host: "made-up", password: "made-up" } } }); // As pg-pool hands it on.
    let thrown: unknown;
    try { pool.emit("error", lost); } catch (error) { thrown = error; }
    expect(thrown).toBe(lost);
    expect(inspect(thrown, { depth: 9 })).not.toContain("made-up");
  });

  it("returns the same pool so it wraps `new Pool(...)` in place", () => {
    const pool = new Pool({ connectionString: "postgres://localhost:1/none", max: 1 });
    expect(tolerateServerTermination(pool, () => true)).toBe(pool);
  });
});
