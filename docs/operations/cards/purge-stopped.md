# Card: purge stopped

The purge is the daily deletion of rows past their date (Worker `yulalab-purge`, 01:00 UTC). `<s>` is the schema, `YULA_DATABASE_SCHEMA` in
`wrangler.production.jsonc` (`yulalab_private`).

**Deleting cannot be taken back. A purge that is closed on purpose is not a fault.** It is off until the founder has given a written word to open it.

## You see

The alarm says that rows are more than 36 hours past their date, or the run of the timer is red.

## First look

1. **Is it meant to be open?** `grep -n 'row("purge", "switch"' scripts/ops/cut-over-list.mjs` prints one line: `"on"` = the founder opened it; `"off"` = it
   was never opened. That is what is wanted. What is: panel, Workers & Pages > `yulalab-purge` > Settings, `YULA_PURGE_ENABLED`.
2. What does the last run say? Panel: Workers & Pages > `yulalab-purge` > Logs, at 01:00 UTC. Or at that time
   `pnpm exec wrangler tail yulalab-purge --format pretty`.
3. How old are the rows? (`overdue`, whole minutes past their date, `null` = none; mails and data requests only, not the contact forms.)
   The founder has the values of the secrets and types them. A session without a hidden prompt lets the founder run these lines and tell the answer: it holds
   no secret.

   ```
   H=https://yulalab.com
   read -rs HS     # now type the value of YULA_HEALTH_SECRET; nothing is shown
   printf 'header = "Authorization: Bearer %s"\n' "$HS" | curl -sS -K - $H/api/health/jobs
   ```

   `"on": false` beside it is the switch of the site itself, which stays off. It says nothing about the timer.

| Log | The list says | Meaning | Do |
|---|---|---|---|
| `purge skipped: purge disabled` | `off` | as planned | nothing. Tell the founder that rows wait for the word |
| `purge skipped: purge disabled` | `on` | somebody closed it | A |
| no line at 01:00 UTC | `on` | the timer is not deployed or has no schedule | B |
| `purge: 503` | `on` | a step failed; the line before it names the step | C |
| any other error, or a crash | `on` | the Worker itself is broken, not the data. Its last deploy: `pnpm exec wrangler deployments list --name yulalab-purge` | roll back as in card [Wrong deploy](wrong-deploy.md), A, with this name |
| `purge: 200` | `on` | it ran. Look at `overdue` again after a minute | nothing, if it is `null` |

## Do

**Before A, B or C, because the next run of the timer deletes at once after the repair:**

1. A backup that is not older than 20 hours exists (card [Backup needed](backup-needed.md), First look).
2. Count on your own machine, never in a public log. It deletes nothing and shows for each table how many rows are due, how old the oldest is and how the ages spread:

   ```
   read -rs YULA_COUNT_DATABASE_URL     # now type the address of the count login
   export YULA_COUNT_DATABASE_URL YULA_DATABASE_SCHEMA=yulalab_private
   pnpm exec tsx scripts/ops/purge-count-report.ts
   ```

   Compare with "Stop when". `NOT READABLE`: that login has no right; it does not say anything about the deletion.

**A. Closed.** Find out who closed it and why; closing is also the emergency stop. Only if the reason is gone the founder sets `YULA_PURGE_ENABLED`=`1`
at `yulalab-purge`.

**B. No timer.** `pnpm exec wrangler deploy --config workers/purge/wrangler.jsonc`. The output lists `0 1 * * *` and no address.

**C. A step failed.** The names in the log: `attribution`, `lead`, `verification residue`, `outbox`, `request gate`, `mail count`, `speed count`, `request proof`. The other
steps have run. The word behind the name is the kind of error:

- no step is named, or all of them are: the access. In `yulalab-purge`: is `YULA_PURGE_DATABASE_URL` there, is `YULA_DATABASE_SCHEMA` right? Then as the
  database admin: `SELECT rolname, rolcanlogin, rolconnlimit, rolvaliduntil FROM pg_roles WHERE rolname = '<purge>';`. `rolcanlogin` is `f`:
  if it was not locked because of a leak, `ALTER ROLE <purge> LOGIN;`
- one or some of them: a right or a table is missing (two steps can need the same table). The table of rights names it, one line that begins with `RED` each:
  `psql "<admin address>" --no-psqlrc --set=schema=<s> --set=owner_role=<r> --set=view_owner_role=<r> --set=intake_role=<r> --set=mail_role=<r> --set=purge_role=<r> --set=count_role=<r> --set=backup_role=<r> --set=admin_role=<admin> -A --file db/operations/read-effective-rights.sql | grep RED`
  `<admin address>` is `host=<h> port=<p> dbname=<d> user=<admin> sslmode=verify-full sslrootcert=system`; the founder names the roles. Give back exactly the right it
  names, nothing more, as the admin, for example `GRANT DELETE ON <s>.event_outbox TO <purge>;`, and let the table run again: no `RED` line names the login of the purge any more. Lines about
  another login are not this incident: write them down for the founder, change nothing

**Then:** the timer runs again at the next 01:00 UTC. Do not delete by hand with SQL, and do not open `/api/purge` on the site: both go around the checks. To run it
sooner: GitHub Actions, "Purge expired data (manual)", with `dry_run` switched off and `confirm` = `purge-expired`; it waits for the founder's approval. With `dry_run` on it
deletes nothing and is green even when the right to delete is missing. A manual run makes `overdue` `null`
as well, also while the timer is still broken: the card ends only with a run of the timer.

## Stop when

- the list says `off`. Do not open it.
- there is no fresh backup.
- the count is a large part of all rows of a table (`SELECT count(*) FROM <s>.leads;`, the same with `event_outbox` and `data_requests`) although it stood only for days, or the oldest row is due
  for much longer than it stood: a wrong clock or a wrong date would delete too much. Close it (`YULA_PURGE_ENABLED`=`0`) and ask the founder.

## Done when

- The log of a timed run says `purge: 200`, and the line `request gate purge:` before it.
- `overdue` is `null`, and the count (above) says 0 in every table (`overdue` leaves out the contact forms).
- Written down in the note of the incident, outside this repository: since when it stood, why, and when it ran again.

## Only the founder

Opening it, its secret, the approval of a manual run.
