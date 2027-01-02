import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACTS } from "../scripts/ops/rehearsal/record";
import { OLDEST_WAY_BACK } from "../scripts/ops/rehearsal/switches";

/** YL-080: the job holds no secret, names no address, and closes the way out before the first page is opened. */
const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../.github/workflows", file), "utf8");
const text = read("opening-rehearsal.yml");
type Step = { name: string; run?: string; uses?: string; if?: string; with?: Record<string, unknown> };
const workflow = parse(text) as {
  on: { workflow_dispatch: { inputs: Record<string, unknown> }; pull_request: { paths: string[] } }; permissions: unknown;
  jobs: Record<string, { "timeout-minutes": number; permissions?: unknown; env: Record<string, string>; needs?: unknown; if?: string; strategy: { "fail-fast": boolean; matrix: Record<string, string[]> }; steps: Step[] }>;
};
const { build, walk, rehearsal } = workflow.jobs;
const jobs = [build, walk, rehearsal];
const step = (job: { steps: Step[] }, name: string) => job.steps.find((one) => one.name.startsWith(name))!;

describe("opening-rehearsal.yml", () => {
  it("hands on every picture the build makes and the commit does not hold", () => {
    const made = [...readFileSync(".gitignore", "utf8").matchAll(/^\/(public\/\S+?)\/$/gm)].map(([, folder]) => folder);
    expect(made).toHaveLength(3);
    const packed = text.match(/tar -czf .*--exclude=\S+ (\.next .*)$/m)![1].split(" ");
    expect(packed.sort()).toEqual([".next", ...made].sort());
  });
  it("starts by hand, or for a change of its own files or of the database connections; read-only, without a secret and with a time limit", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch", "pull_request"]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["commit", "sender"]); // No address.
    expect(workflow.on.workflow_dispatch.inputs.sender).toMatchObject({ type: "choice", default: "commit", options: ["commit", "google", "sendgrid"] });
    expect(workflow.on.pull_request).toEqual({ paths: ["scripts/ops/rehearsal/**", "scripts/ops/load/worker-*.mjs", "scripts/ops/load/stand.ts", "src/server/database-scope.ts", "src/server/db.ts", ".github/workflows/opening-rehearsal.yml"] });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(workflow.jobs)).toEqual(["build", "walk", "rehearsal"]);
    for (const job of jobs) {
      expect(job["timeout-minutes"]).toBeLessThanOrEqual(10); // YL-081.
      expect(job.permissions).toBeUndefined();
    }
    expect(text).not.toMatch(/secrets\.|github\.token|GITHUB_TOKEN|continue-on-error|pull_request_target/);
  });

  it("uses the same pinned actions as the test gate and leaves no credentials behind", () => {
    const used = jobs.flatMap(({ steps }) => steps.flatMap((one) => one.uses ?? []));
    expect(used).toHaveLength(14);
    for (const action of used) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
      expect(read("ci.yml")).toContain(action);
    }
    expect(text.match(/persist-credentials: false/g)).toHaveLength(3);
  });

  it("never puts an input into a script, and has scripts bash can read", () => {
    for (const one of jobs.flatMap(({ steps }) => steps)) if (one.run) {
      expect(one.run).not.toContain("${{");
      expect([one.name, spawnSync("bash", ["-n"], { input: one.run }).status]).toEqual([one.name, 0]);
    }
  });

  it("checks the input in every job", () => {
    for (const job of jobs) expect(job.steps[0]).toEqual(build.steps[0]);
  });
  it.each([["a".repeat(40), 0], ["main", 1], ["A".repeat(40), 1], [`${"a".repeat(40)}\nx`, 1], ["", 1]])("commit %j: exit %i", (commit, code) => {
    const checked = spawnSync("bash", ["-c", step(build, "The input").run!], { env: { PATH: process.env.PATH, YULA_BUILD_SHA: commit } as unknown as NodeJS.ProcessEnv });
    expect(checked.status).toBe(code);
  });

  it("walks under Node and as the Worker, every act in exactly one part, and one that is red does not stop the other", () => {
    const both = ["node", "worker"];
    for (const job of jobs) {
      expect(job.strategy["fail-fast"]).toBe(false);
      expect(job.strategy.matrix.runtime).toEqual(both);
      expect(job.env.RUNTIME).toBe("${{ matrix.runtime }}");
    }
    expect(walk.strategy.matrix.part.flatMap((part) => part.split(",")).sort()).toEqual([...ACTS].sort());
    expect(Object.keys(walk.strategy.matrix)).toEqual(["runtime", "part"]); // Nothing taken out, nothing added.
    expect(walk.env.PART).toBe("${{ matrix.part }}");
    const { run } = step(walk, "Walk the opening day");
    expect(run).toContain('if [ "$RUNTIME" = worker ]; then worker=1; fi');
    expect(run).toContain('walk --part "$PART" --out');
    expect(run).toContain('--resting "$RUNNER_TEMP/resting" --other "$RUNNER_TEMP/other" ${before:+--before "$before"} ${worker:+--worker}');
    expect(run).toContain('if [ "$PART" = one-back ]; then before="$RUNNER_TEMP/before"; fi');
    // `join` wants the same builds in every part, and only this one gets the version before.
    const builds = readFileSync("scripts/ops/rehearsal/run.ts", "utf8").match(/^  const build = .*$/m)![0];
    expect(builds).toContain("values.other");
    expect(builds).not.toContain("values.before");
  });

  it("hands each build on under the name it is looked for, and ends with one verdict over every part", () => {
    expect(walk.needs).toBe("build");
    expect(step(build, "Hand it").with).toMatchObject({ name: "rehearsal-build-${{ matrix.runtime }}-${{ matrix.kind }}" });
    expect(step(walk, "Take the four builds").with).toMatchObject({ pattern: "rehearsal-build-${{ matrix.runtime }}-*" });
    expect(step(walk, "Keep this part").with).toMatchObject({ name: "rehearsal-part-${{ matrix.runtime }}-${{ strategy.job-index }}" });
    expect(step(rehearsal, "Take every part").with).toMatchObject({ pattern: "rehearsal-part-${{ matrix.runtime }}-*" });
    expect([rehearsal.needs, rehearsal.if]).toEqual([["build", "walk"], "${{ !cancelled() }}"]); // A red part does not hide the verdict.
    expect(step(rehearsal, "One report").run).toContain('run.ts join --out "$RUNNER_TEMP/rehearsal" "$RUNNER_TEMP"/parts/*/');
  });

  it.each([[0, 0, "yes"], [1, 1, "yes"], [0, 1, "no"]])("the verdict of the join is the end of the job (join %i, job %i, report %s)", (code, end, report) => {
    const home = mkdtempSync(path.join(tmpdir(), "yl-rehearsal-"));
    try {
      const node = `node() { [ ${report} = no ] || { mkdir -p "${home}/rehearsal"; echo "# report" > "${home}/rehearsal/rehearsal.md"; }; return ${code}; }\n`;
      const done = spawnSync("bash", ["-c", node + step(rehearsal, "One report").run!], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: home, GITHUB_STEP_SUMMARY: `${home}/summary` } as unknown as NodeJS.ProcessEnv });
      expect(done.status).toBe(end);
      expect(readFileSync(`${home}/summary`, "utf8")).toBe(report === "no" ? "# Opening rehearsal: no report\n" : "# report\n");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  const OF_WORKER = ["pnpm exec opennextjs-cloudflare build", "node scripts/cloudflare-static-config.mjs --out .open-next/assets --static-pages .next/server/app --root-pages", "node scripts/cloudflare-late-server.mjs split production"];
  it("makes the Worker with the three commands of the production build", () => {
    const profile = readFileSync(path.resolve(import.meta.dirname, "../scripts/cloudflare-profile.mjs"), "utf8");
    const made = profile.slice(profile.indexOf('"opennextjs-cloudflare", "build"'));
    expect(profile).toContain('"opennextjs-cloudflare", "build"');
    for (const part of ["--out", ".open-next/assets", "--static-pages", ".next/server/app", "--root-pages", "scripts/cloudflare-late-server.mjs", "split", "production"]) expect(made).toContain(`"${part}"`);
  });

  const KINDS = [
    { kind: "open", at: "open", settings: "open", other: [] }, { kind: "resting", at: "resting", settings: "resting", other: [] }, { kind: "other", at: "other", settings: "open", other: ["other sender other"] },
    { kind: "before", at: "before", settings: "open", other: ["open before", `open git fetch --no-tags --depth 1 origin ${OLDEST_WAY_BACK}`, `open git worktree add --detach HOME/before ${OLDEST_WAY_BACK}`, "before pnpm install --frozen-lockfile  walked", "before sender google", "before build"] },
  ] as const;
  const RUNTIMES = [
    { runtime: "node", commands: ["pnpm build"], packed: "--exclude=.next/cache --exclude=.next/standalone .next public/_img public/og public/opengraph-image" }, { runtime: "worker", commands: OF_WORKER, packed: ".open-next .next/BUILD_ID" },
  ] as const;
  it("has these four builds and no other", () => {
    expect(build.strategy.matrix).toEqual({ runtime: ["node", "worker"], kind: KINDS.map(({ kind }) => kind) });
    expect(build.env.KIND).toBe("${{ matrix.kind }}");
  });
  it.each(RUNTIMES.flatMap((one) => KINDS.map((two) => ({ ...one, ...two }))))("builds one version ($runtime, $kind) and packs what is walked", ({ runtime, commands, packed, kind, at, settings, other }) => {
    // `run.ts`, `pnpm` and `tar` are stand-ins that write down where they were called, with what.
    const home = mkdtempSync(path.join(tmpdir(), "yl-rehearsal-"));
    try {
      const said = `${home}/said`;
      // The bash of a Mac has no `mapfile`; the runner's has.
      const tools = `type mapfile >/dev/null 2>&1 || mapfile() { settings=(); while IFS= read -r line; do settings+=("$line"); done; }; node() { case "$1" in scripts/*) echo "\${PWD##*/} node $* $A $YULA_BUILD_SHA" >> "${said}"; return;; esac; shift 3; [ "$1" = build ] && echo "A=\${2:-open}"; echo "\${PWD##*/} $*" >> "${said}"; [ "$1" != before ] || echo ${OLDEST_WAY_BACK}; }; git() { echo "\${PWD##*/} git $*" >> "${said}"; mkdir -p "${home}/before/src/data"; }; pnpm() { echo "\${PWD##*/} pnpm $* \${A:-} $YULA_BUILD_SHA" >> "${said}"; }; tar() { echo "\${PWD##*/} tar $*" >> "${said}"; }; mkdir -p "${home}/open/src/data"; cd "${home}/open"; echo 'export const MAIL_PROVIDER: MailProvider = \"google\";' > src/data/mail-provider-switch.ts\n`;
      const done = spawnSync("bash", ["-c", tools + step(build, "Build with").run!], { encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: home, GITHUB_STEP_SUMMARY: `${home}/summary`, MAIL_SENDER: "google", RUNTIME: runtime, KIND: kind, YULA_BUILD_SHA: "walked" } as unknown as NodeJS.ProcessEnv });
      expect([done.status, done.stderr]).toEqual([0, ""]);
      expect(readFileSync(said, "utf8").trim().split("\n")).toEqual([
        "open build", "open build resting", "open sender google", ...other.map((one) => one.replace("HOME", home)), ...commands.map((one) => `${at} ${one} ${settings} ${kind === "before" ? OLDEST_WAY_BACK : "walked"}`), `${at} tar -czf ${home}/build.tar.gz ${packed}`,
      ]);
      // The version before keeps its own switch file: its tool gets the sender's name, the file of today is not copied over it.
      if (kind === "before") expect(existsSync(`${home}/before/src/data/mail-provider-switch.ts`)).toBe(false);
      else expect(readFileSync(`${home}/${at}/src/data/mail-provider-switch.ts`, "utf8")).toBe('export const MAIL_PROVIDER: MailProvider = "google";\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it("puts each build where it was made: a checkout of its own, the other sender in its own", () => {
    const { run } = step(walk, "Put each build");
    for (const line of ["place open .", 'place resting "$RUNNER_TEMP/resting"', 'place other "$RUNNER_TEMP/other"', '( cd "$RUNNER_TEMP/other"; tool sender other )']) expect(run).toContain(line);
  });
  it("sets the version before up in the walk as it was built: the same commit, its own packages, the sender of the walk", () => {
    const lines = (one: { run?: string }) => one.run!.split("\n").map((line) => line.trim());
    const [built, placed] = [lines(step(build, "Build with")), lines(step(walk, "Put each build"))];
    const from = built.indexOf('sha="$(tool before)"');
    expect(from).toBeGreaterThan(0);
    const same = built.slice(from, from + 5);
    expect(same.at(-1)).toBe('git worktree add --detach "$RUNNER_TEMP/before" "$sha"');
    expect(same.filter((line) => line.startsWith('name="$(sed -nE '))).toHaveLength(1);
    expect(built.indexOf('tool sender "$name"')).toBe(built.indexOf("pnpm install --frozen-lockfile", from) + 1);
    expect([...built, ...placed].filter((line) => /^cp .*mail-provider-switch/.test(line))).toEqual([]);
    const at = placed.indexOf('sha="$(tool before)"');
    expect(placed.slice(at - 1, at + 8)).toEqual(['if [ "$PART" = one-back ]; then', ...same, '( cd "$RUNNER_TEMP/before"; pnpm install --frozen-lockfile; tool sender "$name" )', 'place before "$RUNNER_TEMP/before"', "fi"]);
  });

  it("walks with the loopback device only and with no way to more rights", () => {
    const run = step(walk, "Walk the opening day").run!;
    const order = ["sudo unshare --net", "ip link set lo up", "ip -o addr show | awk", "ip route show", "exec setpriv", "run.ts walk"].map((part) => run.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(run).toContain("--clear-groups --no-new-privs");
    expect(jobs.flatMap(({ steps }) => steps).filter((one) => one.run?.includes("run.ts walk"))).toHaveLength(1);
  });
});
