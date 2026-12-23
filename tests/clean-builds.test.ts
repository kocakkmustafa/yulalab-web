import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compare, drawnValues, NAMED, prove, strip } from "../scripts/ops/clean-builds.mjs";

/* YL-084: two outputs of one commit are the same, apart from a closed list of values; anything else is found and named. */

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "yl084-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const NEXT = "server-functions/default/.next";
const FACTS = { commit: "a".repeat(40), profile: "p", lockfile: "l", node: "v26", machine: "linux x64" };
const put = (at: string, name: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(at, name)), { recursive: true });
  writeFileSync(path.join(at, name), text);
};

/** A small output in the shape of a real one. `n` changes every value that a build draws, and nothing else. */
function output(name: string, n: string) {
  const at = path.join(dir, name);
  const drawn = (what: string) => createHash("sha256").update(what + n).digest("hex");
  const id = `${n}Build-id_of21letters0`.slice(0, 21);
  const [preview, signing, encryption, action] = [drawn("p").slice(0, 32), drawn("s"), drawn("e"), `${drawn("a").slice(0, 43)}=`];
  put(at, `${NEXT}/BUILD_ID`, id);
  put(at, `${NEXT}/prerender-manifest.json`, JSON.stringify({ preview: { previewModeId: preview, previewModeSigningKey: signing, previewModeEncryptionKey: encryption } }));
  put(at, `${NEXT}/server/server-reference-manifest.json`, JSON.stringify({ node: {}, encryptionKey: action }));
  put(at, "server-functions/default/handler.mjs", `const a="${id}",b='${preview}${signing}${encryption}',c="${action}";`);
  put(at, "cloudflare/init.js", `Object.assign(globalThis, { __BUILD_TIMESTAMP_MS__: 176000000000${n}, x: 1 });`);
  put(at, `cache/${id}/route-cache/APP_ROUTE/${"0".repeat(64)}/$/version.json.cache`, `{"body":"{\\"builtAt\\":\\"2026-12-23T01:02:03.00${n}Z\\"}"}`);
  put(at, "assets/version.json", `{"builtAt":"2026-12-23T01:02:03.00${n}Z"}`);
  put(at, `assets/_next/static/${id}/_buildManifest.js`, "self.x=1");
  put(at, "assets/en.html", `<html><script src="/_next/static/${id}/_buildManifest.js"></script></html>`);
  put(at, "assets/a.png", Buffer.from([0, 255, 128, 200, 10]));
  mkdirSync(path.join(at, "server-functions/default/node_modules"), { recursive: true });
  symlinkSync("../.next/BUILD_ID", path.join(at, "server-functions/default/node_modules/link"));
  return at;
}
const stripped = (n: string, facts = FACTS, change: (at: string) => void = () => undefined) => {
  const at = output(`raw${n}`, n);
  change(at);
  strip(at, path.join(dir, n), facts);
  return path.join(dir, n);
};

describe("two outputs of one commit", () => {
  it("are the same when only the named values differ, and no drawn value is left in the copy", () => {
    const [a, b] = [stripped("1"), stripped("2")];
    expect(compare(a, b)).toMatchObject({ problems: [], files: 11 - 1, links: 1 });
    const all = readFileSync(path.join(a, "tree/server-functions/default/handler.mjs"), "latin1");
    for (const { value } of drawnValues(path.join(dir, "raw1"))) expect(all).not.toContain(value);
    expect(all).toBe(`const a="<build id>",b='<preview id><preview signing key><preview encryption key>',c="<action key>";`);
    expect(readFileSync(path.join(a, "tree/assets/a.png"))).toEqual(Buffer.from([0, 255, 128, 200, 10]));
    expect(readFileSync(path.join(a, "facts.json"), "utf8")).not.toContain(drawnValues(path.join(dir, "raw1"))[0].value);
  });

  it("are different by a changed byte, a missing file, a file more and another link, each named", () => {
    const a = stripped("1");
    const b = stripped("2", FACTS, (at) => {
      put(at, "assets/a.png", Buffer.from([0, 255, 129, 200, 10]));
      unlinkSync(path.join(at, "assets/en.html"));
      put(at, "assets/new.js", "x");
      unlinkSync(path.join(at, "server-functions/default/node_modules/link"));
      symlinkSync("../handler.mjs", path.join(at, "server-functions/default/node_modules/link"));
    });
    expect(compare(a, b).problems).toEqual([
      expect.stringMatching(/^different: assets\/a\.png \(size 5 and 5, first at byte 2/),
      "only in the first: assets/en.html",
      "only in the second: assets/new.js",
      "different: server-functions/default/node_modules/link",
    ]);
  });

  it("the same parts in another order are a difference", () => {
    const a = stripped("1", FACTS, (at) => put(at, "assets/x.js", "one;two;"));
    const b = stripped("2", FACTS, (at) => put(at, "assets/x.js", "two;one;"));
    expect(compare(a, b).problems).toEqual([expect.stringMatching(/^different: assets\/x\.js \(size 8 and 8/)]);
  });

  it("a time or a drawn-looking value in any other place is a difference", () => {
    const a = stripped("1", FACTS, (at) => put(at, "assets/x.js", 'var t="2026-12-23T01:02:03.001Z"'));
    const b = stripped("2", FACTS, (at) => put(at, "assets/x.js", 'var t="2026-12-23T01:02:03.002Z"'));
    expect(compare(a, b).problems).toEqual([expect.stringMatching(/^different: assets\/x\.js/)]);
  });

  it.each(["commit", "profile", "lockfile", "node", "machine"])("are not comparable when %s differs or is unknown", (key) => {
    const [a, b, c] = [stripped("1"), stripped("2", { ...FACTS, [key]: "other" }), stripped("3", { ...FACTS, [key]: "" })];
    expect(compare(a, b).problems).toEqual([expect.stringContaining(`not comparable: ${key}`)]);
    expect(compare(c, c).problems).toContainEqual(expect.stringContaining(`not comparable: ${key}`));
  });

  it("one build given twice proves nothing, and nor do two empty ones", () => {
    const a = stripped("1");
    cpSync(a, path.join(dir, "again"), { recursive: true, verbatimSymlinks: true });
    expect(compare(a, path.join(dir, "again")).problems).toEqual([expect.stringMatching(/one build given twice/)]);
    const empty = (n: string) => { put(path.join(dir, n), "facts.json", JSON.stringify({ ...FACTS, drawn: n })); mkdirSync(path.join(dir, n, "tree")); return path.join(dir, n); };
    expect(compare(empty("e1"), empty("e2")).problems).toEqual([expect.stringMatching(/empty/)]);
  });
});

describe("the closed list", () => {
  it.each([
    ["the build id is gone", (at: string) => put(at, `${NEXT}/BUILD_ID`, ""), /build id: .* known form/],
    ["a key is short, so taking it out would blank other text", (at: string) => put(at, `${NEXT}/server/server-reference-manifest.json`, '{"encryptionKey":"a"}'), /action key: .* known form/],
    ["the file of the keys is gone", (at: string) => unlinkSync(path.join(at, `${NEXT}/prerender-manifest.json`)), /preview id: .* could not be read/],
    ["the Worker holds no time", (at: string) => put(at, "cloudflare/init.js", "x"), /build time of the Worker: not found once/],
    ["the Worker holds two times", (at: string) => put(at, "cloudflare/init.js", "__BUILD_TIMESTAMP_MS__: 1760000000001, __BUILD_TIMESTAMP_MS__: 1760000000001"), /not found once/],
  ])("is out of date when %s: refused", (_name, change, message) => {
    const at = output("raw", "1");
    change(at);
    expect(() => strip(at, path.join(dir, "out"), FACTS)).toThrow(message);
  });

  it("names a cause for every value", () => {
    expect(NAMED).toHaveLength(7); // A new line is a reviewed change, and docs/operations/final-candidate.md says why it stays.
    for (const n of NAMED) expect(n.cause.length).toBeGreaterThan(5);
  });

  it("refuses a link that leaves the output, and a folder that is there already", () => {
    const at = output("raw", "1");
    expect(() => strip(at, dir, FACTS)).toThrow(/exists already/);
    symlinkSync("../../elsewhere", path.join(at, "assets/link"));
    expect(() => strip(at, path.join(dir, "out"), FACTS)).toThrow(/leaves the output/);
  });
});

it("the deliberate faults are found, also in a pair that differs already, and everything is taken back", () => {
  const [a, b] = [stripped("1"), stripped("2")];
  expect(prove(a, b)).toEqual([]);
  expect(compare(a, b).problems).toEqual([]);
  expect(existsSync(path.join(b, "away"))).toBe(false);
  // The pair differs in the server file, a page and a file more: the faults go into others.
  put(b, "tree/assets/new.js", "x");
  put(b, "tree/assets/en.html", "x");
  put(b, "tree/server-functions/default/handler.mjs", "x");
  expect(prove(a, b)).toEqual([expect.stringMatching(/^no page or no server file that is the same/)]);
  for (const at of [a, b]) for (const f of ["assets/other.html", "server-functions/default/index.mjs"]) put(at, `tree/${f}`, "the same");
  const before = compare(a, b).problems;
  expect(before).toHaveLength(3);
  expect(prove(a, b)).toEqual([]);
  expect(compare(a, b).problems).toEqual(before);
});

describe("clean-builds.yml", () => {
  const { parse } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
  const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../.github/workflows", file), "utf8");
  const text = read("clean-builds.yml");
  type Step = { name: string; run?: string; uses?: string; with?: Record<string, unknown>; if?: string };
  const workflow = parse(text) as { on: Record<string, { paths?: string[] } | null>; permissions: unknown; jobs: Record<string, { needs?: string; if?: string; permissions?: unknown; strategy?: { matrix: unknown }; steps: Step[] }> };
  const jobs = Object.values(workflow.jobs);
  const steps = jobs.flatMap((j) => j.steps);

  it("reads only, holds no secret, uses no cache and publishes nothing", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch", "pull_request"]);
    // No field for a commit: a run about another commit than the one GitHub files it under would be read as that one's result.
    expect(workflow.on.workflow_dispatch).toBeNull();
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const job of jobs) expect([job.permissions, job.if]).toEqual([undefined, undefined]);
    for (const step of steps) expect(step.with?.cache).toBeUndefined();
    // One step has a condition: the proof also runs after a red comparison, and cannot make the job green again.
    expect(steps.filter((s) => s.if).map((s) => [s.name, s.if])).toEqual([["Deliberate differences are found", "${{ !cancelled() && steps.unpack.outcome == 'success' }}"]]);
    expect(text).not.toMatch(/secrets[.[]|github\.token|GITHUB_TOKEN|continue-on-error|wrangler|opennextjs/);
    expect(text.match(/persist-credentials: false/g)).toHaveLength(2);
  });

  it("puts no value of the event into a script", () => {
    for (const step of steps) expect(step.run ?? "").not.toContain("${{");
  });

  it("starts when one of its own files changes", () => {
    expect(workflow.on.pull_request!.paths).toEqual(expect.arrayContaining(["scripts/cloudflare-*.mjs", "patches/**"])); // They make the output.
    for (const file of workflow.on.pull_request!.paths!.filter((f) => !f.includes("*"))) expect(existsSync(path.resolve(import.meta.dirname, "..", file)), file).toBe(true);
    for (const [file] of text.matchAll(/scripts\/ops\/[\w-]+\.mjs/g)) expect(workflow.on.pull_request!.paths).toContain(file);
  });

  it("builds twice, checks the list, and hands over only the copy without the drawn values", () => {
    expect(workflow.jobs.output.strategy!.matrix).toEqual({ copy: ["first", "second"] });
    const runs = workflow.jobs.output.steps.map((s) => s.run ?? s.uses!);
    const at = (part: string) => runs.findIndex((r) => r.includes(part));
    const order = [at("clean-builds.mjs build"), at("release-list.mjs make"), at("extra.txt"), at("clean-builds.mjs strip"), at("upload-artifact")];
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(5);
    expect(steps.filter((s) => s.uses?.includes("upload-artifact")).map((s) => s.with!.path)).toEqual(["${{ runner.temp }}/output.tar.gz"]);
    expect(workflow.jobs.compare.needs).toBe("output");
    expect(workflow.jobs.compare.steps.slice(-2).map((s) => /clean-builds\.mjs (\w+)/.exec(s.run!)![1])).toEqual(["compare", "prove"]);
  });
});
