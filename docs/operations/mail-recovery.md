# Mail queue: one consumer, no second delivery, manual recovery (YL-061b)

The outbox (`event_outbox`) is drained by `GET /api/mail` (`src/app/api/mail/route.ts`), which calls
`drainWithLease` in `src/server/mail.ts`. Whichever trigger calls it (the Cloudflare timer, the backup
GitHub workflow `mail-drain.yml`, or an operator), these rules hold.

## What the consumer guarantees

- **One active drain per queue.** The run holds a Postgres session advisory lock
  (`yulalab:mail-drain:` plus the schema name) on its single connection. A second drain that starts
  while the first one runs answers `200` with `{"busy": true}` and does nothing: no claim, no send.
  Two triggers in the same minute therefore cannot both send.
- **Same job id on every attempt.** Each message carries its outbox row id (`outboxId`). SendGrid gets it
  as the custom argument `yulalab_outbox_id`.
- **Ask before you resend.** When the transport offers a provider lookup (`MailTransport.reconcile`), the
  drain asks it before every send. If the provider already accepted that job id (an earlier answer was
  lost), the row is stamped delivered (`reconciled` in the response) and nothing is sent again. If the lookup
  cannot answer, the row is held, no attempt is spent, and the run answers `503`.
- **Exhausted retries are never silent.** A row that used up `MAX_ATTEMPTS` (5) is counted in `dead`.
  The route answers `503`, so the trigger run turns red, and the log carries
  `queued mail exhausted its retry limit: operator recovery needed`.

### Known gap: SendGrid has no lookup wired

The SendGrid transport has no `reconcile` today. A message lookup by custom argument needs SendGrid's
Email Activity API, a paid add-on (a founder decision about spending). Until then, a send whose answer
was lost (timeout, network error) is retried by a later run, and the recipient may get the message twice.
This is the at-least-once rule written in `src/server/mail.ts`. The lease still stops two drains from
racing over the same uncertain row.

## Manual recovery (operator)

1. **Run a drain now.** On GitHub, open Actions → "Mail drain" → "Run workflow" (`workflow_dispatch`).
   It is safe at any time: if the timer's drain is running, this one answers `busy` and ends green.
2. **Read the answer.** The run log shows only the HTTP status. A `503` means one of: `skipped`
   (provider not configured), `blocked` (template or address missing; see `missingConfig`), `failed` or
   `uncertain` (provider trouble), or `dead` above 0.
3. **Dead rows** (`dead` > 0). First find and fix the cause (a provider 4xx: template, sender, address).
   Then give those rows a fresh retry budget. This needs the mail database role; run it with the
   founder's approval, because it touches the production database:

   ```sql
   -- Rows that ran out of attempts and were never delivered. Check the count first.
   SELECT count(*) FROM event_outbox WHERE delivered_at IS NULL AND attempts >= 5;
   UPDATE event_outbox SET attempts = 0 WHERE delivered_at IS NULL AND attempts >= 5;
   ```

   Then run step 1. A row whose record was erased is dropped by the drain, not sent.
4. **A stuck lease.** The lease lives only as long as its connection, so it cannot outlive a crashed run.
   If every run answers `busy` for more than one drain period, a connection is still holding it. Look it up
   with `SELECT pid, state, query_start FROM pg_stat_activity WHERE pid IN (SELECT pid FROM pg_locks WHERE
   locktype = 'advisory')` and end that session (`pg_terminate_backend(pid)`), with the founder's approval.
