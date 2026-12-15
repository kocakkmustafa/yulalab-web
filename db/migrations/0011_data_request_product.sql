-- WEB-061 d1: a data request can say which product it is about ('lifeos' or 'motion'; the
-- route allowlists the value, see src/server/data-requests.ts). The whole change is ONE
-- additive statement: ALTER TABLE data_requests ADD COLUMN product text NULL.
--
-- What this file does NOT do: it deletes nothing, updates nothing, drops nothing, changes no
-- type, no constraint, no index, no policy, no grant. Existing rows keep every value and get
-- product = NULL. Applying it twice is harmless (IF NOT EXISTS).
--
-- Grants: none needed and none changed. The intake role already holds table-level
-- SELECT/INSERT/UPDATE on data_requests (0004) and so reaches the new column; the mail role's
-- column-level UPDATE list (0004) does not include it, so mail still cannot write it; the
-- purge role is table-level and unchanged. The column is deliberately without a CHECK: the
-- route allowlist is the one place the product names live, so adding a product later needs no
-- ALTER on a live table.
--
-- Order: apply this BEFORE the code that sends `product` is deployed. The code writes the
-- column only when the request names a product; a request without one never touches it, so the
-- code is also safe on a database that has not got this file yet.
--
-- Rollback (manual, a founder/ops step; nothing in the code does it): the file is purely
-- additive, so the way back is to stop sending `product` (deploy the previous code) and, only
-- if the column itself must go, `ALTER TABLE data_requests DROP COLUMN product;`. That DROP
-- discards the product values of the requests stored since this file was applied and nothing
-- else; the rows themselves stay. Not run here, not part of this file.
--
-- Local candidate only; production application stays a separate gate (WEB-061 d1 plan).
BEGIN;

-- Bounded lock wait: the ALTER needs a brief ACCESS EXCLUSIVE lock on data_requests. If a long
-- transaction holds the table, the ALTER would queue and make intake wait behind it; with this
-- limit it gives up after 5 s with an error (nothing applied) and can simply be run again.
SET LOCAL lock_timeout = '5s';

-- Same pg_temp pinning as 0005/0006: a session-local shadow must not absorb the unqualified DDL.
DO $$
DECLARE
    target_schema text := current_schema();
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe data-request-product target schema';
    END IF;
    PERFORM set_config(
        'search_path',
        format('%I, pg_catalog, pg_temp', target_schema),
        true
    );
END
$$;

ALTER TABLE data_requests ADD COLUMN IF NOT EXISTS product text NULL;

COMMIT;
