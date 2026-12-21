# Mail queue: one consumer, no second delivery, manual recovery (YL-061b)

`GET /api/mail` drains `event_outbox` through `drainWithLease` (`src/server/mail.ts`), whichever trigger
calls it: the Cloudflare timer, the backup workflow `mail-drain.yml`, or an operator.

- **One active drain.** The run holds a Postgres session advisory lock (`yulalab:mail-drain:` plus the
  schema) on its one connection. A second drain answers `200 {"busy": true}` and claims and sends nothing.
- **Same job id every attempt.** `outboxId` (SendGrid custom argument `yulalab_outbox_id`).
- **Ask before resending.** If the transport has a provider lookup (`MailTransport.reconcile`), it is asked
  before every send. Already accepted: the row is stamped (`reconciled`) and not sent again. No answer:
  the row is held, no attempt is spent, and the run answers `503`.
- **Exhausted retries are never silent.** Rows past 5 attempts count in `dead`; the route answers `503`
  and logs `queued mail exhausted its retry limit: operator recovery needed`.

**Known gap.** SendGrid has no lookup wired: finding a message by custom argument needs SendGrid's paid
Email Activity add-on (a spending decision for the founder). Until then a send whose answer was lost is
retried later and may arrive twice (the at-least-once rule in `mail.ts`); the lease still stops two drains
from racing over it.

## Manual recovery (operator)

1. **Drain now:** GitHub Actions > "Mail drain" > Run workflow. Safe at any time: during another drain it
   answers `busy` and ends green.
2. **A `503`** means `skipped` (no provider), `blocked` (template or address missing, see `missingConfig`),
   `failed` / `uncertain` (provider trouble), or `dead` > 0.
3. **Dead rows:** fix the cause first (a provider 4xx: template, sender, address), then, with the founder's
   approval (production database, mail role), give them a fresh budget and run step 1:

   ```sql
   SELECT count(*) FROM event_outbox WHERE delivered_at IS NULL AND attempts >= 5;
   UPDATE event_outbox SET attempts = 0 WHERE delivered_at IS NULL AND attempts >= 5;
   ```

4. **Every run `busy` for longer than one drain period:** a session still holds the lock. Find it in
   `pg_locks` (`locktype = 'advisory'`) joined to `pg_stat_activity`, and end it with
   `pg_terminate_backend(pid)`, with the founder's approval.
