import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { linkFor } from "../scripts/ops/load/driver";
import { LINK_SECRET } from "../scripts/ops/load/stand";
import { openDataRequestLink } from "@/server/data-request-token";

/*
 * YL-092: the load tool runs in plain Node, not in vitest, which knows the short name `@/`; and it also measures a checkout from
 * before the seal of the links. Both ways to start are those of the job: worker-site.mjs registers tsx itself, run.ts gets it.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const token = "ab".repeat(32);
const folders: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); folders.splice(0).forEach((one) => rmSync(one, { recursive: true, force: true })); });

const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } as unknown as NodeJS.ProcessEnv;
const node = (cwd: string, ...args: string[]) => {
  const done = spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 60_000, env });
  return { code: done.status, out: done.stdout.trim(), said: done.stderr };
};
/** The three files worker-site.mjs takes, taken as it takes them. */
const asStarter = (cwd: string) => node(cwd, "--input-type=module", "-e", `
  import { register } from "tsx/esm/api";
  register();
  const at = (file) => import(${JSON.stringify(`file://${cwd}/scripts/ops/load/`)} + file);
  const { linkFor } = await at("driver.ts"); await at("stand.ts"); await at("target.ts");
  console.log(await linkFor("${token}"));`);

function opens(link: string) {
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "load-test");
  vi.stubEnv("DATA_REQUEST_TOKEN_CURRENT_SECRET", LINK_SECRET);
  return openDataRequestLink(link, new Date());
}

it("in plain Node the tool starts, and its link opens with the key of the site under test, so the site asks the database", async () => {
  const started = asStarter(ROOT);
  expect(started).toMatchObject({ code: 0, said: "" });
  expect(started.out).not.toBe(token);
  expect(opens(started.out)).toBe(token);
  expect(opens(await linkFor(token))).toBe(token);
}, 90_000);

it("run.ts and compare.ts start in plain Node with tsx", () => {
  expect(node(ROOT, "--import", "tsx", "scripts/ops/load/run.ts", "list")).toMatchObject({ code: 0, out: expect.stringMatching(/^one-address$/m) });
  const comparison = node(ROOT, "--import", "tsx", "scripts/ops/load/compare.ts");
  expect(comparison.said).not.toMatch(/MODULE_NOT_FOUND|Cannot find/);
}, 120_000);

it("in a checkout from before the seal it starts as well and sends the plain token, as that site mails it", () => {
  const old = folders[folders.push(mkdtempSync(path.join(tmpdir(), "yl-old-"))) - 1];
  for (const name of ["scripts/ops", "src/server"]) mkdirSync(path.join(old, name), { recursive: true });
  cpSync(path.join(ROOT, "scripts/ops/load"), path.join(old, "scripts/ops/load"), { recursive: true });
  cpSync(path.join(ROOT, "src/i18n"), path.join(old, "src/i18n"), { recursive: true });
  cpSync(path.join(ROOT, "package.json"), path.join(old, "package.json"));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(old, "node_modules"));
  expect(asStarter(old)).toMatchObject({ code: 0, said: "", out: token });
}, 90_000);
