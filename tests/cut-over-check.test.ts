import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import hostTexts from "../src/data/host-text.json";
import { LEGAL_VERSIONS, type LegalDocKey } from "../src/data/legal-versions";
import { SUPPORTED_LOCALES } from "../src/i18n/locales";
import { withHostMove } from "../src/lib/host-text";
import { supportsLeadIntake } from "../src/lib/forms/lead-submission";
import { CANDIDATE_VARS, checkConfig, readProfile } from "../scripts/cloudflare-profile.mjs";
import { checkCandidate, constant, emptySheet, languages, MOVED_PAGES, namesRead, nearest, noticeDay, readSheet, rowsFor } from "../scripts/ops/cut-over-check.mjs";
import { FIRST_MOVE_NOT_ASKED, firstMoveDay, NOT_A_SETTING, SETTINGS, SHEET_PLACES, WORDS } from "../scripts/ops/cut-over-list.mjs";
import { FAULTS, FIRST_MOVE_FAULTS, goodSheet, judgeFault, headOf, makeCandidate, MOVE_DAY, withFault } from "../scripts/ops/cut-over-rehearse.mjs";

/*
 * YL-045: the check of the candidate. A complete made-up candidate is green; every fault alone is red, for its own reason
 * only; no answer ever holds a value.
 */
type Row = { place: string; kind: keyof typeof WORDS; name: string; day: string | { before: string; after: string }; why: string };
const root = path.resolve(import.meta.dirname, "..");
const rows = SETTINGS as readonly Row[];
const script = path.join(root, "scripts/ops/cut-over-check.mjs");
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });

describe("the rehearsal", () => {
  let candidate: string;
  beforeAll(() => { candidate = makeCandidate(); }, 60_000);
  afterAll(() => rmSync(candidate, { recursive: true, force: true }));

  it.each(["before", "after"])("a complete candidate is green %s the move", (moment) => {
    expect(checkCandidate(candidate, JSON.stringify(goodSheet(candidate, moment)), { commit: headOf(candidate) }).red).toEqual([]);
  }, 60_000);

  it.each([["google", "MAIL_GOOGLE_KEY"], ["ses", "MAIL_SES_SECRET_KEY"], ["ses", "MAIL_SES_KEY_ID"]] as const)("a complete candidate is green with the mail sent by %s, and red without %s", (sender, key) => {
    const other = makeCandidate(sender);
    try {
      const sheet = goodSheet(other) as unknown as Record<string, Record<string, string>>;
      const red = () => checkCandidate(other, JSON.stringify(sheet), { commit: headOf(other) }).red;
      expect(red()).toEqual([]);
      sheet.site[key] = "missing";
      expect(red().join("\n")).toMatch(/forms on without mail/);
    } finally {
      rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 120_000);

  it("without a sheet only the candidate itself is judged", () => {
    const { red, rows: shown } = checkCandidate(candidate, null, { commit: headOf(candidate) });
    expect([red, new Set(shown.map((r) => r.place))]).toEqual([[], new Set(["file"])]);
    expect(checkCandidate(candidate, null, { commit: "f".repeat(40) }).red).toEqual([expect.stringMatching(/--expect-sha/)]);
  }, 60_000);

  it.each(Object.keys(FAULTS))("red, for its own reason only: %s", (name) => {
    const fault = (FAULTS as unknown as Record<string, never>)[name];
    expect(judgeFault(fault, withFault(candidate, fault))).toEqual([]);
  }, 60_000);

  it("every setting that is missing from the sheet or the file is red by name", () => {
    const nothing = JSON.stringify({ moment: "before", ...Object.fromEntries(SHEET_PLACES.map((place) => [place, {}])) });
    const { red } = checkCandidate(candidate, nothing, { build: false });
    for (const row of rows.filter((r) => r.place !== "file" && !("soon" in r))) {
      expect(red, `${row.place} ${row.name}`).toContain(`${row.place} ${row.name}: NOT STATED, must be ${row.day === "either" ? "stated" : typeof row.day === "string" ? row.day : row.day.before}`);
    }
  }, 120_000);

  it("a value pasted in by mistake is named by its line and never repeated", () => {
    const value = "SG.made-up-value-7f3";
    const sheet = goodSheet(candidate) as unknown as Record<string, Record<string, string>>;
    sheet.site.SENDGRID_API_KEY = value;
    sheet.site[value] = "there";
    const { red, rows: shown } = checkCandidate(candidate, JSON.stringify(sheet, null, 1), { build: false });
    expect(red.filter((p: string) => /^sheet line \d+: /.test(p))).toHaveLength(2);
    expect(JSON.stringify([red, shown])).not.toContain("made-up-value");
  });
});

describe("the first move", () => {
  const FIRST = "first move" as const;
  type Kind = "full" | typeof FIRST;
  let moved: string;
  let full: string;
  beforeAll(() => { moved = makeCandidate("sendgrid", FIRST); full = makeCandidate(); }, 120_000);
  afterAll(() => { for (const dir of [moved, full]) rmSync(dir, { recursive: true, force: true }); });
  const red = (at: string, sheet: Kind | null, kind: Kind, moment = "before") =>
    checkCandidate(at, sheet && JSON.stringify(goodSheet(at, moment, sheet)), { commit: headOf(at), kind, moveDay: MOVE_DAY }).red as string[];

  it.each(["before", "after"])("a complete one is green %s the move, and without the panels", (moment) => {
    expect([red(moved, FIRST, FIRST, moment), red(moved, null, FIRST)]).toEqual([[], []]);
  }, 60_000);

  it.each(Object.keys(FIRST_MOVE_FAULTS))("red, for its own reason only: %s", (name) => {
    const fault = (FIRST_MOVE_FAULTS as unknown as Record<string, never>)[name];
    expect(judgeFault(fault, withFault(moved, fault, FIRST))).toEqual([]);
  }, 60_000);

  it("never passes as the full version: the notice, the settings and the build each say no", () => {
    for (const sheet of [FIRST, "full", null] as const) {
      const said = red(moved, sheet, "full").join("\n");
      for (const part of [/^code: the privacy notice is off/m, /^file LEADS_ENABLED: NOT STATED/m, /^build: page tr\/contact was made without its form/m]) expect(said, String(sheet)).toMatch(part);
    }
  }, 60_000);

  it("the full version never passes as the first move: the notice, the settings and the build each say no", () => {
    for (const sheet of [FIRST, "full", null] as const) {
      const said = red(full, sheet, FIRST).join("\n");
      for (const part of [/^code: the privacy notice is on/m, /^file LEADS_ENABLED: on, must be off/m, /^build: \d+ page\(s\) hold a form/m]) expect(said, String(sheet)).toMatch(part);
    }
  }, 60_000);

  it("new words of the notice after the move: /privacy shows their version, the other pages the day of the move", () => {
    const consent = path.join(moved, "src/lib/consent.ts");
    const before = readFileSync(consent, "utf8");
    // English lies at the address without a language; its own page is one of the cache.
    const others = SUPPORTED_LOCALES.filter((l) => l !== "en");
    const pages = others.map((l) => path.join(moved, `.open-next/assets/${l}/privacy.html`));
    const shown = pages.map((file) => readFileSync(file, "utf8"));
    const listed = (version: string) => {
      const after = before.replace(/(NEW_WORDS_AFTER_MOVE[^=]*= )\{[^}]*\};/, `$1{ "${MOVE_DAY}": "${version}" };`);
      expect(after).not.toBe(before);
      writeFileSync(consent, after);
    };
    const about = () => red(moved, null, FIRST).filter((line) => /notice version/.test(line)).sort();
    try {
      listed("2026-12-27");
      const missing = about();
      expect(missing).toEqual(expect.arrayContaining(SUPPORTED_LOCALES.map((l) => `build: page ${l}/privacy does not show the notice version`)));
      expect(missing.filter((line) => !/^build: page (\S+\/)?privacy does not show the notice version$/.test(line))).toEqual([]);
      pages.forEach((file, i) => writeFileSync(file, shown[i].replace(MOVE_DAY, "2026-12-27")));
      expect(about().filter((line) => others.some((l) => line.includes(` ${l}/privacy `)))).toEqual([]);
      listed("2999-01-01");
      expect(about()).toContain("code: the notice version 2999-01-01 is not a day, still to come or not after the day of the move");
    } finally {
      writeFileSync(consent, before);
      pages.forEach((file, i) => writeFileSync(file, shown[i]));
    }
  }, 60_000);

  it("without a named day the day of the move has to be today, in Türkiye", () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" });
    const before = today.format(new Date());
    const said = checkCandidate(moved, null, { commit: headOf(moved), kind: FIRST }).red;
    if (before !== today.format(new Date())) return; // Midnight fell between the two.
    expect(said).toEqual(before === MOVE_DAY ? [] : [expect.stringMatching(/^code: the day of the move is .*, not today/)]);
    // The full version comes later and is not asked for it.
    expect(checkCandidate(full, null, { commit: headOf(full) }).red).toEqual([]);
  }, 60_000);

  it("the check knows every entry the day adds to a page", () => {
    for (const doc of Object.keys(LEGAL_VERSIONS) as LegalDocKey[]) {
      const page = doc.replace(/^privacy-/, "privacy/").replace(/^delete-/, "delete-account/");
      const added = withHostMove(doc, LEGAL_VERSIONS[doc], MOVE_DAY);
      // The version of the move is the current one, or an earlier one when the page changed again after it.
      const { current, archive } = added;
      const ofMove = current.date === MOVE_DAY ? current.changes.map(({ all }) => all) : archive.find(({ date }) => date === MOVE_DAY)?.all;
      const entries = added === LEGAL_VERSIONS[doc] ? [] : ofMove;
      expect((MOVED_PAGES[page as keyof typeof MOVED_PAGES] ?? []).map((name) => hostTexts[name as keyof typeof hostTexts]), doc).toEqual(entries);
    }
  });

  it("a word that is no kind is refused, not taken for one of the two", () => {
    expect(() => checkCandidate(moved, null, { kind: "first" as never })).toThrow(/kind/);
  });

  it("closes every setting that nobody named, and asks for what this version needs", () => {
    const all = rows.map((r) => ({ key: `${r.place} ${r.name}`, day: firstMoveDay(r) }));
    expect(all.filter(({ key, day }) => /^(file|site) /.test(key) && !["0", "false", "missing", "either"].includes(day as string)).map(({ key }) => key))
      .toEqual(["file NEXT_PUBLIC_JOURNEY_PAGES", "site YULA_HEALTH_SECRET"]);
    expect(firstMoveDay({ place: "site", kind: "secret", name: "A_NEW_ONE", day: "there" })).toBe("missing");
    expect(firstMoveDay({ place: "file", kind: "switch", name: "A_NEW_ONE", day: "1" })).toBe("0");
  });

  it("the command names the version, what it did not ask and why; the full check says none of it", () => {
    const answer = run("candidate", "--first-move", "--move-day", MOVE_DAY, "--expect-sha", headOf(moved));
    expect([answer.status, answer.stdout]).toEqual([1, expect.stringMatching(/\nFIRST MOVE RED \(\d+\)/)]);
    for (const [what, why] of FIRST_MOVE_NOT_ASKED) expect(answer.stdout).toContain(`${what}: ${why}`);
    expect(run("candidate", "--expect-sha", headOf(moved)).stdout).not.toMatch(/FIRST MOVE|Not asked/);
    for (const args of [["sheet", "--first-move"], ["lines", "--first-move"], ["candidate", "--first-move"], ["candidate", "--first-move", "--first-move", "--expect-sha", "a".repeat(40)],
      ["candidate", "--move-day", MOVE_DAY, "--expect-sha", "a".repeat(40)], ["candidate", "--first-move", "--move-day", "soon", "--expect-sha", "a".repeat(40)]]) {
      expect(run(...args).status, args.join(" ")).toBe(2);
    }
  }, 120_000);
});

describe("the list", () => {
  it("states a possible day for every setting, once, and no name is both a setting and none", () => {
    const keys = rows.map((r) => `${r.place} ${r.name}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of rows) {
      expect(r.why, r.name).toBeTruthy();
      if (r.place === "file") continue;
      expect(SHEET_PLACES).toContain(r.place);
      for (const day of typeof r.day === "string" ? [r.day] : [r.day.before, r.day.after]) expect([...WORDS[r.kind], "either"], r.name).toContain(day);
    }
    for (const place of ["site", "file", "github"]) {
      expect(rows.filter((r) => r.place === place && NOT_A_SETTING.includes(r.name)).map((r) => r.name)).toEqual([]);
    }
  });

  it("the file rows are the names the production profile allows, each with an allowed value", () => {
    const file = rows.filter((r) => r.place === "file");
    expect(file.map((r) => r.name).sort()).toEqual(Object.keys(CANDIDATE_VARS).sort());
    const config = readProfile(root, "production");
    const vars = { ...config.vars, ...Object.fromEntries(file.map((r) => [r.name, r.day])) };
    expect(checkConfig("production", { ...config, vars })).toEqual([]);
  });

  it("the forms are on, everything that has its own later step is off, and deletion cannot be on", () => {
    const day = (name: string) => rows.find((r) => r.place === "file" && r.name === name)?.day;
    expect(["LEADS_ENABLED", "STUDIO_ENABLED", "ALTCHA_ENABLED", "REQUEST_GATE_ENABLED"].map(day)).toEqual(["1", "true", "1", "1"]);
    expect(["NEXT_PUBLIC_ATTRIBUTION_ENABLED", "EVENTS_V2_ENABLED", "NEXT_PUBLIC_FIELD_SPEED_ENABLED", "ERROR_REPORTS_ENABLED", "YULA_PURGE_ENABLED"].map(day))
      .toEqual(["0", "0", "0", "0", "0"]);
    expect(["NEXT_PUBLIC_JOURNEY_PAGES", "NEXT_PUBLIC_JOURNEY_SCENE"].map(day)).toEqual(["1", "0"]); // YL-104: the new look, without its scene.
    expect((CANDIDATE_VARS as Record<string, { values: string[] }>).YULA_PURGE_ENABLED.values).toEqual(["0"]);
  });
});

describe("reading", () => {
  it("an empty sheet is refused line by line", () => {
    const all = rowsFor({ site: new Set(), trigger: new Set(), purge: new Set(), github: new Set() }) as Row[];
    const { problems, states } = readSheet(emptySheet(all), all);
    expect(states.size).toBe(0);
    expect(problems).toHaveLength(all.filter((r) => r.place !== "file").length + 1);
  });

  it.each(["", "[]", "{", "not json", '{"site":{"A"}}', '{"site":{A}}', '{"site":{...x}}', '{"site":{"A"(){}}}'])("%j is no sheet", (text) => expect(readSheet(text, []).problems).not.toEqual([]));

  it("a name or a part that stands twice is refused", () => {
    const row = rows.find((r) => r.place === "site" && r.name === "YULA_HEALTH_SECRET")!;
    const { problems } = readSheet('{"moment":"before",\n"site":{"YULA_HEALTH_SECRET":"missing",\n"YULA_HEALTH_SECRET":"there"}}', [row]);
    expect(problems).toEqual(["sheet line 3: written twice"]);
  });

  it("reads a constant only when it is a plain value", () => {
    expect(constant("export const A: boolean = true;", "A")).toBe(true);
    expect(constant("// export const A = true;\nexport const A = false as boolean;", "A")).toBe(false);
    expect(constant("export const A = process.env.X === '1';", "A")).toBeUndefined();
    expect(constant('export const A = Object.freeze({ host: "x" });', "A", "host")).toBe("x");
  });

  it("a notice day is a real day, today at the latest", () => {
    const now = new Date("2026-12-22T21:30:00Z"); // already the 23rd in Türkiye
    expect(["2026-12-23", "2026-12-01"].map((d) => noticeDay(d, now))).toEqual([true, true]);
    expect(["2026-12-24", "2026-99-99", "2026-02-30", "26-1-1", "", undefined].filter((d) => noticeDay(d, now))).toEqual([]);
  });

  it.each([
    ["a plain read", "process.env.X_NEW"],
    ["over two lines", "process.env\n  .X_NEW"],
    ["taken apart", "const { X_NEW } = process.env"],
    ["taken apart with another name", "const { X_NEW: a = '' } = process.env"],
    ["through a second name", "const e = process.env; const f = e; f.X_NEW"],
    ["through a parameter", "function a(s = process.env) { return s.X_NEW; }"],
    ["through a typed parameter", "function a(s: NodeJS.ProcessEnv) { return s['X_NEW']; }"],
    ["process taken apart", "const { env: e } = process; e.X_NEW"],
    ["the helper", 'env("X_NEW")'],
    ["asked for", '"X_NEW" in process.env'],
    ["after texts that look like a comment", 'const a = "image/*"; process.env.X_NEW; const b = "*/x"'],
  ])("sees a setting: %s", (_name, code) => {
    const dir = mkdtempSync(path.join(tmpdir(), "yl045-n-"));
    try {
      mkdirSync(path.join(dir, "src"));
      writeFileSync(path.join(dir, "src/a.ts"), `// process.env.NOT_READ\n${code};\n`);
      expect([...namesRead(dir).site]).toEqual(["X_NEW"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("every page language has every form, as in the code of the forms", () => {
    expect(languages(root)).toEqual([...SUPPORTED_LOCALES]);
    expect(SUPPORTED_LOCALES.every((l) => supportsLeadIntake(l))).toBe(true);
  });

  it("names the closest known name, and none for a stranger", () => {
    expect(nearest("LEADS_ENABLE", ["LEADS_ENABLED", "STUDIO_ENABLED"])).toBe("LEADS_ENABLED");
    expect(nearest("SOMETHING_ELSE_ENTIRELY", ["LEADS_ENABLED"])).toBeNull();
  });
});

describe("the command", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yl045-cmd-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("wrong use ends with 2, an empty sheet with 1", () => {
    for (const args of [[], ["check"], ["check", "/nowhere"], ["other"], ["check", "a", "b"], ["check", "package.json"], ["candidate"], ["candidate", "--settings-only"], ["candidate", "--expect-sha", "abc"], ["check", "package.json", "--expect-sha", "abc"]]) expect(run(...args).status, args.join()).toBe(2);
    const file = path.join(dir, "sheet.json");
    writeFileSync(file, run("sheet").stdout);
    const answer = run("check", file, "--settings-only");
    expect([answer.status, answer.stdout]).toEqual([1, expect.stringMatching(/\nRED \(\d+\)/)]);
    expect(answer.stdout).not.toMatch(/GREEN/);
  }, 120_000);

  it("env gives the test build the settings of the day and the 3D opening, and no commit", () => {
    const lines = run("env").stdout.trim().split("\n");
    for (const line of ["LEADS_ENABLED=1", "STUDIO_ENABLED=true", "ALTCHA_ENABLED=1", "NEXT_PUBLIC_W8_EXPERIENCE=1", "YULA_PURGE_ENABLED=0"]) expect(lines).toContain(line);
    expect(lines.join("\n")).not.toMatch(/BUILD_SHA|undefined|PATH=/);
    expect(new Set(lines.map((l) => l.split("=")[0])).size).toBe(lines.length);
  });

  it("never asks the network and starts nothing", () => {
    for (const file of ["cut-over-check", "cut-over-list", "cut-over-triggers"]) {
      expect(readFileSync(path.join(root, `scripts/ops/${file}.mjs`), "utf8"), file).not.toMatch(/\bfetch\(|node:https?|child_process|writeFile|process\.env\b(?!["'`.])/);
    }
  });
});
