-- WEB-059 P1 — durable request counter ("request gate"). Additive only: one new
-- table, no data, column, constraint or grant change on any existing object.
-- Local candidate only; production application stays a separate gate (no
-- production database exists yet, WEB-048).
--
-- What the table holds, and what it must never hold:
--   key         hex HMAC-SHA256 of (scope, subject, UTC day). The subject is a
--               client IP or a normalised e-mail address; neither is stored,
--               neither is recoverable from a row, and the daily component
--               means two days never share a key. The raw IP is not written
--               to this table or to any log.
--   hits        fixed-window counter
--   expires_at  end of the window; a CHECK caps the row lifetime at 48 hours
--               from window_start, so a bug in the application cannot make a
--               row immortal.
--
-- 0004's runner owns the transaction (no BEGIN/COMMIT here) and sets the role
-- GUCs; run db/operations/apply-0007-request-gate.sql. 0001-0004 and the
-- 0001-0004 runner are untouched: that runner refuses a schema that already
-- holds this table, like it refuses 0005, so apply 0007 after it, never before.
--
-- Rollback (deletes counters only; the counters are disposable by design, but
-- DROP is still a destructive step, so it is a deliberate manual act):
--   DROP TABLE request_gate_buckets;

DO $$
DECLARE
    target_schema text := current_schema();
    role_name text;
    role_info record;
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe request-gate target schema';
    END IF;
    -- A session-local shadow must not absorb the unqualified DDL below.
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);

    IF to_regclass(format('%I.yulalab_migration_ledger', target_schema)) IS NULL
       OR to_regclass(format('%I.data_requests', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'request gate needs the 0001-0004 access boundary first';
    END IF;

    FOREACH role_name IN ARRAY ARRAY[
        current_setting('yulalab.intake_role'),
        current_setting('yulalab.mail_role'),
        current_setting('yulalab.purge_role')
    ] LOOP
        IF role_name !~ '^[a-z_][a-z0-9_]{0,62}$' THEN
            RAISE EXCEPTION 'unsafe application role name';
        END IF;
        SELECT rolcanlogin, rolinherit, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
          INTO role_info FROM pg_roles WHERE rolname = role_name;
        IF NOT FOUND OR NOT role_info.rolcanlogin OR role_info.rolinherit
           OR role_info.rolsuper OR role_info.rolbypassrls
           OR role_info.rolcreaterole OR role_info.rolcreatedb THEN
            RAISE EXCEPTION 'role % is not an isolated NOINHERIT login', role_name;
        END IF;
        IF current_user = role_name THEN
            RAISE EXCEPTION 'application role % cannot own migrations', role_name;
        END IF;
    END LOOP;
END
$$;

CREATE TABLE IF NOT EXISTS request_gate_buckets (
    key text PRIMARY KEY,
    scope text NOT NULL,
    window_start timestamptz NOT NULL,
    hits integer NOT NULL,
    expires_at timestamptz NOT NULL,
    CONSTRAINT request_gate_key_is_a_digest CHECK (key ~ '^[0-9a-f]{64}$'),
    CONSTRAINT request_gate_scope_is_safe CHECK (scope ~ '^[a-z][a-z0-9_]{0,31}$'),
    CONSTRAINT request_gate_hits_positive CHECK (hits > 0),
    CONSTRAINT request_gate_lifetime CHECK (
        expires_at > window_start
        AND expires_at <= window_start + interval '48 hours'
    )
);
COMMENT ON TABLE request_gate_buckets IS 'yulalab:migration=0007:request-gate';

CREATE INDEX IF NOT EXISTS request_gate_buckets_expires_idx
    ON request_gate_buckets (expires_at);

REVOKE ALL ON TABLE request_gate_buckets FROM PUBLIC;
ALTER TABLE request_gate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_gate_buckets FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    schema_name text := current_schema();
    api_role text;
    policy_name text;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
        IF to_regrole(api_role) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE %I.request_gate_buckets FROM %I', schema_name, api_role);
        END IF;
    END LOOP;
    EXECUTE format('REVOKE ALL ON TABLE %I.request_gate_buckets FROM %I, %I, %I',
        schema_name, intake_role, mail_role, purge_role);

    -- intake owns the counter: the upsert needs SELECT (RETURNING), INSERT and
    -- UPDATE. DELETE exists only for the opportunistic sweep of EXPIRED rows;
    -- the policy below limits it to those, so it cannot erase a live counter.
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.request_gate_buckets TO %I',
        schema_name, intake_role);
    -- purge may read and delete (the scheduled purge adds this table in a
    -- separate step); it never inserts or updates a counter.
    EXECUTE format('GRANT SELECT, DELETE ON TABLE %I.request_gate_buckets TO %I',
        schema_name, purge_role);
    -- mail gets nothing: a counter is irrelevant to delivery.

    FOREACH policy_name IN ARRAY ARRAY[
        'yulalab_intake_select', 'yulalab_intake_insert', 'yulalab_intake_update',
        'yulalab_intake_delete', 'yulalab_intake_access', 'yulalab_purge_access'
    ] LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.request_gate_buckets', policy_name, schema_name);
    END LOOP;

    EXECUTE format('CREATE POLICY yulalab_intake_select ON %I.request_gate_buckets FOR SELECT TO %I USING (true)', schema_name, intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_insert ON %I.request_gate_buckets FOR INSERT TO %I WITH CHECK (true)', schema_name, intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_update ON %I.request_gate_buckets FOR UPDATE TO %I USING (true) WITH CHECK (true)', schema_name, intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_delete ON %I.request_gate_buckets FOR DELETE TO %I USING (expires_at < now())', schema_name, intake_role);
    EXECUTE format('CREATE POLICY yulalab_purge_access ON %I.request_gate_buckets FOR ALL TO %I USING (true)', schema_name, purge_role);
END
$$;

-- Postflight: the exact policy vocabulary and the effective privilege matrix
-- of THIS table, checked before the outer runner commits.
DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    actual_policies text[];
    expected_policies text[];
    gate text := format('%I.request_gate_buckets', current_schema());
BEGIN
    SELECT coalesce(array_agg(
      policy.polname || ':' || policy.polcmd::text || ':' || role_name.rolname || ':' ||
      coalesce(pg_get_expr(policy.polqual, policy.polrelid, true), '') || ':' ||
      coalesce(pg_get_expr(policy.polwithcheck, policy.polrelid, true), '')
      ORDER BY policy.polname
    ), ARRAY[]::text[]) INTO actual_policies
      FROM pg_policy policy
      CROSS JOIN LATERAL unnest(policy.polroles) role_oid
      JOIN pg_roles role_name ON role_name.oid = role_oid
     WHERE policy.polrelid = gate::regclass;

    SELECT array_agg(value ORDER BY value) INTO expected_policies
      FROM unnest(ARRAY[
        'yulalab_intake_select:r:' || intake_role || ':true:',
        'yulalab_intake_insert:a:' || intake_role || '::true',
        'yulalab_intake_update:w:' || intake_role || ':true:true',
        'yulalab_intake_delete:d:' || intake_role || ':expires_at < now():',
        'yulalab_purge_access:*:' || purge_role || ':true:'
      ]) value;
    -- array_agg(... ORDER BY polname) and ORDER BY value differ; compare sorted.
    IF (SELECT array_agg(v ORDER BY v) FROM unnest(actual_policies) v) <> expected_policies THEN
        RAISE EXCEPTION 'incompatible request gate policy definition';
    END IF;

    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = gate::regclass) THEN
        RAISE EXCEPTION 'request gate row security is not forced';
    END IF;

    IF NOT has_table_privilege(intake_role, gate, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege(intake_role, gate, 'TRUNCATE')
       OR has_table_privilege(intake_role, gate, 'REFERENCES')
       OR has_table_privilege(intake_role, gate, 'TRIGGER')
       OR NOT has_table_privilege(purge_role, gate, 'SELECT,DELETE')
       OR has_table_privilege(purge_role, gate, 'INSERT')
       OR has_table_privilege(purge_role, gate, 'UPDATE')
       OR has_table_privilege(purge_role, gate, 'TRUNCATE')
       OR has_table_privilege(mail_role, gate, 'SELECT')
       OR has_table_privilege(mail_role, gate, 'INSERT')
       OR has_table_privilege(mail_role, gate, 'UPDATE')
       OR has_table_privilege(mail_role, gate, 'DELETE') THEN
        RAISE EXCEPTION 'incompatible request gate table privilege';
    END IF;
END
$$;
