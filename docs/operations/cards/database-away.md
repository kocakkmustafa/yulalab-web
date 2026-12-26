# Card: database away

For the site on Cloudflare (Worker `yulalab-web`). In the commands `A` is the address of the database admin without a password: `host=<h> port=<p> dbname=<d> user=<admin> sslmode=verify-full sslrootcert=system`
(`psql` asks for the password).

## You see

Pages open. Every form says that it could not be sent, or `/api/health/deep` answers `db_unavailable`, or the alarm says "no usable answer".
The pages do not need the database, so the site looks well.

## First look

The founder has the values of the secrets and types them. A session without a hidden prompt lets the founder run these lines and tell the answer: it holds
no secret.

```
H=https://yulalab.com
read -rs HS     # now type the value of YULA_HEALTH_SECRET; nothing is shown
printf 'header = "Authorization: Bearer %s"\n' "$HS" | curl -sS -K - $H/api/health/deep
printf 'header = "Authorization: Bearer %s"\n' "$HS" | curl -sS -K - $H/api/health/jobs
```

| `deep` | `jobs` | Meaning |
|---|---|---|
| `ok` | `ok` | the database answers. Not this card |
| `db_unavailable` | `ages_unavailable` | the whole database, or the network to it: Do, A |
| `db_unavailable` | `ok` | only the login of the forms (`YULA_INTAKE_DATABASE_URL`): Do, B |
| `ok` | `ages_unavailable` | only the login of the mail run (`YULA_MAIL_DATABASE_URL`), or a missing migration: Do, B |
| `1103` in the body | the same | almost always a spending limit, not the database: card [Spending limit](spending-limit.md) |
| `disabled` or `unauthorized` | the same | the health secret, not the database: ask the founder |

## Do

**First: close the forms**, unless you see at once that the repair takes less than ten minutes. Panel: Workers & Pages > `yulalab-web` > Settings > Variables and Secrets:
`LEADS_ENABLED`=`0`, `STUDIO_ENABLED`=`false`. People then read a sentence with our mail address instead of an error. Nothing is lost.

**A. Nothing answers.**

1. The panel of the database provider: is the database stopped, full, asleep or in maintenance? Its status page?
2. Stopped or asleep: start it there. Full: do not delete anything; ask the founder.
3. It runs: `psql "$A" --no-psqlrc -c 'select now()'`. It answers, or says `too many connections`: go to C, and if C shows free places, to B for both
   logins. The answer proves little: some places are kept for the admin, so the admin gets in while the site does not. A certificate or name error: the address of the database changed; the founder enters the new one.
4. The data directory or the database itself is gone: card [Backup needed](backup-needed.md), part B.

**B. One login fails.** Its name is the user in the address (`postgres://<user>:...`); the founder reads it out. As the admin, in `psql "$A" --no-psqlrc`:

```sql
SELECT rolname, rolcanlogin, rolconnlimit, rolvaliduntil FROM pg_roles WHERE rolname IN ('<intake>', '<mail>');
```

- `rolcanlogin` is `f`: find out who locked it. A login that was locked because of a leak stays locked (card [Key leaked](key-leaked.md)). Otherwise
  `ALTER ROLE <r> LOGIN;`
- `rolvaliduntil` is in the past (empty = no end): `ALTER ROLE <r> VALID UNTIL 'infinity';`
- `rolconnlimit` is `0`: somebody locked it this way too, so ask first as above. Then `ALTER ROLE <intake> CONNECTION LIMIT 20;` or
  `ALTER ROLE <mail> CONNECTION LIMIT 5;`. Never `-1` (no limit): one login could then take every place
- All three are fine for both logins: the password at the site is another one. `\password <r>` in `psql`, then the founder enters the new address of the
  same name at the site.

Then repeat the first look; a change of a login works at once.

**C. All connections are taken.** Count first. `taken` is `places` minus `kept`, or more: this is it.

```sql
SELECT count(*) AS taken, current_setting('max_connections') AS places, current_setting('superuser_reserved_connections') AS kept
  FROM pg_stat_activity WHERE usename IS NOT NULL;
SELECT usename, application_name, client_addr, state, count(*), min(backend_start) AS oldest, max(state_change) AS "last used"
  FROM pg_stat_activity WHERE usename IS NOT NULL GROUP BY 1, 2, 3, 4 ORDER BY 5 DESC;
```

Is `state` empty for a login, the admin is no superuser and may neither look at its sessions nor end them. Borrow its rights:
`GRANT <r> TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;`, then ask again. At the end give them back: `REVOKE <r> FROM CURRENT_USER;`. The `GRANT` is refused:
the login was not made by this admin; end its sessions in the panel of the provider.

Our own logins are the users in the addresses `YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL`, `YULA_PURGE_DATABASE_URL`, `YULA_COUNT_DATABASE_URL`, `YULA_TALLY_DATABASE_URL` and
`YULA_BACKUP_DATABASE_URL`. The one with the many sessions: find out what it is (its name, its program, ask the founder). Then stop that program
(it runs on the machine `client_addr`; who runs it knows how; cannot be stopped: use the limit below), and end only its sessions that are `idle`:

```sql
SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE usename = '<r>' AND state = 'idle' AND pid <> pg_backend_pid();
```

Repeat the first query after a minute. They come back: the program still runs; `ALTER ROLE <r> CONNECTION LIMIT 2;` holds it down, but not for
a login of the site. Then repeat the first look.

**At the end:** the two form switches back to what `wrangler.production.jsonc` in the root of the checkout says, but only if both answers of the first look are `ok`.

## Stop when

- the database is there but the data is gone. Look twice (`<s>` = `yulalab_private`): `SELECT count(*) FROM pg_class WHERE relnamespace = to_regnamespace('<s>') AND relkind = 'r';` says 0,
  so there are no tables; or there are tables, and `psql "<address of the backup login, without a password>" --no-psqlrc --set=schema=<s> --file scripts/backup/table-counts.sql` says 0 for `leads`,
  `data_requests` and `event_outbox` (another login may see 0 rows although they are there). Change nothing. Card [Backup needed](backup-needed.md), part B, only with the founder's word.
- the disk is full, or the provider asks for money.
- nobody knows what the program is that holds the connections: do not end its sessions, ask the founder.

## Done when

- `deep` and `jobs` both answer `"ok":true`, twice, five minutes apart.
- The two form switches are back, and the contact form, sent once in the browser with the name "Test", says that it was sent.
- `waiting` in the answer of `jobs` is `null` (nothing waits) and `lastSent` is a small number (minutes since the last mail that left): the mail of the test has left. (`purge` in the same
  answer belongs to another card.)

## Only the founder

The panel and the password of the database provider, new addresses at the site, money, and a restore.
