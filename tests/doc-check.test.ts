// @vitest-environment node
// YL-083: the documents say what the code does. The first test is the gate; the others show that each kind of difference is seen.
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NOT_COMPARED, checkDocuments, codeWords, readCheckout } from "../scripts/ops/doc-check.mjs";
import { asPlainerVersion } from "./helpers/production-file";

// Every look reads the whole checkout; on a busy machine that takes longer than the usual five seconds.
vi.setConfig({ testTimeout: 180_000 });

const ROOT = path.resolve(__dirname, "..");
const real = readCheckout(ROOT);
const O = "docs/operations/";
const PAGE = `${O}made-up-page.md`;

/** The differences that a change of files brings. One look at the whole checkout takes seconds, so cases that do not touch each other share it. */
function with_(edit: Record<string, string | null>): string[] {
  return checkDocuments(readCheckout(ROOT, edit)).problems;
}
/** One text of a file replaced; fails when the text is not there, so a case cannot pass for nothing. */
function changed(file: string, from: string | RegExp, to: string): Record<string, string> {
  const before = real.read(file);
  const after = before.replace(from, to);
  expect(after, `${file}: ${from}`).not.toBe(before);
  return { [file]: after };
}

describe("documents and code (YL-083)", () => {
  it("shows no difference in this checkout", () => {
    const { problems, report } = checkDocuments(real);
    expect(problems).toEqual([]);
    expect(with_({ "wrangler.production.jsonc": asPlainerVersion(real.read("wrangler.production.jsonc")) })).toEqual([]); // nor on the commit of the plainer version
    expect(report.length).toBeGreaterThan(40);
    expect(report.reduce((n, r) => n + r.compared, 0)).toBeGreaterThan(5000);
  });

  const FAULTS: [what: string, text: string, says: string][] = [
    ["a file that is gone", "See `src/server/no-such-file.ts`.", "src/server/no-such-file.ts"],
    ["a line number", "See `src/server/mail.ts:359`.", "a line number moves"],
    ["a link to nowhere", "See [this](no-page.md).", "leads nowhere"],
    ["a section that is gone", "See [this](cut-over.md#no-such-part).", "has no section"],
    ["a setting nobody reads", "Set `YULA_NO_SUCH_SWITCH` to `1`.", "YULA_NO_SUCH_SWITCH"],
    ["an address that does not exist", "Ask `GET /api/no-such`.", "/api/no-such"],
    ["a method the address does not know", "Ask `DELETE /api/health`.", "does not answer DELETE"],
    ["a time at which nothing runs", "It runs at `3 3 * * *`.", "3 3 * * *"],
    ["the time of another timer", "`workers/purge/wrangler.jsonc` runs at `*/5 * * * *` and `mail-drain.yml` at `0 1 * * *`.", "no timer beside it"],
    ["a command that is gone", "Run `pnpm no-such-command`.", "no-such-command"],
    ["a program that is gone", "Run `node scripts/ops/no-such.mjs`.", "scripts/ops/no-such.mjs"],
    ["an option the program does not know", "Run `node scripts/ops/cut-over-check.mjs candidate --no-such-option`.", "--no-such-option"],
    ["the beginning of an option", "Run `node scripts/ops/doc-check.mjs --ope`.", "knows no option --ope"],
    ["a configuration file that is gone", "Run `pnpm exec wrangler deploy --config wrangler.gone.jsonc`.", "wrangler.gone.jsonc"],
    ["a setting without code marks", "Set YULA_NO_SUCH_SWITCH to 1.", "YULA_NO_SUCH_SWITCH"],
    ["an address without code marks", "Ask /api/no-such for it.", "/api/no-such"],
    ["a line number in words", "See `src/server/mail.ts`, line 9999.", "a line number moves"],
    ["a Worker of another name", "Run `pnpm exec wrangler rollback --name yulalab-other`.", "yulalab-other"],
    ["a setting a database file does not take", "Run `psql \"$A\" --set=no_such_name=x --file db/operations/access-plan.sql`.", "no_such_name"],
    ["a migration that does not exist", "Apply `0099`.", "0099"],
    ["migrations in the wrong order", "Apply `0021` → `0018`.", "is not the order"],
    ["a column that does not exist", "```sql\nSELECT no_such_column FROM event_outbox WHERE id = 1;\n```", "no_such_column"],
    ["a field an answer does not have", "It says `{\"noSuchField\": true}`.", "noSuchField"],
    ["a function that is gone", "The function `noSuchFunctionHere` does it.", "noSuchFunctionHere"],
    ["a workflow button of another name", "Actions, \"No such job\", Run workflow.", "No such job"],
  ];
  const pageOf = (i: number) => `${O}made-up-page-${i}.md`;
  const RIGHT = "`GET /api/mail` at `*/5 * * * *`, `src/server/mail.ts`, `LEADS_ENABLED`, `0017` → `0018`, `pnpm lint`, [day](cut-over.md#the-one-list).";

  it("sees each kind of fault on a page, names the page, and says nothing about right names", () => {
    const pages = Object.fromEntries([...FAULTS.map(([, text]) => text), RIGHT].map((text, i) => [pageOf(i), `# Page\n\n${text}\n`]));
    const problems = with_(pages);
    FAULTS.forEach(([what, , says], i) => {
      expect(problems.filter((p) => p.startsWith(`${pageOf(i)}:`)).join("\n"), what).toContain(says);
    });
    expect(problems.filter((p) => p.startsWith(`${pageOf(FAULTS.length)}:`))).toEqual([]);
    expect(problems.filter((p) => !p.includes("made-up-page-"))).toEqual([]);
  });

  it("is red when the code moves, a sentence changes, a row, a card or the use of an exception goes", () => {
    const problems = with_({
      ...changed("src/server/mail-admission.ts", "MAIL_RUN_LIMIT = 100", "MAIL_RUN_LIMIT = 90"),
      ...changed(`${O}job-alarms.md`, "a mail waits | more than 30 min", "a mail waits | more than 45 min"),
      ...changed(`${O}settings.md`, "| `LEADS_ENABLED` | file | switch | 1 |", "| `LEADS_ENABLED` | file | switch | 0 |"),
      ...changed("docs/product-card-audit.md", "`CAMERA_TODAY` removed", "one constant removed"),
      ...changed(`${O}cards/key-leaked.md`, /`SENDGRID_API_KEY`/g, "the key of the provider"),
      [`${O}cards/new-card.md`]: "# New\n",
    });
    const all = problems.join("\n");
    expect(all).toMatch(/mail-quotas\.md:\d+: mails a day: the document says 100, the code 90/);
    expect(all).toContain("the document says 45, the code 30");
    expect(problems.filter((p) => p.includes("settings.md: settings"))).toHaveLength(2);
    expect(all).toContain("the exception CAMERA_TODAY is not needed");
    expect(all).toContain("every secret has a row: SENDGRID_API_KEY");
    expect(all).toContain("new-card.md is in the code, not in the document");
    expect(all).toContain('new-card.md has no part "Stop when"');
  });

  it("is red instead of comparing nothing: a constant renamed, a sentence or a row lost, a card gone", () => {
    const all = with_({
      ...changed("src/server/mail-lease.ts", /DRAIN_LEASE_MS/g, "OTHER_NAME_MS"),
      ...changed(`${O}job-alarms.md`, "a mail waits | more than 30 min", "a mail waits | too long"),
      ...changed(`${O}settings.md`, /^\| `workers\/purge\/wrangler\.jsonc`.*\n/m, ""),
      [`${O}cards/site-down.md`]: null,
      [`${O}mail-quotas.md`]: null,
    }).join("\n");
    expect(all).toContain("DRAIN_LEASE_MS in src/server/mail-lease.ts was not found");
    expect(all).toContain("the sentence that says it was not found");
    expect(all).toContain("timers: workers/purge/wrangler.jsonc");
    expect(all).toContain("site-down.md is in the document, not in the code");
    expect(all).toContain("mail-quotas.md: the document is gone");
  });

  it("counts what it did not compare and says what it cannot", () => {
    const { report } = checkDocuments(readCheckout(ROOT, { [PAGE]: "# Page\n\nIt says `some free words` after 77 days.\n" }));
    const mine = report.find((r) => r.doc === PAGE);
    expect(mine?.open.map((o) => o.text)).toEqual(["some free words"]);
    expect(mine?.figures.map((o) => o.text)).toEqual(["77 days"]);
    expect(NOT_COMPARED.join(" ")).toMatch(/sentences.*outside this checkout/);
  });

  it("reads code words over a line end and commands with a continued line", () => {
    expect(codeWords("a `b\nc` d\n\n```\npsql \\\n  --file x.sql\n```\n").map((w) => [w.text, w.line])).toEqual([["b c", 1], ["psql --file x.sql", 5]]);
  });
});
