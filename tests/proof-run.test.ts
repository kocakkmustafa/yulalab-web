import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkConfig, readProfile } from "../scripts/cloudflare-profile.mjs";
import { SETTINGS } from "../scripts/ops/cut-over-list.mjs";
import { facts, fill, firstMoveFacts, refusals } from "../scripts/ops/trial-candidate.mjs";

/* YL-110: the build and the proof of one commit on a runner, by hand; and the tool that makes up a candidate for it. */

const ROOT = path.resolve(import.meta.dirname, "..");
const FILES = Object.keys(facts({ day: "", from: "", locales: [], lines: "" }));

describe("proof-run.yml", () => {
  const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
  const read = (file: string) => readFileSync(path.join(ROOT, ".github/workflows", file), "utf8");
  const text = read("proof-run.yml");
  type Step = { name: string; run?: string; uses?: string; with?: Record<string, unknown>; if?: string };
  const flow = parse(text) as { on: { workflow_dispatch: { inputs: Record<string, { options?: string[] }> } }; permissions: unknown; jobs: Record<string, { permissions?: unknown; if?: string; steps: Step[] }> };
  const steps = flow.jobs.proof.steps;
  const step = (name: string) => steps.find((s) => s.name === name)!;

  it("starts by hand only, may only read, holds no secret and keeps no output", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(flow.on.workflow_dispatch.inputs)).toEqual(["commit", "kind"]); // No address.
    expect(flow.on.workflow_dispatch.inputs.kind.options).toEqual(["preview", "trial", "trial-first-move"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(flow.jobs)).toEqual(["proof"]);
    expect([flow.jobs.proof.permissions, flow.jobs.proof.if]).toEqual([undefined, undefined]);
    expect(text).not.toMatch(/secrets[.[]|github\.token|GITHUB_TOKEN|continue-on-error|upload-artifact|CLOUDFLARE_|_API_TOKEN/);
    for (const s of steps) expect(s.with?.cache).toBeUndefined();
  });

  it("uses the pinned actions of ci.yml, keeps no credentials, and puts no input into a script", () => {
    const ci = read("ci.yml");
    const used = steps.flatMap((s) => s.uses ?? []);
    expect(used).toHaveLength(4);
    for (const action of used) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
      expect(ci, action).toContain(`uses: ${action}`);
    }
    for (const s of steps.filter((x) => x.uses?.startsWith("actions/checkout"))) expect(s.with).toMatchObject({ "persist-credentials": false });
    for (const s of steps) expect(s.run ?? "").not.toContain("${{");
    expect(steps[0].run).toContain('"$COMMIT" =~ ^[0-9a-f]{40}$');
  });

  it("runs the documented commands of the preview, and a failing proof stays red behind the pipe", () => {
    const doc = readFileSync(path.join(ROOT, "docs/operations/production-profile.md"), "utf8");
    expect(doc).toContain("YULA_BUILD_SHA=$(git rev-parse HEAD) pnpm cf:build && node scripts/cloudflare-proof.mjs preview");
    expect(step("Preview, build").run).toBe('YULA_BUILD_SHA="$COMMIT" pnpm cf:build');
    expect(step("Preview, proof").run).toMatch(/^node scripts\/cloudflare-proof\.mjs preview \| tee /);
    expect((flow.jobs.proof as unknown as { defaults: { run: { shell: string } } }).defaults.run.shell).toBe("bash"); // Named, so with pipefail.
  });

  it("trial: fills in, builds the copy that is never deployed, checks, proves", () => {
    const runs = steps.map((s) => s.run ?? "");
    const order = ["trial-candidate.mjs", "clean-builds.mjs build", "cut-over-check.mjs candidate", "cloudflare-proof.mjs production"].map((part) => runs.findIndex((r) => r.includes(part)));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const s of steps.filter((x) => /^(Preview|Trial)/.test(x.name))) {
      expect(s.if, s.name).toMatch(s.name === "Trial, proof" ? /steps\.built\.outcome == 'success'/ : s.name.startsWith("Preview") ? /kind == 'preview'/ : /^\$\{\{ startsWith\(inputs\.kind, 'trial'\) \}\}$/);
    }
  });
});

describe("the trial of the first move", () => {
  it("takes the same way, and only its name chooses the other version", () => {
    const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
    const { env, steps } = (parse(readFileSync(path.join(ROOT, ".github/workflows/proof-run.yml"), "utf8")) as { jobs: { proof: { env: Record<string, string>; steps: { run?: string }[] } } }).jobs.proof;
    expect(env.VERSION).toBe("${{ inputs.kind == 'trial-first-move' && '--first-move' || '' }}");
    expect(steps.filter((s) => s.run?.includes("$VERSION")).map((s) => s.run)).toEqual([
      'node "$GITHUB_WORKSPACE/tools/scripts/ops/trial-candidate.mjs" . $VERSION',
      'node scripts/ops/cut-over-check.mjs candidate $VERSION --expect-sha "$(git rev-parse HEAD)"',
    ]);
  });
});

describe("trial-candidate.mjs", () => {
  let root: string;
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) as NodeJS.ProcessEnv }).trim();
  const load = (file: string, n: number) => import(/* @vite-ignore */ `${pathToFileURL(path.join(root, file)).href}?${n}`);

  beforeEach(() => {
    root = mkdtempSync(path.join(realpathSync(tmpdir()), "yl110-"));
    for (const f of [...FILES, "scripts/ops", "src/i18n/locales.ts"]) cpSync(path.join(ROOT, f), path.join(root, f), { recursive: true });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("fills in every fact of the day, commits it and calls it main; a second time over filled-in facts too", async () => {
    const moveDay = (await load("src/data/host-move.ts", 0)).HOST_MOVE_DAY;
    for (const [n, now, day, from] of [[1, "2027-01-10T12:00:00Z", "2027-01-10", "2027-02-19"], [2, "2027-03-01T12:00:00Z", "2027-03-01", "2027-04-10"]] as const) {
      const head = await fill(root, new Date(now));
      expect(git("rev-parse", "refs/remotes/origin/main")).toBe(head);
      expect(git("status", "--porcelain")).toBe("");
      const profile = readProfile(root, "production");
      expect(checkConfig("production", profile)).toEqual([]);
      const day1 = SETTINGS.filter((r) => r.place === "file").map((r) => [r.name, r.day]);
      expect(day1.length).toBeGreaterThan(5);
      expect(profile.vars).toMatchObject(Object.fromEntries(day1));
      expect(profile.vars.LEADS_ENABLED).toBe("1");
      expect(await load("src/data/privacy-notice-switch.ts", n)).toMatchObject({ PRIVACY_NOTICE_LIVE: true, NEXT_NOTICE_VERSION: day });
      expect((await load("src/data/legal-steps.ts", n)).LEGAL_TEXT_DAY).toBe(day);
      const { LEGAL_RECIPIENTS, LEGAL_RECIPIENT_NAMES, LEGAL_COMPANIES } = await load("src/data/legal-recipients.ts", n);
      expect(LEGAL_RECIPIENTS).toEqual(Object.fromEntries(LEGAL_RECIPIENT_NAMES.map((k: string) => [k, day])));
      expect(LEGAL_COMPANIES).toEqual({ mailSender: "ireland", mailbox: "ireland" });
      const { SUPPORTED_LOCALES } = await load("src/i18n/locales.ts", n);
      expect((await load("src/data/legal-places.ts", n)).LEGAL_PLACES.line1).toEqual(Object.fromEntries(SUPPORTED_LOCALES.map((l: string) => [l, "Example"])));
      expect((await load("src/data/terms-starts.ts", n)).TERMS_STARTS).toEqual([{ day, told: day, from }]);
      expect((await load("src/data/mail-provider-switch.ts", n)).MAIL_PROVIDER).toBe("google");
      expect((await load("src/data/host-move.ts", n)).HOST_MOVE_DAY).toBe(moveDay);
    }
  });

  it("first move: only the day of the move is made up, also over the facts of the full version", async () => {
    expect(Object.keys(firstMoveFacts({ day: "", lines: "" })).filter((f) => !FILES.includes(f))).toEqual([]);
    await fill(root, new Date("2027-01-10T12:00:00Z"));
    const head = await fill(root, new Date("2027-01-11T12:00:00Z"), "first move");
    expect(git("rev-parse", "refs/remotes/origin/main")).toBe(head);
    const profile = readProfile(root, "production");
    expect(checkConfig("production", profile)).toEqual([]);
    expect(Object.keys(profile.vars).filter((name) => !name.endsWith("_DEMO_ENABLED"))).toEqual(["NEXT_PUBLIC_JOURNEY_PAGES"]);
    expect(await load("src/data/privacy-notice-switch.ts", 3)).toMatchObject({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null });
    expect((await load("src/data/host-move.ts", 3)).HOST_MOVE_DAY).toBe("2027-01-11");
    // The full version keeps the day it finds.
    await fill(root, new Date("2027-01-12T12:00:00Z"));
    expect((await load("src/data/host-move.ts", 4)).HOST_MOVE_DAY).toBe("2027-01-11");
  });

  it("stops when a place is not found or the checkout is not clean", async () => {
    writeFileSync(path.join(root, "src/data/legal-places.ts"), "export const LEGAL_PLACES = 1;\n");
    await expect(fill(root)).rejects.toThrow("not clean");
    git("commit", "-q", "-a", "-m", "changed");
    await expect(fill(root)).rejects.toThrow("legal-places.ts: the place to fill in is not found");
  });

  it("refuses a real clone and a linked worktree", () => {
    expect(refusals(root, {})).toEqual([]);
    expect(refusals(ROOT, {})).toContain("not on a runner and not below the temporary folder");
    const linked = path.join(root, "linked");
    mkdirSync(linked);
    writeFileSync(path.join(linked, ".git"), "gitdir: elsewhere\n");
    expect(refusals(linked, {})).toEqual([expect.stringContaining("not a clone of its own")]);
    expect(refusals(linked, { GITHUB_ACTIONS: "true" })).toHaveLength(1);
    for (const nowhere of [path.join(root, "no-such-folder"), path.join(ROOT, "package.json")]) expect(refusals(nowhere, {})).toEqual(["there is no such folder"]);
  });
});
