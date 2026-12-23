import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_OUTSIDE_PERMISSIVE } from "../scripts/license-report.mjs";
import { MAX_UNKNOWN_ASSETS, MAX_UNKNOWN_COMPONENTS, checkAuthors, checkComponents, checkExceptions, checkInstalled, checkUnknownCeilings, nameOfKey, parseLockfile } from "../scripts/verify-components.mjs";

/**
 * YL-082 (WEB-051/092, YENI-32): the reviewed component / licence / exception list
 * (docs/security/components.json) against the REAL lockfile, and the proof that no bot or scheduled
 * workflow can start a deploy or a publish. Offline: reads files only.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const list = JSON.parse(read("docs/security/components.json"));
const lock = parseLockfile(read("pnpm-lock.yaml"));
const today = new Date().toISOString().slice(0, 10);

type Problems = { problems: string[]; stale: string[] };
const FIXTURE = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      app-lib:
        specifier: 1.0.0
        version: 1.0.0
    devDependencies:
      dev-tool:
        specifier: 1.0.0
        version: 1.0.0

packages:

  app-lib@1.0.0:
    resolution: {integrity: sha512-x}

  '@s/shared@2.0.0':
    resolution: {integrity: sha512-x}

  dev-tool@1.0.0:
    resolution: {integrity: sha512-x}

snapshots:

  app-lib@1.0.0:
    dependencies:
      '@s/shared': 2.0.0

  '@s/shared@2.0.0': {}

  dev-tool@1.0.0:
    dependencies:
      '@s/shared': 2.0.0
`;
const policy = { MIT: { status: "allowed" }, "MPL-2.0": { status: "allowed", devOnly: true } };
const entry = (license: string, scope: string, status = "allowed") => ({ license, scope, basis: "installed", status });
const goodList = () => ({
  unknownCeiling: 0,
  unknownAssetCeiling: 0,
  assets: [] as { path?: string; license?: string; status: string }[],
  licensePolicy: structuredClone(policy) as Record<string, { status: string; devOnly?: boolean }>,
  components: { "app-lib": entry("MIT", "prod"), "@s/shared": entry("MIT", "prod"), "dev-tool": entry("MIT", "dev") },
});

describe("lockfile reader", () => {
  it("names scoped packages and strips peer suffixes", () => {
    expect(nameOfKey("@s/shared@2.0.0(react@19.0.0)")).toBe("@s/shared");
    expect(nameOfKey("plain@1.0.0")).toBe("plain");
  });
  it("separates production from development reach", () => {
    const l = parseLockfile(FIXTURE);
    expect([...l.names].sort()).toEqual(["@s/shared", "app-lib", "dev-tool"]);
    expect([...l.prod].sort()).toEqual(["@s/shared", "app-lib"]);
    expect([...l.dev]).toEqual(["dev-tool"]);
  });
  it("refuses an unknown lockfile version", () => {
    expect(() => parseLockfile("lockfileVersion: '6.0'\n")).toThrow(/unsupported/);
  });
  it("reads the real lockfile (hundreds of packages, production smaller than all)", () => {
    expect(lock.names.size).toBeGreaterThan(500);
    expect(lock.prod.size).toBeGreaterThan(20);
    expect(lock.prod.size).toBeLessThan(lock.names.size);
    expect(lock.prod.has("next")).toBe(true);
  });
});

describe("component check", () => {
  const l = parseLockfile(FIXTURE);
  const check = (mutate: (x: ReturnType<typeof goodList>) => void): Problems => {
    const x = goodList();
    mutate(x);
    return checkComponents(x, l) as Problems;
  };
  it("passes a complete list", () => expect(check(() => {}).problems).toEqual([]));
  it("fails when the lockfile brings a component that is not on the list", () => {
    expect(check((x) => delete (x.components as Record<string, unknown>)["@s/shared"]).problems).toEqual([expect.stringContaining("not on the list: @s/shared")]);
  });
  it("fails on a licence that the policy does not know", () => {
    expect(check((x) => ((x.components["app-lib"] as { license: string }).license = "GPL-3.0-only")).problems.join()).toContain("no entry in licensePolicy");
  });
  it("never lets unknown pass as allowed", () => {
    expect(check((x) => Object.assign(x.components["app-lib"], { license: "unknown" })).problems.join()).toContain('status must be "unknown"');
    expect(check((x) => Object.assign(x.components["app-lib"], { basis: "sibling:x" })).problems.join()).toContain('basis "installed"');
  });
  it("an unknown-licence entry cannot hide a wrong scope, and an outside-registry source needs review", () => {
    expect(check((x) => Object.assign(x.components["app-lib"], { license: "unknown", status: "unknown", scope: "dev" })).problems.join()).toContain("listed as dev-only");
    const ext = parseLockfile(FIXTURE.replace("app-lib@1.0.0:\n    resolution: {integrity: sha512-x}", "app-lib@1.0.0:\n    resolution: {tarball: https://example.test/a.tgz}"));
    expect(checkComponents(goodList(), ext).problems.join()).toContain("outside the npm registry");
    const reviewed = goodList();
    Object.assign(reviewed.components["app-lib"], { external: true });
    expect(checkComponents(reviewed, ext).problems).toEqual([]);
  });
  it("a component cannot be listed weaker than its licence policy, and the policy itself is checked", () => {
    const gpl = (x: ReturnType<typeof goodList>) => {
      Object.assign(x.licensePolicy, { "GPL-3.0-only": { status: "needs-decision" } });
      Object.assign(x.components["app-lib"], { license: "GPL-3.0-only" });
    };
    expect(check(gpl).problems.join()).toContain('cannot be "allowed"');
    expect(check((x) => { gpl(x); x.components["app-lib"].status = "needs-decision"; }).problems).toEqual([]);
    expect(check((x) => Object.assign(x.licensePolicy, { MIT: { status: "forbidden" } })).problems.join()).toContain("licensePolicy MIT");
  });
  it("a new unknown entry turns the check red, a stale ceiling too, and a registry entry needs its source", () => {
    const unk = (x: ReturnType<typeof goodList>) => Object.assign(x.components["dev-tool"], { license: "MIT", basis: "sibling:x", status: "unknown" });
    expect(check(unk).problems.join()).toContain("a new unknown entry is not accepted");
    expect(check((x) => { unk(x); x.unknownCeiling = 1; }).problems.join()).toContain("above the maximum");
    expect(check((x) => { x.unknownAssetCeiling = 1; }).problems.join()).toContain("lower it to 0");
    expect(check((x) => delete (x as { unknownCeiling?: number }).unknownCeiling).problems.join()).toContain("unknownCeiling is missing");
    expect(check((x) => { x.assets = [{ status: "unknown" }]; }).problems.join()).toContain("asset entries");
    expect(check((x) => Object.assign(x.components["app-lib"], { basis: "registry" })).problems.join()).toContain('needs a written "source"');
    // leaving the count by a rename or by a softer status without evidence
    expect(check((x) => Object.assign(x.components["dev-tool"], { license: "unknown", basis: "none", status: "needs-decision" })).problems.join()).toContain('can only be "unknown"');
    expect(check((x) => { x.assets = [{ path: "a", license: "unknown", status: "pending" }]; x.unknownAssetCeiling = 0; }).problems.join()).toContain("is not one of");
    expect(check((x) => { x.assets = [{ path: "a", license: "unknown", status: "needs-decision" }]; }).problems.join()).toContain('status must be "unknown"');
    expect(checkUnknownCeilings({ components: {}, assets: {}, unknownCeiling: 0, unknownAssetCeiling: 0 }).join()).toContain("assets must be a list");
    expect(check((x) => Object.assign(x.components["app-lib"], { basis: "registry", source: "npm registry app-lib@1.0.0" })).problems).toEqual([]);
  });
  it("production reach with no licence evidence cannot stay 'unknown'", () => {
    expect(check((x) => Object.assign(x.components["app-lib"], { license: "unknown", basis: "none", status: "unknown" })).problems.join()).toContain("no licence evidence");
  });
  it("a development-only licence on a dev version is fine while the production version has another", () => {
    const lf = parseLockfile(FIXTURE.replace("dev-tool@1.0.0:\n    dependencies:", "dev-tool@1.0.0:\n    dependencies:\n      app-lib: 1.0.0"));
    const x = goodList();
    Object.assign(x.components["app-lib"], { perVersion: { "1.0.0": "MIT" } });
    expect(checkComponents(x, lf).problems).toEqual([]);
    Object.assign(x.components["app-lib"], { license: "MPL-2.0", perVersion: { "1.0.0": "MPL-2.0" } });
    expect(checkComponents(x, lf).problems.join()).toContain("app-lib@1.0.0");
  });
  it("fails when a development-only licence is reached from production", () => {
    expect(check((x) => Object.assign(x.components["app-lib"], { license: "MPL-2.0" })).problems.join()).toContain("development tools only");
  });
  it("fails when a component listed as dev-only is now reached from production", () => {
    expect(check((x) => Object.assign(x.components["@s/shared"], { scope: "dev" })).problems.join()).toContain("listed as dev-only");
  });
  it("reports list entries that left the lockfile without failing", () => {
    const r = check((x) => Object.assign(x.components, { gone: entry("MIT", "dev") }));
    expect(r.problems).toEqual([]);
    expect(r.stale).toEqual(["gone"]);
  });
  it("installed licences: a changed licence and an unlisted package fail", () => {
    const raw = JSON.stringify({ "GPL-3.0-only": [{ name: "app-lib", versions: ["1.0.0"] }], MIT: [{ name: "stranger", versions: ["1.0.0"] }] });
    const p = checkInstalled(goodList(), raw);
    expect(p).toHaveLength(2);
    const perVersion = JSON.stringify({ ISC: [{ name: "app-lib", versions: ["1.0.0"] }] });
    expect(checkInstalled({ components: { "app-lib": { license: "MIT", perVersion: { "1.0.0": "MIT", "2.0.0": "ISC" } } } }, perVersion)).toHaveLength(1);
    expect(p.join()).toContain("is GPL-3.0-only");
    expect(p.join()).toContain("installed but not on the list: stranger");
  });
});

describe("the real list against the real lockfile", () => {
  it("every lockfile package is listed with an allowed licence for its scope", () => {
    expect(checkComponents(list, lock).problems).toEqual([]);
  });
  it("lists every status honestly: nothing is called allowed without a licence read from the package or the registry", () => {
    const comps = Object.values(list.components) as { status: string; basis: string; source?: string }[];
    expect(comps.filter((c) => c.status === "allowed" && c.basis !== "installed" && c.basis !== "registry")).toEqual([]);
    expect(comps.filter((c) => c.basis === "registry" && !c.source)).toEqual([]);
    expect(comps.filter((c) => c.basis.startsWith("sibling:") && c.status === "allowed")).toEqual([]);
  });
  it("the unknown counts only fall: written ceiling equals the live count and is within the script's maximum", () => {
    expect(checkUnknownCeilings(list)).toEqual([]);
    const comps = Object.values(list.components) as { status: string }[];
    expect(comps.filter((c) => c.status === "unknown").length).toBeLessThanOrEqual(MAX_UNKNOWN_COMPONENTS);
    expect(list.assets.filter((a: { status: string }) => a.status === "unknown").length).toBeLessThanOrEqual(MAX_UNKNOWN_ASSETS);
    // the maxima are pinned here too, so raising one needs a change in two files that a reviewer sees
    expect([MAX_UNKNOWN_COMPONENTS, MAX_UNKNOWN_ASSETS]).toEqual([0, 5]);
  });
  it("every platform variant that the lockfile brings has its licence from the registry entry of the locked version", () => {
    const registry = Object.entries(list.components).filter(([, c]) => (c as { basis: string }).basis === "registry");
    expect(registry.length).toBe(160);
    for (const [name, c] of registry) expect((c as { source: string }).source, name).toContain("integrity equals the lockfile hash");
  });
  it("assets (fonts, images, audio, 3D) are listed, and none with an unknown origin is called allowed", () => {
    expect(list.assets.length).toBeGreaterThan(10);
    for (const a of list.assets) {
      expect(["allowed", "needs-notice", "needs-decision", "unknown"]).toContain(a.status);
      if (a.license === "unknown" || a.license === "missing") expect(a.status).not.toBe("allowed");
    }
  });
});

describe("exception list", () => {
  it("every exception has reason, owner, date and a review date that has not passed", () => {
    expect(checkExceptions(list, today)).toEqual([]);
  });
  it("fails an exception without owner, with a bad date, or after its review date", () => {
    const base = { id: "E1", kind: "advisory", subject: "s", reason: "r", owner: "o", date: "2026-01-01", reviewBy: "2027-01-31", source: "f:1" };
    expect(checkExceptions({ exceptions: [base] }, "2026-12-22")).toEqual([]);
    expect(checkExceptions({ exceptions: [{ ...base, owner: "" }] }, "2026-12-22").join()).toContain("missing owner");
    expect(checkExceptions({ exceptions: [{ ...base, reviewBy: "soon" }] }, "2026-12-22").join()).toContain("YYYY-MM-DD");
    expect(checkExceptions({ exceptions: [{ ...base, reviewBy: undefined }] }, "2026-12-22").join()).toContain("missing reviewBy");
    expect(checkExceptions({ exceptions: [base] }, "2027-02-01").join()).toContain("has passed");
    expect(checkExceptions({ exceptions: [base, base] }, "2026-12-22").join()).toContain("duplicate id");
  });
  const subjects = (kind: string) => (list.exceptions as { kind: string; subject: string }[]).filter((e) => e.kind === kind).map((e) => e.subject);
  it("every .gitleaksignore fingerprint has an exception", () => {
    const fps = read(".gitleaksignore").split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(fps.length).toBeGreaterThan(0);
    for (const fp of fps) expect(subjects("history-scan"), fp).toContain(fp);
  });
  it("the audit gate's accepted advisory has an exception", () => {
    const id = /BRACES_ID = '([^']+)'/.exec(read(".github/ci/audit_gate.py"))?.[1];
    expect(id).toBeTruthy();
    expect(subjects("advisory").some((s) => s.includes(id as string))).toBe(true);
  });
  it("every OSV ignore entry (the file does not exist today) has an exception", () => {
    const f = path.join(ROOT, "osv-scanner.toml");
    if (!existsSync(f)) return;
    for (const m of readFileSync(f, "utf8").matchAll(/^\s*id\s*=\s*"([^"]+)"/gm)) expect(subjects("advisory").some((s) => s.includes(m[1])), m[1]).toBe(true);
  });
  it("every licence exception of the report script has an exception", () => {
    for (const a of ALLOWED_OUTSIDE_PERMISSIVE as { name: string | RegExp; license: string }[]) {
      const key = typeof a.name === "string" ? a.name : a.name.source.includes("sharp-libvips") ? "sharp-libvips" : a.name.source;
      expect(subjects("licence").some((s) => s.includes(key) && s.includes(a.license)), key).toBe(true);
    }
  });
  it("every pnpm override and patch has an exception", () => {
    const pnpm = JSON.parse(read("package.json")).pnpm;
    for (const [k, v] of Object.entries(pnpm.overrides)) expect(subjects("override"), k).toContain(`pnpm override ${k} -> ${v}`);
    for (const k of Object.keys(pnpm.patchedDependencies)) expect(subjects("override"), k).toContain(`patchedDependencies ${k}`);
  });
});

describe("personal addresses in new commits (WEB-085)", () => {
  const nr = "1+x@users.noreply.github.com";
  it("accepts only GitHub no-reply addresses", () => {
    expect(checkAuthors([`${nr}\t${nr}`, `${nr}\tnoreply@github.com`, ""])).toEqual([]);
    expect(checkAuthors([`${nr}\t${nr}`, `someone@example.com\t${nr}`])).toEqual([expect.stringContaining("commit 2")]);
    expect(checkAuthors([`${nr}\tsomeone@example.com`])).toHaveLength(1);
  });
});

describe("no bot or schedule can deploy or publish", () => {
  const wfDir = path.join(ROOT, ".github/workflows");
  const files = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f));
  const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (t: string) => Record<string, unknown> };
  const strip = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const ALLOWED_TRIGGERS = ["pull_request", "push", "schedule", "workflow_dispatch"];

  it("no dependency-bot configuration exists (Dependabot, Renovate)", () => {
    const names = ["dependabot.yml", "dependabot.yaml"].map((f) => path.join(ROOT, ".github", f));
    for (const n of [...names, ...["renovate.json", "renovate.json5", ".renovaterc", ".renovaterc.json", ".github/renovate.json", ".github/renovate.json5"].map((f) => path.join(ROOT, f))]) expect(existsSync(n), n).toBe(false);
    expect(JSON.parse(read("package.json")).renovate).toBeUndefined();
  });
  it("workflows use only the four reviewed triggers; push only on main", () => {
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const doc = parse(read(`.github/workflows/${f}`)) as { on: Record<string, unknown> };
      const on = doc.on;
      for (const t of Object.keys(on)) expect(ALLOWED_TRIGGERS, `${f}: ${t}`).toContain(t);
      if (on.push) expect(on.push, `${f}: push is main branch only, nothing else`).toEqual({ branches: ["main"] });
    }
  });
  it("only a person can start a deploy: nothing writes to the repository, publishes or calls a deploy interface", () => {
    const banned: [RegExp, string][] = [
      [/git\s+(-\S+\s+\S+\s+)*push/, "git push"],
      [/api\.github\.com/, "direct GitHub API call"],
      [/netlify-cli|\bntl\s/i, "netlify CLI"],
      [/\bgh\s+(pr|release|workflow|api)\b/, "gh pr/release/workflow/api"],
      [/netlify\s+(deploy|api|build)/i, "netlify deploy"],
      [/api\.netlify\.com|build_hooks|hooks\.netlify/i, "netlify API or build hook"],
      [/wrangler(\s+\S+)*\s+(deploy|publish|versions|pages|rollback)/i, "wrangler deploy"],
      [/pnpm\s+(publish|release)|npm\s+publish/, "package publish"],
      [/pull_request_target|workflow_run|repository_dispatch/, "privileged trigger"],
      [/:\s*["']?write(-all)?["']?\s*$/m, "write permission (any scope, any quoting)"],
      [/permissions:\s*["']?write-all/, "write-all"],
    ];
    for (const f of files) {
      const text = strip(read(`.github/workflows/${f}`));
      for (const [re, what] of banned) expect(re.test(text), `${f}: ${what}`).toBe(false);
    }
  });
  it("only reviewed actions are used, no reusable workflow from elsewhere, and every workflow sets permissions", () => {
    const REVIEWED = ["actions/checkout", "actions/download-artifact", "actions/setup-node", "actions/upload-artifact", "pnpm/action-setup"];
    for (const f of files) {
      const text = strip(read(`.github/workflows/${f}`));
      for (const m of text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) expect(REVIEWED, `${f}: ${m[1]}`).toContain(m[1].split("@")[0]);
      expect(text, `${f}: top-level permissions`).toMatch(/^permissions:/m);
    }
  });
  it("scheduled workflows are read-only and never trigger a build", () => {
    const scheduled = files.filter((f) => (parse(read(`.github/workflows/${f}`)) as { on: Record<string, unknown> }).on.schedule);
    expect(scheduled.sort()).toEqual(["job-heartbeat.yml", "mail-drain.yml", "renewal-watch.yml", "store-readback.yml"]);
    for (const f of scheduled) expect(strip(read(`.github/workflows/${f}`))).not.toMatch(/netlify|wrangler|release:/i);
  });
  it("Netlify builds production only on an explicit release line or tag, so a bot commit cannot publish", () => {
    expect(read("netlify.toml")).toMatch(/ignore\s*=\s*"sh \.github\/netlify\/ignore-build\.sh"/);
    const sh = read(".github/netlify/ignore-build.sh");
    expect(sh).toContain("grep -q '^release:'");
    expect(sh).toMatch(/exit 0\s*$/);
  });
});
