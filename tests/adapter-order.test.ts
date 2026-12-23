import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/* YL-084: patches/@opennextjs__cloudflare@1.21.1.patch. The adapter's `await glob(...)` answers in the order in which its reads end, so
   two builds of one commit held the same manifests in another order. The installed adapter must write one order, whatever the listing. */

const root = path.resolve(import.meta.dirname, "..");
const adapter = realpathSync(path.join(root, "node_modules/@opennextjs/cloudflare"));
const PLACE = "dist/cli/build/patches/plugins/load-manifest.js";
let dir: string;

/** Runs the installed step once per order; `glob` still reads the real folder, only its answer is put into another order. */
const PROGRAM = `
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const [place, next, outputDir, unpatched] = process.argv.slice(1);
const real = pathToFileURL(createRequire(place).resolve("glob")).href;
globalThis.order = (list) => list;
registerHooks({
  resolve: (name, context, go) => (name === "glob" && context.parentURL?.endsWith("/load-manifest.js") ? { url: "shuffled:glob", shortCircuit: true } : go(name, context)),
  load(url, context, go) {
    if (url === "shuffled:glob") return { format: "module", shortCircuit: true, source: \`import * as g from "\${real}"; export const glob = async (...a) => globalThis.order((await g.glob(...a)).sort());\` };
    const loaded = go(url, context);
    if (!unpatched || !url.endsWith("/load-manifest.js")) return loaded;
    return { ...loaded, source: String(loaded.source).replace(/^ +manifest(?:s|Paths)\\.sort\\(\\);$/gm, "") };
  },
});
const { inlineLoadManifest } = await import(pathToFileURL(place).href);
let step;
inlineLoadManifest({ updateContent: (_name, [{ callback }]) => { step = callback; } }, { outputDir, monorepoRoot: "/x", appPath: "/x", appBuildOutputPath: "/x" });
const answers = [];
for (const order of [(l) => l, (l) => l.reverse(), (l) => [...l.slice(3), ...l.slice(0, 3)], (l) => l.sort((a, b) => createHash("sha1").update(a).digest("hex") < createHash("sha1").update(b).digest("hex") ? -1 : 1)]) {
  globalThis.order = order;
  answers.push(await step({ contents: readFileSync(next, "utf8"), path: next }));
}
console.log(JSON.stringify(answers));
`;

function answers(unpatched = false): string[] {
  const next = createRequire(path.join(root, "package.json")).resolve("next/dist/server/load-manifest.external.js");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", PROGRAM, path.join(adapter, PLACE), next, dir, ...(unpatched ? ["1"] : [])], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(r.stderr.slice(-2000));
  return JSON.parse(r.stdout) as string[];
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "yl084-order-"));
  const next = path.join(dir, "server-functions/default/.next");
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(next, file)), { recursive: true });
    writeFileSync(path.join(next, file), text);
  };
  for (const name of ["build", "routes", "prerender", "server/pages", "server/app-paths"]) put(`${name}-manifest.json`, JSON.stringify({ name }));
  // Names of one length, as api/health/deep and api/health/jobs are: the adapter orders by length only.
  for (const [i, name] of ["deep", "jobs", "live", "mail"].entries()) {
    const chunks = [`/_next/static/chunks/${name}-0123456789.js`, `/_next/static/chunks/shared-${i % 2}-0123456789.js`];
    const entry = (kind: string) => `(globalThis.__RSC_MANIFEST ??= {})["/${name}/${kind}"] = {"clientModules":{"a":{"id":${i},"name":"*","chunks":${JSON.stringify(chunks)}}},"entryJSFiles":{}};`;
    put(`server/app/${name}/page_client-reference-manifest.js`, entry("page"));
    put(`server/app/${name}/route_client-reference-manifest.js`, entry("route"));
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the patched step of the adapter", () => {
  it("writes the same text for every order of the listing, with every manifest in it", () => {
    const [first, ...others] = answers();
    for (const name of ["deep", "jobs", "live", "mail"]) for (const kind of ["page", "route"]) expect(first).toContain(`server/app/${name}/${kind}_client-reference-manifest.js`);
    for (const name of ["build", "app-paths"]) expect(first).toContain(`/${name}-manifest.json`);
    for (const other of others) expect(other).toBe(first);
  }, 60_000);

  it("control: without the two sorted lines the order of the listing reaches the output", () => {
    expect(new Set(answers(true)).size).toBeGreaterThan(1);
  }, 60_000);

  it("the patch belongs to exactly the installed version", () => {
    const { version } = JSON.parse(readFileSync(path.join(adapter, "package.json"), "utf8")) as { version: string };
    const { dependencies, devDependencies, pnpm } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, unknown>>;
    expect({ ...dependencies, ...devDependencies }["@opennextjs/cloudflare"]).toBe(version);
    expect(pnpm.patchedDependencies).toHaveProperty([`@opennextjs/cloudflare@${version}`]);
    // pnpm stops the install for a patch that fits nothing or is used by nothing, unless it is told not to.
    for (const word of ["allowUnusedPatches", "allowNonAppliedPatches", "ignorePatchFailures"]) expect(pnpm, word).not.toHaveProperty(word);
  });
});

describe("the steps beside it", () => {
  const aws = path.dirname(path.dirname(createRequire(path.join(adapter, PLACE)).resolve("@opennextjs/aws/build/helper.js")));
  const code = (at: string) => readdirSync(at, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(path.join(at, f), "utf8")] as const);

  it("no other step of the build lists files by reads that run at the same time", () => {
    const files = [...code(path.join(adapter, "dist")), ...code(aws)];
    expect(files.length).toBeGreaterThan(150);
    // Listings that wait for each other (`readdirSync`, `globSync`, and `traverseFiles` made of them) are fixed; the next test holds that.
    const found = files.flatMap(([f, text]) => [...text.matchAll(/\b(?:glob|readdir|opendir|opendirSync|glob(?:Stream|Iterate)\w*)\(/g)].map(() => f));
    // minimize-js.js runs only with `minify` on the server function, which open-next.config.ts does not ask for.
    expect(found).toEqual(["cli/build/patches/plugins/load-manifest.js", "cli/build/patches/plugins/load-manifest.js", "minimize-js.js"]);
    expect(readFileSync(path.join(root, "open-next.config.ts"), "utf8")).not.toMatch(/\bminify\b/);
  });

  it("a listing that waits comes in one order, however the files were made", () => {
    const names = Array.from({ length: 300 }, (_, i) => `f${((i * 7919) % 300).toString(36)}.js`);
    const at = mkdtempSync(path.join(tmpdir(), "yl084-names-"));
    try {
      for (const name of names) writeFileSync(path.join(at, name), "");
      expect(readdirSync(at)).toEqual([...names].sort());
    } finally { rmSync(at, { recursive: true, force: true }); }
  });
});
