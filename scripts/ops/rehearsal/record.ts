/**
 * YL-080: what the opening rehearsal writes down, and when it is red (docs/operations/opening-rehearsal.md). Pure: it
 * reads no clock, no file and no database, so every rule is tested without a site.
 */
import { SUPPORTED_LOCALES } from "../../../src/i18n/locales";

/** The three deletion addresses of the site. Only the first two have a form here. */
export const PATHS = [
  { id: "lifeos", name: "LifeOS", form: true, noteSays: "LifeOS" },
  { id: "motion", name: "Ostinato (the Motion page)", form: true, noteSays: "Ostinato" },
  { id: "braavolabs", name: "Braavolabs", form: false, noteSays: "" },
] as const;
export type Product = (typeof PATHS)[number]["id"];

/** One of the 42 rows. Every text is what the tool read, never what it expected. */
export type PathRow = {
  nr: number; product: Product; locale: string;
  /** The address the person starts at, and the address that takes the request. */
  start: string; target: string;
  accepted: string; number: string; mail: string; link: string; confirmed: string; note: string; action: string; answer: string; status: string;
  faults: string[];
};
export const emptyRow = (nr: number, product: Product, locale: string, start: string): PathRow =>
  ({ nr, product, locale, start, target: "", accepted: "", number: "", mail: "", link: "", confirmed: "", note: "", action: "", answer: "", status: "", faults: [] });

export const OWN_SITE = "own site, no delivery here";
export const resultOf = (row: PathRow) => row.faults.length ? `RED: ${row.faults.join("; ")}` : PATHS.find(({ id }) => id === row.product)!.form ? "delivered" : OWN_SITE;

export type Check = { name: string; ok: boolean; says: string };
export const check = (name: string, ok: boolean, says: unknown): Check => ({ name, ok, says: String(says) });

/** 3 addresses x 14 languages, each once; a delivered one has every step filled in and a number of its own. */
export function judgePaths(rows: readonly PathRow[]): Check[] {
  const wanted = PATHS.flatMap(({ id }) => SUPPORTED_LOCALES.map((locale) => `${id} ${locale}`)).sort();
  const found = rows.map(({ product, locale }) => `${product} ${locale}`).sort();
  const steps = ["accepted", "number", "mail", "link", "confirmed", "note", "action", "answer", "status"] as const;
  const here = rows.filter(({ product }) => PATHS.some((one) => one.id === product && one.form));
  const gaps = rows.filter((row) => !row.start || !row.target || (here.includes(row) ? steps.some((step) => !row[step]) : steps.some((step) => row[step])));
  const red = rows.filter((row) => row.faults.length);
  return [
    check("every product and language once", found.length === wanted.length && found.every((one, i) => one === wanted[i]), `${rows.length} rows of ${wanted.length}`),
    check("no row with an open step", gaps.length === 0, gaps.map(({ nr }) => nr).join(", ") || "none"),
    check("every request has its own number", new Set(here.map(({ number }) => number)).size === here.length, `${here.length} requests`),
    check("no red row", red.length === 0, red.length ? red.map((row) => `${row.nr}: ${row.faults[0]}`).join(" | ") : `${here.length} delivered, ${rows.length - here.length} shown their own site`),
  ];
}

/** What a visitor was told about one submission. `again`: refused with a way to send again. `half`: no usable answer. */
export type Told = { key: string; said: "accepted" | "closed" | "again" | "half"; receipt?: string };
/** What the database holds for one address. `mails`: the queue ids of its mails that have to leave. */
export type Kept = { key: string; receipt?: string; mails: readonly string[]; missing: readonly string[] };
export type Count = {
  told: number; accepted: number; closed: number; again: number; half: number;
  kept: number;
  /** Told "accepted", but no row. */ lost: number;
  /** A row nobody was told about, or one that was refused. */ untold: number;
  double: number; wrongNumber: number;
  /** A row without its consent, its note to us or its proof mail. */ incomplete: number;
  mails: number; mailsMissing: number; mailsTwice: number;
  /** A mail that belongs to no record. */ mailsStray: number;
};

/**
 * `sent`: queue id to how often the mailbox got it. `twice`: the proof mails whose first sending had an open outcome; only
 * those are sent again (docs/operations/mail-recovery.md), and then the mailbox has to hold exactly two.
 */
export function countRecords(told: readonly Told[], kept: readonly Kept[], sent: ReadonlyMap<string, number>, twice: ReadonlySet<string> = new Set()): Count {
  const said = (word: Told["said"]) => told.filter((one) => one.said === word);
  const rows = new Map<string, Kept[]>();
  for (const row of kept) rows.set(row.key, [...(rows.get(row.key) ?? []), row]);
  const accepted = said("accepted");
  const known = new Set(accepted.map(({ key }) => key));
  const mails = kept.flatMap((row) => row.mails);
  return {
    told: told.length, accepted: accepted.length, closed: said("closed").length, again: said("again").length, half: said("half").length,
    kept: kept.length,
    lost: accepted.filter(({ key }) => !rows.has(key)).length,
    untold: kept.filter(({ key }) => !known.has(key)).length,
    double: [...rows.values()].filter((same) => same.length > 1).length,
    wrongNumber: accepted.filter(({ key, receipt }) => rows.has(key) && rows.get(key)![0].receipt !== receipt).length,
    incomplete: kept.filter((row) => row.missing.length > 0).length,
    mails: mails.length,
    mailsMissing: mails.filter((id) => !sent.has(id)).length,
    mailsTwice: [...sent].filter(([id, times]) => (twice.has(id) ? times !== 2 : times > 1)).length,
    mailsStray: [...sent.keys()].filter((id) => !mails.includes(id)).length,
  };
}

/**
 * A difference of one is red. `moving`: people are still sending, so a row may be there a moment before its answer and a
 * mail may still wait; what was told must be there all the same.
 */
export function judgeCount(at: string, count: Count, { moving = false } = {}): Check[] {
  const none = (name: string, value: number) => check(`${at}: ${name}`, value === 0, value);
  return [
    check(`${at}: something was counted`, count.accepted > 0, `${count.accepted} told accepted, ${count.kept} kept, ${count.mails} mails`),
    none("lost records", count.lost),
    none("half answers", count.half),
    none("wrong numbers", count.wrongNumber),
    none("doubled records", count.double),
    none("records without a part", count.incomplete),
    none("mails sent twice", count.mailsTwice),
    ...(moving ? [] : [none("records nobody was told about", count.untold), none("mails that never left", count.mailsMissing), none("mails without a record", count.mailsStray)]),
  ];
}

export type Act = { id: string; title: string; seconds: number; checks: Check[]; counts: Record<string, Count>; lines: string[]; /** What this computer cannot show. It is never green. */ notMeasured?: string[] };
export const ACTS = ["paths", "forms", "staff", "closing", "half-sets", "mail-faults", "other-sender", "one-back"] as const;
export type Report = { startedAt: string; commit: string | null; build: string; /** Who sends, and what the commit says. */ sender: string; /** The acts this walk was asked for, when it was not the whole. */ part?: string[]; paths: PathRow[]; acts: Act[] };

export function verdict(report: Report): { passed: boolean; lost: number; red: string[]; notMeasured: string[] } {
  const red = report.acts.flatMap((act) => act.checks.filter(({ ok }) => !ok).map(({ name, says }) => `${act.id}: ${name}: ${says}`));
  for (const id of report.part ?? ACTS) if (!report.acts.some((act) => act.id === id && act.checks.length)) red.push(`${id}: not walked`);
  const lost = report.acts.flatMap((act) => Object.values(act.counts)).reduce((sum, count) => sum + count.lost, 0);
  return { passed: red.length === 0, lost, red, notMeasured: report.acts.flatMap((act) => act.notMeasured ?? []) };
}

/** YL-092: the parts of one rehearsal, walked side by side, as the one report they are. Never of two commits, builds or senders. */
export function joinReports(parts: readonly Report[], /** The commit asked for. */ commit: string | null): Report {
  const [first] = parts;
  if (!first) throw new Error("rehearsal: no part to join");
  if (first.commit !== commit) throw new Error("rehearsal: the parts are not of the commit asked for");
  for (const name of ["commit", "build", "sender"] as const) if (parts.some((one) => one[name] !== first[name])) throw new Error(`rehearsal: the parts have another ${name}`);
  const acts = parts.flatMap((one) => one.acts);
  if (new Set(acts.map(({ id }) => id)).size !== acts.length) throw new Error("rehearsal: an act was walked in two parts");
  return {
    startedAt: parts.map(({ startedAt }) => startedAt).sort()[0], commit: first.commit, build: first.build, sender: first.sender, paths: parts.flatMap((one) => one.paths),
    acts: acts.sort((a, b) => ACTS.indexOf(a.id as (typeof ACTS)[number]) - ACTS.indexOf(b.id as (typeof ACTS)[number])),
  };
}

const COLUMNS = ["nr", "product", "locale", "start", "target", "accepted", "number", "mail", "link", "confirmed", "note", "action", "answer", "status"] as const;
const HEADS = ["#", "Product", "Language", "Start", "Goes to", "Page says", "Number", "Proof mail", "Link", "Confirmed", "Note to us", "Action", "Result to the person", "Status", "Result"];
const cellsOf = (row: PathRow) => [...COLUMNS.map((name) => String(row[name])), resultOf(row)];

export const pathsCsv = (rows: readonly PathRow[]) =>
  [HEADS, ...rows.map(cellsOf)].map((cells) => cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",")).join("\n") + "\n";

const table = (heads: readonly string[], rows: readonly (readonly string[])[]) =>
  [heads, heads.map(() => "---"), ...rows].map((cells) => `| ${cells.map((cell) => cell.replaceAll("|", "\\|").replaceAll("\n", " ") || "-").join(" | ")} |`).join("\n");

export function toMarkdown(report: Report): string {
  const { passed, lost, red, notMeasured } = verdict(report);
  return [
    `# Opening rehearsal${report.part ? `, only ${report.part.join(", ")}` : ""}: ${passed ? "PASSED" : "RED"}${notMeasured.length ? `, without: ${notMeasured.join(", ")}` : ""}`,
    `Commit ${report.commit ?? "not stated"}, ${report.startedAt}, ${report.build}. Mail sender: ${report.sender}. Lost records: ${lost}. Made-up people, a throwaway database and a pretended mail provider on one computer.`,
    ...(red.length ? ["## Red", red.map((one) => `- ${one}`).join("\n")] : []),
    ...(notMeasured.length ? ["## Not measured here", notMeasured.map((one) => `- ${one}: not measured here`).join("\n")] : []),
    ...(report.part && !report.part.includes("paths") ? [] : ["## The 42 paths", table(HEADS, report.paths.map(cellsOf))]),
    ...report.acts.flatMap((act) => [
      `## ${act.title} (${act.seconds} s)`,
      ...(act.lines.length ? [act.lines.map((line) => `- ${line}`).join("\n")] : []),
      ...(Object.keys(act.counts).length ? [table(
        ["Count", "Told", "Accepted", "Closed", "Again", "Half", "Kept", "Lost", "Untold", "Double", "Mails", "Missing", "Twice"],
        Object.entries(act.counts).map(([at, c]) => [at, ...[c.told, c.accepted, c.closed, c.again, c.half, c.kept, c.lost, c.untold, c.double, c.mails, c.mailsMissing, c.mailsTwice].map(String)]),
      )] : []),
      table(["", "Check", "Read"], act.checks.map(({ name, ok, says }) => [ok ? "ok" : "RED", name, says])),
    ]),
  ].join("\n\n") + "\n";
}
