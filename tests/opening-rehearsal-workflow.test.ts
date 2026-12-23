import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["commit", "sender"]); // No address.
    expect(workflow.on.workflow_dispatch.inputs.sender).toMatchObject({ type: "choice", default: "commit", options: ["commit", "google", "sendgrid"] });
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

  it("builds three checkouts of one commit: open, the other mail sender, forms closed", () => {
    // `run.ts` and `pnpm` are stand-ins that write down where they were called, with what.
    const home = mkdtempSync(path.join(tmpdir(), "yl-rehearsal-"));
    try {
      const said = `${home}/said`;
      // The bash of a Mac has no `mapfile`; the runner's has.
      const tools = `type mapfile >/dev/null 2>&1 || mapfile() { settings=(); while IFS= read -r line; do settings+=("$line"); done; }; node() { shift 3; [ "$1" = build ] && echo "A=\${2:-open}"; echo "\${PWD##*/} $*" >> "${said}"; }; pnpm() { echo "\${PWD##*/} pnpm $* $A" >> "${said}"; }; env() { local "$1"; shift; "$@"; }; mkdir "${home}/open"; cd "${home}/open"\n`;
      const done = spawnSync("bash", ["-c", tools + step("Three builds").run!], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: home, GITHUB_STEP_SUMMARY: `${home}/summary`, MAIL_SENDER: "google" } as unknown as NodeJS.ProcessEnv });
      expect([done.status, done.stderr]).toEqual([0, ""]);
      expect(readFileSync(said, "utf8").trim().split("\n")).toEqual([
        "open build", "open build resting", "open sender google", "open pnpm build open", "other sender other", "other pnpm build open", "resting pnpm build resting",
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    expect(step("Walk the opening day").run).toContain('--resting "$RUNNER_TEMP/resting" --other "$RUNNER_TEMP/other"');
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
