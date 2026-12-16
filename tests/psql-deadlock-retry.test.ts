import { describe, expect, it, vi } from "vitest";
import {
  isDeadlockVictim,
  retryOnDeadlockVictim,
  retryOnDeadlockVictimAsync,
  type PsqlResult,
} from "./helpers/psql-deadlock-retry";

const deadlock: PsqlResult = {
  status: 3,
  stdout: "",
  stderr:
    "psql:/x/apply.sql:22: ERROR:  40P01: deadlock detected\nDETAIL:  Process 2 waits for ...",
};
const ok: PsqlResult = { status: 0, stdout: "COMMIT", stderr: "" };

function sequence(results: PsqlResult[]) {
  let calls = 0;
  return {
    run: () => results[Math.min(calls++, results.length - 1)],
    calls: () => calls,
  };
}

describe("retryOnDeadlockVictim", () => {
  it("retries a 40P01 victim and returns the later success", () => {
    const seq = sequence([deadlock, deadlock, ok]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(ok);
    expect(seq.calls()).toBe(3);
  });

  it("is bounded: gives up after maxAttempts and throws, never returns the deadlock", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const seq = sequence([deadlock]);
      expect(() => retryOnDeadlockVictim(seq.run, 4)).toThrow(/40P01.*4 attempts/s);
      expect(seq.calls()).toBe(4);
    } finally {
      warn.mockRestore();
    }
  });

  it("a last-attempt success is returned, not thrown", () => {
    const seq = sequence([deadlock, deadlock, deadlock, ok]);
    expect(retryOnDeadlockVictim(seq.run, 4)).toBe(ok);
    expect(seq.calls()).toBe(4);
  });

  it.each([
    ["another SQLSTATE", "psql:/x/apply.sql:9: ERROR:  P0001: version mismatch 0005"],
    ["a serialization failure", "psql:/x/apply.sql:9: ERROR:  40001: could not serialize access"],
    ["an unverbose deadlock line", "psql:/x/apply.sql:22: ERROR:  deadlock detected"],
    ["a 40P01 mention outside an ERROR line", "NOTICE: saw 40P01: earlier"],
  ])("does not retry %s", (_name, stderr) => {
    const failure: PsqlResult = { status: 3, stdout: "", stderr };
    const seq = sequence([failure, ok]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(failure);
    expect(seq.calls()).toBe(1);
  });

  it("does not retry a spawn error even if stderr looks like a deadlock", () => {
    const spawnFailure: PsqlResult = { ...deadlock, error: new Error("ENOENT") };
    const seq = sequence([spawnFailure, ok]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(spawnFailure);
    expect(seq.calls()).toBe(1);
    expect(isDeadlockVictim(ok)).toBe(false);
  });

  it("does not call again after a success", () => {
    const seq = sequence([ok, deadlock]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(ok);
    expect(seq.calls()).toBe(1);
  });

  it("warns on each retry with attempt count and stderr", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const seq = sequence([deadlock, ok]);
      retryOnDeadlockVictim(seq.run, 5);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain("2/5");
      expect(message).toContain("40P01: deadlock detected");
    } finally {
      warn.mockRestore();
    }
  });

  it("does not retry a process killed by a signal", () => {
    const killed: PsqlResult = { ...deadlock, signal: "SIGKILL" };
    const seq = sequence([killed, ok]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(killed);
    expect(seq.calls()).toBe(1);
  });

  it("does not retry a 40P01 line with an exit status other than 3", () => {
    const odd: PsqlResult = { ...deadlock, status: 1 };
    const seq = sequence([odd, ok]);
    expect(retryOnDeadlockVictim(seq.run)).toBe(odd);
    expect(seq.calls()).toBe(1);
  });
});

describe("retryOnDeadlockVictimAsync", () => {
  const asyncSequence = (results: PsqlResult[]) => {
    let calls = 0;
    return { run: async () => results[Math.min(calls++, results.length - 1)], calls: () => calls };
  };

  it("retries a 40P01 victim, awaiting each attempt, and returns the later success", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const seq = asyncSequence([deadlock, deadlock, ok]);
      await expect(retryOnDeadlockVictimAsync(seq.run, 3)).resolves.toBe(ok);
      expect(seq.calls()).toBe(3);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[0][0])).toContain("2/3");
    } finally {
      warn.mockRestore();
    }
  });

  it("is bounded: rejects after maxAttempts instead of returning the deadlock", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const seq = asyncSequence([deadlock]);
      await expect(retryOnDeadlockVictimAsync(seq.run, 3)).rejects.toThrow(/40P01.*3 attempts/s);
      expect(seq.calls()).toBe(3);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not retry another SQLSTATE, a signal or a spawn error", async () => {
    const other: PsqlResult = { status: 3, stdout: "", stderr: "psql:/x:9: ERROR:  P0001: boom" };
    for (const failure of [other, { ...deadlock, signal: "SIGKILL" as const }, { ...deadlock, error: new Error("x") }]) {
      const seq = asyncSequence([failure, ok]);
      await expect(retryOnDeadlockVictimAsync(seq.run)).resolves.toBe(failure);
      expect(seq.calls()).toBe(1);
    }
  });
});
