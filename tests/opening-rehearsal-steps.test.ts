import { theRequest } from "../scripts/ops/rehearsal/acts";
import { describe, expect, it } from "vitest";
import { wait } from "../scripts/ops/load/driver";
import { ACTS } from "../scripts/ops/rehearsal/record";
import { LIMITS } from "../scripts/ops/rehearsal/run";
import { startSteps, within } from "../scripts/ops/rehearsal/steps";

/** YL-092: a wait of the rehearsal has an end and says what it waited for. */
const never = new Promise<never>(() => {});

describe("a wait of the rehearsal", () => {
  it("gives what it waited for", async () => {
    await expect(within("a word", 1_000, Promise.resolve("word"))).resolves.toBe("word");
    await expect(within("a word", 1_000, Promise.reject(new Error("no")))).rejects.toThrow(/^no$/);
  });
  it("ends with the name of what never came", async () => {
    await expect(within("an answer", 40, never)).rejects.toThrow(/^waited 0 s for an answer$/);
    await expect(startSteps().step("an answer", 120, () => never)).rejects.toThrow(/^waited 0\.1 s for an answer$/);
  });
});

describe("an act", () => {
  it("that stands still ends by itself, with the open steps and the last one that ended", async () => {
    const steps = startSteps();
    const act = steps.act(200, async () => {
      await steps.step("the first", 1_000, async () => {});
      await Promise.all([steps.step("the second", 60_000, () => never), steps.step("the third", 60_000, () => never)]);
    });
    await expect(act).rejects.toThrow(/^not at its end after 0\.2 s; in: the second \(0\.\d s\), the third \(0\.\d s\); ended last: the first$/);
  });
  it("leaves nothing behind that begins another step", async () => {
    const steps = startSteps();
    let runs = 0;
    const loop = (async () => { for (;;) { await steps.step("a run", 1_000, async () => { runs += 1; }); await wait(10); } })();
    loop.catch(() => {});
    await steps.act(100, async () => {}).then(() => wait(20));
    const then = runs;
    await expect(loop).rejects.toThrow(/the act is over/);
    await wait(60);
    expect(runs).toBe(then);
  });
  it("is ended from outside", async () => {
    const steps = startSteps();
    setTimeout(() => steps.end("stopped from outside"), 20);
    await expect(steps.act(60_000, () => steps.step("an answer", 60_000, () => never))).rejects.toThrow(/^stopped from outside; in: an answer/);
  });
  it("has a limit of its own, and none is longer than five minutes", () => {
    expect(Object.keys(LIMITS)).toEqual([...ACTS]);
    for (const limit of Object.values(LIMITS)) expect(limit).toBeLessThanOrEqual(300);
  });
});

describe("the request a person sent", () => {
  const day = (rows: unknown[], told: unknown[]) => ({ database: { admin: { query: async () => ({ rows }) } }, told }) as unknown as Parameters<typeof theRequest>[0];
  it("is refused or missing: the act says what the form was answered", async () => {
    await expect(theRequest(day([], [{ key: "a", said: "again" }]), "a")).rejects.toThrow('0 requests stored for one person; the form was answered "again"');
    await expect(theRequest(day([{ id: "1" }, { id: "2" }], []), "a")).rejects.toThrow("2 requests stored");
    await expect(theRequest(day([{ id: "1" }], []), "a")).resolves.toEqual({ id: "1" });
  });
});
