# Mail queue: one consumer, retries, manual recovery (YL-061b, YL-061c)

Every trigger of `GET /api/mail` drains `event_outbox` through `drainWithLease` (`src/server/mail.ts`).

- **One active drain.** A run takes the one row of `mail_drain_lease` (migration `0014`; `src/server/mail-lease.ts`)
  with a random owner id, for 60 s by the database's clock, and renews it right before every send. A second
  drain answers `200 {"busy": true}`, logs `mail drain skipped: another drain holds the consumer lease`, and
  claims and sends nothing. A drain that lost its lease stops before its next send. A lease that cannot be
  taken or released cleanly answers `503` (`aborted`); so does a database without migration `0014`, and a foreign
  session that keeps the row or the table locked while no drain holds a live lease.
- **A crashed run blocks mail for 60 s at most.** The next run takes the expired lease over, logs `mail drain
  took over an expired lease: an earlier drain ended without releasing it` and answers `"leaseTakenOver": true`.
  Once is harmless; in many runs it means that drains keep dying (host log). The table refuses leases over 5 min.
- **Exhausted retries are never silent.** Rows past 5 attempts count in `dead` and the route answers `503`;
  a run with a configured provider also logs `queued mail exhausted its retry limit: operator recovery needed`.

**Known gap: a lost provider answer can still send the same mail twice, until YL-061c2.** If SendGrid accepts
a message and its answer is lost, a later run sends it again. The lease does not close this. Asking the
provider first (`MailTransport.reconcile`) is **not active in production**: the SendGrid transport has no
lookup (it needs a paid add-on), so only tests use it.

**Transaction poolers (Cloudflare Hyperdrive).** The lease keeps nothing in the session, so it holds there too;
the tests run it with a new connection per transaction. Not run against a real Hyperdrive. Before the mail role
is bound through it, see the two settings in `docs/cloudflare-preview.md` ("Hyperdrive").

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
4. **Every run `busy`, or every run `the consumer lease could not be taken`:** `busy` means a live lease, so
   another trigger is on it each time. "Could not be taken" means that the table or its row is missing (apply
   `0014` again, it puts the row back), the database does not answer, or a forgotten session holds a lock on it.
   Look at the lease, then for such a session (as an administrator; end it only if you know what it is):

   ```sql
   SELECT owner, acquired_at, expires_at, now() FROM yulalab_private.mail_drain_lease;
   SELECT a.pid, a.usename, a.state, a.xact_start, l.mode FROM pg_locks l JOIN pg_stat_activity a USING (pid)
    WHERE l.relation = 'yulalab_private.mail_drain_lease'::regclass AND a.pid <> pg_backend_pid();
   ```
