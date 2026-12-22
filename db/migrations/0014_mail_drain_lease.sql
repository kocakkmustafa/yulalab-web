-- YL-061c1: the mail drain's consumer lease as a ROW instead of a session advisory lock, so that "one active
-- drain" also holds on a transaction-pooled connection (Cloudflare Hyperdrive). One new table with exactly one
-- row; no change to any existing object, no personal data. owner = random id of the drain that holds it (NULL =
-- free); from expires_at on (database clock) another drain may take it over. How: src/server/mail-lease.ts.
--
-- Rights: the mail role may read the row and update three columns (no INSERT, no DELETE); nobody else gets any.
-- Apply as the table owner after 0004, with `yulalab.mail_role` set, BEFORE the code that uses it (without the
-- table that code sends nothing and answers 503). Running it again is safe: a held lease stays held. The runner
-- owns the transaction. Local candidate only; production application stays a separate founder gate (YENI-30).
-- Rollback (manual, a founder/ops step): deploy the previous code, then `DROP TABLE mail_drain_lease;`.

DO $$
DECLARE
    target_schema text := current_schema();
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    api_role text;
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe mail-drain-lease target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    IF mail_role IS NULL OR to_regrole(quote_ident(mail_role)) IS NULL OR mail_role = current_user THEN
        RAISE EXCEPTION 'yulalab.mail_role must name an existing role that does not own the migrations';
    END IF;
    IF to_regclass(format('%I.event_outbox', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'the mail drain lease needs event_outbox (0002) first';
    END IF;

    IF to_regclass(format('%I.mail_drain_lease', target_schema)) IS NULL THEN
        CREATE TABLE mail_drain_lease (
            name text PRIMARY KEY,
            owner uuid NULL,
            acquired_at timestamptz NULL,
            expires_at timestamptz NULL,
            CONSTRAINT mail_drain_lease_one_row CHECK (name = 'mail-drain'),
            CONSTRAINT mail_drain_lease_held_or_free CHECK (num_nulls(owner, acquired_at, expires_at) IN (0, 3)),
            -- No single take or renewal can ask for more than this.
            CONSTRAINT mail_drain_lease_is_short CHECK (
                expires_at > acquired_at AND expires_at <= acquired_at + interval '5 minutes'
            )
        );
        COMMENT ON TABLE mail_drain_lease IS 'yulalab:migration=0014:mail-drain-lease';
    END IF;

    -- The one row, also put back by a rerun when it is missing (a schema-only restore). With forced row security
    -- not even the owner can add it, so it is off for this statement only, inside this transaction.
    ALTER TABLE mail_drain_lease NO FORCE ROW LEVEL SECURITY;
    INSERT INTO mail_drain_lease (name) VALUES ('mail-drain') ON CONFLICT (name) DO NOTHING;
    ALTER TABLE mail_drain_lease ENABLE ROW LEVEL SECURITY;
    ALTER TABLE mail_drain_lease FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE mail_drain_lease FROM PUBLIC;
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role', mail_role,
        current_setting('yulalab.intake_role', true), current_setting('yulalab.purge_role', true)] LOOP
        IF to_regrole(quote_ident(api_role)) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE mail_drain_lease FROM %I', api_role);
        END IF;
    END LOOP;
    EXECUTE format('GRANT SELECT, UPDATE (owner, acquired_at, expires_at) ON TABLE mail_drain_lease TO %I', mail_role);
    DROP POLICY IF EXISTS yulalab_mail_select ON mail_drain_lease;
    DROP POLICY IF EXISTS yulalab_mail_update ON mail_drain_lease;
    EXECUTE format('CREATE POLICY yulalab_mail_select ON mail_drain_lease FOR SELECT TO %I USING (true)', mail_role);
    EXECUTE format('CREATE POLICY yulalab_mail_update ON mail_drain_lease FOR UPDATE TO %I USING (true) WITH CHECK (true)', mail_role);
END
$$;
