import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOST_MOVE_DAY } from "@/data/host-move";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { MOTION_CONSENT_ENDPOINT } from "@/data/motion-consent-config";
import { NEXT_RECIPIENTS, PRIVACY_PERIODS, PRIVACY_RECIPIENTS, PUBLISHED_RECIPIENTS } from "@/data/privacy-facts";
import { PRIVACY_NOTICE_LIVE } from "@/data/privacy-notice-switch";
import {
  DATA_REQUEST_RETENTION_DAYS,
  VERIFICATION_QUEUE_RETENTION_DAYS,
  VERIFICATION_WINDOW_HOURS,
  VERIFIED_OPEN_REQUEST_MAX_DAYS,
} from "@/server/data-requests";
import { FIELD_SPEED_RETENTION_DAYS } from "@/server/field-speed";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";
import { GATE_RULES } from "@/server/request-gate";
import { REQUEST_PROOF_YEARS } from "@/server/request-proof";

/** YL-073: `privacy-facts.ts` and the document next to it say what the code does. Change one side only: red. */
const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const numberIn = (rel: string, pattern: RegExp) => {
  const found = [...read(rel).matchAll(pattern)].map((match) => Number(match[1].replace(/_/g, "")));
  expect(new Set(found).size, `${rel}: ${pattern} must give exactly one value`).toBe(1);
  return found[0];
};
const DOCUMENT = "docs/operations/data-recipients-and-periods.md";
// mail_quota_hours (0021): an hour and how many mails left in it, in two numbers. No address, request or lead.
// field_speed_counts (0022): week, kind of device, kind of page, measure, step and how often it was seen. No visitor,
// address, identifier, exact page or time of day; of one page load at most one value is counted.
// visit_day_places (0027): a day, a number from 1 to 8, how many visits that counter let in and when it was full. No visitor or address.
// data_request_completion_key (0023): one row, the digest of the staff credential and its end. Nobody is named.
const NO_PERSONAL_DATA = ["yulalab_migration_ledger", "mail_drain_lease", "mail_quota_hours", "field_speed_counts", "visit_day_places", "data_request_completion_key"];
const COLUMNS: Record<string, string> = {
  leads: "id created_at name email company intent product_slug message locale display_locale status retention_until dedupe_key",
  lead_consents: "id lead_id notice_version accepted_at lawful_basis",
  data_requests: "id email request_type verification_state created_at completed_at verification_token_hash verification_expires_at verification_sent_at verification_token_key_id verification_queue_expires_at purge_at product display_locale assigned_to",
  event_outbox: "id event_type aggregate_id payload_json attempts delivered_at created_at purge_at send_started_at",
  attributions: "id event_version session_id_hash event_name product_slug locale source medium campaign content page_path target_url target_category created_at purge_at",
  data_request_proofs: "request_number closed_on result",
  request_gate_buckets: "key scope window_start hits expires_at",
  request_gate_salts: "day salt created_at",
};

const LEADS = "db/migrations/0002_leads_consents_outbox.sql";
const SOURCES: Record<keyof typeof PRIVACY_PERIODS, () => number> = {
  contactDays: () => numberIn(LEADS, /NEW\.retention_until := NEW\.created_at \+ interval '(\d+) days';/g),
  queueDays: () => {
    expect(VERIFICATION_QUEUE_RETENTION_DAYS).toBe(PRIVACY_PERIODS.queueDays);
    return numberIn(LEADS, /NEW\.purge_at := NEW\.created_at \+ interval '(\d+) days';/g);
  },
  deliveredHours: () => numberIn("src/server/mail.ts", /purge_at = GREATEST\(purge_at, now\(\) \+ interval '(\d+) hours'\)/g),
  requestDays: () => DATA_REQUEST_RETENTION_DAYS,
  openRequestDays: () => VERIFIED_OPEN_REQUEST_MAX_DAYS,
  requestProofYears: () => {
    expect(REQUEST_PROOF_YEARS).toBe(PRIVACY_PERIODS.requestProofYears);
    return numberIn("db/migrations/0025_data_request_proofs.sql", /closed_on \+ interval '{1,2}(\d+) years/g);
  },
  linkHours: () => VERIFICATION_WINDOW_HOURS,
  eventDays: () => numberIn("db/migrations/0001_attribution.sql", /purge_at\s+timestamptz NOT NULL DEFAULT \(now\(\) \+ interval '(\d+) days'\)/g),
  limitHours: () => Math.max(...Object.values(GATE_RULES).map((rule) => rule.windowSeconds)) / 3600,
  proofMinutes: () =>
    (numberIn("src/server/altcha.ts", /export const ALTCHA_TTL_SECONDS = ([\d_]+);/g) +
      numberIn("src/server/altcha.ts", /const REPLAY_GRACE_SECONDS = ([\d_]+);/g)) / 60,
  memorySeconds: () => numberIn("src/server/rate-limit.ts", /const WINDOW_MS = ([\d_]+);/g) / 1000,
  // The code deletes in days; its document names the same time in weeks.
  speedWeeks: () => {
    expect(numberIn("docs/operations/field-speed.md", /\b(\d+) weeks/g)).toBe(FIELD_SPEED_RETENTION_DAYS / 7);
    return FIELD_SPEED_RETENTION_DAYS / 7;
  },
  backupDays: () => numberIn(".github/workflows/backup-age.yml", /--keep-days (\d+)/g),
};

describe("the periods a notice names are the periods of the code", () => {
  it.each(Object.keys(PRIVACY_PERIODS) as Array<keyof typeof PRIVACY_PERIODS>)("%s", (name) => {
    expect(SOURCES[name]()).toBe(PRIVACY_PERIODS[name]);
  });

  it("no later migration gives contact or queue rows another period", () => {
    expect(read("src/server/leads.ts")).not.toMatch(/retention_until\s*=\s*/);
  });
});

describe("the recipients a notice names are the recipients of the code", () => {
  it("the sender of mail", () => {
    for (const recipients of [PUBLISHED_RECIPIENTS, NEXT_RECIPIENTS]) expect(recipients.mailSender).toBe({ sendgrid: "Twilio SendGrid", google: "Google Workspace", ses: "Amazon SES" }[MAIL_PROVIDER]);
    const hosts = [...read("src/server/mail-sendgrid.ts").matchAll(/fetchImpl\("https:\/\/([^/"]+)/g)].map((match) => match[1]);
    expect(hosts).toEqual(["api.sendgrid.com"]);
    // The addresses of the other sender: mail-google-texts.test.tsx.
  });

  it("one switch picks the list", () => {
    expect(PRIVACY_RECIPIENTS).toBe(PRIVACY_NOTICE_LIVE ? NEXT_RECIPIENTS : PUBLISHED_RECIPIENTS);
  });

  it("the host", () => {
    // From the day of the move on the published pages name the next host too (host-text.test.tsx).
    expect(PUBLISHED_RECIPIENTS.host).toBe(HOST_MOVE_DAY === null ? "Netlify" : "Cloudflare");
    expect(read("netlify.toml")).toContain("[build]");
    expect(NEXT_RECIPIENTS.host).toBe("Cloudflare");
    expect(read("workers/purge/wrangler.jsonc")).toContain('"crons"');
  });

  it("the mailbox of our own domain", () => {
    for (const recipients of [PUBLISHED_RECIPIENTS, NEXT_RECIPIENTS]) expect(recipients.mailbox).toBe("Google Workspace");
    expect(JSON.stringify(APPROVED_MAIL_IDENTITY)).toContain("@yulalab.com");
  });

  it("the service behind the parental consent page", () => {
    for (const recipients of [PUBLISHED_RECIPIENTS, NEXT_RECIPIENTS]) expect(recipients.consentService).toBe("Supabase");
    expect(MOTION_CONSENT_ENDPOINT).toMatch(/^https:\/\/[a-z0-9]+\.supabase\.co\//);
  });

  it("the place of the backup, encrypted before it is written", () => {
    // Never GitHub: a public repository.
    expect(PUBLISHED_RECIPIENTS.backup).toBeNull();
    expect(NEXT_RECIPIENTS.backup).toBe("Cloudflare");
    const workflow = read(".github/workflows/db-backup.yml");
    expect(workflow).not.toContain("upload-artifact");
    expect(workflow).toContain("private-target.mjs put");
    // One schema is copied when the variable is set; the document must not promise the whole database.
    expect(workflow).toContain("YULA_BACKUP_SCHEMA: ${{ vars.YULA_DATABASE_SCHEMA }}");
    const row = read(DOCUMENT).split("\n").filter((l) => l.startsWith("| Backup (`.github/workflows/db-backup.yml`)"));
    expect(row).toHaveLength(1);
    expect(row[0]).toContain("the schema named in `YULA_DATABASE_SCHEMA`");
    expect(row[0]).not.toContain("| the whole database");
    expect(workflow).toContain("age-encryption.org/v1");
  });

  it("the database is an address in the environment, so the code names nobody", () => {
    expect(PUBLISHED_RECIPIENTS.database).toBeNull();
    expect(NEXT_RECIPIENTS.database).toBe("Supabase");
    expect(read("src/server/db.ts")).not.toMatch(/supabase\.co|neon\.tech|amazonaws|azure/i);
  });
});

describe("the document says the same", () => {
  it("lists every period with its name and its value", () => {
    const document = read(DOCUMENT);
    for (const [name, value] of Object.entries(PRIVACY_PERIODS)) {
      expect(document, name).toMatch(new RegExp(`^\\| \`${name}\` \\| ${value} (days|hours|minutes|seconds|weeks|years) \\|`, "m"));
    }
  });

  it("knows every table and column that holds data from a form or an event", () => {
    const document = read(DOCUMENT);
    const found: Record<string, string[]> = Object.fromEntries(Object.keys(COLUMNS).map((table) => [table, []]));
    const directory = path.join(root, "db/migrations");
    for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) {
      const sql = readFileSync(path.join(directory, file), "utf8").replace(/--.*$/gm, "");
      for (const [, table, body] of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+) \(([\s\S]*?)\n\s*\);/g)) {
        expect([...Object.keys(COLUMNS), ...NO_PERSONAL_DATA], `${file}: a new table`).toContain(table);
        found[table]?.push(...[...body.matchAll(/^\s+([a-z_]+)\s+(?:uuid|text|timestamptz|integer|jsonb|date|bytea|boolean|bigint)\b/gm)].map((match) => match[1]));
      }
      for (const [statement, table] of sql.matchAll(/ALTER TABLE (?:%I\.)?(\w+)\s+ADD COLUMN[^;]*;/g)) {
        found[table]?.push(...[...statement.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((match) => match[1]));
      }
    }
    // A new column: say in the document and in the next notice what it is for, then add it here.
    for (const [table, columns] of Object.entries(COLUMNS)) {
      expect(document, table).toContain(`\`${table}\``);
      expect(found[table].sort(), table).toEqual(columns.split(" ").sort());
    }
  });
});
