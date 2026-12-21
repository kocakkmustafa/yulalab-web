# Mail queue: one consumer, retries, manual recovery (YL-061b)

Every trigger of `GET /api/mail` drains `event_outbox` through `drainWithLease` (`src/server/mail.ts`).

- **One active drain.** The run holds a Postgres session advisory lock (`yulalab:mail-drain:` plus the
  schema) on its one connection, with server-side statement (1 s) and lock (0.9 s) timeouts. A second drain
  answers `200 {"busy": true}`, logs `mail drain skipped: another drain holds the consumer lease`, and
  claims and sends nothing. A lock that cannot be taken or released cleanly answers `503` (`aborted`).
- **Exhausted retries are never silent.** Rows past 5 attempts count in `dead` and the route answers `503`;
  a run with a configured provider also logs `queued mail exhausted its retry limit: operator recovery needed`.

**Known gap: a lost provider answer can still send the same mail twice, until YL-061c.** If SendGrid accepts
a message and its answer is lost, a later run sends it again. The lease does not close this. Asking the
provider first (`MailTransport.reconcile`) is **not active in production**: the SendGrid transport has no
lookup (it needs a paid add-on), so only tests use it.

**Not on Hyperdrive.** The lease needs a direct or session-pooled connection. Cloudflare Hyperdrive pools per
transaction and [does not support session advisory locks](https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/):
a lock can stay behind and every later drain is `busy`. Do not bind the mail role through it with this lease.

## Manual recovery (operator)

Database steps need the founder's approval. Replace `yulalab_private` with the live `YULA_DATABASE_SCHEMA` and
run them **as the mail role**: row security is forced, so the table owner can see 0 rows without any error.

1. **Drain now:** GitHub Actions > "Mail drain" > Run workflow. Green alone is no proof: the run log must say
   `GET /api/mail: 200` (not `skipped`), and the host log must not show the busy line above; if it does, run again.
2. **A `503`** means `skipped` (no provider), `blocked` (template or address missing, see `missingConfig`),
   `failed` / `uncertain` (provider trouble), `dead` > 0, or `aborted` (database or lease trouble).
3. **Dead rows:** fix the cause first (a provider 4xx: template, sender, address). **Warning: a reset can
   mail people again.** An attempt is also spent when the answer was lost, so a dead row may already have
   arrived. Check each `id` with the provider where possible and reset only the ids you checked:

   ```sql
   SELECT id, event_type, attempts, created_at, purge_at FROM yulalab_private.event_outbox
    WHERE delivered_at IS NULL AND attempts >= 5 AND purge_at > now()
      AND event_type IN ('lead_internal_route', 'data_request_verification');
   UPDATE yulalab_private.event_outbox SET attempts = 0
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND attempts >= 5 AND purge_at > now()
      AND event_type IN ('lead_internal_route', 'data_request_verification');
   ```

   Then run step 1. The 5 is `OUTBOX_MAX_ATTEMPTS`. Other event types are never mailed; leave them to purge.
4. **Every run `busy` for longer than one drain period:** a session still holds the lock. Find exactly that
   session, then end it with `SELECT pg_terminate_backend(<pid>)`:

   ```sql
   SELECT l.pid, a.usename, a.state, a.state_change FROM pg_locks l JOIN pg_stat_activity a USING (pid)
    WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1 AND a.datname = current_database()
      AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('yulalab:mail-drain:yulalab_private', 0);
   ```
