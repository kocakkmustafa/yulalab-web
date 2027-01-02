# Mail queue: one consumer, retries, manual recovery (YL-061b, YL-061c, YL-061c3)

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
- **An uncertain mail is held, never sent again by itself** (one exception, next point). Right before the provider call the run commits
  `event_outbox.send_started_at` (migration `0015`). A clear refusal clears it (an HTTP error other than 408, 502,
  504 or 52x, a failed name lookup, a refused connection); an accepted mail gets `delivered_at`. If the answer or the
  final COMMIT is lost, a connection hangs, or the run dies, the marker stays and the row is **held**: no run claims
  it and `held` counts it. Every run that is not `busy` answers `503` and (with a provider) logs `queued mail is
  held: a send was started and its outcome is unknown, operator check needed`, until step 5 below or its purge
  after 30 days.
- **The exception: `data_request_verification` (YL-061c3, founder 2026-12-22).** Its link does not work until a send is
  recorded, so holding it blocks a legal right. After an uncertain result it is sent again by itself, to the same
  address with the same link, after 15 min, then 1, 4 and 16 h (the next run after that): at most 5 attempts in total.
  An attempt is counted before the provider call, so a crash counts too. While it waits it is in `retrying` and
  `remaining`, not in `held`: the run that lost the answer is `503`, the runs in between are not. Every attempt takes a
  place in the daily limit of 60 (a release starts that count again), and first mails go before repeats. A mail that
  waits for a place shows only in `remaining`. A request that expired, was verified or was deleted
  is not mailed again. After the fifth attempt the mail is **held** like any other and waits for step 5. If a clear
  refusal follows an uncertain attempt, the earlier outcome is still unknown, so the marker stays.
- **The purge and a marked mail (YL-061d).** `/api/purge` leaves a verification whose marker is younger than two
  minutes (it may be leaving) and its request for the next run; the manual `purge_expired(false)` does the same once
  migration `0017` is applied (before that it ignores the marker: do not run it while mails go out). A held one gets no extra time: at 30 days the mail and
  the unverified request go together, so handle held verifications (step 5) well before that.

**The trade-off.** In the uncertain case a mail goes out at most once, and one that never left (a connection
that broke before the provider read it looks the same) waits for a person instead of being retried. It is never lost silently.
A verification mail makes the opposite choice: the same person may get it up to five times, all with the same link.
Asking the provider (`MailTransport.reconcile`) would settle it by machine but is **not active in production**:
the sender for the present provider (SendGrid) has no lookup (it needs a paid add-on), and the key for Google ([`mail-google.md`](mail-google.md)) may not read, so only tests use it. Amazon's ([`mail-ses.md`](mail-ses.md)) may only send as well.

**Transaction poolers (Cloudflare Hyperdrive).** The lease keeps nothing in the session, so it holds there too;
the tests run it with a new connection per transaction. Not run against a real Hyperdrive. Before the mail role
is bound through it, see the settings in [`database-connections.md`](database-connections.md).

## Manual recovery (operator)

Database steps need the founder's approval. Replace `yulalab_private` with the live `YULA_DATABASE_SCHEMA` and
run them **as the mail role**: row security is forced, so the table owner can see 0 rows without any error.

1. **Drain now:** GitHub Actions > "Mail drain (backup, inert until keys)" > Run workflow. Green alone is no proof: the run log must say
   `GET /api/mail: 200` (not `skipped`), and the host log must not show the busy line above; if it does, run again.
2. **A `503`** means `skipped` (no provider), `blocked` (template or address missing, see `missingConfig`; or, with the log line `a verification mail does not fit its request`, the token keys: the key the request was made with has to be the current or the previous one, and a request made before links named their address is mailed only while its key is the PREVIOUS one, `runbook.md`, "Bağlantı anahtarı"),
   `failed` / `uncertain` (provider trouble), `dead` > 0, `held` > 0 (step 5), or `aborted` (database or lease trouble).
   With `"connectFailed": true` the run got no connection to the database in the time it had left (at most 5 s), or was refused one; with `aborted` and `budgetExhausted` together it had one, but too late to start a mail.
   Nothing is lost: what was not sent waits and the next good run sends it once. Such runs are seen in three places: each one is an error of the Cloudflare mail timer and a red
   run of the backup (the Netlify function only writes it to its log); and a mail that waits longer than 30 minutes opens the alarm "a mail waits" (`job-alarms.md`), or "Site" if the ages cannot be read either, once that alarm is switched on.
3. **Dead rows:** fix the cause first (a provider 4xx: template, sender, address). These rows were
   clearly refused every time (a row with an unknown outcome is held or sent again instead, step 5):

   ```sql
   SELECT id, event_type, attempts, created_at, purge_at FROM yulalab_private.event_outbox
    WHERE delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5 AND purge_at > now()
      AND event_type IN ('lead_internal_route', 'data_request_verification', 'data_request_staff_notice');
   UPDATE yulalab_private.event_outbox SET attempts = 0
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND send_started_at IS NULL
      AND attempts >= 5 AND purge_at > now()
      AND event_type IN ('lead_internal_route', 'data_request_verification', 'data_request_staff_notice');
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
5. **Held rows.** One of the type `data_request_verification` whose `aggregate_id` is in no data request is a form that was
   sent again (`payload_json` holds `"repeated": true`): nobody waits for it, it may be released or left. List them (the two minutes keep a mail that is being sent right now out of it, the last condition a
   verification that will be sent again by itself; leave those alone):

   ```sql
   SELECT id, event_type, aggregate_id, attempts, send_started_at, purge_at,
          event_type = 'data_request_staff_notice' AND attempts = 0 AND send_started_at > now() - interval '2 hours' AS word_may_come
     FROM yulalab_private.event_outbox
    WHERE delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
      AND (event_type <> 'data_request_verification' OR attempts >= 5)
    ORDER BY send_started_at;
   ```

   **`data_request_verification`:** five attempts had no clear success, so look for the cause first (provider status,
   host log), then **always release it**: that gives five new attempts. The mail carries the same link and its 24 hours
   start then; until a send is recorded the link does not work, even in a mail that arrived. Do not wait: it is a legal
   request with a deadline. If the mails arrive and only our own database write fails (`uncertain` in every run), repair
   that before you release again.

   **`lead_internal_route`** goes to our own inbox: look there for the time of `send_started_at`. Several rows with
   exactly the same time are one summary mail (`YL-OZET`): decide them together. It is there: mark it sent.

   **`data_request_staff_notice`** (staff-notice.md) goes to the desk that handles data requests: look there, and at the
   provider for a bounce. If the address is wrong, correct the variable first. It is there: mark it sent; otherwise release it.
   Do not wait: behind it is a legal request with a deadline.
   **`word_may_come` is `true`:** it matters only while SendGrid sends, the notice is switched on and `MAIL_EVENTS_PUBLIC_KEY`
   is set. Then the provider still has the rest of its two hours to report the delivery, and no run counts the row as held:
   leave it. In every other case, so always with Google or Amazon, nobody will report anything: settle it like the others.

   ```sql
   UPDATE yulalab_private.event_outbox SET delivered_at = now(), purge_at = GREATEST(purge_at, now() + interval '24 hours')
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND event_type IN ('lead_internal_route', 'data_request_staff_notice')
      AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes';
   ```

   **It is not there, nobody can tell, or it is a verification: release it.** At worst a note arrives twice
   and a verification up to five more times.

   ```sql
   UPDATE yulalab_private.event_outbox SET send_started_at = NULL, attempts = 0
    WHERE id = ANY ('{<checked ids>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
      AND (event_type <> 'data_request_verification' OR attempts >= 5);
   ```

   The next run sends it; a summary row waits for the next summary (at most 24 hours), a verification for a free
   place in the daily mail limit.
