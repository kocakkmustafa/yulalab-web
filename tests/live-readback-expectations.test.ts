import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OSTINATO_COUNTS } from "@/data/ostinato-counts";

// WEB-173: live-readback.py derives its Ostinato expectation from the versioned copy. The script's
// `--print-expectations` mode makes no network call, so this runs offline.
const ROOT = process.cwd();
const SCRIPT = join(ROOT, "scripts", "release", "live-readback.py");
const COPY = join(ROOT, "src", "data", "ostinato-lesson-counts.v1.json");

type Expect = { gtr: number; ear: number; total: number; label: string; tr: string[]; en: string[] };
const run = (copyPath?: string): Expect =>
  JSON.parse(execFileSync("python3", ["-I", "-B", SCRIPT, "--print-expectations", ...(copyPath ? [copyPath] : [])], { encoding: "utf8" })) as Expect;

describe("live-readback.py Ostinato expectation", () => {
  it("equals the numbers the site renders (default: the checked-in copy)", () => {
    const e = run();
    expect([e.gtr, e.ear, e.total]).toEqual([OSTINATO_COUNTS.gtrLessons, OSTINATO_COUNTS.earLessons, OSTINATO_COUNTS.totalLessons]);
    expect(e.tr).toEqual([`${e.gtr} dersle`, `${e.ear} dersle`, `${e.total} ders`]);
    expect(e.en).toEqual([`${e.gtr} lessons`, `${e.ear} lessons`, `${e.total} lessons in total`]);
  });

  it("changes by itself when a number in the copy changes", () => {
    const copy = JSON.parse(readFileSync(COPY, "utf8")) as { courses: { gtr: { lessons: number }; ear: { lessons: number } } };
    copy.courses.gtr.lessons += 7;
    copy.courses.ear.lessons += 2;
    const dir = mkdtempSync(join(tmpdir(), "readback-"));
    const changed = join(dir, "copy.json");
    writeFileSync(changed, JSON.stringify(copy));
    const e = run(changed);
    expect(e.gtr).toBe(OSTINATO_COUNTS.gtrLessons + 7);
    expect(e.ear).toBe(OSTINATO_COUNTS.earLessons + 2);
    expect(e.total).toBe(OSTINATO_COUNTS.totalLessons + 9);
    expect(e.label).toBe(`${e.gtr} / ${e.ear} / ${e.total}`);
    expect(e).not.toEqual(run());
  });

  it("the script no longer hard-codes the old numbers", () => {
    expect(readFileSync(SCRIPT, "utf8")).not.toMatch(/\b(235|283)\b/);
  });
});
