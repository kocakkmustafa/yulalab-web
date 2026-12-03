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

// The file that must be the last to touch attributions_event_name_check. Change it only together with
// constraintNote in migration-order.json, after reviewing the new final allowlist.
const LAST_CONSTRAINT_FILE = "0006_funnel_events_locales.sql";

// Shown in failure messages: what to do when a migration file is added, renamed or removed.
const HOW_TO_ADD =
  "HOW TO FIX: add the new file to \"order\" in db/operations/migration-order.json at its lexical position " +
  "and fill all four fields: file, stage (\"runner\" only for a file the atomic runner includes, otherwise " +
  "\"after-runner\"), applyScript (path of its db/operations/apply-*.sql wrapper, or null), rerun (when it must " +
  "never be re-applied, or \"not documented\"). If the file adds or drops attributions_event_name_check, ALSO add " +
  "it to constraintNote.touchedBy in the JSON AND update LAST_CONSTRAINT_FILE in this test, together, after " +
  "checking that the new final allowlist is a superset of 0006's (otherwise the anonymous event allowlist is " +
  "silently narrowed).";

describe("db/operations/migration-order.json", () => {
  it("lists every file in db/migrations (nothing is applied by guesswork)", () => {
    const missing = onDisk.filter((name) => !listed.includes(name));
    expect(missing, `not in migration-order.json: ${missing.join(", ")}. ${HOW_TO_ADD}`).toEqual([]);
  });

  it("fails for a listed file that no longer exists and for duplicates", () => {
    const gone = listed.filter((name) => !onDisk.includes(name));
    expect(
      gone,
      `listed in migration-order.json but missing on disk: ${gone.join(", ")}. Remove or rename the entry together with the file. ${HOW_TO_ADD}`,
    ).toEqual([]);
    expect(new Set(listed).size, `duplicate entry in migration-order.json order. ${HOW_TO_ADD}`).toBe(listed.length);
  });

  it("keeps the canonical order lexical", () => {
    expect(listed, `order in migration-order.json is not lexical. ${HOW_TO_ADD}`).toEqual([...listed].sort());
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

  it("is touched only by the files in constraintNote.touchedBy (0004_studio, 0005, 0006), in the listed order", () => {
    expect(touching, `files touching ${order.constraintNote.constraint} differ from constraintNote.touchedBy. ${HOW_TO_ADD}`).toEqual(
      order.constraintNote.touchedBy,
    );
    const positions = touching.map((name) => listed.indexOf(name));
    expect(positions.every((position) => position >= 0), `a constraint-touching file is not in "order". ${HOW_TO_ADD}`).toBe(true);
    expect(positions, `constraint-touching files are not in lexical order in "order". ${HOW_TO_ADD}`).toEqual(
      [...positions].sort((a, b) => a - b),
    );
  });

  it("ends with 0006_funnel_events_locales.sql as the last file in the order that touches it", () => {
    expect(
      touching[touching.length - 1],
      `${LAST_CONSTRAINT_FILE} must stay the last file that touches the constraint. ${HOW_TO_ADD}`,
    ).toBe(LAST_CONSTRAINT_FILE);
    const lastListed = [...listed].reverse().find((name) => touching.includes(name));
    expect(lastListed, `last constraint-touching file in "order" is not ${LAST_CONSTRAINT_FILE}. ${HOW_TO_ADD}`).toBe(LAST_CONSTRAINT_FILE);
  });

  it("no migration that sorts after 0006 touches attributions_event_name_check", () => {
    // Guard against the silent narrowing: a later file that rewrites the
    // constraint becomes the new final state. If that is intended, update
    // LAST_CONSTRAINT_FILE (above) and constraintNote in the JSON together.
    const after = touching.filter((name) => name > LAST_CONSTRAINT_FILE);
    expect(after, `${after.join(", ")} touches the constraint after ${LAST_CONSTRAINT_FILE}. ${HOW_TO_ADD}`).toEqual([]);
  });
});
