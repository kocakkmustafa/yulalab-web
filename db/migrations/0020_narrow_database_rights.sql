-- YL-061g: every database role keeps the rights its code uses and loses the rest (the points found by YL-071a; the
-- whole matrix with its test is tests/helpers/db-role-matrix.ts). Nobody gets a new right and no row changes.
--   1. Changes of a data request (trigger `data_requests_guard`), for every role under row level security:
--      a token hash is cleared, never replaced (the mail role could put a hash of its own there and have a waiting
--      request count as proven); only a request whose mail left and whose link still runs becomes 'verified'; only one
--      whose time is over becomes 'expired'; nothing comes back from either; the mail can set the link's end once, a day
--      ahead, and never shorten or stretch the lifetime of the row.
--   2. Counters (trigger `request_gate_buckets_guard`): one more, or a fresh window once the old one has ended.
--      Queue (trigger `event_outbox_guard`): the mail run can keep a sent mail one day longer, not for ever, and cannot
--      say that a mail leaves in the future; both would keep the request with its address past its time.
--   3. New rows of the form role (restrictive INSERT policies `yulalab_intake_new_only`): a request starts unproven, and no
--      date lies further ahead than the site's own periods, so nothing is stored for longer than promised. Periods are written
--      in hours: a day of the session's own TimeZone can have 23 or 25, or, with a made-up zone, many more.
--   4. The purge role deletes only what is due (restrictive DELETE policies `yulalab_purge_due_only`), a verified and not
--      completed request not before its 90 days (VERIFIED_OPEN_REQUEST_MAX_DAYS in src/server/data-requests.ts).
--   5. Columns instead of whole tables for the form role, the mail role and the owner of the two purge views.
-- A superuser or a role with BYPASSRLS is not held by any of this: that is the way for a repair by hand.
--
-- Margins: the web server writes its own clock into these rows. 15 minutes ahead are accepted (the figure of 0018);
-- a server further ahead gets an error (42501) instead of a wrong row. The purge gets the 5 minutes of purge_expired().
-- Not closed here: the form role can still mark a sent, unexpired request as verified without its token, and complete a
-- verified one. That needs functions that take the token and the staff credential, so a change of the site code.
--
-- APPLY ORDER: ... 0018 -> 0019 -> 0020, as the table owner, with the settings yulalab.intake_role, mail_role, purge_role,
-- count_role and view_owner_role. The site may be running, with the code before or after this file: every statement of both works.
-- It takes a short exclusive lock on seven tables, waits at most 400 ms for each, and otherwise stops with nothing changed:
-- run it again. Running it again after success is safe. After it do not run 0019 again (it looks for the mail role's
-- old right and refuses). A later migration that lets a role read or write another column must grant that column.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here: the runner
-- owns the transaction, psql needs --single-transaction, and the file stops at once without it.
--
-- Rollback (manual, a founder/ops step; gives the wider rights back, changes no row), as the table owner, in one transaction;
-- the first two lines make it stop at once, with nothing changed, while a mail is being sent (then run it again):
--   SET LOCAL lock_timeout = '400ms';
--   LOCK TABLE request_gate_salts, request_gate_buckets, attributions, leads, lead_consents, event_outbox, data_requests IN ACCESS EXCLUSIVE MODE;
--   DROP TRIGGER data_requests_guard ON data_requests; DROP FUNCTION guard_data_request_change();
--   DROP TRIGGER request_gate_buckets_guard ON request_gate_buckets; DROP FUNCTION guard_request_gate_count();
--   DROP TRIGGER event_outbox_guard ON event_outbox; DROP FUNCTION guard_mail_queue_change();
--   DROP POLICY yulalab_intake_new_only ON request_gate_buckets; DROP POLICY yulalab_intake_new_only ON request_gate_salts;
--   DROP POLICY yulalab_intake_new_only ON attributions; DROP POLICY yulalab_intake_new_only ON leads;
--   DROP POLICY yulalab_intake_new_only ON event_outbox; DROP POLICY yulalab_intake_new_only ON data_requests;
--   DROP POLICY yulalab_purge_due_only ON attributions; DROP POLICY yulalab_purge_due_only ON leads;
--   DROP POLICY yulalab_purge_due_only ON event_outbox; DROP POLICY yulalab_purge_due_only ON data_requests;
--   GRANT SELECT, INSERT ON attributions, lead_consents, event_outbox, request_gate_salts TO <intake role>;
--   GRANT SELECT, INSERT, UPDATE ON leads, data_requests, request_gate_buckets TO <intake role>;
--   GRANT SELECT ON leads, lead_consents, data_requests TO <mail role>;
--   GRANT SELECT ON attributions, leads, event_outbox, data_requests, request_gate_buckets, request_gate_salts TO <view owner role>;

SELECT set_config('yulalab.one_transaction_0020', 'on', true);

DO $mig$
DECLARE
    target_schema text := current_schema();
    intake_role text := nullif(current_setting('yulalab.intake_role', true), '');
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    count_role text := nullif(current_setting('yulalab.count_role', true), ''); -- only checked, nothing changes for it
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    name text;
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe narrow-database-rights target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0020', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0020 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '400ms', true);

    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = current_user THEN
            RAISE EXCEPTION 'yulalab.intake_role, mail_role, purge_role, count_role and view_owner_role must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass('request_gate_buckets') AND polname = 'yulalab_purge_ended_only') THEN
        RAISE EXCEPTION 'apply 0018 before 0020';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('data_requests') AND attname = 'display_locale' AND NOT attisdropped) THEN
        RAISE EXCEPTION 'apply 0019 before 0020';
    END IF;
    -- The right names, not only existing ones: each role is known by a right that no other role has.
    IF NOT has_any_column_privilege(intake_role, 'leads', 'INSERT')
       OR NOT has_any_column_privilege(mail_role, 'event_outbox', 'UPDATE')
       OR NOT has_table_privilege(purge_role, 'leads', 'DELETE')
       OR (SELECT relowner FROM pg_class WHERE oid = to_regclass('purge_due_schedule')) IS DISTINCT FROM to_regrole(quote_ident(view_owner))::oid THEN
        RAISE EXCEPTION 'a yulalab.*_role setting does not name the role of 0004, 0008 or 0009';
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = view_owner)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = to_regrole(quote_ident(view_owner)) AND m.inherit_option)
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[intake_role, mail_role, purge_role, count_role]) AS login (role) WHERE pg_has_role(login.role, view_owner, 'MEMBER')) THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;

    -- All locks first, so that no statement below waits while it already holds a table.
    LOCK TABLE request_gate_salts, request_gate_buckets, attributions, leads, lead_consents, event_outbox, data_requests IN ACCESS EXCLUSIVE MODE;

    -- 1) A data request.
    CREATE OR REPLACE FUNCTION guard_data_request_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
    BEGIN
        IF NOT row_security_active(TG_RELID) THEN
            RETURN NEW;
        END IF;
        IF NEW.verification_token_hash IS DISTINCT FROM OLD.verification_token_hash AND NEW.verification_token_hash IS NOT NULL THEN
            RAISE insufficient_privilege USING MESSAGE = 'data_requests: a token hash is cleared, never replaced';
        END IF;
        IF NEW.verification_state <> OLD.verification_state AND NOT coalesce(
            OLD.verification_state = 'pending' AND CASE NEW.verification_state
                WHEN 'verified' THEN OLD.verification_sent_at IS NOT NULL AND OLD.verification_expires_at > now() - interval '15 minutes'
                -- least() skips an empty date: a mail that has not left has no end of the link yet.
                WHEN 'expired' THEN least(OLD.verification_queue_expires_at, OLD.verification_expires_at, OLD.purge_at)
                                    <= now() + interval '15 minutes'
                ELSE false END, false) THEN
            RAISE insufficient_privilege USING MESSAGE = 'data_requests: this change of the state is not allowed now';
        END IF;
        IF (NEW.completed_at, NEW.assigned_to) IS DISTINCT FROM (OLD.completed_at, OLD.assigned_to)
           AND NOT coalesce(OLD.verification_state = 'verified' AND OLD.completed_at IS NULL
                            AND NEW.completed_at <= now() + interval '15 minutes' AND NEW.assigned_to IS NOT NULL, false) THEN
            RAISE insufficient_privilege USING MESSAGE = 'data_requests: only a verified, open request is completed, once';
        END IF;
        IF (NEW.verification_sent_at, NEW.verification_expires_at) IS DISTINCT FROM (OLD.verification_sent_at, OLD.verification_expires_at)
           AND NOT coalesce((OLD.verification_sent_at IS NULL OR NEW.verification_sent_at = OLD.verification_sent_at)
                            AND NEW.verification_sent_at <= now()
                            AND CASE WHEN OLD.verification_expires_at IS NULL
                                     THEN NEW.verification_expires_at BETWEEN now() + interval '23 hours' AND now() + interval '25 hours'
                                     ELSE NEW.verification_expires_at = OLD.verification_expires_at END, false) THEN
            RAISE insufficient_privilege USING MESSAGE = 'data_requests: the end of the link is set once, a day ahead';
        END IF;
        IF NEW.purge_at IS DISTINCT FROM OLD.purge_at
           AND NOT coalesce(NEW.purge_at >= coalesce(OLD.purge_at, NEW.purge_at) AND NEW.purge_at <= now() + interval '25 hours', false) THEN
            RAISE insufficient_privilege USING MESSAGE = 'data_requests: the deletion date moves only to keep the link of a day alive';
        END IF;
        RETURN NEW;
    END
    $guard$;
    REVOKE ALL ON FUNCTION guard_data_request_change() FROM PUBLIC;
    COMMENT ON FUNCTION guard_data_request_change() IS 'yulalab:migration=0020:narrow-database-rights';
    CREATE OR REPLACE TRIGGER data_requests_guard BEFORE UPDATE ON data_requests
        FOR EACH ROW EXECUTE FUNCTION guard_data_request_change();

    -- 2) A counter.
    CREATE OR REPLACE FUNCTION guard_request_gate_count() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
    BEGIN
        IF NOT row_security_active(TG_RELID)
           OR (NEW.hits = OLD.hits + 1 AND NEW.window_start = OLD.window_start AND NEW.expires_at = OLD.expires_at)
           OR (NEW.hits = 1 AND OLD.expires_at <= now() + interval '15 minutes' AND NEW.window_start <= now() + interval '15 minutes') THEN
            RETURN NEW;
        END IF;
        RAISE insufficient_privilege USING MESSAGE = 'request_gate_buckets: a count goes up by one, or starts again after its end';
    END
    $guard$;
    REVOKE ALL ON FUNCTION guard_request_gate_count() FROM PUBLIC;
    COMMENT ON FUNCTION guard_request_gate_count() IS 'yulalab:migration=0020:narrow-database-rights';
    CREATE OR REPLACE TRIGGER request_gate_buckets_guard BEFORE UPDATE ON request_gate_buckets
        FOR EACH ROW EXECUTE FUNCTION guard_request_gate_count();

    -- The queue. The mail run moves purge_at to at least 24 hours after sending (src/server/mail.ts).
    CREATE OR REPLACE FUNCTION guard_mail_queue_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
    BEGIN
        IF NOT row_security_active(TG_RELID) THEN
            RETURN NEW;
        END IF;
        IF NEW.purge_at IS DISTINCT FROM OLD.purge_at
           AND NOT coalesce(NEW.purge_at >= OLD.purge_at AND NEW.purge_at <= now() + interval '25 hours', false) THEN
            RAISE insufficient_privilege USING MESSAGE = 'event_outbox: the deletion date moves only to one day after sending';
        END IF;
        IF NEW.send_started_at IS DISTINCT FROM OLD.send_started_at AND NEW.send_started_at > now() THEN
            RAISE insufficient_privilege USING MESSAGE = 'event_outbox: a mail does not leave in the future';
        END IF;
        RETURN NEW;
    END
    $guard$;
    REVOKE ALL ON FUNCTION guard_mail_queue_change() FROM PUBLIC;
    COMMENT ON FUNCTION guard_mail_queue_change() IS 'yulalab:migration=0020:narrow-database-rights';
    CREATE OR REPLACE TRIGGER event_outbox_guard BEFORE UPDATE ON event_outbox
        FOR EACH ROW EXECUTE FUNCTION guard_mail_queue_change();

    -- 3) New rows of the form role. Restrictive: added with AND to the policies of 0004. The triggers of 0002 set
    --    leads.retention_until (180 days) and event_outbox.purge_at (30 days) from created_at before these are checked;
    --    each limit is one day wider than the period (744 hours are 31 days, 4344 are 181).
    DROP POLICY IF EXISTS yulalab_intake_new_only ON attributions;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON attributions AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (created_at <= now() + interval '15 minutes' AND purge_at <= now() + interval '744 hours')$policy$, intake_role);
    DROP POLICY IF EXISTS yulalab_intake_new_only ON leads;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON leads AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (created_at <= now() + interval '15 minutes' AND retention_until <= now() + interval '4344 hours')$policy$, intake_role);
    DROP POLICY IF EXISTS yulalab_intake_new_only ON event_outbox;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON event_outbox AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (created_at <= now() + interval '15 minutes' AND purge_at <= now() + interval '744 hours')$policy$, intake_role);
    DROP POLICY IF EXISTS yulalab_intake_new_only ON data_requests;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON data_requests AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (verification_state = 'pending' AND created_at <= now() + interval '15 minutes'
                                AND verification_queue_expires_at <= now() + interval '744 hours'
                                AND purge_at <= now() + interval '744 hours')$policy$, intake_role);
    -- A counter or a day salt from the future would close the forms on that day.
    DROP POLICY IF EXISTS yulalab_intake_new_only ON request_gate_buckets;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON request_gate_buckets AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (hits = 1 AND window_start <= now() + interval '15 minutes')$policy$, intake_role);
    DROP POLICY IF EXISTS yulalab_intake_new_only ON request_gate_salts;
    EXECUTE format($policy$CREATE POLICY yulalab_intake_new_only ON request_gate_salts AS RESTRICTIVE FOR INSERT TO %I
                    WITH CHECK (day <= ((now() + interval '15 minutes') AT TIME ZONE 'UTC')::date)$policy$, intake_role);

    -- 4) Deletion.
    DROP POLICY IF EXISTS yulalab_purge_due_only ON attributions;
    EXECUTE format($policy$CREATE POLICY yulalab_purge_due_only ON attributions AS RESTRICTIVE FOR DELETE TO %I
                    USING (purge_at <= now() + interval '5 minutes')$policy$, purge_role);
    DROP POLICY IF EXISTS yulalab_purge_due_only ON leads;
    EXECUTE format($policy$CREATE POLICY yulalab_purge_due_only ON leads AS RESTRICTIVE FOR DELETE TO %I
                    USING (retention_until <= now() + interval '5 minutes')$policy$, purge_role);
    DROP POLICY IF EXISTS yulalab_purge_due_only ON event_outbox;
    EXECUTE format($policy$CREATE POLICY yulalab_purge_due_only ON event_outbox AS RESTRICTIVE FOR DELETE TO %I
                    USING (purge_at <= now() + interval '5 minutes')$policy$, purge_role);
    DROP POLICY IF EXISTS yulalab_purge_due_only ON data_requests;
    EXECUTE format($policy$CREATE POLICY yulalab_purge_due_only ON data_requests AS RESTRICTIVE FOR DELETE TO %I
                    USING (purge_at <= now() + interval '5 minutes'
                           AND NOT (verification_state = 'verified' AND completed_at IS NULL
                                    AND created_at + interval '2160 hours' > now() + interval '5 minutes'))$policy$, purge_role);

    -- 5) Columns. A table-level REVOKE also takes back column grants of the same right, so a rerun ends in the same state.
    --    The form role keeps SELECT on every column of event_outbox and data_requests: its code reads the whole row
    --    through to_jsonb, and PostgreSQL allows that only with a right on every column.
    EXECUTE format('REVOKE SELECT, INSERT ON TABLE attributions, lead_consents, request_gate_salts FROM %I', intake_role);
    EXECUTE format('REVOKE SELECT, INSERT, UPDATE ON TABLE leads FROM %I', intake_role);
    EXECUTE format('REVOKE INSERT, UPDATE ON TABLE data_requests FROM %I', intake_role);
    EXECUTE format('REVOKE INSERT ON TABLE event_outbox FROM %I', intake_role);
    EXECUTE format('REVOKE UPDATE ON TABLE request_gate_buckets FROM %I', intake_role);
    EXECUTE format('GRANT INSERT (event_version, session_id_hash, event_name, product_slug, locale, source, medium, campaign,
                                  content, page_path, target_url, target_category, created_at, purge_at) ON TABLE attributions TO %I', intake_role);
    EXECUTE format('GRANT SELECT (id, created_at, email, message, intent, product_slug, dedupe_key),
                          INSERT (name, email, company, intent, product_slug, message, locale, dedupe_key, created_at, display_locale)
                    ON TABLE leads TO %I', intake_role);
    EXECUTE format('GRANT INSERT (lead_id, notice_version, accepted_at, lawful_basis) ON TABLE lead_consents TO %I', intake_role);
    EXECUTE format('GRANT INSERT (event_type, aggregate_id, payload_json, created_at) ON TABLE event_outbox TO %I', intake_role);
    EXECUTE format('GRANT INSERT (id, email, request_type, verification_state, verification_token_hash, verification_token_key_id,
                                  verification_queue_expires_at, purge_at, created_at, product, display_locale),
                          UPDATE (verification_state, verification_token_hash, completed_at, assigned_to)
                    ON TABLE data_requests TO %I', intake_role);
    EXECUTE format('GRANT UPDATE (hits, window_start, expires_at) ON TABLE request_gate_buckets TO %I', intake_role);
    EXECUTE format('GRANT SELECT (day, salt), INSERT (day, salt) ON TABLE request_gate_salts TO %I', intake_role);

    EXECUTE format('REVOKE SELECT ON TABLE leads, lead_consents, data_requests FROM %I', mail_role);
    EXECUTE format('GRANT SELECT (id, created_at) ON TABLE leads TO %I', mail_role);
    EXECUTE format('GRANT SELECT (id, email, request_type, verification_state, verification_token_hash, verification_token_key_id,
                                  verification_sent_at, verification_expires_at, verification_queue_expires_at, purge_at, created_at,
                                  display_locale) ON TABLE data_requests TO %I', mail_role);

    EXECUTE format('REVOKE SELECT ON TABLE attributions, leads, event_outbox, data_requests, request_gate_buckets, request_gate_salts FROM %I', view_owner);
    EXECUTE format('GRANT SELECT (purge_at) ON TABLE attributions TO %I', view_owner);
    EXECUTE format('GRANT SELECT (retention_until) ON TABLE leads TO %I', view_owner);
    EXECUTE format('GRANT SELECT (event_type, aggregate_id, purge_at, delivered_at, send_started_at) ON TABLE event_outbox TO %I', view_owner);
    EXECUTE format('GRANT SELECT (id, verification_state, verification_sent_at, verification_expires_at, verification_queue_expires_at,
                                  created_at, completed_at, purge_at) ON TABLE data_requests TO %I', view_owner);
    EXECUTE format('GRANT SELECT (expires_at) ON TABLE request_gate_buckets TO %I', view_owner);
    EXECUTE format('GRANT SELECT (day) ON TABLE request_gate_salts TO %I', view_owner);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended (a right may also come from another role or PUBLIC).
DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    view_owner text := current_setting('yulalab.view_owner_role');
BEGIN
    IF has_any_column_privilege(intake_role, 'attributions', 'SELECT, UPDATE')
       OR has_any_column_privilege(intake_role, 'lead_consents', 'SELECT, UPDATE')
       OR has_any_column_privilege(intake_role, 'leads', 'UPDATE')
       OR has_column_privilege(intake_role, 'leads', 'name', 'SELECT')
       OR has_column_privilege(intake_role, 'leads', 'retention_until', 'INSERT')
       OR has_column_privilege(intake_role, 'data_requests', 'email', 'UPDATE')
       OR has_column_privilege(intake_role, 'data_requests', 'verification_sent_at', 'INSERT, UPDATE')
       OR has_column_privilege(intake_role, 'event_outbox', 'delivered_at', 'INSERT, UPDATE')
       OR has_column_privilege(intake_role, 'request_gate_buckets', 'key', 'UPDATE')
       OR has_column_privilege(intake_role, 'request_gate_salts', 'created_at', 'SELECT, INSERT, UPDATE')
       OR has_any_column_privilege(mail_role, 'lead_consents', 'SELECT')
       OR has_column_privilege(mail_role, 'leads', 'email', 'SELECT')
       OR has_column_privilege(mail_role, 'data_requests', 'assigned_to', 'SELECT')
       OR has_column_privilege(view_owner, 'attributions', 'session_id_hash', 'SELECT')
       OR has_column_privilege(view_owner, 'leads', 'email', 'SELECT')
       OR has_column_privilege(view_owner, 'event_outbox', 'payload_json', 'SELECT')
       OR has_column_privilege(view_owner, 'data_requests', 'email', 'SELECT')
       OR has_column_privilege(view_owner, 'request_gate_buckets', 'key', 'SELECT')
       OR has_column_privilege(view_owner, 'request_gate_salts', 'salt', 'SELECT') THEN
        RAISE EXCEPTION 'a role still holds a wider right (granted by another role, or through PUBLIC)';
    END IF;
    IF (SELECT count(*) FROM pg_policy
         WHERE polrelid IN ('attributions'::regclass, 'leads'::regclass, 'event_outbox'::regclass, 'data_requests'::regclass,
                            'request_gate_buckets'::regclass, 'request_gate_salts'::regclass) AND NOT polpermissive
           AND ((polname = 'yulalab_intake_new_only' AND polcmd = 'a' AND polroles = ARRAY[to_regrole(quote_ident(intake_role))::oid])
             OR (polname = 'yulalab_purge_due_only' AND polcmd = 'd' AND polroles = ARRAY[to_regrole(quote_ident(purge_role))::oid]))) <> 10
       OR (SELECT count(*) FROM pg_class WHERE relrowsecurity AND relforcerowsecurity
            AND oid IN ('attributions'::regclass, 'leads'::regclass, 'event_outbox'::regclass, 'data_requests'::regclass, 'request_gate_buckets'::regclass, 'request_gate_salts'::regclass)) <> 6 THEN
        RAISE EXCEPTION 'the row rules of 0020 are not in place';
    END IF;
    IF (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE t.tgenabled = 'O' AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
           AND ((t.tgname = 'data_requests_guard' AND t.tgrelid = 'data_requests'::regclass)
             OR (t.tgname = 'event_outbox_guard' AND t.tgrelid = 'event_outbox'::regclass)
             OR (t.tgname = 'request_gate_buckets_guard' AND t.tgrelid = 'request_gate_buckets'::regclass))
           AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl WHERE acl.grantee <> p.proowner)) <> 3 THEN
        RAISE EXCEPTION 'the guards of 0020 are not in place';
    END IF;
END
$$;
