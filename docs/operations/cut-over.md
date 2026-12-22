# The day of the move (YL-045)

How the finished site moves to Cloudflare: one candidate, one list, one order. Everything here is prepared and switched
off. This page describes the procedure, not the state of any live system; it holds no secret and no account data.

Roles: **founder** (accounts, DNS, secrets, every "go" and every "stop deleting / start deleting"), **operator** (runs the
commands, reads back, writes the record outside this repository), **observer** (a second reader who did not run the steps).

Rules that hold all day:
- One change at a time. The next step starts only when the read-back of the last one is green and written down with its time.
- Any doubt is a stop. A stop changes nothing; it is not yet a way back.
- Nothing is deleted that day: no data, no old deploy, no DNS zone, no hook, no secret of the old host.
- No other release, merge or setting goes in between step 1 and the 72-hour reading.

## The one list

`scripts/ops/cut-over-list.mjs` names every setting of the full candidate, the state it must have, and why. The command
reads names and states only and changes nothing:

```bash
node scripts/ops/cut-over-check.mjs sheet > ../sheet.json    # empty sheet, kept outside the repository
node scripts/ops/cut-over-check.mjs check ../sheet.json --expect-sha <commit>   # GREEN or RED, with every reason
node scripts/ops/cut-over-check.mjs lines                    # the settings for wrangler.production.jsonc
node scripts/ops/cut-over-check.mjs triggers                 # every timer and trigger, with file and line
node scripts/ops/cut-over-rehearse.mjs                       # dry run with made-up settings, needs nothing
```

The sheet holds what only the panels know. The operator reads the **names** in each panel and writes one word per line:
`there` / `missing`, `on` / `off`, `right` / `wrong`, `same` / `other`. A value never goes into it; if one is pasted by
mistake, the check names the line and does not repeat it. In GitHub the page "secrets and variables" of the repository is meant; the
deletion access belongs only into the environment `purge-prod`, where each run waits for the founder's approval.

| On that day | Settings | Depends on |
|---|---|---|
| on | 3D opening, contact, consulting, studio and deletion forms, check against robots, request limit, mail | privacy notice switched on with its date and naming the new host; the key of the check; the mail access; the sender name `Yula Lab` in the file **and** in the code |
| off | visit count, second event generation, speed measurement, error reports, our own mail texts, mail limits by quota | each has its own later step |
| off until the founder's own word | automatic deletion | [`purge-timer.md`](purge-timer.md) |

Red is: a missing, unknown, misspelled or doubled name; a value the code does not know; a form without the privacy
notice; mail without the sender name; deletion switched on anywhere; no deletion timer prepared; an access that can delete
on the site Worker; a mail timer open before the move; the old host able to start a mail run; a trigger nobody listed; a public
page that names the old host; a build that was not made by `build-production` from the commit of the go with the settings of the file;
a form missing in any language.
`GREEN` does not cover what the command prints below "Not covered".

The settings that are no secrets live in `wrangler.production.jsonc`, not in the panel: a deploy replaces the panel's plain
variables by the file's. The build takes its switches from the same file. Everything entered in the panel of the site Worker is of type
**Secret**, also where the content is not secret (template ids, key names, an end date): only secrets survive a deploy.

Both sets in one build, driven in a browser: `scripts/ops/candidate.playwright.config.ts` (its header has the three commands).

## The order

"Limit" is the longest wait before the step counts as failed. It is a decision rule, not a measurement; the rehearsal
replaces it by measured times.

| # | Step | Who | Limit | Read back | Stop when |
|---|---|---|---|---|---|
| 1 | **Candidate.** One change request puts the lines of `lines` into `wrangler.production.jsonc`. On its merged commit: `build-production`, then `check` for "before", then the proof ([`production-profile.md`](production-profile.md)). The founder's go names the commit and DNS. | operator, founder | none; the day has not begun | `GREEN`, proof `0 failed`, browser run of both sets green for this commit | anything red |
| 2 | **Read before changing.** 48 to 24 h ahead: old and new DNS records, certificates, mail records (MX, SPF, DKIM, DMARC), domain proofs and certificate permissions are equal except for the targets; the record time (TTL) may be lowered with the founder's word. The preview's token is refused by the site Worker. The site Worker has no repository connected. The mail provider sends its delivery messages nowhere, or not to the old host. The way back is tried once each way. | operator reads, founder signs in | one day | written record with time, names only | one record differs without a reason; the way back was not tried |
| 3 | **Quiet the old host.** Its forms are off and stay off; its deletion switch is not on; its builds are stopped. Its published version stays reachable. A **new** `MAIL_CRON_SECRET` is made for the new site: the old host never gets it. | founder | 15 min | the old site still answers; its function log says `skipped` for both timers | the old site changes in any visible way |
| 4 | **Site Worker without an address.** Secrets first, then the deploy. No domain yet, so no visitor. | founder (secrets), operator (deploy) | 30 min | `check` again with today's sheet; the deployment list shows the version of step 1 | the guard refuses; a secret is missing |
| 5 | **Timers, closed.** Deploy `workers/mail-trigger` and `workers/purge`; both have no address and do nothing yet. | operator | the mail timer 10 min, the deletion timer its next 01:00 UTC | logs `mail-trigger skipped: leads_closed` and `purge skipped: purge disabled` | either calls or deletes anything |
| 6 | **Links first.** Its own row and read-back. | founder (DNS), operator | the old record time plus 15 min | two networks: first redirect, headers, app link files, removed paths 404, every short link | any difference: Links goes back, the day ends |
| 7 | **Root and `www`.** The founder points both at the site Worker. | founder | the old record time plus 15 min | two networks: `node scripts/verify-switch.mjs https://yulalab.com --expect-sha <commit>` all rows; certificate; the 3D scene really draws; one form page per kind shows its form; privacy page names the new host; a mail to the support address arrives | certificate, wrong commit, a legal or support page missing, a closed robots file, no mail |
| 8 | **Open the mail timer.** On `yulalab-mail-trigger`: first `MAIL_DRAIN_BASE_URL`, then `LEADS_ENABLED`=`1`. Then in GitHub Actions: `YULA_MAIL_DRAIN_BASE_URL`, then `YULA_LEADS_ENABLED`=`1`. Sheet to "after", `check` again (`--settings-only` is enough on a machine without the build). | founder | 10 min | Worker log `GET /api/mail: 200`; one run of the backup by hand is green; the old host's log still says `skipped` | 401 (values differ), two callers at once |
| 9 | **One request of our own.** Through each form, to a mailbox of ours: right product, one note, one answer, no double. Then the first real request is followed to its answer. | operator, observer | 15 min per request | receipt number, note, answer | wrong receiver, a lost or doubled message |
| 10 | **Read again** after 15 min, 1, 6, 24 and 72 h: the table of step 7, mail age, Worker errors, quota, both networks. | operator and observer | 72 h | the same table, green, five times | see below; a repair starts the 72 h again |
| 11 | **The old target stays** until the founder says otherwise in writing, not before the 72-hour reading. Its addresses, records and last deploy are kept until then. | founder | none | - | - |

Between step 7 and step 8 a request is stored but its mail waits. That is why step 8 follows at once.

What stays true without a second host for the legal texts: while the site Worker fails, the addresses that exist as ready files (all languages but Turkish today) still answer, and whether the Turkish legal, support and old addresses do is read on the candidate before step 6 (YL-032).

## Stop and way back

First the smallest measure. Each line is complete before the next one is tried.

1. **Close the intake, keep the records.** Panel of the site Worker: `LEADS_ENABLED` and `STUDIO_ENABLED` off
   (`0`, `false`). It works without a build: the form routes answer "closed" with the mail address. Leave the mail
   timer running until its log shows an empty queue, then set its `LEADS_ENABLED` to `0` and delete the variable in GitHub.
   The next deploy brings the file's values back, so the file is changed in the same hour. Nothing stored is deleted.
2. **The Worker version before** (`cloudflare-rollback.md` section 1, for the site Worker). A version brings its own plain variables with
   it: check afterwards that the forms are in the state you want. On the first day there may be no earlier version that ever
   served visitors; then line 1 and a repair are the way, or line 3.
3. **The old target**, only with the founder's word (`cloudflare-rollback.md` section 3), and only if its permanent address answers, its certificate is valid
   and it carries the **current legal texts**. A target without them is no full way back: stay on Cloudflare with the intake closed.
   Links goes back with it. Before the records change: line 1, and both mail timers closed. The old host's forms stay
   closed, so no mail timer is needed there. While DNS spreads, both targets must show the right text.
   Records written on Cloudflare stay in the database; nobody copies or deletes them.
4. After a way back the day starts again at step 1, and the 72 hours start again.

Start with line 1 at once, without asking, when: a message reached the wrong person, a record was lost, a secret or a
person's data was visible, or anything deleted a record. All other stops are talked over first.

## Old triggers

`node scripts/ops/cut-over-check.mjs triggers` prints the table with today's lines: what each one does, what it does after the
move, how it is stopped, how that is seen, and how it starts again. `tests/cut-over-triggers.test.ts` turns red when a timer,
workflow event, Worker timer or host function appears that is not on the list.

The point that is easy to miss: the old host's timers call the **main address** of the site. After step 7 that address is the
new site, so they would drive the new mail queue a second time. They are kept out by three things that do not depend on
each other: the old forms stay off (then the timer does not call), the new secret is not known there (then the call is
refused), and the queue lets only one run work at a time.

The old host also ran the daily deletion. Its place is taken by `workers/purge`, which is deployed closed in step 5. While
it is closed, **no published period is kept by itself**: the first counters are due after a day, data requests and the mail
queue after 30 days. The founder's word on deletion is needed before that.

## Places that name the old host

Before the go, `check` is red while a public text or a built page still names it. All other places, with today's lines:
`git grep -n -i netlify -- . ':!tests' ':!docs/arsiv' ':!docs/yula-execution'`.

| When | Places |
|---|---|
| in the candidate, before step 1 | `src/data/privacy-facts.ts` (recipient "host"), `src/app/[locale]/privacy/motion/page.tsx` and the same sentence in `messages/content-*.json`; the other public texts found by the check |
| after the 72-hour reading, in one change | `README.md`, `CLAUDE.md`, `AGENTS.md` (deploy sections), `docs/operations/runbook.md` (sections on the old host's deploy, credits and scheduled functions), `production-profile.md`, `docs/legal-completeness.md`, `docs/purge-kill-switch.md`, `docs/security/components-and-exceptions.md`, `error-reports.md`, `content-security.md`, `registry-expiry.md`, `acceptance-2.0.md`, `.env.example`, comments in `src/app/api/purge/route.ts`, `src/server/purge-switch.ts`, `src/data/motion-consent-config.ts`, `next.config.mjs` |
| only when the old target is given up | `netlify.toml`, `netlify/`, `.github/netlify/`, the plugin in `package.json` and its CI contract, the host branches in `src/server/platform.ts`, `src/server/rate-limit.ts`, `src/lib/preview-robots.ts`, `src/middleware.ts` |
| never | `NOTICE` and other notes about what was true at the time |

## Not proven here

Nothing on this page was tried on an account: tokens, secrets, DNS, certificate, the time a version change takes, the deletion Worker's
connection to a hosted database. The rehearsal on the real account does that before the go.
