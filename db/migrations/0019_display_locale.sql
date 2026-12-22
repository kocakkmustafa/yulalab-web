-- YL-065 b: the language of the PAGE a form was sent from (one of the 14 site languages), beside the language the record
-- is handled in (`leads.locale` and the queue row: tr or en, unchanged). Two additive columns and nothing else:
-- leads.display_locale and data_requests.display_locale, text, empty allowed, no default.
--
-- What this file does NOT do: no row is changed, no existing column, constraint, index, policy or grant is touched. Old
-- rows get NULL, which means "page language not recorded" and never a language. The CHECK is a shape, not a list: the
-- route checks the value against the site's languages, so a 15th language needs no migration.
--
-- Rights: no new one. Intake (INSERT) and mail (SELECT) hold table rights from 0004 and reach the new columns; mail
-- cannot write them, the purge role cannot read them (0016). The last block checks these two limits (not the right of
-- intake: tests/db-role-matrix.test.ts) and stops otherwise.
--
-- Apply as the table owner after 0016 with `yulalab.mail_role` and `yulalab.purge_role` set, BEFORE the site code that
-- sends the page language (that code also works without the columns: it then stores the record without it). Own
-- transaction, like 0011: a failed check leaves nothing behind. Running it again is safe.
-- Local candidate only; production application stays a separate founder gate (YENI-30).
-- Rollback (manual, a founder/ops step): deploy the previous code; it names its columns and works with these in place.
-- Only if the columns must go, as the table owner (discards the stored page languages and nothing else):
--   BEGIN; SET LOCAL lock_timeout = '400ms';
--   ALTER TABLE leads DROP COLUMN display_locale; ALTER TABLE data_requests DROP COLUMN display_locale; COMMIT;
-- The runner's ledger still says "applied" after that: delete its row for this file before applying it again with the
-- runner (docs/operations/migration-runner.md).
BEGIN;

-- Each ALTER needs a brief ACCESS EXCLUSIVE lock, and the first is kept while the second waits. A lead has 1 s for the
-- database, so give up early (nothing is changed) when a backup or another long reader holds a table: run it again later.
SET LOCAL lock_timeout = '400ms';

-- Same pg_temp pinning as 0011: a session-local shadow must not absorb the unqualified DDL.
DO $$
DECLARE
    target_schema text := current_schema();
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe display-locale target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    IF mail_role IS NULL OR to_regrole(quote_ident(mail_role)) IS NULL
       OR purge_role IS NULL OR to_regrole(quote_ident(purge_role)) IS NULL THEN
        RAISE EXCEPTION 'yulalab.mail_role and yulalab.purge_role must name existing roles';
    END IF;
    -- The right names, not only existing ones: otherwise the last block would check a role that has no rights anyway.
    IF NOT has_table_privilege(mail_role, 'leads', 'SELECT') OR NOT has_table_privilege(purge_role, 'leads', 'DELETE') THEN
        RAISE EXCEPTION 'yulalab.mail_role or yulalab.purge_role does not name the role of 0004';
    END IF;
END
$$;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS display_locale text NULL
    CONSTRAINT leads_display_locale_shape CHECK (display_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$');
ALTER TABLE data_requests ADD COLUMN IF NOT EXISTS display_locale text NULL
    CONSTRAINT data_requests_display_locale_shape CHECK (display_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$');

-- Postflight: fail before commit if a column is not the one described above, or a role reaches further than intended.
DO $$
DECLARE
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['leads', 'data_requests'] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_attribute a
              JOIN pg_constraint c ON c.conrelid = a.attrelid AND c.conname = tbl || '_display_locale_shape'
             WHERE a.attrelid = to_regclass(tbl) AND a.attname = 'display_locale' AND NOT a.attisdropped
               AND a.atttypid = 'text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND c.convalidated
               AND pg_get_constraintdef(c.oid) = $c$CHECK ((display_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'::text))$c$
        ) THEN
            RAISE EXCEPTION '%.display_locale exists but is not the column of 0019', tbl;
        END IF;
        IF has_column_privilege(mail_role, tbl, 'display_locale', 'INSERT, UPDATE') THEN
            RAISE EXCEPTION 'the mail role can write %.display_locale', tbl;
        END IF;
        IF has_column_privilege(purge_role, tbl, 'display_locale', 'SELECT, INSERT, UPDATE') THEN
            RAISE EXCEPTION 'apply 0016 before 0019: the purge role reaches %.display_locale', tbl;
        END IF;
    END LOOP;
END
$$;

COMMIT;
