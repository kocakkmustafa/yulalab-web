-- YL-061c2: the send marker. The mail drain commits event_outbox.send_started_at BEFORE it calls the provider and
-- clears it only when the provider clearly refused. A row that has it but no delivered_at is "held": the mail may or
-- may not have left, no run sends it again, an operator decides (docs/operations/mail-recovery.md).
--
-- One new nullable column without a default: no existing row changes and the table is not rewritten; every row that
-- waits today stays claimable. The mail role gets UPDATE on this one column, nobody else gets anything new.
-- Apply as the table owner after 0004, with `yulalab.mail_role` set, BEFORE the code that uses it (without the
-- column that code sends nothing and answers 503). Running it again is safe. The runner owns the transaction.
-- Local candidate only; production application stays a separate founder gate (YENI-30).
-- Rollback (manual, a founder/ops step): resolve every held row first (the previous code would send it again),
-- deploy the previous code, then `ALTER TABLE event_outbox DROP COLUMN send_started_at;`.

DO $$
DECLARE
    target_schema text := current_schema();
    mail_role text := nullif(current_setting('yulalab.mail_role', true), '');
BEGIN
    IF target_schema IS NULL
       OR target_schema IN ('pg_catalog', 'information_schema', 'public')
       OR target_schema LIKE 'pg_temp_%'
       OR target_schema LIKE 'pg_toast%' THEN
        RAISE EXCEPTION 'unsafe mail-send-marker target schema';
    END IF;
    PERFORM set_config('search_path', format('%I, pg_catalog, pg_temp', target_schema), true);
    PERFORM set_config('lock_timeout', '5s', true);
    IF mail_role IS NULL OR to_regrole(quote_ident(mail_role)) IS NULL OR mail_role = current_user THEN
        RAISE EXCEPTION 'yulalab.mail_role must name an existing role that does not own the migrations';
    END IF;
    IF to_regclass(format('%I.event_outbox', target_schema)) IS NULL THEN
        RAISE EXCEPTION 'the mail send marker needs event_outbox (0002) first';
    END IF;

    ALTER TABLE event_outbox ADD COLUMN IF NOT EXISTS send_started_at timestamptz NULL;
    COMMENT ON COLUMN event_outbox.send_started_at IS
        'yulalab:migration=0015:mail-send-marker: set before the provider call; set while delivered_at is NULL = held, outcome unknown';
    EXECUTE format('GRANT UPDATE (send_started_at) ON TABLE event_outbox TO %I', mail_role);
END
$$;
