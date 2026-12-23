-- YL-074: how long the rows that are due have been due, as numbers per target, for the count role of 0008.
--
-- purge_pending_counts says how many rows a deletion would take. The decision to delete also needs their age, and the due
-- dates stand in purge_due_schedule, which the count role must not read: it shows the exact moment of every row. This file
-- adds ONE view between the two, purge_due_ages, one line per target:
--   target, affected        exactly the line of purge_pending_counts
--   oldest_days             whole UTC days since the oldest of them fell due; 0 is today, empty when nothing is due
--   today, days_1_6, days_7_29, days_30_89, days_90_364, days_365_up    how many fell due that many UTC days ago; their sum is `affected`
--   without_date            rows that never fall due because they carry no date (requests from before 0004); not in `affected`
-- Nothing else comes out: no row, number, address or text, and no time of day (a day changes at midnight UTC, whatever the
-- moment the row fell due). A single row still shows on which day it fell due.
--
-- The targets are the ones of the two views, never a list here: a target a later file adds to them appears by itself. One that
-- stands in only one of them is no zero, whatever its line says: db/operations/read-count-visibility.sql calls it not readable.
--
-- Rights: SELECT for the count role, nothing for anybody else. The view belongs to the view owner of 0008 (no login). No table,
-- row, function, policy or right that was there before changes; nothing is deleted.
--
-- APPLY ORDER: after 0017 (the due dates it reads), with the five yulalab.*_role settings (three are only checked) and the view-owner
-- membership exactly as 0017 (GRANT ... WITH ADMIN TRUE before, REVOKE after). It uses nothing of 0018 to 0025 and works with
-- and without them. Running it again is safe, and every earlier file may still run again as its own header allows: the view
-- follows the two it reads, so 0026 does not have to run after them.
-- Local candidate only; production application stays a separate founder gate (YENI-30). No BEGIN/COMMIT here: the runner owns the
-- transaction, psql needs --single-transaction, and the file stops at once without it.
-- Rollback (manual, a founder/ops step; no data changes): DROP VIEW purge_due_ages;
-- It comes before a rollback of 0010, which drops the two views this one reads.

SELECT set_config('yulalab.one_transaction_0026', 'on', true);

DO $mig$
DECLARE
    target_schema text := current_schema();
    owner_name text := current_user;
    intake_role text := nullif(current_setting('yulalab.intake_role', true), '');
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
    purge_role text := nullif(current_setting('yulalab.purge_role', true), '');
    count_role text := nullif(current_setting('yulalab.count_role', true), '');
    view_owner text := nullif(current_setting('yulalab.view_owner_role', true), '');
    schedule regclass;
    counts regclass;
    grantee oid;
    name text;
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe purge-due-ages target schema';
    END IF;
    IF current_setting('yulalab.one_transaction_0026', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'run 0026 in one transaction (psql --single-transaction)';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    FOREACH name IN ARRAY ARRAY[intake_role, mail_role, purge_role, count_role, view_owner] LOOP
        IF name IS NULL OR to_regrole(quote_ident(name)) IS NULL OR name = owner_name THEN
            RAISE EXCEPTION 'the five yulalab.*_role settings must name existing roles that do not own the migrations';
        END IF;
    END LOOP;
    schedule := to_regclass(format('%I.purge_due_schedule', target_schema));
    counts := to_regclass(format('%I.purge_pending_counts', target_schema));
    IF schedule IS NULL OR counts IS NULL
       OR coalesce(obj_description(schedule, 'pg_class'), '') !~ '^yulalab:migration=0017:' THEN
        RAISE EXCEPTION 'apply 0017 before 0026';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE oid IN (schedule, counts) AND relowner = to_regrole(quote_ident(view_owner))) <> 2
       OR NOT has_table_privilege(count_role, counts, 'SELECT') OR has_table_privilege(count_role, schedule, 'SELECT') THEN
        RAISE EXCEPTION 'a yulalab.*_role setting does not name the role of 0008';
    END IF;
    IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = view_owner)
       OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid = to_regrole(quote_ident(view_owner)) AND m.inherit_option)
       OR EXISTS (SELECT 1 FROM unnest(ARRAY[intake_role, mail_role, purge_role, count_role]) AS login (role) WHERE pg_has_role(login.role, view_owner, 'MEMBER')) THEN
        RAISE EXCEPTION 'the view owner must have no login, no way past row security and no member that acts with its rights';
    END IF;
    IF to_regclass(format('%I.purge_due_ages', target_schema)) IS NOT NULL
       AND coalesce(obj_description(to_regclass(format('%I.purge_due_ages', target_schema)), 'pg_class'), '') !~ '^yulalab:migration=0026:' THEN
        RAISE EXCEPTION 'purge_due_ages exists but is not the view of 0026';
    END IF;

    -- The right to SET ROLE to the view owner is taken for this transaction only, as in 0017.
    IF NOT pg_has_role(current_user, view_owner, 'SET') THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', view_owner, owner_name);
        PERFORM set_config('yulalab.took_membership_0026', 'on', true);
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA %I TO %I', target_schema, view_owner);
    EXECUTE format('SET LOCAL ROLE %I', view_owner);
    EXECUTE format($view$
CREATE OR REPLACE VIEW %1$I.purge_due_ages WITH (security_barrier = true) AS
WITH dated AS (
    SELECT d.target, d.due_from IS NULL AS no_date,
           d.due_from <= now() AND (d.due_until IS NULL OR now() < d.due_until) AS due,
           -- greatest(): a date before 1900 would not fit into the number of days; it is in the last step anyway.
           (now() AT TIME ZONE 'UTC')::date - (greatest(d.due_from, '1900-01-01 00:00+00') AT TIME ZONE 'UTC')::date AS days
      FROM %1$I.purge_due_schedule AS d
     WHERE d.due_from IS NULL OR d.due_from <= now()
), steps AS (
    SELECT target,
           max(days) FILTER (WHERE due) AS oldest_days,
           count(*) FILTER (WHERE due AND days = 0) AS today,
           count(*) FILTER (WHERE due AND days BETWEEN 1 AND 6) AS days_1_6,
           count(*) FILTER (WHERE due AND days BETWEEN 7 AND 29) AS days_7_29,
           count(*) FILTER (WHERE due AND days BETWEEN 30 AND 89) AS days_30_89,
           count(*) FILTER (WHERE due AND days BETWEEN 90 AND 364) AS days_90_364,
           count(*) FILTER (WHERE due AND days >= 365) AS days_365_up,
           count(*) FILTER (WHERE no_date) AS without_date
      FROM dated GROUP BY target
)
SELECT target, c.affected, s.oldest_days,
       coalesce(s.today, 0) AS today, coalesce(s.days_1_6, 0) AS days_1_6, coalesce(s.days_7_29, 0) AS days_7_29,
       coalesce(s.days_30_89, 0) AS days_30_89, coalesce(s.days_90_364, 0) AS days_90_364,
       coalesce(s.days_365_up, 0) AS days_365_up, coalesce(s.without_date, 0) AS without_date
  FROM %1$I.purge_pending_counts AS c
  FULL JOIN steps AS s USING (target)
$view$, target_schema);
    EXECUTE format('COMMENT ON VIEW %I.purge_due_ages IS %L', target_schema, 'yulalab:migration=0026:purge-due-ages');
    -- Whoever got a right here by a default of the database loses it.
    FOR grantee IN SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
                    WHERE c.oid = to_regclass(format('%I.purge_due_ages', target_schema)) AND acl.grantee <> c.relowner LOOP
        EXECUTE format('REVOKE ALL ON TABLE %I.purge_due_ages FROM %s', target_schema,
                       CASE WHEN grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee)) END);
    END LOOP;
    EXECUTE format('GRANT SELECT ON TABLE %I.purge_due_ages TO %I', target_schema, count_role);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM %I', target_schema, view_owner);
END
$mig$;

-- Postflight: fail before commit if a boundary is weaker than intended.
DO $$
DECLARE
    count_role regrole := to_regrole(quote_ident(current_setting('yulalab.count_role')));
    view_owner regrole := to_regrole(quote_ident(current_setting('yulalab.view_owner_role')));
    ages regclass := 'purge_due_ages'::regclass;
BEGIN
    IF (SELECT count(*) FROM pg_class c WHERE c.oid = ages AND c.relkind = 'v' AND c.relowner = view_owner
           AND c.reloptions = ARRAY['security_barrier=true']) <> 1
       OR pg_relation_is_updatable(ages, false) <> 0
       OR NOT has_table_privilege(count_role, ages, 'SELECT')
       OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
                   WHERE c.oid = ages AND acl.grantee <> c.relowner
                     AND (acl.grantee <> count_role OR acl.privilege_type <> 'SELECT' OR acl.is_grantable))
       OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = ages AND attacl IS NOT NULL) THEN
        RAISE EXCEPTION 'purge_due_ages boundary check failed';
    END IF;
    IF has_table_privilege(count_role, 'purge_due_schedule', 'SELECT') OR has_schema_privilege(view_owner, current_schema(), 'CREATE')
       OR has_schema_privilege(count_role, current_schema(), 'CREATE') THEN
        RAISE EXCEPTION 'the count role or the view owner can do more than before';
    END IF;
END
$$;

-- Last statement: the membership taken above (if any) is given back inside the same transaction.
DO $$
BEGIN
    IF current_setting('yulalab.took_membership_0026', true) = 'on' THEN
        EXECUTE format('REVOKE %I FROM %I', current_setting('yulalab.view_owner_role'), current_user);
        PERFORM set_config('yulalab.took_membership_0026', 'off', true);
    END IF;
END
$$;
