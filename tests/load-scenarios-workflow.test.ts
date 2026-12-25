import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/** YL-076: the manual job starts by hand only, holds no secret, and closes the way out before a scenario runs. */
const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../.github/workflows", file), "utf8");
const text = read("load-scenarios.yml");
type Step = { name: string; run?: string; uses?: string; if?: string };
const workflow = parse(text) as {
  on: Record<string, { inputs: Record<string, unknown> }>; permissions: unknown; concurrency: unknown;
  jobs: Record<string, { "runs-on": string; "timeout-minutes": number; permissions?: unknown; env: Record<string, string>; steps: Step[] }>;
};
const job = workflow.jobs.scenarios;
const step = (name: string) => job.steps.find((one) => one.name.startsWith(name))!;
const folders: string[] = [];
const folder = () => folders[folders.push(mkdtempSync(path.join(tmpdir(), "yl-load-job-"))) - 1];
afterEach(() => folders.splice(0).forEach((one) => rmSync(one, { recursive: true, force: true })));

describe("load-scenarios.yml", () => {
  it("starts by hand only, one at a time, with a time limit, read-only and without a secret", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["commit", "scenarios", "sender", "runtime", "old_commit", "rounds"]); // No address.
    expect(workflow.on.workflow_dispatch.inputs.runtime).toMatchObject({ type: "choice", default: "node", options: ["node", "worker"] });
    expect(job.env.LOAD_RUNTIME).toBe("${{ inputs.runtime || 'node' }}");
    expect(job.env).toMatchObject({ NEXT_PUBLIC_W8_EXPERIENCE: "1", NEXT_PUBLIC_JOURNEY_PAGES: "1" }); // As 2.0 ships.
    expect(workflow.on.workflow_dispatch.inputs.sender).toMatchObject({ type: "choice", default: "commit", options: ["commit", "google", "sendgrid"] });
    expect(job.env.MAIL_SENDER).toBe("${{ inputs.sender || 'commit' }}");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({ group: "load-scenarios", "cancel-in-progress": false });
    expect(Object.keys(workflow.jobs)).toEqual(["scenarios"]);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(150);
    expect(job.permissions).toBeUndefined();
    expect(text).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN|continue-on-error/);
  });

  it("uses the same pinned actions as the test gate and leaves no credentials behind", () => {
    const used = job.steps.flatMap((one) => one.uses ?? []);
    expect(used).toHaveLength(5);
    for (const action of used) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
      expect(read("ci.yml")).toContain(action);
    }
    expect(text.match(/persist-credentials: false/g)).toHaveLength(2);
  });

  it("never puts an input into a script, only into its environment", () => {
    for (const one of job.steps) expect(one.run ?? "").not.toContain("${{");
  });

  it.each([
    ["a".repeat(40), "all", 0], ["a".repeat(40), "mixed db-away", 0],
    ["main", "all", 1], ["A".repeat(40), "all", 1], [`${"a".repeat(40)}\nx`, "all", 1], ["", "all", 1],
    ["a".repeat(40), "", 1], ["a".repeat(40), "mixed; id", 1], ["a".repeat(40), "$(id)", 1], ["a".repeat(40), "http://example.test", 1], ["a".repeat(40), "mixed\nall", 1],
  ])("inputs %j, %j: exit %i", (commit, scenarios, code) => {
    const checked = spawnSync("bash", ["-c", step("The inputs").run!], { env: { PATH: process.env.PATH, LOAD_COMMIT: commit, LOAD_SCENARIOS: scenarios } as unknown as NodeJS.ProcessEnv });
    expect(checked.status).toBe(code);
  });

  it.each([
    ["b".repeat(40), "mixed", "3", 0], ["a".repeat(40), "mixed", "5", 0], ["", "all", "9", 0],
    ["main", "mixed", "3", 1], ["b".repeat(40), "all", "3", 1], ["b".repeat(40), "mixed db-away", "3", 1], ["b".repeat(40), "mixed", "2", 1], ["b".repeat(40), "mixed", "3; id", 1],
  ])("a comparison with %j of %j in %j rounds: exit %i", (old, scenarios, rounds, code) => {
    const env = { PATH: process.env.PATH, LOAD_COMMIT: "a".repeat(40), LOAD_SCENARIOS: scenarios, OLD_COMMIT: old, ROUNDS: rounds } as unknown as NodeJS.ProcessEnv;
    expect(spawnSync("bash", ["-c", step("The inputs").run!], { env }).status).toBe(code);
  });

  it("YL-LANG: asks each commit for the pages at the root under the name that commit knows", () => {
    const dir = folder();
    const [bin, temp] = [path.join(dir, "bin"), path.join(dir, "temp")];
    for (const [at, flag] of [[dir, "--root-pages"], [path.join(temp, "old"), "--turkish-pages"]]) {
      mkdirSync(path.join(at, "scripts"), { recursive: true });
      writeFileSync(path.join(at, "scripts/cloudflare-static-config.mjs"), `const known = argv.includes("${flag}");\n`);
    }
    mkdirSync(bin);
    // Stand in for the two commands of the build; they only write down where and how they were called.
    for (const name of ["node", "pnpm"]) {
      writeFileSync(path.join(bin, name), `#!/bin/bash\necho "$(basename "$PWD") ${name} $*" >> "$CALLS"\n`);
      chmodSync(path.join(bin, name), 0o755);
    }
    const calls = path.join(dir, "calls");
    const env = { PATH: `${bin}:${process.env.PATH}`, CALLS: calls, RUNNER_TEMP: temp, OLD_COMMIT: "b".repeat(40), MAIL_SENDER: "commit", LOAD_RUNTIME: "worker" } as unknown as NodeJS.ProcessEnv;
    const run = spawnSync("bash", ["-c", step("Build as 2.0 ships").run!], { cwd: dir, env, encoding: "utf8" });
    expect([run.status, run.stderr]).toEqual([0, ""]);
    const asked = readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("cloudflare-static-config.mjs"));
    expect(asked.map((line) => [line.split(" ")[0] === "old", line.split(" ").at(-1)])).toEqual([[false, "--root-pages"], [true, "--turkish-pages"]]);
  });

  it("keeps the old commit out of the new one, builds both the same way, and gives the old one the new tool only after its build", () => {
    const beside = step("Put the old commit beside");
    expect([beside.if, step("Checkout the old commit").if]).toEqual(["${{ inputs.old_commit != '' }}", "${{ inputs.old_commit != '' }}"]);
    expect(beside.run).toContain('mv old "$RUNNER_TEMP/old"');
    expect(beside.run).not.toContain("scripts/ops/load");
    const tool = step("Give the old commit the tool");
    expect(tool.if).toBe("${{ inputs.old_commit != '' }}");
    expect(tool.run).toContain('cp -R scripts/ops/load "$RUNNER_TEMP/old/scripts/ops/load"');
    const { run } = step("Build as 2.0 ships");
    expect(run).toMatch(/\nbuild\nif \[ -n "\$OLD_COMMIT" \]; then cd "\$RUNNER_TEMP\/old"; build; fi\n$/);
    const order = [beside, step("Build as 2.0 ships"), tool, step("Run the scenarios")].map((one) => job.steps.indexOf(one));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("tests the refusal of addresses first, then runs the scenarios with the loopback device only", () => {
    const run = step("Run the scenarios").run!;
    expect(run.indexOf("tests/load-target.test.ts")).toBeGreaterThan(0);
    expect(run.indexOf("tests/load-target.test.ts")).toBeLessThan(run.indexOf("tool list"));
    const order = ["sudo unshare --net", "ip link set lo up", "ip -o addr show | awk", "ip route show", "exec setpriv"].map((part) => run.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(job.steps.filter((one) => one.run?.includes("load/run.ts"))).toEqual([step("Run the scenarios")]);
  });

  it("sets the mail sender before the build, which holds it", () => {
    const { run } = step("Build as 2.0 ships");
    expect(run).toContain('if [ "$MAIL_SENDER" != commit ]; then node --import tsx scripts/ops/rehearsal/run.ts sender "$MAIL_SENDER"'); // An older commit has no such command.
    expect(run!.indexOf('rehearsal/run.ts sender "$MAIL_SENDER"')).toBeLessThan(run!.indexOf("pnpm build"));
  });

  it("gives the scenarios no way to more rights", () => {
    expect(step("Run the scenarios").run).toContain("--clear-groups --no-new-privs");
  });

  it("has scripts bash can read", () => {
    for (const one of job.steps) if (one.run) expect([one.name, spawnSync("bash", ["-n"], { input: one.run }).status]).toEqual([one.name, 0]);
  });

  /** The script behind the wall, with a pretended `node` that lists three scenarios and fails where told. */
  function inside(scenarios: string, { failing = "none", silent = "none", known = "showcase\\nmixed\\ndb-away\\n", guard = 0, runtime = "", old = "" } = {}) {
    const home = folder();
    const tools = path.join(home, "bin");
    mkdirSync(tools);
    const put = (name: string, body: string) => { writeFileSync(path.join(tools, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(tools, name), 0o755); };
    put("node", `[ "$2" = run ] && exit ${guard}
case "$3" in */compare.ts) echo "$@"; [ "$4" != "${failing}" ]; exit;; esac
[ "$4" = list ] && { printf '${known}'; exit 0; }
[ "\${7:-}" = "${runtime && "--worker"}" ] || exit 9
[ "$4" = "${silent}" ] || touch "$6/$4-now.json"
[ "$4" != "${failing}" ]`);
    put("timeout", `shift 2; exec "$@"`);
    put("cut", "echo 0");
    const script = /<<'INSIDE'\n([\s\S]*?)\nINSIDE\n/.exec(step("Run the scenarios").run!)![1];
    const done = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { PATH: `${tools}:${process.env.PATH}`, LOAD_SCENARIOS: scenarios, LOAD_OUT: home, ...(runtime ? { LOAD_RUNTIME: runtime } : {}), ...(old ? { OLD_COMMIT: old, OLD_ROOT: "/old", ROUNDS: "3" } : {}) } as unknown as NodeJS.ProcessEnv });
    const runs = path.join(home, "runs.txt");
    return { code: done.status, out: done.stdout, runs: existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").map((line) => line.replace(/^\S+ /, "")) : [] };
  }
  it("runs every scenario, keeps going after a red one and ends red", () => {
    expect(inside("all")).toMatchObject({ code: 0, runs: ["showcase exit 0", "mixed exit 0", "db-away exit 0"] });
    expect(inside("all", { failing: "mixed" })).toMatchObject({ code: 1, runs: ["showcase exit 0", "mixed exit 1", "db-away exit 0"] });
    expect(inside("mixed")).toMatchObject({ code: 0, runs: ["mixed exit 0"] });
  }, 60_000);
  it("asks for the Worker only when that runtime was chosen", () => {
    expect(inside("mixed", { runtime: "worker" })).toMatchObject({ code: 0, runs: ["mixed exit 0"] });
    expect(step("Build as 2.0 ships").run).toContain("pnpm exec opennextjs-cloudflare build");
    expect(step("Run the scenarios").run).toContain('LOAD_RUNTIME="$LOAD_RUNTIME"');
  });
  it("compares instead when there is an old commit, and is red when the comparison is", () => {
    const good = inside("mixed", { old: "b".repeat(40), runtime: "worker" });
    expect(good).toMatchObject({ code: 0, runs: [] });
    expect(good.out).toMatch(/^--import tsx scripts\/ops\/load\/compare\.ts mixed --old \/old --new \S+ --out \S+ --rounds 3 --worker\n$/);
    expect(inside("mixed", { old: "b".repeat(40), failing: "mixed" })).toMatchObject({ code: 1 });
    expect(inside("nothing", { old: "b".repeat(40) })).toMatchObject({ code: 1 });
  });
  it("runs nothing when a name is unknown", () => {
    expect(inside("mixed nothing")).toMatchObject({ code: 1, runs: [] });
  });
  it("is red without a raw report, without scenarios, and when the refusal of other addresses is not proven", () => {
    expect(inside("mixed", { silent: "mixed" })).toMatchObject({ code: 1, runs: ["mixed exit 0"] });
    expect(inside("all", { known: "" })).toMatchObject({ code: 1, runs: [] });
    expect(inside("all", { guard: 1 })).toMatchObject({ code: 1, runs: [] });
  }, 60_000);
});
