# Card: mail stuck

For the site on Cloudflare (Worker `yulalab-web`) and its mail timer (Worker `yulalab-mail-trigger`). `H` below is the address of the site,
`https://yulalab.com`. `<s>` is the schema, `YULA_DATABASE_SCHEMA` in `wrangler.production.jsonc`.

## You see

Forms work, but nobody gets a mail; or the alarm "a mail waits" or "a mail that nothing sends any more" came. Every form writes its mail into
the table `event_outbox` first. A timer asks the site every 5 minutes to send what waits. So nothing is lost; it waits.

## First look

1. How long does it wait? (Whole minutes, `null` = nothing.)

   ```
   read -rs HS
   printf 'header = "Authorization: Bearer %s"\n' "$HS" | curl -sS -K - H/api/health/jobs
   ```

   `waiting` = should have left; `held` = nobody knows if it left, a person must decide; `lastSent` = the last one that left.
2. Does the timer run, and what does the site answer it? `pnpm exec wrangler tail yulalab-mail-trigger --format pretty` for six minutes. Or panel:
   Workers & Pages > `yulalab-mail-trigger` > Logs.

| Log of the timer | Meaning | Do |
|---|---|---|
| no line at all | the timer is not deployed or has no schedule | A |
| `mail-trigger skipped: leads_closed` or `not_configured` | the timer is closed | A |
| `GET /api/mail: 401` | timer and site have different secrets | B |
| `GET /api/mail: 503` | the site tried and something failed | C |
| `GET /api/mail: 200`, but `waiting` grows | another run holds the lock, or the timer calls another address | D |

To see the full answer of the site, ask it yourself. This **sends** what waits:

```
read -rs MS
printf 'header = "Authorization: Bearer %s"\n' "$MS" | curl -sS -K - H/api/mail
```

## Do

**A. The timer is closed.** Panel, `yulalab-mail-trigger` > Settings > Variables and Secrets: `LEADS_ENABLED`=`1`, `MAIL_DRAIN_BASE_URL`=`H`
(without a path), secret `MAIL_CRON_SECRET` there. Not deployed: `pnpm exec wrangler deploy --config workers/mail-trigger/wrangler.jsonc`.

**B. 401.** The founder enters one new value of `MAIL_CRON_SECRET` in three places: the site, the timer, GitHub Actions.

**C. 503.** Read the answer. The first word that fits:

| In the answer | Reason and step |
|---|---|
| `storage_unavailable`, `drain_failed`, `aborted` | the database: card "Database away" |
| `skipped` above 0 | the site has no `SENDGRID_API_KEY` or no valid sender (`missingConfig` names it) |
| `blocked` above 0 | a mail text or an address is missing: `missingConfig` names it. The founder enters it |
| `failed` above 0 | the mail provider refuses. Its status page, then its panel: key valid, sender confirmed, quota left? |
| `dead` above 0 | step E |
| `held` above 0 | step F |

**D. Another run holds the lock.** `"busy": true` in the answer is normal once: a run that died keeps the lock for at most 60 seconds. If it stays:

```sql
SELECT owner, acquired_at, expires_at, now() FROM <s>.mail_drain_lease;
```

`expires_at` keeps moving: a second timer runs (old host, GitHub). Find it and close it. It does not move and lies in the past: ask the site again.

**E. Dead rows: refused, and given up after 5 attempts.** First repair the reason (C), or they die again. In `psql`, **with the login of the mail run**; every other login may
see 0 rows without an error:

```sql
SELECT id, event_type, attempts, created_at FROM <s>.event_outbox
 WHERE delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5 AND purge_at > now()
   AND event_type IN ('lead_internal_route', 'data_request_verification', 'data_request_staff_notice');
UPDATE <s>.event_outbox SET attempts = 0
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5;
```

**F. Held rows: started, and nobody knows the end.**

```sql
SELECT id, event_type, attempts, send_started_at FROM <s>.event_outbox
 WHERE delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
   AND (event_type <> 'data_request_verification' OR attempts >= 5)
   AND (event_type <> 'data_request_staff_notice' OR attempts > 0 OR send_started_at < now() - interval '2 hours')
 ORDER BY send_started_at;
```

- `data_request_verification`: always release it. It is a legal request with a deadline.
- `lead_internal_route`, `data_request_staff_notice`: look into our own mailbox at the time of `send_started_at`. The mail is there: mark it as sent.
  It is not there, or nobody can look: release it. At worst it arrives twice.

```sql
-- release
UPDATE <s>.event_outbox SET send_started_at = NULL, attempts = 0
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes';
-- mark as sent; never for data_request_verification
UPDATE <s>.event_outbox SET delivered_at = now(), purge_at = GREATEST(purge_at, now() + interval '24 hours')
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
   AND event_type IN ('lead_internal_route', 'data_request_staff_notice');
```

After E or F let the next run come, or ask the site yourself. Rows of other kinds in the table are never mailed; leave them.

## Stop when

- the provider has closed the account or the quota is used up: more attempts make it worse. Close the timer (`LEADS_ENABLED`=`0` there) and ask the founder.
- an `UPDATE` reports another number of rows than you listed.
- rows die again after E: the reason is not repaired.

## Done when

- `/api/health/jobs`: `waiting` and `held` are `null`, and `lastSent` is a few minutes.
- The log of the timer shows `GET /api/mail: 200` by itself, twice.
- Written down: how many rows were released and how many marked, and why it stood.

## Only the founder

Secrets, the account and quota of the mail provider, and the word to change rows of the live database (E, F).
