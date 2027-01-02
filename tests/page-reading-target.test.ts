import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { outsideRepository, readArguments, shorten } from "../scripts/ops/page-reading/run";
import { createRun } from "../scripts/ops/page-reading/sender";
import { STEPS } from "../scripts/ops/page-reading/limits";
import { localTarget, PUBLIC_ORIGIN, publicTarget, RefusedError, SENTENCE, type Target } from "../scripts/ops/page-reading/target";

/** Where the reading run may send. No test here sends anything to a public address. */
const person = { env: {}, isTerminal: true, ask: async () => SENTENCE };

describe("target of the page reading", () => {
  it("is this computer by default, with a port and no way to name an address", () => {
    expect(localTarget(3000)).toEqual({ origin: "http://127.0.0.1:3000", public: false });
    for (const port of [0, 80, 1023, 70_000, 3000.5, Number.NaN]) expect(() => localTarget(port)).toThrow(RefusedError);
    const out = ["--out", "x"];
    expect(readArguments(out)).toMatchObject({ port: 3000, public: false });
    for (const more of [["--url", "https://example.test"], ["--host", "example.test"], ["--target=example.test"], ["https://example.test"]]) {
      expect(() => readArguments([...out, ...more])).toThrow();
    }
    expect(() => readArguments([...out, "--public", "--port", "3000"])).toThrow(RefusedError);
  });

  it("refuses every target it did not make itself", () => {
    for (const origin of ["https://yulalab.com", "https://example.test", "http://127.0.0.1:3000"]) {
      expect(() => createRun({ origin, public: false } as Target)).toThrow(RefusedError);
    }
    expect(() => createRun({ ...localTarget(3000) })).toThrow(RefusedError);
  });

  it("gives the public site only to a person at a terminal who types the sentence", async () => {
    await expect(publicTarget(person)).resolves.toEqual({ origin: PUBLIC_ORIGIN, public: true });
    await expect(publicTarget({ ...person, isTerminal: false })).rejects.toThrow("no terminal");
    for (const typed of ["", "yes", `${SENTENCE} `, SENTENCE.toUpperCase()]) {
      await expect(publicTarget({ ...person, ask: async () => typed })).rejects.toThrow("sentence");
    }
  });

  it.each(["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "RUN_ID"])("never gives it while %s is set, and does not even ask", async (name) => {
    for (const value of ["true", "false", "0", ""]) {
      let asked = false;
      await expect(publicTarget({ ...person, env: { [name]: value }, ask: async () => { asked = true; return SENTENCE; } })).rejects.toThrow(name);
      expect(asked).toBe(false);
    }
  });

  // The commands started here get the wall of the load tool, so that nothing leaves this computer even if a check broke.
  const ROOT = path.resolve(import.meta.dirname, "..");
  const walledNode = (args: string[], input = "") => spawnSync(process.execPath, ["--require", path.join(ROOT, "scripts/ops/load/local-only.cjs"), ...args],
    { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv, input, encoding: "utf8", timeout: 30_000 });

  it("has a wall around the commands it starts", () => {
    // 192.0.2.1 is set aside for documentation (RFC 5737): nobody is there.
    const done = walledNode(["-e", "require('node:https').get('https://192.0.2.1/').on('error', (e) => console.log(e.message))"]);
    expect(done.stdout).toContain("only this computer");
  });

  it("refuses the command without a terminal before anything is sent", () => {
    const done = walledNode(["--import", "tsx", "scripts/ops/page-reading/run.ts", "--public", "--out", path.join(tmpdir(), "yl-page-reading-refused")], `${SENTENCE}\n`);
    expect(done.status).toBe(1);
    expect(done.stderr).toContain("refused (no terminal");
  }, 40_000);

  it("only shortens a run and keeps the report outside the repository", () => {
    for (const scale of ["0", "1.01", "2", "-1", "x"]) expect(() => readArguments(["--out", "x", "--scale", scale])).toThrow();
    for (const scale of [0.1, 1, 5]) {
      STEPS.forEach((one) => {
        const cut = shorten(one, scale);
        expect([cut.seconds ?? cut.pages, cut.visitors]).toEqual([(one.seconds ?? one.pages) * Math.min(scale, 1), one.visitors]);
      });
    }
    const root = path.resolve(import.meta.dirname, "..");
    for (const out of [root, path.join(root, "reports"), path.join(root, "docs", "..", "x")]) expect(() => outsideRepository(out)).toThrow(RefusedError);
    expect(outsideRepository(path.join(tmpdir(), "yl-page-reading"))).toContain("yl-page-reading");
  });
});
