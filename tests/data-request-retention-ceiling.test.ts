import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { text } from "@/lib/localized";
import {
  DATA_REQUEST_RETENTION_DAYS,
  VERIFICATION_QUEUE_RETENTION_DAYS,
  VERIFICATION_WINDOW_HOURS,
  VERIFIED_OPEN_REQUEST_MAX_DAYS,
} from "@/server/data-requests";

/**
 * YL-053 (WEB-205 / WEB-206), founder decision 2026-12-21: a data request that is verified and not completed is
 * kept for at most 90 days from the day it was sent. This file lists every place that states or uses that number;
 * the behaviour one day either side of it, on a real database, is in tests/data-request-lifecycle.test.ts.
 *
 * Named exceptions (they are NOT 90, on purpose):
 *   30 days   a request never verified (up to 24 hours more after a late verification mail), or completed by then;
 *             one completed later goes at the next purge run: nothing is left to do with it.
 *   30 days   its rows in the mail queue, each from its own creation (verification mail; staff notice, written when
 *             the address is verified): they carry ids, no address. So an open request outlives its queue rows.
 *   180 days  a message sent with the CONTACT form, topic "Privacy / data request": it is a contact record (leads).
 *   24 hours  the verification link, and the least time a delivered mail's row stays (the daily mail limit counts it).
 *   7 days    an encrypted backup file, on top of the above; the backup job is off.
 */
const DAYS = 90;

const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const line = (rel: string, marker: string) => {
  const found = read(rel).split("\n").filter((l) => l.includes(marker));
  expect(found, `${rel}: exactly one line with "${marker}"`).toHaveLength(1);
  return found[0];
};
const numbers = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
const dayNumbers = (s: string) => [...s.matchAll(/(\d+)[ -](?:days?\b|gün)/g)].map((m) => Number(m[1]));

const MIGRATION = "db/migrations/0017_manual_purge_send_marker.sql";
const PURGE_OBJECT = /CREATE (?:OR REPLACE )?(?:FUNCTION|VIEW) \S*(?:purge_expired|purge_due_schedule)\b/i;

describe("the 90 days in the application", () => {
  const source = read("src/server/data-requests.ts");

  it("the constant is the founder's number", () => {
    expect(VERIFIED_OPEN_REQUEST_MAX_DAYS).toBe(DAYS);
  });

  it("the one guard is fed by the constant wherever it is used", () => {
    const calls = source.split("${protectedOpenRequest(").length - 1;
    expect(calls).toBeGreaterThanOrEqual(3);
    // Each guarded query passes the constant as its last parameter.
    expect(source.split("VERIFIED_OPEN_REQUEST_MAX_DAYS],").length - 1).toBe(calls);
    expect(source).toContain("created_at + interval '1 day' * ${days} > ${asOf}");
    // A period written straight into the SQL would bypass the constant.
    expect(source).not.toMatch(/interval '\d+ days?'(?! \* \$)/);
  });
});

describe("the 90 days in the database", () => {
  it("0017 declares the number once and uses only that value", () => {
    const sql = read(MIGRATION);
    expect([...sql.matchAll(/open_request_max_days int := (\d+);/g)].map((m) => Number(m[1]))).toEqual([DAYS]);
    expect(sql).toContain(`created_at + open_request_max_days (${DAYS}, the line marked below)`);
    // The view (the request, its mail follows it) and the function's delete step.
    expect(sql.split("created_at + interval '1 day' * %2$s").length - 1).toBe(2);
    expect(sql).not.toMatch(/interval '\d+ days?'(?! \* %2\$s)/);
    expect(sql.split("$, target_schema, open_request_max_days);").length - 1).toBe(2);
  });

  it("0017 is the last file that defines the purge function and its schedule", () => {
    const files = readdirSync(path.join(root, "db/migrations")).filter((f) => f.endsWith(".sql")).sort();
    const defining = files.filter((f) => PURGE_OBJECT.test(read(`db/migrations/${f}`)));
    expect(defining.at(-1), "a later file replaces them: it must carry the 90 days, then point MIGRATION at it").toBe(
      path.basename(MIGRATION),
    );
  });

  it.each(["0018_purge_ended_gate_rows", "0021_mail_quota_hours", "0022_field_speed_counts", "0025_data_request_proofs"])("%s changes the definitions in place and writes no period of days for a request", (file) => {
    const sql = read(`db/migrations/${file}.sql`);
    expect(sql).toContain("definition := pg_get_viewdef(schedule);");
    expect(sql).toContain("definition := pg_get_functiondef(purge_fn);");
    expect(sql).not.toMatch(/interval '{1,2}\d+ days?|purge_at|open_request_max_days/);
  });

  it("the canonical order forbids going back to a purge without the ceiling", () => {
    const order = read("db/operations/migration-order.json").split("\n");
    const entry = (file: string) => order.find((l) => l.includes(`"file": "${file}`)) ?? "";
    expect(entry("0010_")).toContain("never after 0012");
    expect(entry("0012_")).toContain("never after 0013");
    expect(entry("0013_")).toContain("never after 0017");
    expect(entry("0017_")).toContain("never after 0018");
    expect(read("db/operations/apply-0010-purge-request-gate.sql")).toMatch(
      new RegExp(`safe\\n-- only until 0012 is applied .* instead of day ${DAYS}\\)`),
    );
  });
});

describe("the 90 days in the runbooks", () => {
  it.each([
    ["docs/operations/backup-restore.md", "Prerequisites: YENI-38", [DAYS]],
    ["docs/operations/acceptance-2.0.md", "WEB-206/WEB-205", [DAYS]],
    ["docs/operations/runbook.md", "0. Önkoşul: migration sırası kanonik", [30, DAYS]],
  ])("%s: %s", (file, marker, expected) => {
    expect(dayNumbers(line(file, marker))).toEqual(expected);
  });

  it("the live order names 0013, and re-running 0010 is never advised without it", () => {
    const runbook = "docs/operations/runbook.md";
    expect(line(runbook, "Canlı veritabanına migration'lar tek seferde")).toContain("0010 → 0011 → 0012 → 0013");
    const advice = read(runbook).split("\n").filter((l) => /0010('u)? yeniden (uygula|koşmak)/.test(l));
    expect(advice.length).toBeGreaterThanOrEqual(3);
    for (const l of advice) {
      expect(l).toMatch(/yalnız `?0013/);
      expect(dayNumbers(l)).toContain(DAYS);
    }
  });
});

describe("the named exceptions", () => {
  it("30 days: a request that is not open, and its rows in the mail queue", () => {
    expect([DATA_REQUEST_RETENTION_DAYS, VERIFICATION_QUEUE_RETENTION_DAYS]).toEqual([30, 30]);
    // What intake stores: a longer purge_at would also keep an open request past the ceiling.
    const source = read("src/server/data-requests.ts");
    expect(source).toMatch(/const purgeAt = new Date\(\s*now\.getTime\(\) \+ DATA_REQUEST_RETENTION_DAYS \* 24 \* 60 \* 60 \* 1000,/);
    expect(source).toMatch(/const queueExpiresAt = new Date\(\s*now\.getTime\(\) \+ VERIFICATION_QUEUE_RETENTION_DAYS \* 24 \* 60 \* 60 \* 1000,/);
    expect(read("db/migrations/0002_leads_consents_outbox.sql")).toContain(
      "NEW.purge_at := NEW.created_at + interval '30 days';",
    );
    expect(read("docs/operations/mail-recovery.md")).toMatch(/or its purge\s+after 30 days/);
  });

  it("180 days: a contact-form message about privacy is a contact record", () => {
    expect(read("db/migrations/0002_leads_consents_outbox.sql")).toContain(
      "NEW.retention_until := NEW.created_at + interval '180 days';",
    );
    expect(read("src/components/contact/LeadForm.tsx")).toContain('"privacy"');
  });

  it("24 hours: the link, and the least time a delivered row stays", () => {
    expect(VERIFICATION_WINDOW_HOURS).toBe(24);
    const mail = read("src/server/mail.ts");
    expect(mail).toContain("COALESCE(verification_expires_at, now() + interval '24 hours')");
    const extensions = [...mail.matchAll(/purge_at = GREATEST\(purge_at, now\(\) \+ interval '([^']+)'\)/g)];
    // Two for a mail that left (the request behind a verification mail, and the mail's own row; a staff note's row too while
    // the provider's word about it is awaited), one when the provider reports a staff note delivered (YL-063: from then on the
    // row is a delivered one, and the daily limit counts it), one for the summary of lead notes.
    expect(extensions.map((m) => m[1])).toEqual(["24 hours", "24 hours", "24 hours", "24 hours"]);
    // And none is written in another way.
    expect(mail.match(/purge_at\s*=(?! GREATEST\(purge_at, now\(\) \+ interval '24 hours'\))/gi)).toBeNull();
  });

  it("7 days: an encrypted backup file; the job has no schedule", () => {
    const job = read(".github/workflows/db-backup.yml");
    // A rule at the provider removes the copies; the watch is red when one stays longer.
    const watch = read(".github/workflows/backup-age.yml");
    expect(watch).toMatch(/--keep-days 7\b/);
    for (const text of [job, watch]) expect(text).not.toMatch(/^\s+schedule:/m);
    expect(read("docs/operations/backup-restore.md")).toContain("(retention 7 days)");
  });
});

describe("/privacy in 14 languages", () => {
  /** The [tr, en] pairs the page passes to text(). */
  const source = read("src/app/[locale]/privacy/page.tsx");
  const pairs = [...source.matchAll(/text\(locale, ("(?:[^"\\]|\\.)*"), ("(?:[^"\\]|\\.)*")\)/g)].map(
    (m) => [JSON.parse(m[1]) as string, JSON.parse(m[2]) as string] as const,
  );
  const pair = (start: string) => pairs.filter(([, en]) => en.startsWith(start));

  it.each(SUPPORTED_LOCALES)("%s: the queue sentence says 30 days, 180 days and 24 hours", (locale) => {
    const found = pair("A separate delivery queue is used");
    expect(found).toHaveLength(1);
    expect(numbers(text(locale, ...found[0]))).toEqual([30, 180, 24]);
  });

  /**
   * KNOWN GAP: the page does not yet say how long a data request is kept (the text is requested in the YL-053
   * receipt; its translations live in messages/). Until it does, intake stays closed (LEADS_ENABLED, runbook 7.2
   * step 0). When the paragraph lands, set this to true: its numbers are then checked in every language.
   */
  const REQUEST_TEXT_PUBLISHED: boolean = false;
  const requestText = pair("If you send a data request through a form on this site");

  it("no other sentence on the page gives a number of days for a data request", () => {
    const others = pairs.filter(([, en]) => /data request/i.test(en) && dayNumbers(en).length > 0);
    expect(others).toEqual(requestText);
  });

  it("the data-request paragraph is on the page exactly when this file says so, with 30 and 90 days in every language", () => {
    expect(requestText).toHaveLength(REQUEST_TEXT_PUBLISHED ? 1 : 0);
    if (!REQUEST_TEXT_PUBLISHED) expect(read(".env.example")).toMatch(/^LEADS_ENABLED=$/m);
    for (const locale of requestText.length ? SUPPORTED_LOCALES : []) {
      const said = text(locale, ...requestText[0]);
      expect(numbers(said), locale).toEqual([30, DAYS, 24]);
      if (locale !== "en") expect(said, `${locale} is translated`).not.toBe(requestText[0][1]);
    }
  });
});
