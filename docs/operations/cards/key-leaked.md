# Card: key leaked

A secret was seen by somebody, or lies in a public place (a commit, a log, a chat, a screenshot). The repository is public: what was in a commit once is
leaked, also when the commit is gone. `$H` is the address of the site, `https://yulalab.com`. `<s>` is the schema, `YULA_DATABASE_SCHEMA` in
`wrangler.production.jsonc` (`yulalab_private`).

## You see

A finding of the secret scan, a mail of a provider, a message of a person, or use that nobody can explain.

## First look

1. Write down the **name** of the secret, where it was seen (`file:line` or the place in the panel) and since when. Never the value, never again.
2. Find its row below. Not there: it is not one of the site's secrets; ask the founder.
3. Not sure whether it is a real one: treat it as real.

## Do

**First make the old value worthless, then clean up.** Deleting the commit or message comes last and does not help alone.

Several at once, in this order: logins of the database, `DATA_REQUEST_COMPLETION_SECRET`, `SENDGRID_API_KEY`, the other keys. The founder keeps each old value until
it was tried once at the end ("Done when").

New values: `openssl rand -hex 32`, by the founder, straight into the panel or a hidden prompt.
`pnpm exec wrangler secret put <NAME> --name yulalab-web` asks for the value and shows nothing. In the panel: Workers & Pages > the Worker > Settings > Variables and Secrets.

### Keys that only we know

| Name | Places, in this order | What happens meanwhile | The old one is dead when |
|---|---|---|---|
| `MAIL_CRON_SECRET` | site `yulalab-web`, timer `yulalab-mail-trigger`, GitHub Actions | the timer gets 401 for a few minutes; mails wait | `$H/api/mail` answers 401 to it (T1) |
| `YULA_HEALTH_SECRET` | site, GitHub environment `job-alarm` | the alarm says "no usable answer" once | `$H/api/health/deep` answers 401 to it (T1) |
| `ALTCHA_HMAC_KEY` | site; at least 32 bytes | whoever has a form open for the moment sends it once more | a form works; `ALTCHA_HMAC_KEY_PREVIOUS` is empty |
| `DATA_REQUEST_TOKEN_CURRENT_SECRET` | site, together with a new `DATA_REQUEST_TOKEN_CURRENT_KEY_ID` | links already mailed stop working: see below | the row of a new request carries the new key id |
| `DATA_REQUEST_COMPLETION_SECRET` | **the database first**, then the site | closing a request answers 401 to us as well | `$H/api/data-request/complete` answers 401 to it (T2) |
| `ATTRIBUTION_SECRET` | site | a visit that began before is not joined to its form | the new value is in |
| `CRON_SECRET` | it has no place on Cloudflare: delete it wherever it is | nothing | `$H/api/purge` answers 401 to it (T1) |

How to try a value; it is typed, not shown. T1, with the path from the table. T2 closes nothing, also with a good value, because no request has this number:

```
read -rs K     # now type the value
printf 'header = "Authorization: Bearer %s"\n' "$K" | curl -sS -K - -w ' %{http_code}\n' $H/api/mail     # T1
printf 'header = "Authorization: Bearer %s"\n' "$K" | curl -sS -K - -w ' %{http_code}\n' -H 'content-type: application/json' \
  -d '{"requestId":"00000000-0000-4000-8000-000000000000","assignedTo":"key-test","product":null}' $H/api/data-request/complete     # T2
```

With the new `MAIL_CRON_SECRET` T1 sends the mails that wait; that is fine.

- **The leaked value never goes into `ALTCHA_HMAC_KEY_PREVIOUS`, `DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID` or `DATA_REQUEST_TOKEN_PREVIOUS_SECRET`.** Those are for a
  quiet change; here they would keep the leaked key alive. Is one of them set? Then delete it.
- **`DATA_REQUEST_TOKEN_CURRENT_SECRET`:** links mailed in the last 24 hours and mails still in the queue were made with the old key. Those people have to
  file their request again. It has a legal deadline: count them and tell the founder:
  `SELECT count(*) FROM <s>.data_requests WHERE verification_state = 'pending' AND coalesce(verification_expires_at, verification_queue_expires_at) > now();`
  Mails of the old key that still wait are not sent; the mail run answers 503 with `blocked` until they end. That is expected.
- **`DATA_REQUEST_COMPLETION_SECRET`:** in `psql`, as the owner of the tables:

  ```sql
  SET search_path = <s>;
  BEGIN;
  ALTER TABLE data_request_completion_key NO FORCE ROW LEVEL SECURITY;
  UPDATE data_request_completion_key SET expires_at = clock_timestamp() RETURNING expires_at;
  ALTER TABLE data_request_completion_key FORCE ROW LEVEL SECURITY;
  COMMIT;
  ```

  It must print one row. That closes it at once. Then the new one: `db/operations/set-completion-key.sql` (the commands are in its first lines), then the same value and
  the same end date as `DATA_REQUEST_COMPLETION_EXPIRES_AT` at the site (written like `2027-01-31T00:00:00Z`; half a year ahead is usual).

### Keys of a provider

| Name | Do |
|---|---|
| `SENDGRID_API_KEY` | revoke the old one at the provider **first**; mails wait meanwhile. New key with the right to send only, then the site. Look in the provider's log for mails that are not ours |
| `YULA_BACKUP_TARGET_KEY_ID`, `YULA_BACKUP_TARGET_SECRET` (and `YULA_BACKUP_TARGET_URL`) | revoke at the store, new access, then the GitHub environments `backup-prod` and `backup-watch`. The copies are encrypted; still check the newest one (card [Backup needed](backup-needed.md), First look) |
| `YULA_ALARM_TOKEN` (and `YULA_ALARM_REPOSITORY`) | GitHub > Developer settings: revoke, new one for the alarm repository only, then the environment `job-alarm` |
| `CLOUDFLARE_PRODUCTION_API_TOKEN` | Cloudflare > My Profile > API Tokens: roll. Then read `pnpm exec wrangler deployments list --name yulalab-web`: is every row ours? If not, card [Wrong deploy](wrong-deploy.md) |

### Logins of the database

`YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL`, `YULA_PURGE_DATABASE_URL`, `YULA_COUNT_DATABASE_URL`, `YULA_BACKUP_DATABASE_URL`. As the database admin, for the login `<r>`:

```sql
SELECT usename, application_name, client_addr, state, backend_start FROM pg_stat_activity WHERE usename = '<r>';
ALTER ROLE <r> NOLOGIN;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '<r>';
\password <r>
ALTER ROLE <r> LOGIN;
```

`<r>` is the user in the address (`postgres://<user>:...`). Keep what the first line prints: it shows who is in, and is gone after the third. A session that
is neither the site (no name, the address of the host) nor ours is a sign of use. The next two lines throw the stranger out; a new
password alone leaves open connections open. Forms or mails answer 503 until the end; that is expected. Then the same address with only the password changed, in the place where the old one
was: site for intake and mail, `yulalab-purge` for the purge, GitHub for count and backup. Every one of these logins except count can read names, addresses or messages of people: that
can be a data breach. Tell the founder at once; the law gives 72 hours for a report.

### The age key of the backups

Every copy that exists can be read by whoever has the key and a copy. New pair on the founder's machine, new `YULA_BACKUP_AGE_RECIPIENT`, run the backup once, then delete the
older copies at the store. The old key is needed until then; afterwards destroy it.

### Not secret

Names, addresses and numbers that lie among the secrets need no change: `SENDGRID_TEMPLATE_...`, `MAIL_QUOTA_...`, `STAFF_NOTICE_...`, `MAIL_EVENTS_PUBLIC_KEY`,
`YULA_BACKUP_AGE_RECIPIENT` alone.

## Stop when

- you would have to write a value somewhere to go on.
- you cannot make the old value worthless within an hour: close what it opens (forms: `LEADS_ENABLED`=`0`; mail: revoke the key; database: `NOLOGIN`).
- there are signs that it was used (a session of a stranger, a deploy or a mail that is not ours, a request in the log at an odd time): finish making the old
  value worthless, change nothing else, keep the logs, tell the founder.

## Done when

- The old value is refused, and somebody tried it: the last column of the table, or for a login `psql "<old address>"` says that the
  password is wrong.
- The new one works: a form as a test, and T1 on `$H/api/health/jobs` with `YULA_HEALTH_SECRET` says `"ok":true` and `"waiting":null`.
- Written down in the note of the incident, outside this repository: name, places, since when, when it was dead, signs of use. No value.
- Only then the leaked place is cleaned: a commit that removes the line, by pull request. The old commit stays readable; that is why the value had to die. The history
  is not rewritten.

## Only the founder

Every value, every provider's panel, and the report to an authority or to people.
