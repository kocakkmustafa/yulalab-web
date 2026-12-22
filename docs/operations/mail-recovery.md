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

- **An uncertain mail is held, never sent again by itself.** Right before the provider call the run commits
  `event_outbox.send_started_at` (migration `0015`). A clear refusal (any HTTP error) clears it; an accepted mail
  gets `delivered_at`. If the answer or the final COMMIT is lost, or the run dies, the marker stays and the row is
  **held**: no run claims it, `held` counts it, every run answers `503` and logs `queued mail is held: a send was
  started and its outcome is unknown, operator check needed`, until step 5 below or its purge after 30 days.

**The trade-off.** In the uncertain case a mail goes out at most once, and one that never left (a network failure
before SendGrid saw it looks the same) waits for a person instead of being retried. It is never lost silently.
Asking the provider (`MailTransport.reconcile`) would settle it by machine but is **not active in production**:
the SendGrid transport has no lookup (it needs a paid add-on), so only tests use it.

**Transaction poolers (Cloudflare Hyperdrive).** The lease keeps nothing in the session, so it holds there too;
the tests run it with a new connection per transaction. Not run against a real Hyperdrive. Before the mail role
is bound through it, see the two settings in `docs/cloudflare-preview.md` ("Hyperdrive").

## Manual recovery (operator)

Database steps need the founder's approval. Replace `yulalab_private` with the live `YULA_DATABASE_SCHEMA` and
run them **as the mail role**: row security is forced, so the table owner can see 0 rows without any error.

1. **Drain now:** GitHub Actions > "Mail drain" > Run workflow. Green alone is no proof: the run log must say
   `GET /api/mail: 200` (not `skipped`), and the host log must not show the busy line above; if it does, run again.
2. **A `503`** means `skipped` (no provider), `blocked` (template or address missing, see `missingConfig`),
   `failed` / `uncertain` (provider trouble), `dead` > 0, `held` > 0 (step 5), or `aborted` (database or lease trouble).
3. **Dead rows:** fix the cause first (a provider 4xx: template, sender, address). These rows were
   clearly refused every time (a row with an unknown outcome is held instead, step 5):

   ```sql
   SELECT id, event_type, attempts, created_at, purge_at FROM yulalab_private.event_outbox
    WHERE delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5 AND purge_at > now()
      AND event_type IN ('lead_internal_route', 'data_request_verification');
   UPDATE yulalab_private.event_outbox SET attempts = 0
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND send_started_at IS NULL
      AND attempts >= 5 AND purge_at > now()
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
5. **Held rows.** List them (the two minutes keep a mail that is being sent right now out of it):

   ```sql
   SELECT id, event_type, aggregate_id, attempts, send_started_at, purge_at FROM yulalab_private.event_outbox
    WHERE delivered_at IS NULL AND send_started_at < now() - interval '2 minutes' ORDER BY send_started_at;
   ```

   Did it arrive? `lead_internal_route` goes to our own inbox: look there for the time of `send_started_at` (several
   rows with exactly the same time are one summary mail, `YL-OZET`: decide them together). For
   `data_request_verification` look for that time in the SendGrid console (Activity; how many days it shows depends on
   the plan, not verified). Then do ONE of the two, with only the ids you checked:

   **It arrived: mark it sent.** The first statement starts the 24 hours of a verification link; until then the link
   in the mail does not work.

   ```sql
   BEGIN;
   UPDATE yulalab_private.data_requests SET verification_sent_at = now(),
          verification_expires_at = now() + interval '24 hours', purge_at = GREATEST(purge_at, now() + interval '24 hours')
    WHERE verification_state = 'pending' AND verification_sent_at IS NULL AND id IN (
          SELECT aggregate_id FROM yulalab_private.event_outbox WHERE id = ANY ('{<checked ids>}'::uuid[])
             AND event_type = 'data_request_verification' AND delivered_at IS NULL AND send_started_at IS NOT NULL);
   UPDATE yulalab_private.event_outbox SET delivered_at = now(), purge_at = GREATEST(purge_at, now() + interval '24 hours')
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes';
   COMMIT;
   ```

   **It did not arrive, or nobody can tell: release it.** The next run sends it. If the first one did arrive, the
   person gets a second mail; for a verification it carries the same link.

   ```sql
   UPDATE yulalab_private.event_outbox SET send_started_at = NULL, attempts = 0
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes';
   ```

   Do not leave a data request held: it is a legal request with a deadline, and while it is held new requests may be
   marked deferred too (their mails still go out).
