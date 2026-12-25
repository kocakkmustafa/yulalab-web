/**
 * YL-071a: what every database role may do, in ONE place. tests/db-role-matrix.test.ts reads the real tables, columns,
 * functions and roles from a database with all migrations and compares them with this file, so a new table, column,
 * function or role without an answer here turns it red. Everything not listed is forbidden and is tried for real.
 *
 * A right without brackets covers the whole table; `UPDATE(a b)` covers only those columns; "" is nothing; "ALL" is
 * an owner's full set (the table owner can also lift row security, so its login reaches every row). Row rules narrow some
 * of these rights further (ROW_RULES below, 0018, 0020 to 0022, 0025 and 0027). Decide a new entry by what the code of that role needs, never
 * by copying what the test printed.
 *
 * YL-061g (migration 0020): the 17 rights YL-071a had found wider than the code needs are gone; the columns below are the
 * ones the code names. The intake role's SELECT on all of event_outbox and data_requests stays: its code reads the whole
 * row through to_jsonb (mail-admission.ts, data-requests.ts), and PostgreSQL allows that only with a right on every column.
 */
export const ROLE_NAMES = ["owner", "viewowner", "intake", "mail", "purge", "count", "tally"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];
type Answer = Record<RoleName, string> & {
  columns: string;
  /** "forced": row security is on and forced. The two ledgers hold no personal data and no application role has a right there. */
  rowSecurity: "forced" | "none";
};

/** What a purge reads: the purge role itself, and the owner of the two purge views. */
const PURGE_READS = {
  leads: "retention_until",
  event_outbox: "aggregate_id delivered_at event_type purge_at send_started_at",
  data_requests: "completed_at created_at id purge_at verification_expires_at verification_queue_expires_at verification_sent_at verification_state",
};

export const RELATIONS: Record<string, Answer> = {
  attributions: {
    columns: "campaign content created_at event_name event_version id locale medium page_path product_slug purge_at session_id_hash source target_category target_url",
    rowSecurity: "forced",
    // The view owner also owns visit_totals() (0024), which counts different session values: four columns, no page, tag or language.
    owner: "ALL", viewowner: "SELECT(created_at event_name product_slug purge_at session_id_hash)",
    // 0027: only the tally role counts; the form role lost its right.
    intake: "", mail: "", purge: "SELECT(purge_at) DELETE", count: "",
    tally: "INSERT(campaign content created_at event_name event_version locale medium page_path product_slug purge_at session_id_hash source target_category target_url)",
  },
  leads: {
    columns: "company created_at dedupe_key display_locale email id intent locale message name product_slug retention_until status",
    rowSecurity: "forced",
    owner: "ALL", viewowner: `SELECT(${PURGE_READS.leads})`,
    intake: "SELECT(created_at dedupe_key email id intent message product_slug) INSERT(company created_at dedupe_key display_locale email intent locale message name product_slug)",
    mail: "SELECT(created_at display_locale id)",
    purge: `SELECT(${PURGE_READS.leads}) DELETE`, count: "", tally: "",
  },
  lead_consents: {
    columns: "accepted_at id lawful_basis lead_id notice_version",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "", intake: "INSERT(accepted_at lawful_basis lead_id notice_version)", mail: "", purge: "", count: "", tally: "",
  },
  event_outbox: {
    columns: "aggregate_id attempts created_at delivered_at event_type id payload_json purge_at send_started_at",
    rowSecurity: "forced",
    owner: "ALL", viewowner: `SELECT(${PURGE_READS.event_outbox}) INSERT(aggregate_id created_at event_type payload_json)`, intake: "SELECT INSERT(aggregate_id created_at event_type payload_json)",
    mail: "SELECT UPDATE(attempts delivered_at purge_at send_started_at) DELETE",
    purge: `SELECT(${PURGE_READS.event_outbox}) DELETE`, count: "", tally: "",
  },
  data_requests: {
    columns: "assigned_to completed_at created_at display_locale email id product purge_at request_type verification_expires_at verification_queue_expires_at verification_sent_at verification_state verification_token_hash verification_token_key_id",
    rowSecurity: "forced",
    // The view owner also owns the two functions of 0023 (verify, complete): what they read and change, nothing else.
    owner: "ALL", viewowner: "SELECT(completed_at created_at id product purge_at verification_expires_at verification_queue_expires_at verification_sent_at verification_state verification_token_hash) UPDATE(assigned_to completed_at verification_state verification_token_hash)",
    intake: "SELECT INSERT(created_at display_locale email id product purge_at request_type verification_queue_expires_at verification_state verification_token_hash verification_token_key_id) UPDATE(assigned_to completed_at verification_state verification_token_hash)",
    mail: "SELECT(created_at display_locale email id purge_at request_type verification_expires_at verification_queue_expires_at verification_sent_at verification_state verification_token_hash verification_token_key_id) UPDATE(purge_at verification_expires_at verification_sent_at verification_state verification_token_hash)",
    purge: `SELECT(${PURGE_READS.data_requests}) UPDATE(verification_state verification_token_hash) DELETE`, count: "", tally: "",
  },
  // 0023: digest and end of the staff credential. No login reads it; the table owner writes it (set-completion-key.sql).
  data_request_completion_key: {
    columns: "expires_at one_row proof_sha256",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT(expires_at proof_sha256)", intake: "", mail: "", purge: "", count: "", tally: "",
  },
  request_gate_buckets: {
    columns: "expires_at hits key scope window_start",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT(expires_at)", intake: "SELECT INSERT UPDATE(expires_at hits window_start) DELETE", mail: "", purge: "SELECT(expires_at) DELETE", count: "", tally: "",
  },
  request_gate_salts: {
    columns: "created_at day salt",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT(day)", intake: "SELECT(day salt) INSERT(day salt) DELETE", mail: "", purge: "SELECT(day) DELETE", count: "", tally: "",
  },
  mail_drain_lease: {
    columns: "acquired_at expires_at name owner",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "", intake: "", mail: "SELECT UPDATE(acquired_at expires_at owner)", purge: "", count: "", tally: "",
  },
  // 0021 and 0022: numbers only. Nobody but the purge deletes, and it reaches only what is past its period (ROW_RULES).
  mail_quota_hours: {
    columns: "hour staff verification",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT(hour)", intake: "SELECT", mail: "SELECT INSERT UPDATE(staff verification)", purge: "SELECT(hour) DELETE", count: "", tally: "",
  },
  field_speed_counts: {
    columns: "device hits metric page value week",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT", intake: "", mail: "", purge: "SELECT(week) DELETE", count: "", tally: "SELECT INSERT UPDATE(hits)",
  },
  // 0025: what stays of a handled data request. Written by its trigger with the view owner's rights; no login reads the number or the result.
  data_request_proofs: {
    columns: "closed_on request_number result",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT(closed_on) INSERT(closed_on request_number result)", intake: "", mail: "", purge: "SELECT(closed_on) DELETE", count: "", tally: "",
  },
  // The only way the speed numbers leave the table: percentiles of at least 100 values (0022).
  field_speed_report: {
    columns: "device metric p75 page sample",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "", count: "SELECT", tally: "",
  },
  // 0027: how many visits a day has stored, in eight counters. Only its trigger function and its view reach it.
  visit_day_places: {
    columns: "day full_at place stored",
    rowSecurity: "forced",
    owner: "ALL", viewowner: "SELECT INSERT(day place) UPDATE(full_at stored) DELETE", intake: "", mail: "", purge: "", count: "", tally: "",
  },
  visit_full_days: {
    columns: "day full_from",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "", count: "SELECT", tally: "",
  },
  yulalab_migration_ledger: {
    columns: "applied_at applied_by migration_id prestate",
    rowSecurity: "none",
    owner: "ALL", viewowner: "", intake: "", mail: "", purge: "", count: "", tally: "",
  },
  yulalab_migration_runner_ledger: {
    columns: "applied_at mode name sha256",
    rowSecurity: "none",
    owner: "ALL", viewowner: "", intake: "", mail: "", purge: "", count: "", tally: "",
  },
  // Views: the rows are read with the view owner's rights; only dates and numbers come out.
  purge_due_schedule: {
    columns: "due_from due_until target",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "SELECT", count: "", tally: "",
  },
  purge_pending_counts: {
    columns: "affected target",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "", count: "SELECT", tally: "",
  },
  // 0026: the same number per target, with the age of the due rows in whole days and fixed steps.
  purge_due_ages: {
    columns: "affected days_1_6 days_30_89 days_365_up days_7_29 days_90_364 oldest_days target today without_date",
    rowSecurity: "none",
    owner: "", viewowner: "ALL", intake: "", mail: "", purge: "", count: "SELECT", tally: "",
  },
};

/** Who may EXECUTE each function (its owner always can). There is no sequence. */
export const FUNCTIONS: Record<string, readonly RoleName[]> = {
  // The view owner's functions run with its rights (SECURITY DEFINER, 0023 and 0024); all others with those of their caller.
  "complete_data_request(uuid,text,text,text)": ["intake", "viewowner"],
  "enforce_studio_qualified_route()": ["owner"],
  "guard_data_request_change()": ["owner"],
  "guard_request_gate_count()": ["owner"],
  "guard_mail_queue_change()": ["owner"],
  // Runs only as the trigger of data_requests, with the rights of the view owner.
  "keep_data_request_proof()": ["viewowner"],
  "purge_expired(boolean,timestamp with time zone)": ["owner", "purge"],
  "set_lead_retention()": ["owner"],
  "set_outbox_purge()": ["owner"],
  // Runs only as the trigger of attributions, with the rights of the view owner.
  "take_visit_place()": ["viewowner"],
  "verify_data_request(text)": ["intake", "viewowner"],
  "visit_totals(integer)": ["count", "viewowner"],
};

/** Rights on schemas, the database, parameters and by default (languages, types and large objects are not read). PUBLIC keeps two PostgreSQL defaults. */
export const OTHER_RIGHTS: readonly string[] = [
  "PUBLIC: CONNECT on database",
  "PUBLIC: USAGE on schema public",
  ...["count", "intake", "mail", "purge", "tally", "viewowner"].map((role) => `${role}: USAGE on schema`),
];

type Probe = { role: RoleName; probe: string };
const NEW_REQUEST = "INSERT INTO data_requests (email, request_type, verification_state, verification_token_hash, verification_token_key_id, verification_queue_expires_at, purge_at, created_at) VALUES ('x@example.test', 'delete', 'pending', repeat('f', 64), 'k1', ";

/**
 * What a role holds the table or column right for and is refused all the same, by a row rule or a guard of 0020. `code`
 * 42501 is a refusal; "no row" is a DELETE that finds nothing it may delete. The first five tables' worked before 0020.
 */
export const ROW_RULES: ReadonlyArray<Probe & { code: "42501" | "no row" }> = [
  // The mail role: no own token on a waiting request, no early end, no longer or shorter life of the link or the row.
  { role: "mail", code: "42501", probe: "UPDATE data_requests SET verification_token_hash = repeat('d', 64) WHERE verification_state = 'pending'" },
  { role: "mail", code: "42501", probe: "UPDATE data_requests SET verification_state = 'expired', verification_token_hash = NULL WHERE verification_state = 'pending'" },
  { role: "mail", code: "42501", probe: "UPDATE data_requests SET verification_expires_at = 'infinity' WHERE verification_sent_at IS NOT NULL" },
  {
    role: "mail", code: "42501",
    probe: "UPDATE data_requests SET verification_sent_at = now() - interval '2 days', verification_expires_at = now() - interval '1 day' WHERE verification_sent_at IS NULL",
  },
  { role: "mail", code: "42501", probe: "UPDATE data_requests SET purge_at = 'infinity' WHERE verification_state = 'pending'" },
  { role: "mail", code: "42501", probe: "UPDATE data_requests SET purge_at = now() + interval '1 minute' WHERE verification_state = 'pending'" },
  // The mail role: a queue row is kept a day after sending, not longer, and a mail leaves now, not in the future.
  { role: "mail", code: "42501", probe: "UPDATE event_outbox SET purge_at = 'infinity'" },
  { role: "mail", code: "42501", probe: "UPDATE event_outbox SET purge_at = now()" },
  { role: "mail", code: "42501", probe: "UPDATE event_outbox SET delivered_at = NULL, send_started_at = 'infinity'" },
  // The form role: a request starts unproven, is proven only after its mail left, and nothing goes back.
  { role: "intake", code: "42501", probe: "INSERT INTO data_requests (email, request_type, verification_state, purge_at) VALUES ('x@example.test', 'delete', 'verified', now() + interval '1 day')" },
  { role: "intake", code: "42501", probe: `${NEW_REQUEST}now() + interval '1 day', 'infinity', now())` },
  { role: "intake", code: "42501", probe: `${NEW_REQUEST}'infinity', now() + interval '30 days', now())` },
  { role: "intake", code: "42501", probe: `${NEW_REQUEST}now() + interval '1 day', now() + interval '30 days', now() + interval '1 day')` },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL WHERE verification_state = 'pending' AND verification_sent_at IS NULL" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET verification_token_hash = repeat('d', 64) WHERE verification_state = 'pending'" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET verification_state = 'expired', verification_token_hash = NULL WHERE verification_state = 'pending'" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET verification_state = 'pending', verification_token_hash = repeat('d', 64) WHERE verification_state = 'verified'" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET verification_state = 'expired' WHERE verification_state = 'verified'" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET assigned_to = 'staff-1' WHERE verification_state = 'pending'" },
  { role: "intake", code: "42501", probe: "UPDATE data_requests SET completed_at = 'infinity', assigned_to = 'staff-1' WHERE verification_state = 'verified'" },
  // The form role: nothing is stored for longer than its period.
  { role: "intake", code: "42501", probe: "INSERT INTO leads (name, email, intent, message, locale, dedupe_key, created_at) VALUES ('X', 'x@example.test', 'studio', 'x', 'tr', repeat('e', 64), '2999-01-01')" },
  { role: "intake", code: "42501", probe: "INSERT INTO event_outbox (event_type, aggregate_id, payload_json, created_at) VALUES ('lead_internal_route', gen_random_uuid(), '{}', '2999-01-01')" },
  {
    role: "tally", code: "42501",
    probe: "INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path, purge_at) VALUES (1, repeat('f', 64), 'home_primary_cta', 'tr', '/tr', 'infinity')",
  },
  // The form role: a running count cannot be set back or stretched.
  { role: "intake", code: "42501", probe: "UPDATE request_gate_buckets SET hits = 1" },
  { role: "intake", code: "42501", probe: "UPDATE request_gate_buckets SET hits = hits + 1, expires_at = now()" },
  // The form role: no full counter and no day salt for a day to come.
  ...["'2999-01-01', 1, '2999-01-02'", "now(), 2147483647, now() + interval '1 day'"].map((values) =>
    ({ role: "intake", code: "42501", probe: `INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES (repeat('b', 64), 'probe', ${values})` }) as const),
  { role: "intake", code: "42501", probe: "INSERT INTO request_gate_salts (day, salt) VALUES ('2999-01-01', decode(repeat('ab', 32), 'hex'))" },
  // The tally role: speed counts of the running week only, and no other week can be written.
  { role: "tally", code: "42501", probe: "INSERT INTO field_speed_counts (week, device, page, metric, value, hits) VALUES (date_trunc('week', now() AT TIME ZONE 'UTC')::date - 7, 'phone', 'home', 'lcp', 1300, 1)" },
  // The purge role: only what is due.
  ...["attributions", "leads", "event_outbox", "data_requests", "mail_quota_hours", "field_speed_counts", "data_request_proofs"].map((table) => ({ role: "purge", code: "no row", probe: `DELETE FROM ${table}` }) as const),
  { role: "purge", code: "42501", probe: "UPDATE data_requests SET verification_state = 'expired', verification_token_hash = NULL" },
];

/**
 * Open after the last migration. The first two are closed by the second step of 0023 (db/operations/second-step-0023-request-rights.sql,
 * only after the site calls the functions); tests/data-request-functions.test.ts runs these very probes after it. Each probe
 * works today; `rule` is what stops it. When a migration closes one, its probe fails here: move it to ROW_RULES then.
 */
export const STILL_OPEN: ReadonlyArray<Probe & { rule: string }> = [
  {
    role: "intake", rule: "second step of 0023: only verify_data_request(), which takes the token of the link",
    probe: "UPDATE data_requests SET verification_state = 'verified', verification_token_hash = NULL WHERE verification_state = 'pending' AND verification_sent_at IS NOT NULL",
  },
  {
    role: "intake", rule: "second step of 0023: only complete_data_request(), which checks a proof of the staff credential",
    probe: "UPDATE data_requests SET completed_at = now(), assigned_to = 'staff-1' WHERE verification_state = 'verified'",
  },
  {
    role: "count", rule: "by a superuser: REVOKE EXECUTE ON FUNCTION lo_create(oid), lo_creat(integer), lo_from_bytea(oid, bytea) FROM PUBLIC",
    probe: "SELECT lo_from_bytea(0, 'x')",
  },
];
