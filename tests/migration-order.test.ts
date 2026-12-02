import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// WEB-018: the canonical migration order lives in db/operations/migration-order.json.
// Text only (no database): a new or renamed migration file must be placed in
// the order on purpose, and the event_name constraint must keep ending in 0006.

const ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS = path.join(ROOT, "db/migrations");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

type Entry = { file: string; stage: string; applyScript: string | null; rerun: string };
const order = JSON.parse(read("db/operations/migration-order.json")) as {
  schemaVersion: number;
  liveStateRule: string;
  runner: { script: string; covers: string[] };
  order: Entry[];
  constraintNote: { constraint: string; touchedBy: string[]; rule: string };
};

const listed = order.order.map((entry) => entry.file);
const onDisk = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));

describe("db/operations/migration-order.json", () => {
  it("lists every file in db/migrations (nothing is applied by guesswork)", () => {
    const missing = onDisk.filter((name) => !listed.includes(name));
    expect(missing, `not in migration-order.json: ${missing.join(", ")}`).toEqual([]);
  });

  it("fails for a listed file that no longer exists and for duplicates", () => {
    const gone = listed.filter((name) => !onDisk.includes(name));
    expect(gone, `listed but missing on disk: ${gone.join(", ")}`).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("keeps the canonical order lexical", () => {
    expect(listed).toEqual([...listed].sort());
  });

  it("names the runner files exactly as the atomic runner includes them", () => {
    const runnerSql = read(order.runner.script);
    const included = [...new Set([...runnerSql.matchAll(/\\ir\s+[^\n]*?(000[1-4]_[^\s]+)/g)].map((m) => m[1]))];
    expect(included).toEqual(order.runner.covers);
    const runnerStage = order.order.filter((entry) => entry.stage === "runner").map((entry) => entry.file);
    expect(runnerStage).toEqual(order.runner.covers);
    expect(listed.slice(0, order.runner.covers.length)).toEqual(order.runner.covers);
  });

  it("points every apply script at a file that exists and carries the live-state rule", () => {
    for (const entry of order.order) {
      if (entry.applyScript) expect(() => read(entry.applyScript as string), entry.file).not.toThrow();
    }
    expect(order.liveStateRule).toMatch(/live state/i);
  });
});

describe("the attributions_event_name_check constraint", () => {
  const touching = onDisk
    .filter((name) =>
      /(DROP|ADD)\s+CONSTRAINT\s+(IF\s+EXISTS\s+)?attributions_event_name_check\b/i.test(
        readFileSync(path.join(MIGRATIONS, name), "utf8"),
      ),
    )
    .sort();

  it("is touched only by 0004_studio_qualified_event, 0005 and 0006, in the listed order", () => {
    expect(touching).toEqual(order.constraintNote.touchedBy);
    const positions = touching.map((name) => listed.indexOf(name));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("ends with 0006_funnel_events_locales.sql as the last file in the order that touches it", () => {
    expect(touching[touching.length - 1]).toBe("0006_funnel_events_locales.sql");
    const lastListed = [...listed].reverse().find((name) => touching.includes(name));
    expect(lastListed).toBe("0006_funnel_events_locales.sql");
  });

  it("fails when a later migration touches the constraint and is not placed after 0006", () => {
    // Guard against the silent narrowing: any file touching the constraint
    // that sorts after 0006 must be reviewed together with this list.
    const after = touching.filter((name) => name > "0006_funnel_events_locales.sql");
    expect(after).toEqual([]);
  });
});
