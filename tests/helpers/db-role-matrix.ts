/**
 * YL-071a: what every database role may do, in ONE place. tests/db-role-matrix.test.ts reads the real tables, columns,
 * functions and roles from a database with all migrations and compares them with this file, so a new table, column,
 * function or role without an answer here turns it red. Everything not listed is forbidden and is tried for real.
 *
 * A right without brackets covers the whole table; `UPDATE(a b)` covers only those columns; "" is nothing; "ALL" is
 * an owner's full set. Decide a new entry by what the code of that role needs, never by copying what the test printed.
 */
export const ROLE_NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];
type Answer = Record<RoleName, string> & {
  columns: string;
  /** "forced": row security is on and forced. The two ledgers hold no personal data and no application role has a right there. */
  rowSecurity: "forced" | "none";
};

const PURGE_READS = {
  leads: "retention_until",
  event_outbox: "aggregate_id delivered_at event_type purge_at send_started_at",
  data_requests: "completed_at created_at id purge_at verification_expires_at verification_queue_expires_at verification_sent_at verification_state",
};

export const RELATIONS: Record<string, Answer> = {
  attributions: {
    columns: "campaign content created_at event_name event_version id locale medium page_path product_slug purge_at session_id_hash source target_category target_url",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT", mail: "", purge: "SELECT(purge_at) DELETE", count: "",
  },
  leads: {
    columns: "company created_at dedupe_key email id intent locale message name product_slug retention_until status",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT UPDATE", mail: "SELECT",
    purge: `SELECT(${PURGE_READS.leads}) DELETE`, count: "",
  },
  lead_consents: {
    columns: "accepted_at id lawful_basis lead_id notice_version",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "", intake: "SELECT INSERT", mail: "SELECT", purge: "", count: "",
  },
  event_outbox: {
    columns: "aggregate_id attempts created_at delivered_at event_type id payload_json purge_at send_started_at",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT",
    mail: "SELECT UPDATE(attempts delivered_at purge_at send_started_at) DELETE",
    purge: `SELECT(${PURGE_READS.event_outbox}) DELETE`, count: "",
  },
  data_requests: {
    columns: "assigned_to completed_at created_at email id product purge_at request_type verification_expires_at verification_queue_expires_at verification_sent_at verification_state verification_token_hash verification_token_key_id",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT UPDATE",
    mail: "SELECT UPDATE(purge_at verification_expires_at verification_sent_at verification_state verification_token_hash)",
    purge: `SELECT(${PURGE_READS.data_requests}) UPDATE(verification_state verification_token_hash) DELETE`, count: "",
  },
  request_gate_buckets: {
    columns: "expires_at hits key scope window_start",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT UPDATE DELETE", mail: "", purge: "SELECT(expires_at) DELETE", count: "",
  },
  request_gate_salts: {
    columns: "created_at day salt",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "SELECT INSERT DELETE", mail: "", purge: "SELECT(day) DELETE", count: "",
  },
  mail_drain_lease: {
    columns: "acquired_at expires_at name owner",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "", intake: "", mail: "SELECT UPDATE(acquired_at expires_at owner)", purge: "", count: "",
  },
  yulalab_migration_ledger: {
    columns: "applied_at applied_by migration_id prestate",
    rowSecurity: "none",
    owner: "ALL", viewowner: "", intake: "", mail: "", purge: "", count: "",
  },
  yulalab_migration_runner_ledger: {
    columns: "applied_at mode name sha256",
    rowSecurity: "none",
    owner: "ALL", viewowner: "", intake: "", mail: "", purge: "", count: "",
  },
  // Views: the rows are read with the view owner's rights; only dates and numbers come out.
  purge_due_schedule: {
    columns: "due_from due_until target",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "SELECT", count: "",
  },
  purge_pending_counts: {
    columns: "affected target",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "", count: "SELECT",
  },
};

/** Who may EXECUTE each function (its owner always can). There is no sequence. */
export const FUNCTIONS: Record<string, readonly RoleName[]> = {
  "enforce_studio_qualified_route()": ["owner"],
  "purge_expired(boolean,timestamp with time zone)": ["owner", "purge"],
  "set_lead_retention()": ["owner"],
  "set_outbox_purge()": ["owner"],
};

/** Every other right in the database that is not an owner's own. PUBLIC keeps two PostgreSQL defaults, neither on our schema. */
export const OTHER_RIGHTS: readonly string[] = [
  "PUBLIC: CONNECT on database",
  "PUBLIC: USAGE on schema public",
  ...["count", "intake", "mail", "purge", "viewowner"].map((role) => `${role}: USAGE on schema`),
];

/**
 * Rights that are WIDER than the code needs (found by YL-071a, not changed here: db/migrations has another owner).
 * `probe` works today; `narrower` is the exact change. The test proves both halves: the probe is refused afterwards
 * and the site's own functions still work. A migration that takes one over makes the probe fail: remove the entry then
 * and write the narrower right into RELATIONS. `<role>` stands for the role's name.
 * NOT wider: the intake role's SELECT on all of event_outbox and data_requests. Its code reads the whole row through
 * to_jsonb (mail-admission.ts, data-requests.ts), and PostgreSQL allows that only with a right on every column.
 */
export const WIDER_THAN_NEEDED: ReadonlyArray<{ role: RoleName; probe: string; narrower: string }> = [
  { role: "intake", probe: "SELECT session_id_hash FROM attributions", narrower: "REVOKE SELECT ON attributions FROM <role>" },
  { role: "intake", probe: "SELECT lead_id FROM lead_consents", narrower: "REVOKE SELECT ON lead_consents FROM <role>" },
  { role: "intake", probe: "UPDATE leads SET message = 'changed'", narrower: "REVOKE UPDATE ON leads FROM <role>" },
  {
    role: "intake", probe: "SELECT name, company FROM leads",
    narrower: "REVOKE SELECT ON leads FROM <role>; GRANT SELECT (id, created_at, email, message, intent, product_slug, dedupe_key) ON leads TO <role>",
  },
  {
    role: "intake", probe: "UPDATE data_requests SET email = 'other@example.test'",
    narrower: "REVOKE UPDATE ON data_requests FROM <role>; GRANT UPDATE (verification_state, verification_token_hash, completed_at, assigned_to) ON data_requests TO <role>",
  },
  {
    role: "intake", probe: "UPDATE request_gate_buckets SET scope = 'other'",
    narrower: "REVOKE UPDATE ON request_gate_buckets FROM <role>; GRANT UPDATE (hits, window_start, expires_at) ON request_gate_buckets TO <role>",
  },
  {
    role: "mail", probe: "SELECT name, email, message FROM leads",
    narrower: "REVOKE SELECT ON leads FROM <role>; GRANT SELECT (id, created_at) ON leads TO <role>",
  },
  { role: "mail", probe: "SELECT lead_id FROM lead_consents", narrower: "REVOKE SELECT ON lead_consents FROM <role>" },
  {
    role: "mail", probe: "SELECT product, assigned_to, completed_at FROM data_requests",
    narrower: "REVOKE SELECT ON data_requests FROM <role>; GRANT SELECT (id, email, request_type, verification_state, verification_token_hash, verification_token_key_id, verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at) ON data_requests TO <role>",
  },
  {
    role: "viewowner", probe: "SELECT email FROM data_requests",
    narrower: `REVOKE SELECT ON attributions, leads, event_outbox, data_requests, request_gate_buckets, request_gate_salts FROM <role>;
      GRANT SELECT (purge_at) ON attributions TO <role>; GRANT SELECT (${PURGE_READS.leads}) ON leads TO <role>;
      GRANT SELECT (${PURGE_READS.event_outbox.replaceAll(" ", ", ")}) ON event_outbox TO <role>;
      GRANT SELECT (${PURGE_READS.data_requests.replaceAll(" ", ", ")}) ON data_requests TO <role>;
      GRANT SELECT (expires_at) ON request_gate_buckets TO <role>; GRANT SELECT (day) ON request_gate_salts TO <role>`,
  },
];
