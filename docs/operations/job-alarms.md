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
| the note to us about a confirmed data request (`staff-notice.md`) | like the two kinds above: waiting, or not sent any more. One that has not left is parked, no fault, only while `STAFF_NOTICE_ENABLED` is off; one that left without a word of its arrival counts also then |
| a row past its deletion date is still there | more than 36 h, only while the deletion is on or its workflow is scheduled |
| the site does not answer the question | three tries in one run |
| `mail-drain.yml` (backup of the mail run) | no scheduled run for 1000 min |
| `purge-db.yml`, `store-readback.yml` | no run or no good run for 30 h |
| `renewal-watch.yml` | no run or no good run for 30 h; also red from 42 days before security.txt ends |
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

## The caller outside GitHub (YL-030, YL-055)

Everything above runs at GitHub, the second watcher too. GitHub stops all timers of a public repository after 60 days
without a change, so one question comes from outside. Off by default; no new service, no new secret, no migration.

1. Once a day, in its run of 06:25 UTC, the mail timer (`workers/mail-trigger`) asks GitHub's public run list, without a
   key, for the last run of `job-heartbeat.yml` and of `backup-age.yml` that GitHub started **by itself**. A run by hand
   does not count, and an old timed run that somebody starts again keeps its old time.
2. It hands what it read to `POST /api/mail/timers`, with the secret of the mail run. It judges nothing.
3. The site decides (`src/server/timer-watch.ts`) and puts one Turkish mail to our own inbox into the existing queue:

| What GitHub said | What happens |
|---|---|
| last timed run at most 24 hours ago | nothing (`fine`) |
| older, or no timed run at all | a mail, at most one a day for each timer, until it runs again |
| no usable answer: no connection, 403, 429, another status, a list that is not one | counted (`no_answer`); a mail on the 3rd day in a row and then every 3rd day |
| the site knows no first day of the timer (`startsOn`) | nothing, and the log says so by name: `not_on_yet`, or `runs_unwatched` when GitHub starts it all the same |
| the timer was switched on less than 48 hours ago and has not run | nothing (`starting`) |

The three days are remembered in `request_gate_buckets`, one row for each day without an answer: a digest of the timer and
the day, a number, no person. It ends after 48 hours. A day with an answer leaves none, so the count starts anew. No new
mail is queued while an earlier one about the same timer can still leave; a mail may leave late, so it names the moment of
the look.

`backup-age.yml` is `not_on_yet`. **The change that adds its `cron:` line also sets its `startsOn` in
`src/server/timer-note.ts` to that day**; `tests/timer-watch.test.ts` is red if only one of the two is there. A line that is
taken out sets it back to `null`. GitHub follows the merge, the site its last release, so **the site is published right after
such a change**. Until then a timer that was added is not watched (`runs_unwatched`), and one that was taken out raises a
false mail a day. The change is done when the log says `starting` or `fine`, or `not_on_yet` for one taken out.

**Switch on**, after the mail timer runs and mails leave (`mail-trigger.md`), with the site's release that has the address:
dashboard, Workers & Pages > yulalab-mail-trigger > Settings > Variables and Secrets: the text variables
`TIMER_WATCH_REPOSITORY` = `owner/name` of this repository and, last, `TIMER_WATCH_ENABLED` = `1`. The next day, after
06:25 UTC, its log must say `timer-watch heartbeat: GitHub 200, site fine`.

- `GitHub 403` or `429` every day: GitHub refuses the shared addresses of Cloudflare without a key. The mail of the third
  day says so too. Then this way does not work from there: switch it off and write it down; do not put a key into the Worker.
- `timer-watch skipped: off`, `leads_closed` or `not_configured`: it is closed. A red run: the site did not take the answer.

**When the mail comes:** "durdu": Actions > the named workflow > "Enable workflow" if it is offered. Without that button read
the last runs and the `cron:` line. The next timed run ends the mails. "yanıt alınamıyor": open the same list; a
"Scheduled" run of today means that the timer is well and only our question fails.

**Way back:** `TIMER_WATCH_ENABLED` to `0`. The next day's log says `timer-watch skipped: off`. Nothing to clean up: the
rows end by themselves.

**Its limits:** Not verified: that GitHub answers Cloudflare's shared addresses without a key (60 questions an hour for
each address, shared with strangers). It works only while the mail timer is open. A failed run costs that day's question, and a
missing day restarts the count of three. If the mail timer itself or the mail path stands still, this mail does not come
either; failed runs show in the Worker's log only. A timer that runs but whose job fails is not its question.
Each mail takes one of the day's places for notes about messages. With SendGrid it needs the whole set-up of those notes,
their template id included, although its words are our own.

## Known limits

- **The host blocks every Worker (`1103`, a spending limit, card [Spending limit](cards/spending-limit.md)).** The timers there are not started and report nothing. This watcher runs at
  GitHub: three refused questions in one run open the alarm "Site", about 15 minutes after the block, more if GitHub starts late. While the alarm is off only the backup of the mail run
  notices it, at its next 6-hourly run and only with the forms open. The uptime alarm notices it only if `/api/health` is in its list.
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
