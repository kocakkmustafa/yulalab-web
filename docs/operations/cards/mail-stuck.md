# Card: mail stuck

For the site on Cloudflare (Worker `yulalab-web`), its mail timer (Worker `yulalab-mail-trigger`) and the mail provider, SendGrid. `<s>` is the
schema, `YULA_DATABASE_SCHEMA` in `wrangler.production.jsonc` (`yulalab_private`).

## You see

Forms work, but nobody gets a mail; or the alarm "a mail waits" or "a mail that nothing sends any more" came. Every form writes its mail into
the table `event_outbox` first. A timer asks the site every 5 minutes to send what waits. So nothing is lost; it waits.

## First look

0. `curl -sS -i https://yulalab.com/api/health` needs no secret. `1103` in the body: card [Spending limit](spending-limit.md), nothing here helps.
1. How long does it wait? Whole minutes, `null` = nothing. The founder has the values of the secrets and types them. A session without a hidden prompt lets the founder run these lines and tell the answer: it holds
   no secret.

   ```
   H=https://yulalab.com
   read -rs HS     # now type the value of YULA_HEALTH_SECRET; nothing is shown
   printf 'header = "Authorization: Bearer %s"\n' "$HS" | curl -sS -K - $H/api/health/jobs
   ```

   | Field | Not `null` means |
   |---|---|
   | `waiting` | mails that should have left. The timer or the provider: go on with 2 |
   | `held` | dead (E) and held (F) mails together: **nothing sends them any more** until a person decides, but only after the timer and the provider are well again |
   | `summary` | forms kept for the daily summary, and confirmation mails of data requests that wait for a place (below). Up to 26 hours is normal |
   | `lastSent` | the last mail that left, or that somebody marked as sent by hand; `null` = none that is still on record |

   **One person waits for the mail that confirms a data request, everybody else gets theirs.** At most 60 of these mails leave in 24 hours, and a request that is
   sent again takes one of the 60 places too, though nobody is mailed for it. When they are used up, the request is stored and its mail leaves by itself as soon as
   a place is free, up to about a day later. Look at `deferredRequests` in the full answer of the site (below): it is the number of people who wait like this. Nothing
   to repair, and sending the form again does not help: it takes a further place. Longer than 48 hours: the summary mail names it, then go on with 2.
2. Does the timer run, and what does the site answer it? `pnpm exec wrangler tail yulalab-mail-trigger --format pretty` for six minutes (end it with Ctrl-C). Or panel:
   Workers & Pages > `yulalab-mail-trigger` > Logs.

| Log of the timer | Meaning | Do |
|---|---|---|
| no line at all in ten minutes | first open `$H/api/health`: `1103` in the body is almost always a spending limit, which stops the timers too. Otherwise the timer is not deployed or has no schedule | card [Spending limit](spending-limit.md), or A |
| `mail-trigger skipped: leads_closed` or `not_configured` | the timer is closed | A |
| `GET /api/mail: 401` | timer and site have different secrets | B |
| `GET /api/mail: 503` | the site tried and something failed | C |
| `Error:` with a time-out or a connection that failed | the site itself does not answer | card [Site down](site-down.md) |
| `GET /api/mail: 200`, but `waiting` grows | another run holds the lock, or the timer calls another address | D |

**One fault often hides behind another.** After each repair look at the log of the timer again and take the row that fits now. `dead` and `held`
keep it at 503 to the end, so read the full answer: when nothing else in it is above 0, do E and F. A mail that is released earlier dies again.

To see the full answer of the site, ask it yourself, or start GitHub Actions, "Mail drain (backup, inert until keys)", Run workflow. This **sends** what waits,
and a mail that is refused has used one of its 5 attempts, so do not ask again and again before the repair. Here `dead` and `held` are counted apart:

```
H=https://yulalab.com
read -rs MS     # now type the value of MAIL_CRON_SECRET
printf 'header = "Authorization: Bearer %s"\n' "$MS" | curl -sS -K - $H/api/mail
```

## Do

**A. The timer is closed.** `leads_closed` can be on purpose: closing it is the emergency stop of the mails. Find out who closed it and why (Deployments in the panel, the notes, the founder). Only if
the reason is gone and the forms of the site are open: panel, `yulalab-mail-trigger` > Settings > Variables and Secrets: `LEADS_ENABLED`=`1`, `MAIL_DRAIN_BASE_URL` =
`https://yulalab.com` (nothing after it), secret `MAIL_CRON_SECRET` there. Not deployed: `pnpm exec wrangler deploy --config workers/mail-trigger/wrangler.jsonc`.

**B. 401.** The secret `MAIL_CRON_SECRET` must be the same in three places. First ask `/api/mail` with the value from the
password store (above). It is accepted (not 401): the value is good, enter it again in the timer and in GitHub, and nothing else. It is refused, or there is none: the founder makes a new value (`openssl rand -hex 32`), writes it into the password store beside the old
one, as `MAIL_CRON_SECRET new` (no panel shows a secret again) and enters it, in this order: the site (`pnpm exec wrangler secret put MAIL_CRON_SECRET --name yulalab-web`), the timer (the same with `--name yulalab-mail-trigger`), GitHub (repository >
Settings > Secrets and variables > Actions). If one place reports an error, stop and put the old value back into the others. The next line of the
timer must not be 401. Then start the workflow "Mail drain (backup, inert until keys)" once: its log must hold a line `GET /api/mail:` with 200 or 503 (this is the only test of the value in GitHub; `skipped` is green too and tests nothing). Delete the old value then.

**C. 503.** Read the answer. The first word that fits:

| In the answer | Reason and step |
|---|---|
| `storage_unavailable`, `drain_failed`, `aborted` | the database: card [Database away](database-away.md). `connectFailed` is `true`: no connection in time (at most 5 s), or it was refused |
| the switch says Google ([`mail-google.md`](../mail-google.md)) | read its table of answers first. `skipped`: `MAIL_GOOGLE_KEY` or `MAIL_GOOGLE_USER`. `failed`: `https://www.google.com/appsstatus`, then whether the key and its permission are still there. `delivered` only means that Google took the mail: look for returned mails in the mailbox |
| the switch says Amazon ([`mail-ses.md`](../mail-ses.md)) | read its table of answers first. `skipped`: `MAIL_SES_KEY_ID` or `MAIL_SES_SECRET_KEY`. `failed`: `https://health.aws.amazon.com/health/status` (Frankfurt), then in SES whether the account may send and the domain is "Verified". One person gets nothing: the suppression list there |
| `skipped` above 0 | the site has no `SENDGRID_API_KEY` or no valid sender (`missingConfig` names it) |
| `blocked` above 0 | a mail text or an address is missing: `missingConfig` names it. The founder enters it |
| `failed` above 0 | SendGrid refuses. `https://status.sendgrid.com`, then its panel: Settings > API Keys (is ours there?), Settings > Sender Authentication (is `yulalab.com`, or the sender `YULA_MAIL_FROM`, verified? If not: verify it there), and the plan (quota left?) |
| `uncertain` above 0 | sent, but no answer came. Not a fault of its own: ask again after 15 minutes; what stays is `held` |
| `quotaStuck` or `transientStuck` is `true` | our own mail limit, or the provider, has put mails off for hours: `https://status.sendgrid.com` and the plan there; the founder |
| `staffNoticeOverdue` is `true` | the notice to our own person did not leave: read the data requests by hand today ([`staff-notice.md`](../staff-notice.md)) |
| `dead` above 0 | step E |
| `held` above 0 | step F |

**D. Another run holds the lock.** `"busy": true` in the answer is normal once: a run that died keeps the lock for at most 60 seconds. If it stays:

```sql
SELECT owner, acquired_at, expires_at, now() FROM <s>.mail_drain_lease;
```

`expires_at` keeps moving: a second timer runs (old host, GitHub). Find it and close it. It does not move and lies in the past: ask the site again.

**E. Dead rows: refused, and given up after 5 attempts.** First repair the reason (C), or they die again. In
`psql "host=<h> port=<p> dbname=<d> user=<mail> sslmode=verify-full sslrootcert=system" --no-psqlrc`, its parts taken from `YULA_MAIL_DATABASE_URL` and the password typed when `psql` asks, so **with the login of the mail run**; every other login may see 0 rows without an error:

```sql
SELECT id, event_type, attempts, created_at FROM <s>.event_outbox
 WHERE delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5 AND purge_at > now()
   AND event_type IN ('lead_internal_route', 'data_request_verification', 'data_request_staff_notice');
UPDATE <s>.event_outbox SET attempts = 0
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at IS NULL AND attempts >= 5;
```

**F. Held rows: started, and nobody knows the end.** With the same login as in E.

```sql
SELECT id, event_type, attempts, send_started_at,
       event_type = 'data_request_staff_notice' AND attempts = 0 AND send_started_at > now() - interval '2 hours' AS word_may_come
  FROM <s>.event_outbox
 WHERE delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
   AND (event_type <> 'data_request_verification' OR attempts >= 5)
 ORDER BY send_started_at;
```

Make two lists out of it, ids to release and ids to mark:

- `data_request_verification`: always release it. It is a legal request with a deadline.
- `lead_internal_route`, `data_request_staff_notice`: look into our own mailbox (`YULA_LEADS_INTERNAL_ADDRESS`; for the second kind `STAFF_NOTICE_TO` or its product address) at the time of
  `send_started_at`; `psql` shows it with its time zone, the mailbox may use another one. The mail is there: mark it as sent.
  It is not there, or nobody can look: release it. At worst it arrives twice.

`word_may_come` is `true`: leave that row alone only if SendGrid sends, the notice is switched on and `MAIL_EVENTS_PUBLIC_KEY` is set;
the provider may still report it, and the site does not count it as held yet. Otherwise, so always with Google or Amazon, settle it like the others.

Several ids: `'{<id>,<id>}'`, without quotes inside. Release:

```sql
UPDATE <s>.event_outbox SET send_started_at = NULL, attempts = 0
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes';
```

Mark as sent, never a `data_request_verification`:

```sql
UPDATE <s>.event_outbox SET delivered_at = now(), purge_at = GREATEST(purge_at, now() + interval '24 hours')
 WHERE id = ANY ('{<ids of the list>}'::uuid[]) AND delivered_at IS NULL AND send_started_at < now() - interval '2 minutes'
   AND event_type IN ('lead_internal_route', 'data_request_staff_notice');
```

After E or F let the next run come, or ask the site yourself. Rows of other kinds in the table are never mailed; leave them.

## Stop when

- the provider has closed the account or the quota is used up: more attempts make it worse. Close the timer (`LEADS_ENABLED`=`0` there) and ask the founder.
- an `UPDATE` reports another number of rows than you listed.
- a step cannot be done as it stands here (a panel or the site does not take a value): put back what you changed and tell the founder.
- rows die again after E: the reason is not repaired.

## Done when

- `/api/health/jobs`: `waiting` and `held` are `null`, `lastSent` is a few minutes, and SendGrid > Activity shows as many new mails as
  waited and were released (our own mailbox shows only the mails to us; a verification goes to the visitor). A row whose `payload_json` holds
  `"repeated": true` is a data request that was sent again: it only keeps a place, nobody is mailed, so SendGrid shows none for it. After "mark as sent" `lastSent` alone proves nothing.
- The log of the timer shows `GET /api/mail: 200` by itself, twice.
- Written down in the note of the incident, outside this repository: how many rows were released and how many marked, and why it stood.

## Only the founder

Secrets, the account and quota of the mail provider, and the word to change rows of the live database (E, F).
