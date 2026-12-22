-- YL-052f, SECOND STEP after migration 0023: the form role loses its UPDATE on data_requests, and can no longer queue the
-- note to staff itself: its login alone no longer changes a request; that takes the token of a link or the staff credential. Not a migration: the runner never applies it.
--
-- CONDITION, all of it (this file can check only the first; the operator confirms the others with `confirm`):
--   1. 0023 is applied;
--   2. the code that calls verify_data_request() and complete_data_request() is live on EVERY running copy of the site, and that was
--      read back on the live site; the release before it can no longer answer (older code gets an error from here on);
--   3. nobody will put the older release back without taking this step back first (below);
--   4. if staff close requests through the site: the key is stored (set-completion-key.sql). Without it every such call answers 503
--      from here on. This file prints what it finds.
--
--   psql "<address of the table owner>" --no-psqlrc --set=schema=<s> --set=intake_role=<r> \
--     --set=confirm=new-code-is-live-and-read-back --file db/operations/second-step-0023-request-rights.sql
--
-- One transaction. Waits at most 400 ms for a busy table, then stops with nothing changed: run it again. Repeating it is safe.
-- It changes no row, but counts what the old right may have left: (a) notes to staff for a request that is not proven, or that name
-- another product than their request: has to be 0; if not, somebody wrote notes by hand, and no request is acted on before each open
-- one was looked at; (b) notes without the product their request has: releases before YL-063 wrote them so, look the product
-- up in the request; (c) proven requests still open.
-- Afterwards read-effective-rights.sql needs --set=second_step_0023=done.
-- If 0020 is ever run again: 0020 -> 0021 -> 0022 -> 0023 -> this file, without a pause (0020 gives the UPDATE back).
-- With 0025 applied 0021 refuses there: use the order in the header of 0025.
--
-- Way back, as the table owner, in one transaction, at any time and before an older release goes live again; changes no row:
--   GRANT UPDATE (verification_state, verification_token_hash, completed_at, assigned_to) ON data_requests TO <intake role>;
--   DROP POLICY yulalab_intake_no_staff_notice ON event_outbox;
\set ON_ERROR_STOP on
\if :{?confirm} \else \set confirm '' \endif
SELECT :'confirm' = 'new-code-is-live-and-read-back' AS confirmed \gset
\if :confirmed
\else
  \warn read the condition in the header of this file first, then repeat with --set=confirm=...
  DO $$ BEGIN RAISE EXCEPTION 'refused, nothing changed'; END $$;
\endif
BEGIN;
SELECT set_config('search_path', format('%I, pg_catalog, pg_temp', :'schema'), true),
       set_config('lock_timeout', '400ms', true),
       set_config('yulalab.second_step_intake', :'intake_role', true) \g /dev/null
DO $$
DECLARE
    intake_role text := current_setting('yulalab.second_step_intake');
    fn text;
BEGIN
    IF to_regrole(quote_ident(intake_role)) IS NULL OR NOT has_any_column_privilege(intake_role, 'leads', 'INSERT') THEN
        RAISE EXCEPTION 'intake_role does not name the form role of 0004';
    END IF;
    FOREACH fn IN ARRAY ARRAY['verify_data_request(text)', 'complete_data_request(uuid, text, text, text)'] LOOP
        IF to_regprocedure(fn) IS NULL
           OR coalesce(obj_description(to_regprocedure(fn), 'pg_proc'), '') !~ '^yulalab:migration=0023:'
           OR NOT has_function_privilege(intake_role, to_regprocedure(fn), 'EXECUTE') THEN
            RAISE EXCEPTION 'apply 0023 first: % is missing or the form role may not call it', fn;
        END IF;
    END LOOP;
    LOCK TABLE event_outbox, data_requests IN ACCESS EXCLUSIVE MODE;
    -- A table-level REVOKE also takes the column grants of the same right.
    EXECUTE format('REVOKE UPDATE ON TABLE data_requests FROM %I', intake_role);
    DROP POLICY IF EXISTS yulalab_intake_no_staff_notice ON event_outbox;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_no_staff_notice ON event_outbox AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (event_type <> 'data_request_staff_notice')$policy$, intake_role);
    IF has_any_column_privilege(intake_role, 'data_requests', 'UPDATE') THEN
        RAISE EXCEPTION 'the form role still holds UPDATE on data_requests (granted by another role, or through PUBLIC)';
    END IF;
END
$$;
-- Forced row security hides the rows from their owner too; off inside this transaction only, as in 0014. Prints no digest, no id.
ALTER TABLE data_request_completion_key NO FORCE ROW LEVEL SECURITY;
ALTER TABLE data_requests NO FORCE ROW LEVEL SECURITY;
ALTER TABLE event_outbox NO FORCE ROW LEVEL SECURITY;
SELECT (SELECT count(*) FROM event_outbox n JOIN data_requests r ON r.id = n.aggregate_id
         WHERE n.event_type = 'data_request_staff_notice'
           AND (r.verification_state <> 'verified' OR n.payload_json->>'product' <> coalesce(r.product, ''))) AS odd_notes,
       (SELECT count(*) FROM event_outbox n JOIN data_requests r ON r.id = n.aggregate_id
         WHERE n.event_type = 'data_request_staff_notice' AND r.verification_state = 'verified'
           AND n.payload_json->>'product' IS NULL AND r.product IS NOT NULL) AS bare_notes,
       (SELECT count(*) FROM data_requests WHERE verification_state = 'verified' AND completed_at IS NULL) AS open_requests \gset
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE data_requests FORCE ROW LEVEL SECURITY;
SELECT coalesce((SELECT CASE WHEN expires_at > now() THEN 'stored, ends ' ELSE 'ENDED ' END || to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"')
                   FROM data_request_completion_key), 'NONE: closing a request through the site answers 503 until one is stored') AS key \gset
ALTER TABLE data_request_completion_key FORCE ROW LEVEL SECURITY;
COMMIT;
\echo done: the form role changes no data request any more. Completion key: :key
\echo staff notes that do not fit their request: :odd_notes (has to be 0); without its product, from an older release: :bare_notes; proven requests still open: :open_requests
