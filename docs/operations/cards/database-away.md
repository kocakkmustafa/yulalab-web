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
| `disabled` or `unauthorized` | the same | the health secret, not the database: ask the founder |

## Do

**First, in every case where forms fail for more than ten minutes: close them.** Panel: Workers & Pages > `yulalab-web` > Settings > Variables and Secrets:
`LEADS_ENABLED`=`0`, `STUDIO_ENABLED`=`false`. People then read a sentence with our mail address instead of an error. Nothing is lost.

**A. Nothing answers.**

1. The panel of the database provider: is the database stopped, full, asleep or in maintenance? Its status page?
2. Stopped or asleep: start it there. Full: do not delete anything; ask the founder.
3. It runs, but nobody gets in: `psql "$A" --no-psqlrc -c 'select now()'`.
   `too many connections`: go to C. A certificate or name error: the address of the database changed; the founder enters the new one.
4. The data directory or the database itself is gone: card [Backup needed](backup-needed.md), part B.

**B. One login fails.** As the admin:

```sql
SELECT rolname, rolcanlogin, rolconnlimit, rolvaliduntil FROM pg_roles WHERE rolname IN ('<intake>', '<mail>');
```

- `rolcanlogin` is `f`: find out who locked it. A login that was locked because of a leak stays locked (card [Key leaked](key-leaked.md)). Otherwise
  `ALTER ROLE <r> LOGIN;`
- `rolvaliduntil` is in the past: `ALTER ROLE <r> VALID UNTIL 'infinity';`
- `rolconnlimit` is `0`: `ALTER ROLE <r> CONNECTION LIMIT -1;`
- All three are fine: the password at the site is another one. `\password <r>` in `psql`, then the founder enters the new address of the
  same name at the site.

**C. All connections are taken.** Look first, end only what is idle and old:

```sql
SELECT pid, usename, state, now() - state_change AS since FROM pg_stat_activity WHERE datname = current_database() ORDER BY state_change;
SELECT pg_terminate_backend(<pid>);
```

**At the end:** the two form switches back to what `wrangler.production.jsonc` says, but only if both answers of the first look are `ok`.

## Stop when

- the database is there but holds no tables or no rows: change nothing, card [Backup needed](backup-needed.md), part B.
- the disk is full, or the provider asks for money.
- you do not know what a session is that holds connections: do not end it.

## Done when

- `deep` and `jobs` both answer `"ok":true`, twice, five minutes apart.
- The two form switches are back, and one form sent as a test answers without an error.
- `waiting` in the answer of `jobs` is `null` or falls: the mails that waited are leaving.

## Only the founder

The panel and the password of the database provider, new addresses at the site, money, and a restore.
