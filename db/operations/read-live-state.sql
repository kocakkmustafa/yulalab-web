-- WEB-129: READ-ONLY report of which db/migrations/*.sql files a database already carries.
-- It answers the question WEB-048 left open ("which files are already applied?") before any
-- file in db/operations/migration-order.json is applied to a live database.
--
--   PGOPTIONS='-c search_path=<schema>' psql "$DATABASE_URL" --no-psqlrc --file db/operations/read-live-state.sql
--
-- <schema> is the schema the migrations were applied to (the one the apply-* scripts take as
-- target_schema). The script looks at that schema only: current_schema().
--
-- What it reads: the system catalogs (pg_class, pg_namespace, pg_trigger, pg_attribute,
-- pg_constraint, pg_proc, pg_policy) and the migration ledger yulalab_migration_ledger (migration
-- id and UTC time of each row only). It never reads a row of attributions, leads, lead_consents,
-- event_outbox, data_requests, the request-gate tables, the two count tables or the request proofs, so no personal data can appear in the
-- output. It prints no connection string, host, project reference or key.
--
-- What it writes: nothing. One READ ONLY transaction, SELECT statements only, then ROLLBACK;
-- tests/read-live-state.test.ts rejects any other statement in this file.
--
-- Output: one table, columns sira, migration, durum, dayanak. durum is one of
--   uygulanmış    every trace the file leaves is present
--   uygulanmamış  no trace of the file is present
--   belirsiz      only some traces are present, or the file leaves no trace of its own
-- dayanak says how many traces were found and which are missing. Rows with a name in brackets
-- are context, not migrations. The answer is evidence from the catalog, not a proof: 0004_studio
-- leaves nothing the later files do not also leave, so it is always belirsiz when the table exists.
--
-- Ledger read: needs SELECT on yulalab_migration_ledger (run as the migration role). Without it the
-- script still runs and says so in the (defter) row; the 0004 row then cannot reach uygulanmış.
\set ON_ERROR_STOP on
BEGIN READ ONLY;

-- The ledger may not exist (nothing applied yet), so it is read only after the catalog says it can be.
SELECT coalesce(current_schema(), '') AS cur_schema,
       coalesce((
         SELECT count(*) = 2 AND has_table_privilege(c.oid, 'SELECT')
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute a ON a.attrelid = c.oid
          WHERE n.nspname = current_schema()
            AND c.relname = 'yulalab_migration_ledger'
            AND c.relkind IN ('r', 'p')
            AND a.attname IN ('migration_id', 'applied_at')
            AND a.attnum > 0
            AND NOT a.attisdropped
          GROUP BY c.oid
       ), false) AS has_ledger \gset

\set ledger_ids ''
\if :has_ledger
SELECT ',' || coalesce(string_agg(migration_id || '@' || to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ',' ORDER BY applied_at, migration_id), '') || ',' AS ledger_ids
  FROM :"cur_schema".yulalab_migration_ledger \gset
\endif

WITH
ctx AS (SELECT current_schema() AS s),
rel AS (
  SELECT c.relname::text AS relname, c.relkind::text AS relkind,
         c.relrowsecurity AS rls, c.relforcerowsecurity AS frc,
         obj_description(c.oid, 'pg_class') AS cmt
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN ctx ON n.nspname = ctx.s
),
trg AS (
  SELECT c.relname::text AS relname, t.tgname::text AS tgname
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN ctx ON n.nspname = ctx.s
   WHERE NOT t.tgisinternal
),
col AS (
  SELECT c.relname::text AS relname, a.attname::text AS attname
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN ctx ON n.nspname = ctx.s
   WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')
),
con AS (
  SELECT c.relname::text AS relname, k.conname::text AS conname,
         pg_get_constraintdef(k.oid) AS def,
         obj_description(k.oid, 'pg_constraint') AS cmt
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN ctx ON n.nspname = ctx.s
),
pol AS (
  SELECT c.relname::text AS relname, p.polname::text AS polname
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN ctx ON n.nspname = ctx.s
),
fn AS (
  SELECT p.proname::text AS proname, obj_description(p.oid, 'pg_proc') AS cmt
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN ctx ON n.nspname = ctx.s
),
-- The anonymous event allowlist: the names inside the CHECK, not any row.
allow AS (
  SELECT con.def, con.cmt,
         ARRAY(SELECT m[1] FROM regexp_matches(con.def, '''([^'']+)''::text', 'g') AS m) AS names
    FROM con
   WHERE con.relname = 'attributions' AND con.conname = 'attributions_event_name_check'
),
loc AS (
  SELECT con.def, con.cmt
    FROM con
   WHERE con.relname = 'attributions' AND con.conname = 'attributions_locale_check'
),
aflag AS (
  SELECT EXISTS (SELECT 1 FROM allow) AS present,
         coalesce((SELECT cardinality(allow.names) FROM allow), 0) AS n,
         coalesce((SELECT allow.names @> ARRAY['home_view', 'lead_form_started', 'lead_form_submitted'] FROM allow), false) AS funnel,
         (SELECT allow.cmt FROM allow) AS cmt
),
-- The twenty-four files, in the order of db/operations/migration-order.json.
mig(sira, dosya) AS (
  VALUES (1, '0001_attribution.sql'),
         (2, '0002_leads_consents_outbox.sql'),
         (3, '0003_data_request_verification.sql'),
         (4, '0004_access_boundary.sql'),
         (5, '0004_studio_qualified_event.sql'),
         (6, '0005_studio_acceptance_metric.sql'),
         (7, '0006_funnel_events_locales.sql'),
         (8, '0007_purge_expired_function.sql'),
         (9, '0008_purge_count_view.sql'),
         (10, '0009_request_gate.sql'),
         (11, '0010_purge_request_gate.sql'),
         (12, '0011_data_request_product.sql'),
         (13, '0012_data_request_lifecycle.sql'),
         (14, '0013_open_request_ceiling.sql'),
         (15, '0014_mail_drain_lease.sql'),
         (16, '0015_mail_send_marker.sql'),
         (17, '0016_purge_role_columns.sql'),
         (18, '0017_manual_purge_send_marker.sql'),
         (19, '0018_purge_ended_gate_rows.sql'),
         (20, '0019_display_locale.sql'),
         (21, '0020_narrow_database_rights.sql'),
         (22, '0021_mail_quota_hours.sql'),
         (23, '0022_field_speed_counts.sql'),
         (24, '0023_data_request_functions.sql'),
         (25, '0024_visit_totals.sql'),
         (26, '0025_data_request_proofs.sql'),
         (27, '0026_purge_due_ages.sql'),
         (28, '0027_tally_login.sql')
),
-- The traces each file leaves. kind: table, index, view, rls (RLS enabled and forced), trigger and
-- column and constraint and policy (a = table, b = name), function (a = name), ledger_row (a = id),
-- rel_marker / con_marker / fn_marker (comment of the object matches the regex c: the files stamp
-- their objects with yulalab:migration=NNNN), funnel_names, locale_14.
items(sira, kind, a, b, c) AS (
  VALUES
  (1, 'table', 'attributions', NULL, NULL),
  (1, 'index', 'attributions_session_idx', NULL, NULL),
  (1, 'index', 'attributions_product_idx', NULL, NULL),
  (1, 'index', 'attributions_purge_idx', NULL, NULL),

  (2, 'table', 'leads', NULL, NULL),
  (2, 'table', 'lead_consents', NULL, NULL),
  (2, 'table', 'event_outbox', NULL, NULL),
  (2, 'table', 'data_requests', NULL, NULL),
  (2, 'trigger', 'leads', 'leads_set_retention', NULL),
  (2, 'trigger', 'event_outbox', 'outbox_set_purge', NULL),
  (2, 'index', 'leads_retention_idx', NULL, NULL),
  (2, 'index', 'leads_created_idx', NULL, NULL),
  (2, 'index', 'outbox_undelivered_idx', NULL, NULL),
  (2, 'index', 'outbox_purge_idx', NULL, NULL),
  (2, 'index', 'data_requests_email_idx', NULL, NULL),

  (3, 'column', 'data_requests', 'verification_token_hash', NULL),
  (3, 'column', 'data_requests', 'verification_expires_at', NULL),
  (3, 'constraint', 'data_requests', 'verification_token_is_a_hash', NULL),
  (3, 'index', 'data_requests_token_idx', NULL, NULL),

  (4, 'table', 'yulalab_migration_ledger', NULL, NULL),
  (4, 'ledger_row', '0001-0004-access-boundary-v2', NULL, NULL),
  (4, 'column', 'data_requests', 'verification_sent_at', NULL),
  (4, 'column', 'data_requests', 'verification_token_key_id', NULL),
  (4, 'column', 'data_requests', 'verification_queue_expires_at', NULL),
  (4, 'column', 'data_requests', 'purge_at', NULL),
  (4, 'constraint', 'data_requests', 'verification_delivery_window', NULL),
  (4, 'constraint', 'data_requests', 'verification_key_id_is_safe', NULL),
  (4, 'constraint', 'data_requests', 'data_request_purge_after_creation', NULL),
  (4, 'index', 'data_requests_queue_expiry_idx', NULL, NULL),
  (4, 'index', 'data_requests_purge_idx', NULL, NULL),
  (4, 'rls', 'attributions', NULL, NULL),
  (4, 'rls', 'leads', NULL, NULL),
  (4, 'rls', 'lead_consents', NULL, NULL),
  (4, 'rls', 'event_outbox', NULL, NULL),
  (4, 'rls', 'data_requests', NULL, NULL),
  (4, 'policy', 'attributions', 'yulalab_intake_access', NULL),
  (4, 'policy', 'data_requests', 'yulalab_mail_update', NULL),

  (6, 'index', 'data_requests_recipient_cooldown_idx', NULL, NULL),
  (6, 'index', 'data_requests_global_window_idx', NULL, NULL),
  (6, 'index', 'event_outbox_studio_qualified_once', NULL, NULL),
  (6, 'trigger', 'event_outbox', 'event_outbox_bind_studio_qualified', NULL),
  (6, 'function', 'enforce_studio_qualified_route', NULL, NULL),
  (6, 'con_marker', 'attributions', 'attributions_event_name_check', '^yulalab:migration=(0005|0006):'),

  (7, 'con_marker', 'attributions', 'attributions_event_name_check', '^yulalab:migration=0006:'),
  (7, 'con_marker', 'attributions', 'attributions_locale_check', '^yulalab:migration=0006:'),
  (7, 'funnel_names', 'allowlist has home_view+lead_form_started+lead_form_submitted', NULL, NULL),
  (7, 'locale_14', 'locale check lists 14 locales', NULL, NULL),

  (8, 'function', 'purge_expired', NULL, NULL),
  (8, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0007|0010|0012|0013|0017|0018|0021|0022|0025):'),

  (9, 'view', 'purge_pending_counts', NULL, NULL),
  (9, 'rel_marker', 'purge_pending_counts', NULL, '^yulalab:migration=(0008|0010):'),

  (10, 'table', 'request_gate_buckets', NULL, NULL),
  (10, 'table', 'request_gate_salts', NULL, NULL),
  (10, 'index', 'request_gate_buckets_expires_idx', NULL, NULL),
  (10, 'rls', 'request_gate_buckets', NULL, NULL),
  (10, 'rls', 'request_gate_salts', NULL, NULL),
  (10, 'rel_marker', 'request_gate_buckets', NULL, '^yulalab:migration=0009:'),
  (10, 'rel_marker', 'request_gate_salts', NULL, '^yulalab:migration=0009:'),

  (11, 'view', 'purge_due_schedule', NULL, NULL),
  (11, 'rel_marker', 'purge_due_schedule', NULL, '^yulalab:migration=(0010|0012|0013|0017):'),
  (11, 'rel_marker', 'purge_pending_counts', NULL, '^yulalab:migration=0010:'),
  (11, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0010|0012|0013|0017|0018|0021|0022|0025):'),

  (12, 'column', 'data_requests', 'product', NULL),

  (13, 'column', 'data_requests', 'assigned_to', NULL),
  (13, 'constraint', 'data_requests', 'data_requests_assigned_to_internal_id', NULL),
  (13, 'index', 'event_outbox_staff_notice_once', NULL, NULL),
  (13, 'rel_marker', 'purge_due_schedule', NULL, '^yulalab:migration=(0012|0013|0017):'),
  (13, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0012|0013|0017|0018|0021|0022|0025):'),

  (14, 'rel_marker', 'purge_due_schedule', NULL, '^yulalab:migration=(0013|0017):'),
  (14, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0013|0017|0018|0021|0022|0025):'),

  (15, 'table', 'mail_drain_lease', NULL, NULL),
  (15, 'rls', 'mail_drain_lease', NULL, NULL),
  (15, 'policy', 'mail_drain_lease', 'yulalab_mail_update', NULL),
  (15, 'rel_marker', 'mail_drain_lease', NULL, '^yulalab:migration=0014:'),

  (16, 'column', 'event_outbox', 'send_started_at', NULL),

  (17, 'rel_marker', 'data_requests', NULL, '^yulalab:migration=0016:'),

  (18, 'rel_marker', 'purge_due_schedule', NULL, '^yulalab:migration=0017:'),
  (18, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0017|0018|0021|0022|0025):'),

  (19, 'policy', 'request_gate_buckets', 'yulalab_purge_ended_only', NULL),
  (19, 'policy', 'request_gate_salts', 'yulalab_purge_ended_only', NULL),
  (19, 'rel_marker', 'purge_due_schedule', NULL, '[+]0018'),
  (19, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0018|0021|0022|0025):'),

  (20, 'column', 'leads', 'display_locale', NULL),
  (20, 'column', 'data_requests', 'display_locale', NULL),
  (20, 'constraint', 'leads', 'leads_display_locale_shape', NULL),
  (20, 'constraint', 'data_requests', 'data_requests_display_locale_shape', NULL),

  (21, 'fn_marker', 'guard_data_request_change', NULL, '^yulalab:migration=0020:'),
  (21, 'fn_marker', 'guard_request_gate_count', NULL, '^yulalab:migration=0020:'),
  (21, 'fn_marker', 'guard_mail_queue_change', NULL, '^yulalab:migration=0020:'),
  (21, 'trigger', 'data_requests', 'data_requests_guard', NULL),
  (21, 'trigger', 'request_gate_buckets', 'request_gate_buckets_guard', NULL),
  (21, 'trigger', 'event_outbox', 'event_outbox_guard', NULL),
  (21, 'policy', 'attributions', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'leads', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'event_outbox', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'data_requests', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'request_gate_buckets', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'request_gate_salts', 'yulalab_intake_new_only', NULL),
  (21, 'policy', 'attributions', 'yulalab_purge_due_only', NULL),
  (21, 'policy', 'leads', 'yulalab_purge_due_only', NULL),
  (21, 'policy', 'event_outbox', 'yulalab_purge_due_only', NULL),
  (21, 'policy', 'data_requests', 'yulalab_purge_due_only', NULL),

  (22, 'table', 'mail_quota_hours', NULL, NULL),
  (22, 'rls', 'mail_quota_hours', NULL, NULL),
  (22, 'rel_marker', 'mail_quota_hours', NULL, '^yulalab:migration=0021:'),
  (22, 'rel_marker', 'purge_due_schedule', NULL, '[+]0021'),
  (22, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0021|0022|0025):'),

  (23, 'table', 'field_speed_counts', NULL, NULL),
  (23, 'rls', 'field_speed_counts', NULL, NULL),
  (23, 'rel_marker', 'field_speed_counts', NULL, '^yulalab:migration=0022:'),
  (23, 'rel_marker', 'purge_due_schedule', NULL, '[+]0022'),
  (23, 'view', 'field_speed_report', NULL, NULL),
  (23, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=(0022|0025):'),
  -- 0023
  (24, 'table', 'data_request_completion_key', NULL, NULL),
  (24, 'rls', 'data_request_completion_key', NULL, NULL),
  (24, 'rel_marker', 'data_request_completion_key', NULL, '^yulalab:migration=0023:'),
  (24, 'fn_marker', 'verify_data_request', NULL, '^yulalab:migration=0023:'),
  (24, 'fn_marker', 'complete_data_request', NULL, '^yulalab:migration=0023:'),
  (24, 'policy', 'data_requests', 'yulalab_request_functions', NULL),
  (24, 'policy', 'event_outbox', 'yulalab_request_functions', NULL),
  -- 0024
  (25, 'fn_marker', 'visit_totals', NULL, '^yulalab:migration=0024:'),
  -- 0025
  (26, 'table', 'data_request_proofs', NULL, NULL),
  (26, 'rls', 'data_request_proofs', NULL, NULL),
  (26, 'rel_marker', 'data_request_proofs', NULL, '^yulalab:migration=0025:'),
  (26, 'trigger', 'data_requests', 'data_requests_keep_proof', NULL),
  (26, 'fn_marker', 'keep_data_request_proof', NULL, '^yulalab:migration=0025:'),
  (26, 'rel_marker', 'purge_due_schedule', NULL, '[+]0025'),
  (26, 'fn_marker', 'purge_expired', NULL, '^yulalab:migration=0025:'),
  -- 0026
  (27, 'view', 'purge_due_ages', NULL, NULL),
  (27, 'rel_marker', 'purge_due_ages', NULL, '^yulalab:migration=0026:'),
  -- 0027
  (28, 'policy', 'attributions', 'yulalab_tally_insert', NULL),
  (28, 'policy', 'field_speed_counts', 'yulalab_tally_select', NULL),
  (28, 'policy', 'field_speed_counts', 'yulalab_tally_insert', NULL),
  (28, 'policy', 'field_speed_counts', 'yulalab_tally_update', NULL),
  (28, 'table', 'visit_day_places', NULL, NULL),
  (28, 'rls', 'visit_day_places', NULL, NULL),
  (28, 'rel_marker', 'visit_day_places', NULL, '^yulalab:migration=0027:'),
  (28, 'trigger', 'attributions', 'attributions_take_place', NULL),
  (28, 'fn_marker', 'take_visit_place', NULL, '^yulalab:migration=0027:'),
  (28, 'view', 'visit_full_days', NULL, NULL),
  (28, 'rel_marker', 'visit_full_days', NULL, '^yulalab:migration=0027:')
),
checked AS (
  SELECT i.sira,
         i.kind || ' ' || i.a || coalesce('.' || i.b, '') AS label,
         coalesce(
           CASE i.kind
             WHEN 'table' THEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = i.a AND rel.relkind IN ('r', 'p'))
             WHEN 'index' THEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = i.a AND rel.relkind = 'i')
             WHEN 'view' THEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = i.a AND rel.relkind = 'v')
             WHEN 'rls' THEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = i.a AND rel.rls AND rel.frc)
             WHEN 'trigger' THEN EXISTS (SELECT 1 FROM trg WHERE trg.relname = i.a AND trg.tgname = i.b)
             WHEN 'column' THEN EXISTS (SELECT 1 FROM col WHERE col.relname = i.a AND col.attname = i.b)
             WHEN 'constraint' THEN EXISTS (SELECT 1 FROM con WHERE con.relname = i.a AND con.conname = i.b)
             WHEN 'policy' THEN EXISTS (SELECT 1 FROM pol WHERE pol.relname = i.a AND pol.polname = i.b)
             WHEN 'function' THEN EXISTS (SELECT 1 FROM fn WHERE fn.proname = i.a)
             WHEN 'rel_marker' THEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = i.a AND rel.cmt ~ i.c)
             WHEN 'con_marker' THEN EXISTS (SELECT 1 FROM con WHERE con.relname = i.a AND con.conname = i.b AND con.cmt ~ i.c)
             WHEN 'fn_marker' THEN EXISTS (SELECT 1 FROM fn WHERE fn.proname = i.a AND fn.cmt ~ i.c)
             WHEN 'ledger_row' THEN strpos(:'ledger_ids', ',' || i.a || '@') > 0
             WHEN 'funnel_names' THEN (SELECT aflag.funnel FROM aflag)
             WHEN 'locale_14' THEN EXISTS (SELECT 1 FROM loc WHERE loc.def LIKE '%zh-Hans%')
           END,
           false) AS present
    FROM items i
),
res AS (
  SELECT checked.sira,
         count(*) AS total,
         count(*) FILTER (WHERE checked.present) AS have,
         string_agg(checked.label, ', ' ORDER BY checked.label) FILTER (WHERE NOT checked.present) AS missing
    FROM checked
   GROUP BY checked.sira
)
SELECT t.sira, t.migration, t.durum, t.dayanak
  FROM (
    SELECT 0 AS sira, '(ortam)' AS migration, '-' AS durum,
           'veritabanı adı=' || current_database()
           || '; şema=' || coalesce(current_schema(), '(yok)')
           || '; sunucu=' || current_setting('server_version')
           || '; salt-okur işlem=' || current_setting('transaction_read_only')
           || ' (form arka ucunun bağlantı adresindeki veritabanı yoludur; adres, ref ve anahtar yazdırılmaz)' AS dayanak
    UNION ALL
    SELECT m.sira, m.dosya,
           CASE WHEN m.sira = 5 THEN
                  CASE WHEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = 'attributions' AND rel.relkind IN ('r', 'p'))
                       THEN 'belirsiz' ELSE 'uygulanmamış' END
                WHEN x.have = x.total THEN 'uygulanmış'
                WHEN x.have = 0 THEN 'uygulanmamış'
                ELSE 'belirsiz'
           END,
           CASE WHEN m.sira = 5 THEN
                  CASE WHEN EXISTS (SELECT 1 FROM rel WHERE rel.relname = 'attributions' AND rel.relkind IN ('r', 'p'))
                       THEN 'kendi izi yok: bıraktığı izin listesi 0001 ile aynıdır ve 0005/0006 kısıtı yeniden yazar; uygulanıp uygulanmadığı katalogdan ayırt edilemez (gereksizdir, 0005 ve 0006 geçersiz kılar)'
                       ELSE 'attributions tablosu yok' END
                ELSE x.have || '/' || x.total || ' iz var' || coalesce('; eksik: ' || x.missing, '')
           END
      FROM mig m
      LEFT JOIN res x ON x.sira = m.sira
    UNION ALL
    SELECT 28, '(izin listesi)', '-',
           CASE WHEN NOT a.present THEN 'attributions_event_name_check yok'
                ELSE a.n || ' ad: ' || (SELECT array_to_string(allow.names, ',') FROM allow)
                     || '; kısıt yorumu=' || coalesce(a.cmt, 'yok')
           END
      FROM aflag a
    UNION ALL
    SELECT 29, '(defter)', '-',
           CASE WHEN NOT EXISTS (SELECT 1 FROM rel WHERE rel.relname = 'yulalab_migration_ledger' AND rel.relkind IN ('r', 'p'))
                  THEN 'yulalab_migration_ledger tablosu yok'
                WHEN NOT :'has_ledger'::boolean THEN 'tablo var ama okunamadı (SELECT yetkisi ya da sütun biçimi)'
                WHEN :'ledger_ids' = ',,' THEN 'tablo var, satır yok'
                ELSE 'satırlar (kimlik@UTC zamanı): ' || trim(both ',' from :'ledger_ids')
           END
    UNION ALL
    SELECT 30, '(uyarı)', 'dikkat',
           'izin listesi 0006 adlarını içermiyor ama 0006 sonrası izler var: eski bir 0004 ya da 0005 sonradan koşmuş olabilir; anonim olay izin listesi daralmış olur (db/operations/migration-order.json constraintNote)'
      FROM aflag a
     WHERE a.present AND NOT a.funnel
       AND (EXISTS (SELECT 1 FROM rel WHERE rel.relname IN ('purge_pending_counts', 'request_gate_buckets'))
            OR EXISTS (SELECT 1 FROM fn WHERE fn.proname = 'purge_expired')
            OR EXISTS (SELECT 1 FROM con WHERE con.relname = 'attributions' AND con.conname = 'attributions_locale_check' AND con.cmt ~ '^yulalab:migration=0006:'))
  ) t
 ORDER BY t.sira;

ROLLBACK;
