# Alarms for the timed jobs

YL-077. One alarm when a timed job stops or runs late, one "well again", and somebody who watches the watcher. Off:
nothing below runs until the switch-on steps are done. Proven by `tests/job-alarm-chain.test.ts` (real database and
logins, real route, real scripts; only GitHub's network is pretended), `tests/health-jobs-route.test.ts` and
`tests/job-heartbeat.test.ts`. That a mail really arrives is proven only by the test alarm (step 7).

## How it works

1. **The site says how old its queues are.** `GET /api/health/jobs` (`docs/operations/health-and-version.md`): whole
   minutes or `null`, read with the `mail` login. No count, id, address or kind of request.
2. **The first watcher**, `job-heartbeat.yml` of this repository, reads that answer and the run history of the timed
   workflows. For every event it opens one issue in a **private** alarm repository, and closes it when the job has been
   well for 30 minutes (mail: 12 hours, see the limits below). The open issue is the only memory: a repeated run finds it and stays silent.
3. **The relay**, in the private repository, mentions the responsible person in a comment; GitHub sends the mail. The
   first watcher checks that this comment exists.
4. **The second watcher**, also there, runs every 3 hours: does the first watcher still finish its runs, with the alarm
   switched on and without a fault, and was every open alarm told? What the relay missed it tells itself. The first watcher checks this one in turn.

Why a second repository: the site repository is public, so its issues and logs are too; GitHub stops the schedules of
a public repository after 60 days without activity; and GitHub need not mail a person about something their own token did.
The public log says only fixed sentences, never which job. The person's name stands only in the private repository.

## What raises an alarm

| Event | Limit |
|---|---|
| a mail waits | more than 30 min |
| a mail put off for the daily budget waits (daily summary, verifications without a free place) | more than 26 h |
| a mail that nothing sends any more (`mail-recovery.md`, step 5) | at once |
| a row past its deletion date is still there | more than 36 h, only while the deletion is on or its workflow is scheduled |
| the site does not answer the question | three tries in one run |
| `mail-drain.yml` (backup of the mail run) | no scheduled run for 1000 min |
| `purge-db.yml`, `store-readback.yml` | no run or no good run for 30 h |
| `db-backup.yml` | no run or no good run for 20 h |

A workflow without a `cron:` line raises nothing. Whoever adds one takes `manualUntilScheduled` out of `WATCHED` in the same change; a test forces it. The 20 hours of the backup need at least **two** runs a day
(planned: every 6 hours, `backup-restore.md`); with one run a day it would raise an alarm every day.

A red run of `job-heartbeat.yml` means that the alarm itself is broken, never that a job is late. A known fault is red
at most every 6 hours, because GitHub mails every red run; if the run list is not readable or the script cannot start,
every run is red. One short fault at GitHub (a lost write) is enough for a red run and a mail of the second watcher.

## Switch on

Needs first: the migrations, the forms and the mail timer are live, and the site runs on its final host (96 questions
a day). Every step is the founder's own; no value goes into a chat, a note or a commit.

1. Name the responsible person: a GitHub account that receives mail. Under Settings > Notifications of that account, mail
   for "Participating, @mentions and custom" is on. The account that commits the cron line of step 6 also needs mail for
   failed runs there ("Actions"): if the private repository itself stops, a red run is the only sign left, and GitHub sends
   it to that account. Best it is the same one.
2. Create a **private** repository with issues on. Copy into it `scripts/ops/alarm-repository/alarm.mjs` (to its root) and
   `relay.yml` and `watch.yml` (to `.github/workflows/`). Add the person as a
   collaborator (in a private account that is always write access) and let them accept the invitation; the owner needs none.
3. There, Settings > Secrets and variables > Actions > Variables: `YULA_ALARM_PERSON` (account name, without `@`) and
   `YULA_SITE_REPOSITORY` (`owner/name` of this repository). While the first one is empty both workflows are red.
4. There, Actions > "Watch the watcher" > Run workflow. It must be green, and the person must get the
   mail "Alarm: the watcher of the timed jobs needs a look: it runs without the alarm". That is right at this point and proves
   the way to the person; it closes by itself after step 6. This step comes first because the first watcher is red as long as
   the second one never succeeded.
5. Create a fine-grained token for the alarm repository **only**: Issues read and write, Actions read, Metadata read,
   with an end date. Write the date into the calendar: an expired token turns the first watcher red.
6. In this repository, Settings > Environments: create `job-alarm`, "Deployment branches and tags": only `main`, no reviewer
   (a reviewer would stop every timed run). Its **environment secrets**, not repository secrets, so that no other branch can
   read them: `YULA_ALARM_TOKEN`, `YULA_ALARM_REPOSITORY` (`owner/name`; a secret so that the public log
   masks it) and `YULA_HEALTH_SECRET` (same value as at the host). Repository variables: `YULA_JOBS_BASE_URL` (`https://` and
   the host, nothing after it) and, last, `YULA_JOB_ALARM_ENABLED` = `1`. In the same release `job-heartbeat.yml` gets
   two lines, both written in its header: the cron line `'7,22,37,52 * * * *'` (without it a late mail is noticed only every
   3 hours) and `environment: job-alarm` (without it the secrets are not handed over and the run is red).
   (GitHub may list every run as a deployment to `job-alarm`; nothing is deployed.)
7. **Test alarm:** Actions > "Scheduled job heartbeat" > Run workflow, tick `drill`. The person gets the mail "Alarm: Timed
   jobs: Test alarm", and within about an hour "Well again". Both arrived: the chain works. Nothing arrived: look at
   the run of "Tell the responsible person" and at step 1.
8. **Red run once:** delete `YULA_ALARM_TOKEN`, run the workflow by hand: it must be red and GitHub must mail it. Enter the
   token again. (A run by hand is mailed to whoever started it; a scheduled one to the account of step 6.) The second watcher
   may report this fault for up to 12 hours; that is expected.

**Way back:** first disable "Watch the watcher" (otherwise it reports the missing alarm, which is its task), then
`YULA_JOB_ALARM_ENABLED` to `0`: from the next run on the old check alone runs, nothing is asked of the site and nothing is
written. Then delete the token. Open issues can be closed by hand.

**Cost:** no new service. The private repository uses about 250 of its free Actions minutes a month for the second watcher
(8 runs a day, each counted as one started minute) and one per alarm. The public repository's minutes are free.

## Known limits

- GitHub starts schedules late and sometimes drops one. An alarm usually comes within 15 minutes of its limit; that is
  not a promise. If the first watcher stops, the second says so 6 to 9 hours later, or more if it starts late itself.
- If GitHub itself is down, or its mail, nobody is told. The external uptime alarm (WEB-007) sees the site, not the jobs.
- The time of the last mail run is stored nowhere, so the timer is judged by the mails. If it stops while nothing waits, that
  is noticed with the first mail that waits 30 minutes. The 6-hourly backup run empties the queue as well: therefore the
  mail alarm closes only after 12 hours without a late mail, and even then the timer may still stand if hardly any mail
  came. After a mail alarm look at the timer itself (`mail-trigger.md`), not only at the "well again".
- A mail quota (`mail-quotas.md`) that makes mails wait longer than 30 minutes would raise the mail alarm.
- The `mail` login may not read when leads and visit counts expire, so they are not part of `overdue`. The same deletion
  run takes them, so a run that stopped shows as soon as one request or mail row is due. If only leads or visit counts are
  due, the ages stay silent; once the deletion is the scheduled `purge-db.yml`, its own run history shows it.
- A deletion run started as a dry run ends green and counts as a good run in the history; the age of the rows does not.
- While an alarm is open, a second mail of the same kind sends no second alarm. An alarm closed by hand ("Closed by hand")
  is opened again by the next run while its job is still not well.
- A lost "well again" is not repeated; the run turns red instead.
