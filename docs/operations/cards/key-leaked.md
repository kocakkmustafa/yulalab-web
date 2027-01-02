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

Several at once, in this order: `CLOUDFLARE_PRODUCTION_API_TOKEN`, logins of the database, `DATA_REQUEST_COMPLETION_SECRET`, `SENDGRID_API_KEY`, `MAIL_GOOGLE_KEY` or `MAIL_SES_SECRET_KEY`, the other keys. The founder keeps each old value in the password store until
it was tried once at the end ("Done when").

New values: `openssl rand -hex 32`, by the founder, first into the password store (some go to several places, and no panel shows a value again), from there into the panel or a hidden prompt.
`pnpm exec wrangler secret put <NAME> --name yulalab-web` asks for the value and shows nothing. In the panel: Workers & Pages > the Worker > Settings > Variables and Secrets.

### Keys that only we know

| Name | Places, in this order | What happens meanwhile | The old one is dead when |
|---|---|---|---|
| `MAIL_CRON_SECRET` | site `yulalab-web`, timer `yulalab-mail-trigger`, GitHub Actions | the timer gets 401 for a few minutes; mails wait | `$H/api/mail` answers 401 to it (T1) |
| `YULA_HEALTH_SECRET` | site, GitHub environment `job-alarm` | the alarm says "no usable answer" once | `$H/api/health/deep` answers 401 to it (T1) |
| `ALTCHA_HMAC_KEY` | site; at least 32 bytes | whoever has a form open for the moment sends it once more | a form works; `ALTCHA_HMAC_KEY_PREVIOUS` is empty |
| `DATA_REQUEST_TOKEN_CURRENT_SECRET` | site, together with a new `DATA_REQUEST_TOKEN_CURRENT_KEY_ID` | links already mailed stop working, and mails that still wait do not leave: see below | the row of a new request carries the new key id |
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
- **`DATA_REQUEST_TOKEN_CURRENT_SECRET`:** with the new key in place no link of the old one is taken any more, neither a mailed one nor one that somebody made with the
  leaked key. Until then whoever had the key, the number of a request and its address could confirm it in place of the person: look twice at a request that was confirmed in
  these hours before you act on it.
  A mail that still waits with the old key never leaves; the mail run answers 503 with `blocked`, and ten of them stop the new mails too. Whoever has a mailed link that is not opened yet
  is in the same place: "we could not verify". Count both with the login of the mail run
  (every other login may see 0 rows without an error), in `psql "host=<h> port=<p> dbname=<d> user=<mail> sslmode=verify-full sslrootcert=system" --no-psqlrc`:

  ```sql
  SELECT id, aggregate_id FROM <s>.event_outbox WHERE event_type = 'data_request_verification' AND delivered_at IS NULL AND payload_json->>'tokenKeyId' = '<old key id>';
  SELECT o.id, o.aggregate_id FROM <s>.event_outbox o JOIN <s>.data_requests r ON r.id = o.aggregate_id
   WHERE o.event_type = 'data_request_verification' AND o.delivered_at IS NOT NULL AND o.payload_json->>'tokenKeyId' = '<old key id>'
     AND r.verification_state = 'pending' AND r.verification_expires_at > now();   -- mailed, not opened yet
  ```

  Only these people have to file again, and a request has a legal deadline: tell the founder the number. With the founder's word end these requests and take their mails out; as long as
  the old request is open, a new one of the same person brings no mail. The rules of the tables let no login of the site do this, only the database admin with `BYPASSRLS` (or a superuser):

  ```sql
  BEGIN;
  GRANT <owner> TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;
  UPDATE <s>.data_requests SET verification_state = 'expired', verification_token_hash = NULL WHERE id = ANY ('{<aggregate_id of the list>}'::uuid[]) AND verification_state = 'pending';
  DELETE FROM <s>.event_outbox WHERE id = ANY ('{<id of the list>}'::uuid[]) AND delivered_at IS NULL;
  REVOKE <owner> FROM CURRENT_USER;
  COMMIT;
  ```

  The `UPDATE` must report as many rows as both lists have, the `DELETE` as many as the first; otherwise `ROLLBACK;` in place of `COMMIT;`.
- **`DATA_REQUEST_COMPLETION_SECRET`:** with the login of the owner of the tables, `psql "host=<h> port=<p> dbname=<d> user=<owner> sslmode=verify-full sslrootcert=system" --no-psqlrc`:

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
| `MAIL_GOOGLE_KEY` | whoever has it can write in the name of `MAIL_GOOGLE_USER`, but read nothing. Google Cloud > the project > IAM & Admin > Service Accounts > the account > Keys: delete the old one **first**; an access token already made with it works for up to an hour more, and mails wait meanwhile. New key, then the site. Look under "Sent" of that user for mails that are not ours |
| `MAIL_SES_SECRET_KEY` (and `MAIL_SES_KEY_ID`) | whoever has both can send from our domain, but read nothing. AWS > IAM > Users > the user that may only send > Security credentials: switch the old key off **first**, then delete it; it ends at once, and mails wait meanwhile. New key, both settings at the site. Compare the number of sent mails in SES > Account dashboard with ours |
| `YULA_BACKUP_TARGET_KEY_ID`, `YULA_BACKUP_TARGET_SECRET` (and `YULA_BACKUP_TARGET_URL`) | revoke at the store, new access, then the GitHub environments `backup-prod` and `backup-watch`. The copies are encrypted; still check the newest one (card [Backup needed](backup-needed.md), First look) |
| `YULA_ALARM_TOKEN` (and `YULA_ALARM_REPOSITORY`) | GitHub > Developer settings: revoke, new one for the alarm repository only, then the environment `job-alarm` |
| `CLOUDFLARE_PRODUCTION_API_TOKEN` | Cloudflare > My Profile > API Tokens: roll, **before every other key**: whoever may deploy can read every secret of the site. Then read `pnpm exec wrangler deployments list` with `--name yulalab-web`, `yulalab-mail-trigger` and `yulalab-purge`: is every row ours? One is not: card [Wrong deploy](wrong-deploy.md), and treat every secret on this page as leaked |

### Logins of the database

`YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL`, `YULA_PURGE_DATABASE_URL`, `YULA_COUNT_DATABASE_URL`, `YULA_BACKUP_DATABASE_URL`, `YULA_TALLY_DATABASE_URL`, and the reading desk, which has no address anywhere: its login is `desk_role` in the file of names, its password in the keychain of the reader's Mac. `<r>` is the user in the address (`postgres://<user>:...`), `<owner>` the login that owns the tables; `A` is the address of
the database admin without a password: `host=<h> port=<p> dbname=<d> user=<admin> sslmode=verify-full sslrootcert=system`.

1. Who is in? In `psql "$A" --no-psqlrc`; keep what it prints, it is gone after step 2. (The admin borrows the rights of the login for the look: without them the address stays empty.)

   ```sql
   GRANT <r> TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;
   SELECT pid, usename, application_name, client_addr, state, backend_start, query FROM pg_stat_activity WHERE usename = '<r>';
   REVOKE <r> FROM CURRENT_USER;
   ```

   A session of the site has no `application_name` and the address of the host. Any other one, for example `psql`: ask the founder and everybody who knows this login. Nobody says "mine": it is a sign of use.
   What stands under `query` may hold data of a person: it goes into no public place.
2. Lock the login and throw everybody out: `psql "$A" --no-psqlrc --set=schema=<s> --set=owner_role=<owner> --set=role=<r> --file db/operations/take-back-access.sql`.
   It must end with `closed connections:` and no error. A new password alone leaves open connections open, and any open connection can keep the others waiting.
3. In `psql "$A" --no-psqlrc`: `\password <r>`, then `ALTER ROLE <r> LOGIN;`

 Forms or mails answer 503 until the end; that is expected. Then the same address with only the password changed, in the place where the old one
was: site for intake, mail and tally, `yulalab-purge` for the purge, GitHub for count and backup. For the desk: `node scripts/ops/desk.mjs <file of names> setup` on the reader's Mac. If the production file names
`YULA_INTAKE_HYPERDRIVE` and `YULA_MAIL_HYPERDRIVE` (or `YULA_TALLY_HYPERDRIVE`), the new password of these goes into their Hyperdrive configuration instead: the address on the site then holds none
([`database-connections.md`](../database-connections.md)). Every one of these logins except count and tally can read names, addresses or messages of people: that
can be a data breach. Tell the founder at once; the law gives 72 hours for a report.

### The age key of the backups

Every copy that exists can be read by whoever has the key and a copy. New pair on the founder's machine, new `YULA_BACKUP_AGE_RECIPIENT`, run the backup once. Fetch this
new copy and restore it into a throw-away database with the new key ([`backup-restore.md`](../backup-restore.md), `scripts/backup/restore-drill.sh`). Only when that is good delete the
older copies at the store and destroy the old key: until then they are the only copies known to open.

### Not secret

Names, addresses and numbers that lie among the secrets need no change: `SENDGRID_TEMPLATE_...`, `MAIL_GOOGLE_USER`, `MAIL_QUOTA_...`, `STAFF_NOTICE_...`, `MAIL_EVENTS_PUBLIC_KEY`,
`YULA_BACKUP_AGE_RECIPIENT` alone.

## Stop when

- you would have to write a value somewhere to go on.
- you cannot make the old value worthless within an hour: close what it opens (forms: `LEADS_ENABLED`=`0`; mail: revoke the key; database: `NOLOGIN`).
- there are signs that it was used (a session of a stranger, a deploy or a mail that is not ours, a request in the log at an odd time): tell the founder at once and keep the logs. Go on with "Do"
  to its end, new values and the test form too; only the leaked place is cleaned after the founder has seen the signs.

## Done when

- The old value is refused, and somebody tried it: the last column of the table, or for a login `psql "host=<h> port=<p> dbname=<d> user=<r> sslmode=verify-full sslrootcert=system" --no-psqlrc` asks for the password, gets the old one and
  says that it is wrong. (Never an address with a password in a command: it stays in the history of the shell.)
- The new one works: the contact form as a test (name "Test", our own address) says that it was sent, and T1 on `$H/api/health/jobs` with `YULA_HEALTH_SECRET` says `"ok":true` and `"waiting":null`.
- Written down in the note of the incident, outside this repository: name, places, since when, when it was dead, signs of use. No value.
- Only then the leaked place is cleaned: a commit that removes the line, by pull request. The old commit stays readable; that is why the value had to die. The history
  is not rewritten.

## Only the founder

Every value, every provider's panel, and the report to an authority or to people.
