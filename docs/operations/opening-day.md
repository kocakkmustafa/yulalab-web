# The readings of the opening day and the 72 hours after it

For YL-050, 077, 079, 086, 087, 088, 089 and 103. Three commands in `scripts/ops/opening-day/`, all tried on a copy on this
computer. They only look: no form is sent, no link of a mail is used, nothing is switched. What a person does on the day stays in
[`cut-over.md`](cut-over.md), [`job-alarms.md`](job-alarms.md) and [`visit-count.md`](visit-count.md).

## On a copy

Not as root, with PostgreSQL 17 or 18, Chromium for Playwright and no `.env` file next to the code:

```bash
export YULA_BUILD_SHA="$(git rev-parse HEAD)"
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build
pnpm exec tsx scripts/ops/opening-day/copy.ts --out <directory>
```

`--part walk,alarm,counts,round` takes some of the four. There is no option for an address. The directory then holds a page with every check.
`--worker` walks the same against the Worker: built as in [`opening-rehearsal.md`](opening-rehearsal.md), "Run it", last lines.

| Part | What happens on the copy | Red when |
|---|---|---|
| `walk` | every address is read; then a version with closed forms | one address differs; the closed version is not noticed; a walk leaves a record |
| `alarm` | the real watcher reads the copy while a mail stands still, a timed run stays out and the site is away; each comes back | an alarm is missing, comes twice, too early, or "Well again" does not follow |
| `counts` | three visitors, two say yes and one says no; then the three reports with the login that may only count | the totals are not exactly the visits that were made, or the "no" is in them |
| `round` | the 72 hours on a clock that runs ahead; then once more with a mail that stands still from the fifth hour | the first is not clean, or the second does not end red at 6 h |

GitHub and both mail senders are pretended there. That a real alarm mail arrives is shown only by the test alarm of `job-alarms.md`, step 7.

## One walk

`node scripts/ops/opening-day/reading.mjs <origin> --expect-sha <commit> --out <report.md>`

The critical addresses with their headers and version, every page of the sitemap, every form, the deletion addresses and the page a
mail's link leads to, each in 14 languages; whether the server takes what a form sends (two empty messages, refused for their
shape); and the ages of the jobs, judged by the code of the alarm itself. Exit 0 all as expected, 1 a row differs, 3 something was not read.

- One of our own names is asked only with `--live`. Every other address outside this computer is refused.
- `YULA_HEALTH_SECRET` opens the ages of the jobs (`read -rs YULA_HEALTH_SECRET && export YULA_HEALTH_SECRET`, afterwards
  `unset YULA_HEALTH_SECRET`). It goes to that address only and is never printed. Without it the jobs are NOT READ.
- After a move the old host can still answer for a while ([`cut-over.md`](cut-over.md)). Such answers are named and are neither red nor
  green: NOT DECIDED, exit 3, no reason for a way back. The secret is then not sent. A server error of the new host is red also then.
- Whether a form can be filled in is the browser's part: `e2e/opening-day.playwright.config.ts`.

## The 72 hours

`node scripts/ops/opening-day/round.mjs <origin> --expect-sha <commit> --record <file.json>`

The same walk after 15 minutes, 1, 6, 24 and 72 hours. The command stays until the end and writes each reading down at once; the
table stands beside the record as `.md`. After an interruption the same command goes on. `--once` takes only the reading that is due.
`--from 2027-02-01T10:00:00+03:00` gives the moment the version went out, when the command starts later.

- **Red ends the round.** A repair is another version: a new record, and the hours begin at zero. The record refuses another commit.
- No answer at all is asked once more after two minutes, and the record names it. A wrong answer stays red.
- While the old host answers, the reading is asked again every five minutes as long as it may be late. After that it was not taken; begin
  a new record once the new host answers alone.
- A reading may be late by 15 minutes, 30 minutes, 90 minutes, 6 hours and 24 hours, in this order. Later, it was not taken, and the
  72 hours are "NOT COMPLETE".
- "72 CLEAN HOURS" speaks only for what an address can say. Each report ends with the list that a person reads: second network, panel, logs, backup, real mail.

## The first totals

Nothing new: `pnpm exec tsx scripts/ops/visit-report.ts` with the count login, as in [`visit-count.md`](visit-count.md), "Report". Behind it stands
`visit_totals(30)`. The speed report shows nothing below 100 values; that is a right answer in the first weeks.
