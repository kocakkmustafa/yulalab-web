-- YL-061d: the purge role keeps the rights its work needs and loses the rest. 0004 gave it SELECT on every column of
-- the five tables (names, addresses, messages) and UPDATE on every column of data_requests. The purge reads only dates,
-- states and ids, and changes only the state and the token hash of a request it expires. A policy holds it to exactly
-- that change (pending to expired, token cleared): the right alone would let it mark an unproven request "verified".
-- On the request counters (0009) it keeps the two date columns, not the day's salt or the keys made with it.
--
-- Removes rights and grants none that 0004 did not include; no row, column or existing policy changes. DELETE stays on the
-- tables the purge deletes from (lead_consents rows go by the foreign key's cascade, which runs as the table owner).
-- Apply as the table owner after 0015, with `yulalab.purge_role` set. Running it again is safe. A later migration
-- that lets the purge read another column must grant that column. The runner owns the transaction.
-- Local candidate only; production application stays a separate founder gate (YENI-30).
-- Rollback (manual, a founder/ops step): `GRANT SELECT ON attributions, leads, lead_consents, event_outbox,
-- data_requests, request_gate_buckets, request_gate_salts TO <purge role>; GRANT DELETE ON lead_consents TO <purge role>;
-- GRANT UPDATE ON data_requests TO <purge role>; DROP POLICY yulalab_purge_expire_only ON data_requests;
-- COMMENT ON TABLE data_requests IS NULL;`.

DO $$
DECLARE
    target_schema text := current_schema();
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-role-columns target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    IF purge_role IS NULL OR to_regrole(quote_ident(purge_role)) IS NULL OR purge_role = current_user THEN
        RAISE EXCEPTION 'yulalab.purge_role must name an existing role that does not own the migrations';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = to_regclass(format('%I.event_outbox', target_schema))
           AND attname = 'send_started_at' AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'apply 0015 before 0016';
    END IF;
    IF NOT has_table_privilege(purge_role, 'leads', 'DELETE') THEN
        RAISE EXCEPTION 'yulalab.purge_role does not name the purge role of 0004 (no DELETE on leads)';
    END IF;

    -- A table-level REVOKE also takes back column grants of the same right, so a rerun ends in the same state.
    EXECUTE format('REVOKE ALL ON TABLE lead_consents FROM %I', purge_role);
    EXECUTE format('REVOKE SELECT, UPDATE ON TABLE attributions, leads, event_outbox, data_requests,
                    request_gate_buckets, request_gate_salts FROM %I', purge_role);
    EXECUTE format('GRANT SELECT (purge_at) ON TABLE attributions TO %I', purge_role);
    EXECUTE format('GRANT SELECT (retention_until) ON TABLE leads TO %I', purge_role);
    EXECUTE format('GRANT SELECT (event_type, aggregate_id, purge_at, delivered_at, send_started_at)
                    ON TABLE event_outbox TO %I', purge_role);
    EXECUTE format('GRANT SELECT (id, verification_state, verification_sent_at, verification_expires_at,
                                  verification_queue_expires_at, created_at, completed_at, purge_at)
                    ON TABLE data_requests TO %I', purge_role);
    EXECUTE format('GRANT UPDATE (verification_state, verification_token_hash) ON TABLE data_requests TO %I', purge_role);
    EXECUTE format('GRANT SELECT (expires_at) ON TABLE request_gate_buckets TO %I', purge_role);
    EXECUTE format('GRANT SELECT (day) ON TABLE request_gate_salts TO %I', purge_role);
    DROP POLICY IF EXISTS yulalab_purge_expire_only ON data_requests;
    EXECUTE format($policy$CREATE POLICY yulalab_purge_expire_only ON data_requests AS RESTRICTIVE FOR UPDATE TO %I
                    USING (verification_state = 'pending')
                    WITH CHECK (verification_state = 'expired' AND verification_token_hash IS NULL)$policy$, purge_role);

    IF has_any_column_privilege(purge_role, 'lead_consents', 'SELECT, INSERT, UPDATE')
       OR has_column_privilege(purge_role, 'data_requests', 'email', 'SELECT, UPDATE')
       OR has_column_privilege(purge_role, 'leads', 'message', 'SELECT')
       OR has_column_privilege(purge_role, 'event_outbox', 'payload_json', 'SELECT')
       OR has_table_privilege(purge_role, 'request_gate_buckets', 'SELECT')
       OR has_table_privilege(purge_role, 'request_gate_salts', 'SELECT')
       OR has_any_column_privilege(purge_role, 'event_outbox', 'UPDATE') THEN
        RAISE EXCEPTION 'the purge role still holds a wider right (granted by another role, or through PUBLIC)';
    END IF;
    COMMENT ON TABLE data_requests IS 'yulalab:migration=0016:purge-role-columns';
END
$$;
