import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** YL-080: the job holds no secret, names no address, and closes the way out before the first page is opened. */
const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../.github/workflows", file), "utf8");
const text = read("opening-rehearsal.yml");
type Step = { name: string; run?: string; uses?: string; if?: string };
const workflow = parse(text) as {
  on: { workflow_dispatch: { inputs: Record<string, unknown> }; pull_request: { paths: string[] } }; permissions: unknown;
  jobs: Record<string, { "timeout-minutes": number; permissions?: unknown; env: Record<string, string>; steps: Step[] }>;
};
const job = workflow.jobs.rehearsal;
const step = (name: string) => job.steps.find((one) => one.name.startsWith(name))!;

describe("opening-rehearsal.yml", () => {
  it("starts by hand, or for a change of its own files; read-only, without a secret and with a time limit", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch", "pull_request"]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["commit"]); // No address.
    expect(workflow.on.pull_request).toEqual({ paths: ["scripts/ops/rehearsal/**", ".github/workflows/opening-rehearsal.yml"] });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(workflow.jobs)).toEqual(["rehearsal"]);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(60);
    expect(job.permissions).toBeUndefined();
    expect(text).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN|continue-on-error|pull_request_target/);
  });

  it("uses the same pinned actions as the test gate and leaves no credentials behind", () => {
    const used = job.steps.flatMap((one) => one.uses ?? []);
    expect(used).toHaveLength(4);
    for (const action of used) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
      expect(read("ci.yml")).toContain(action);
    }
    expect(text).toContain("persist-credentials: false");
  });

  it("never puts an input into a script, and has scripts bash can read", () => {
    for (const one of job.steps) if (one.run) {
      expect(one.run).not.toContain("${{");
      expect([one.name, spawnSync("bash", ["-n"], { input: one.run }).status]).toEqual([one.name, 0]);
    }
  });

  it.each([["a".repeat(40), 0], ["main", 1], ["A".repeat(40), 1], [`${"a".repeat(40)}\nx`, 1], ["", 1]])("commit %j: exit %i", (commit, code) => {
    const checked = spawnSync("bash", ["-c", step("The input").run!], { env: { PATH: process.env.PATH, YULA_BUILD_SHA: commit } as unknown as NodeJS.ProcessEnv });
    expect(checked.status).toBe(code);
  });

  it("walks with the loopback device only and with no way to more rights", () => {
    const run = step("Walk the opening day").run!;
    const order = ["sudo unshare --net", "ip link set lo up", "ip -o addr show | awk", "ip route show", "exec setpriv", "run.ts walk"].map((part) => run.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(run).toContain("--clear-groups --no-new-privs");
    expect(job.steps.filter((one) => one.run?.includes("run.ts walk"))).toHaveLength(1);
  });
});
