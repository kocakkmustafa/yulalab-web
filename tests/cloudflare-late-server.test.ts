import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LATE, LATE_SETTINGS, lateServerProblems, NEW_MODULES_SINCE, SIZE_LIMITS, takeTextsOut, uploadSize, writeLateServer, writeSampleServer,
} from "../scripts/cloudflare-late-server.mjs";
import { checkConfig, readProfile } from "../scripts/cloudflare-profile.mjs";

// YL-093: the server part of the Worker is read with the first request that needs it, not at every start.
// The same on a real build: `cloudflare-late-server.mjs size preview` and the local Worker checks of CI.
const root = path.resolve(__dirname, "..");
const SERVER = ".open-next/server-functions/default";
const SETTINGS = { compatibility_date: "2026-12-01", compatibility_flags: [] };
const same = (_root: string, code: string) => code;
let dir: string;
const at = (file: string) => path.join(dir, file);
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "yl093-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const words = { hi: "इस संस्करण में ".repeat(900), quote: "it's \"so\" `here` ${x} \\ \n " };
const json = JSON.stringify(words);
const single = `'${json.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const double = JSON.stringify(json);
const backtick = `\`${json.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;

describe("language texts taken out of the code", () => {
  it.each([["single quotes", single], ["double quotes", double], ["backticks", backtick]])("%s: the text comes out letter by letter", (_name, literal) => {
    const { code, texts, places } = takeTextsOut(`a=>{a.exports=JSON.parse(${literal})},7`);
    const [[name, text]] = [...texts];
    expect(places).toEqual([name]);
    expect(JSON.parse(text)).toEqual(words);
    expect(code).toBe(`a=>{a.exports=JSON.parse(__yulaLateText("./${name}"))},7`);
  });

  it("keeps a text that stands twice once, and leaves short ones and other code alone", () => {
    const short = `c.exports=JSON.parse('{"a":1}');d=JSON.parse(${single})`;
    const { code, texts, places } = takeTextsOut(`a.exports=JSON.parse(${single});b.exports=JSON.parse(${double});${short}`);
    expect([texts.size, places.length]).toEqual([1, 2]);
    expect(code.endsWith(short)).toBe(true);
  });

  it("stops at a text that is no JSON", () => {
    expect(() => takeTextsOut(`a.exports=JSON.parse('${"x".repeat(20_000)}')`)).toThrow(SyntaxError);
  });
});

describe("the server part of a build", () => {
  beforeEach(() => put(`${SERVER}/.next/BUILD_ID`, "b1\n"));
  const code = `export const handler=()=>"b1";a.exports=JSON.parse(${single});b.exports=JSON.parse(${single})`;

  it("becomes a module of its own; what is read at the start only names it", () => {
    put(`${SERVER}/handler.mjs`, code);
    expect(writeLateServer(dir, SETTINGS, same)).toMatchObject({ texts: 1, places: 2 });
    const front = readFileSync(at(`${SERVER}/handler.mjs`), "utf8");
    expect(front).toContain('await import("./late/server.mjs")');
    expect(front).not.toMatch(/^import /m); // a plain import would be read at the start again
    expect(front.length).toBeLessThan(500);
    expect(lateServerProblems(at(".open-next"))).toEqual([]);
  });

  it("stands behind the ready answers of YL-091 when the build has them", () => {
    put(`${SERVER}/handler.mjs`, "the answer in front");
    put(`${SERVER}/next-handler.mjs`, code);
    writeLateServer(dir, SETTINGS, same);
    expect(readFileSync(at(`${SERVER}/handler.mjs`), "utf8")).toBe("the answer in front");
    expect(readFileSync(at(`${SERVER}/next-handler.mjs`), "utf8")).toContain("late/server.mjs");
    expect(lateServerProblems(at(".open-next"))).toEqual([]);
  });

  it("stops when two texts changed places on the way through wrangler", () => {
    const other = JSON.stringify(JSON.stringify({ x: "y".repeat(12_000) }));
    put(`${SERVER}/handler.mjs`, `export const handler=1;a.exports=JSON.parse(${single});b.exports=JSON.parse(${other})`);
    const swap = (_r: string, c: string) => { const [a, b] = c.match(/[0-9a-f]{16}\.txt/g)!; return c.replace(a, "#").replace(b, a).replace("#", b); };
    expect(() => writeLateServer(dir, SETTINGS, swap)).toThrow(/their order changed/);
  });

  it.each([
    ["no build", null, same, /no server part/],
    ["no text in the known form: Next or OpenNext writes them in another way", "export const handler=1", same, /another way now/],
    ["a text lost on the way through wrangler", code, (_r: string, c: string) => c.replace(/b\.exports.*/, ""), /asks for 1 texts, 2 were taken out/],
    ["a server part without its handler", code, (_r: string, c: string) => c.replace("const handler", "const other"), /no handler any more/],
  ])("stops: %s", (_name, text, bundle, message) => {
    if (text !== null) put(`${SERVER}/handler.mjs`, text);
    expect(() => writeLateServer(dir, SETTINGS, bundle)).toThrow(message);
    if (text !== null) expect(readFileSync(at(`${SERVER}/handler.mjs`), "utf8")).toBe(text);
  });

  it("does not take a build apart twice", () => {
    writeSampleServer(dir);
    expect(() => writeLateServer(dir, SETTINGS, same)).toThrow(/already taken apart/);
  });
});

describe("the deploy guard", () => {
  const late = `.open-next/${LATE}`;
  beforeEach(() => { writeSampleServer(dir); });
  const problems = () => lateServerProblems(at(".open-next")).join("\n");
  const text = () => readdirSync(at(late)).find((f) => f.endsWith(".txt"))!;

  it("lets the sample through", () => expect(problems()).toBe(""));

  it("refuses a server part that is read at every start, or none", () => {
    put(`${SERVER}/handler.mjs`, "export const handler = 1;");
    expect(problems()).toMatch(/read at every start/);
    rmSync(at(`${SERVER}/handler.mjs`));
    expect(problems()).toMatch(/read at every start/);
  });

  it("refuses the server part of another build, and a build without a name", () => {
    put(`${SERVER}/.next/BUILD_ID`, "another");
    expect(problems()).toMatch(/not the server part of this build/);
    rmSync(at(`${SERVER}/.next/BUILD_ID`));
    expect(problems()).toMatch(/not the server part of this build/);
  });

  it("refuses a second folder of that name, which the pattern of the profile would upload too", () => {
    mkdirSync(at(`${SERVER}/node_modules/x/late`), { recursive: true });
    expect(problems()).toContain("node_modules/x/late");
  });

  it("refuses a missing server module, a missing, changed or additional text", () => {
    const name = text();
    const before = readFileSync(at(`${late}/${name}`), "utf8");
    put(`${late}/${name}`, `${before} `);
    expect(problems()).toContain(name);
    rmSync(at(`${late}/${name}`));
    expect(problems()).toContain(name);
    put(`${late}/${name}`, before);
    put(`${late}/more.txt`, "x");
    expect(problems()).toContain("more.txt");
    rmSync(at(`${late}/more.txt`));
    expect(problems()).toBe("");
    rmSync(at(`${late}/server.mjs`));
    expect(problems()).toMatch(/read at every start/);
  });
});

describe.each(["preview", "production"] as const)("the %s profile", (profile) => {
  const config = readProfile(root, profile);
  const said = (change: object) => checkConfig(profile, { ...config, ...change }).join("\n");

  it("uploads the late files beside the Worker", () => {
    expect(config).toMatchObject(LATE_SETTINGS);
    expect(said({})).toBe("");
  });

  it.each(Object.keys(LATE_SETTINGS))("is refused without %s", (key) => expect(said({ [key]: undefined })).toContain(`"${key}" must be`));

  it("is refused with a day or a flag that brings back the old way of loading modules", () => {
    expect(said({ compatibility_date: "2026-11-16" })).toContain(NEW_MODULES_SINCE);
    expect(said({ compatibility_date: undefined })).toContain(NEW_MODULES_SINCE);
    expect(said({ compatibility_flags: ["nodejs_compat", "legacy_module_registry"] })).toContain(NEW_MODULES_SINCE);
  });
});

describe("the size of the upload", () => {
  const limits = { start: 10, all: 30 };
  const upload = (start: number, server: number) => {
    put("cloudflare-worker.js", "x".repeat(start));
    put("cloudflare-worker.js.map", "x".repeat(99));
    put("README.md", "x".repeat(99));
    if (server) put("late/server.mjs", "x".repeat(server));
    return uploadSize(dir, limits);
  };

  it("counts what is uploaded, not the map", () => expect(upload(10, 20)).toEqual({ start: 10, all: 30, problems: [] }));

  it("says what grew, by how much and what to do", () => {
    expect(upload(11, 19).problems).toEqual([expect.stringMatching(/read at every start.* 11 bytes, 1 more than the 10 allowed.*load the new part late/)]);
    expect(upload(10, 21).problems).toEqual([expect.stringMatching(/whole Worker weighs 31 bytes, 1 more/)]);
  });

  it("is red when the server part is no module of its own", () => expect(upload(5, 0).problems).toEqual([expect.stringMatching(/no late server part/)]));

  const ci = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  it("a job of its own is red unless the size was measured and is small enough; the job that measures only reports", () => {
    const job = ci.slice(ci.indexOf("\n  worker-size:\n"), ci.indexOf("\n  measurement-e2e:\n"));
    expect(job).toContain("needs: [worker-boundary]");
    expect(job).not.toContain("continue-on-error");
    expect(ci).toContain("      size: ${{ steps.size.outcome }}\n");
    const script = /run: \|\n([^]*?)(?=\n {4}- name:|$)/.exec(job)![1].replace(/^ {8}/gm, "");
    const run = (SIZE: string) => spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { PATH: process.env.PATH, SIZE } as unknown as NodeJS.ProcessEnv });
    expect(run("success").status).toBe(0);
    expect(run("failure")).toMatchObject({ status: 1, stdout: expect.stringContaining("too large") });
    for (const none of ["skipped", "cancelled", ""]) expect(run(none)).toMatchObject({ status: 1, stdout: expect.stringContaining("not measured") });
  });

  it("the same job is red unless the look that goes out keeps its byte budget (YL-104)", () => {
    const job = ci.slice(ci.indexOf("\n  worker-size:\n"), ci.indexOf("\n  measurement-e2e:\n"));
    expect(ci).toContain("      budget: ${{ steps.budget.outcome }}\n");
    expect(ci).toMatch(/\n {6}id: budget\n(?: {6}.*\n)* {6}run: pnpm budget:js\n/);
    const step = job.slice(job.indexOf("byte budget (YL-104)"));
    expect(step).toContain("if: ${{ !cancelled() }}");
    expect(step).toContain("BUDGET: ${{ needs.worker-boundary.outputs.budget }}");
    const script = /run: \|\n([^]*)$/.exec(step)![1].replace(/^ {8}/gm, "");
    const run = (BUDGET: string) => spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { PATH: process.env.PATH, BUDGET } as unknown as NodeJS.ProcessEnv });
    expect(run("success").status).toBe(0);
    for (const bad of ["failure", "skipped", "cancelled", ""]) expect(run(bad)).toMatchObject({ status: 1, stdout: expect.stringContaining("::error::") });
  });

  it("CI asks for it on the real build, after the build and before the checks", () => {
    const steps = ["pnpm cf:build", "scripts/cloudflare-late-server.mjs size preview", "scripts/cloudflare-boundary.mjs local"].map((s) => ci.indexOf(s));
    expect(steps.every((n, i) => n > (steps[i - 1] ?? 0))).toBe(true);
  });

  // Run as the build runs it: this file and the profiles import each other, and a wait at the top level never ended (exit 13).
  it("runs as a command of its own", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/cloudflare-late-server.mjs", ...args], { cwd: root, encoding: "utf8" });
    expect(run()).toMatchObject({ status: 2, stderr: expect.stringMatching(/^usage: /) });
    expect(run("split", "elsewhere").status).toBe(2);
  });

  it("the start stays far under what it was, 19.6 MB", () => expect(SIZE_LIMITS.start).toBeLessThan(1_000_000));
});
