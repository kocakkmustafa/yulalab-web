# The day of the move (YL-045)

How the finished site moves to Cloudflare: one candidate, one list, one order. Everything here is prepared and switched
off. This page describes the procedure, not the state of any live system; it holds no secret and no account data.

Roles: **founder** (accounts, DNS, secrets, every "go" and every "stop deleting / start deleting"), **operator** (runs the
commands, reads back, writes the record outside this repository), **observer** (a second reader who did not run the steps).

**The site moves first with its forms closed, and the forms open on a later day (founder's decision).** For that first move the plainer version takes the place of the
resting version in steps 1 and 4, and [`plainer-version.md`](plainer-version.md) the place of "Stop and way back". In step 7, with `www` alone, it is put in place once and taken
back once, before the root moves. Until the root has moved, `www` can still go back to its old record; after that the old host is no way back. Something visible that must not be
public: card [Key leaked](cards/key-leaked.md).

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
node scripts/ops/cut-over-check.mjs candidate --expect-sha <commit>             # file, code and build only
node scripts/ops/cut-over-check.mjs check ../sheet.json --expect-sha <commit>   # all, with the panels: GREEN or RED
node scripts/ops/cut-over-check.mjs lines                    # the settings for wrangler.production.jsonc
node scripts/ops/cut-over-check.mjs candidate --first-move --expect-sha <commit>   # the first move, see below; check takes the word too
node scripts/ops/cut-over-check.mjs triggers                 # every timer and trigger, with file and line
node scripts/ops/cut-over-rehearse.mjs                       # dry run with made-up settings, needs nothing
```

The sheet holds what only the panels know. The operator reads the **names** in each panel and writes one word per line:
`there` / `missing`, `on` / `off`, `right` / `wrong`, `same` / `other`. A value never goes into it; if one is pasted by
mistake, the check names the line and does not repeat it. In GitHub the page "secrets and variables" of the repository is meant; the
deletion access belongs only into the environment `purge-prod`, where each run waits for the founder's approval.

| On that day | Settings | Depends on |
|---|---|---|
| on | 3D opening, contact, consulting, studio and deletion forms, check against robots, request limit, mail, the note to our mailbox about a confirmed data request | privacy notice switched on with its date and naming the new host; the key of the check; the mail access; the sender name `Yula Lab` in the file **and** in the code |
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

## The first move

A second kind of version: the finished site at the new host with forms, database, mail, counting and Studio **closed**. The full
version comes later, on a day of its own, by the order below. The check knows both kinds and each has its own answer; without
`--first-move` it always means the full one.

- **The day.** `src/data/host-move.ts` holds the day of the move, `null` until then. From that day on `/privacy` says who hosts the
  site, `/privacy/motion` names the new host and shows the change with its date; there, on `/delete-account/motion` and on `/privacy/lifeos` a dated entry names the fixed
  periods that no longer stand in the text; the one on `/privacy/motion` says too that later changes are announced on the page. Every language, `src/data/host-text.json`. A day
  still to come stops the build, so the line is written on the day itself, in a commit that changes nothing else but the rows of
  [`legal-completeness.md`](../legal-completeness.md), its receipts and the tree pin. The next privacy notice names the host by itself: when it goes on, these sentences leave the pages, and only the
  dated line stays in the list of earlier versions. Its day (`LEGAL_TEXT_DAY`) is later than the day of the move.
- **The settings file** needs no change: a switch that `wrangler.production.jsonc` does not name is off.
- **Needed in the panel:** `YULA_HEALTH_SECRET`, and no other secret. Without a database `/api/health/deep` answers `503` `db_unavailable`
  to the right secret, and that is the good answer here; `401` means a wrong one. The timers stay closed. The sheet is the same; only the wanted
  states differ, and the check compares with the right ones.
- **Read in the finished build:** no page holds a form or a field (the sliders of the LifeOS demo send nothing); contact, consulting and both
  deletion pages show their mail addresses and no button; `/privacy` and `/privacy/motion` carry their sentence on the host; the pages
  with a version of that day show the day and their entries. In every language, in the language of the address, and in every copy the
  build holds as a page; not in the data beside the pages. No page names the old host.
- **The day has to be today** when the version is made. One made later, a repair for instance, keeps the day of the move and names it:
  `--first-move --move-day <YYYY-MM-DD>`. The answer prints the day.
- **New words of the notice after the move:** `src/lib/consent.ts` lists them (`NEW_WORDS_AFTER_MOVE`). `/privacy` then has to show that
  version instead of the day of the move; the other pages of the day still show the day. A version still to come is red.
- **Not asked,** and printed with the reason each time: the next notice, database, mail, timers in operation, counts
  (`FIRST_MOVE_NOT_ASKED`); in the last reading also the rows of `FIRST_MOVE_ROWS`.
- **Neither kind passes as the other.** The notice, the settings, the panel and the built pages each say no by themselves; the rehearsal
  asks both ways.
- **The plainer version** of the same content (3D opening and product stories off), if one goes first: this check says red to it, on
  the 3D opening and the settings that differ, and that stays so. It asks for the version visitors get in the end; the plainer one
  is judged by the guard in the build and by the proof.
- **Way back:** line 1 of "Stop and way back" has nothing to close here: no form is open and nothing is stored. The way back is the plainer version: [`plainer-version.md`](plainer-version.md).
- A build with a made-up day, by hand: Actions, "Build and proof of one commit", `trial-first-move`.

## The order

"Limit" is the longest wait before the step counts as failed. It is a decision rule, not a measurement; the rehearsal
replaces it by measured times.

| # | Step | Who | Limit | Read back | Stop when |
|---|---|---|---|---|---|
| 1 | **Candidate, two commits on main.** First the lines of `lines` with `LEADS_ENABLED`=`0` and `STUDIO_ENABLED`=`false`: the **resting version**, the same site with its forms closed. Then a commit that only turns these two on: the **candidate**. The acceptance table, read on it, follows as the last commit; it changes no file of the site, is what gets built and signed, and is the commit the go names. (The first one also changes the test "the committed file holds none of them yet".) For the candidate: `build-production`, `candidate --expect-sha <commit>`, the proof ([`production-profile.md`](production-profile.md)), and for both commits the steps of [`final-candidate.md`](final-candidate.md): two equal outputs, the reading list, the signed file list. Without a named key there is no signature, and without a signature the guard refuses every production deploy. The founder's go names the commit and DNS, and says in writing whether the old target may be a way back at all (line 3 below). | operator, founder | none; the day has not begun | `CANDIDATE GREEN`, proof `0 failed`, browser run of both sets green for this commit | anything red |
| 2 | **Read before changing.** 48 to 24 h ahead: old and new DNS records, certificates, mail records (MX, SPF, DKIM, DMARC), domain proofs and certificate permissions are equal except for the targets; the record time (TTL) of `yulalab.com` and `www` is lowered to 300 seconds with the founder's word, at least one old record time before step 7 (without his word it stays, and step 7 waits that long). The preview's token is refused by the site Worker. The site Worker has no repository connected. The mail provider sends its delivery messages nowhere, or not to the old host. The way back is tried once each way. | operator reads, founder signs in | one day | written record with time, names only | one record differs without a reason; the way back was not tried |
| 3 | **Quiet the old host.** Its forms are off and stay off; its deletion switch is not on; its builds are stopped. Its published version stays reachable. A **new** `MAIL_CRON_SECRET` is made for the new site: the old host never gets it. | founder | 15 min for the settings; the logs are read after its next 01:00 UTC | the old site still answers; the last line of both timers in its function log says `skipped` | the old site changes in any visible way; a timer that did anything |
| 4 | **Site Worker without an address.** All secrets first. Then deploy the resting version, then the candidate, each from the checkout of its own commit in which its list was made and signed, without building again; `release-list.mjs check` with the signature right before and right after each deploy, and the guard asks for the same two files itself ([`final-candidate.md`](final-candidate.md)). Write down both version ids. Then once back to the resting version and forward again, by id. No domain yet, so no visitor. | founder (secrets), operator (deploy) | 30 min per deploy | the deployment list shows both ids and serves the candidate; the time of one change is written down | the guard refuses; a check does not say `SAME AND SIGNED`; a secret is missing; the change back did not work |
| 5 | **Timers, closed, then the full check.** Deploy `workers/mail-trigger` and `workers/purge`; both have no address and do nothing yet. (Was the deletion timer opened earlier on the founder's word, before the database held anything: it is only deployed again, from this commit; the code change of [`purge-timer.md`](purge-timer.md), "Open it", is then part of the candidate, and its good log is `purge: 200`.) The founder enters the new `MAIL_CRON_SECRET` on the mail timer and in GitHub Actions, and `YULA_DATABASE_SCHEMA` on the deletion timer; no switch. Then today's sheet and `check` for "before". | operator, founder (secrets) | the mail timer 10 min, the deletion timer its next 01:00 UTC | logs `mail-trigger skipped: leads_closed` and `purge skipped: purge disabled`; `GREEN` with the commit of the go | a closed timer calls or deletes anything; anything red |
| 6a | **Name servers, only if they change.** A step of its own, at least one record time before 6b: the new zone first holds the **same old targets** for every name, mail and proof records included. DNSSEC: the old DS record is taken out at the registrar and has run out before the change; the new one comes after it. | founder | two days, until the old delegation has run out | two networks: every name, MX, SPF, DKIM and DMARC as recorded in step 2; a mail in each direction; the old site answers unchanged | one name does not resolve, or a mail is lost: the old name servers go back in |
| 6b | **Links first**, on a production Worker of its own (made in its own repository; its preview Worker never gets a domain). Its own row and read-back. | founder (DNS), operator | the old record time plus 15 min | before the record changes: `node scripts/verify-links-move.mjs read https://links.yulalab.com <list.json>`; after it, from two networks: `compare` with the same file, `--release <its checkout>` and `--wait-minutes` (runbook section 6b): first page, headers, app link files, removed paths 404, every short link, http | any difference: Links goes back, the day ends |
| 7 | **Root and `www`.** `www` alone first: it is the only place where this Worker, its database access and one form can be seen before everybody comes (`/version.json`, `/api/health/deep`, one request of our own). Then the root. A hand-made record of the same name goes first. The code does not send `www` to the root, the old host did: a redirect rule of the zone, made last, does it, `http*://www.yulalab.com/*` to `https://yulalab.com/${2}`, 301, query kept (`${1}` is what stands behind `http`). | founder | the old record time plus 15 min | two networks: `node scripts/verify-switch.mjs https://yulalab.com --expect-sha <commit> --settle --old-host-minutes <old record time in minutes, plus 15>` all rows; certificate; after the redirect rule `node scripts/verify-switch.mjs https://www.yulalab.com --leads-to-root` all rows; the 3D scene really draws; one form page per kind shows its form; privacy page names the new host; a mail to the support address arrives | certificate, wrong commit, a legal or support page missing, a closed robots file, no mail |
| 8 | **Open the mail timer.** On `yulalab-mail-trigger`: first `MAIL_DRAIN_BASE_URL`, then `LEADS_ENABLED`=`1`. Then in GitHub Actions: `YULA_MAIL_DRAIN_BASE_URL`, then `YULA_LEADS_ENABLED`=`1`. Sheet to "after", `check` again (`--settings-only` is enough on a machine without the build). | founder | 10 min | Worker log `GET /api/mail: 200`, which only says that the call was let in; one run of the backup by hand is green; the old host's log still says `skipped` | 401 (values differ), two callers at once, or not green in 10 min: then line 1 below at once |
| 9 | **One request of our own.** Through each form, to a mailbox of ours: right product, one note, one answer, no double. Then the first real request is followed to its answer. | operator, observer | 15 min per request | receipt number, note, answer | wrong receiver, a lost or doubled message |
| 10 | **Read again** after 15 min, 1, 6, 24 and 72 h: the table of step 7, `/api/health/jobs`, Worker errors, quota, both networks. | operator and observer | 72 h | the same table, green, five times | see below; a repair starts the 72 h again |
| 11 | **The old target stays** until the founder says otherwise in writing, not before the 72-hour reading. Its addresses, records and last deploy are kept until then. | founder | none | - | - |

Between step 7 and step 8 a request is stored but its mail waits, and the link in a confirmation mail ends after 24 hours. That is
why the day never pauses there: step 8 is green within its limit, or the forms are closed.

If the day stops after any step from 1 to 6a, visitors notice nothing: the old site still serves them, and the new Workers have no visitor
and no open timer. After step 6b only Links has moved, with its own way back. If it stops with
`www` moved and the root not: close the intake (line 1 below) and put the old record of `www` back, because its forms are open while the mail timer is closed.

What stays true without a second host for the legal texts: while the site Worker fails, the addresses that exist as ready files (since YL-LANG every page in all 14 languages) still answer, and whether they and the old addresses do is read on the candidate before step 6 (YL-032).

## Stop and way back

First the smallest measure. Each line is complete before the next one is tried.

For about two minutes after a change single addresses may still answer from the old build. That
alone is no reason for a way back: count from the third minute, two runs in a row without a red row (`verify-switch.mjs --settle`
does this). A 5xx of the new host, no answer or another site counts from the first minute; with `--old-host-minutes` one run
without an answer is waited out (connections change hands then), and a name that does not resolve is waited out for all the given
minutes. Red rows about http or about something added to our pages are settings of the zone: put right there, no way back.
After steps 6b and 7 the **old host** can answer for as long as its record is stored on the way, on this computer too. That is no
fault either, also when it answers 5xx (going back would lead to it): wait the old record time plus 15 minutes (`--old-host-minutes`), and ask from the second network. Exit 3 is "not
decided from here", not a red.

1. **Close the intake, keep the records.** Panel of the site Worker: `LEADS_ENABLED`=`0` and `STUDIO_ENABLED`=`false`. It works
   without a build: the form routes answer "closed" with the mail address, and confirmation links already sent still work. The
   mail timer stays open until nothing waits: `/api/health/jobs`, asked with the health secret, must answer `waiting` and
   `summary` with `null` (the timer's own log does not show it); a number under `held` is a mail nothing sends any more, a
   person looks at it (`mail-recovery.md`). Only then its `LEADS_ENABLED`=`0` and the variable `YULA_LEADS_ENABLED` in GitHub deleted.
   The next deploy brings the file's values back, so the file is changed in the same hour. Nothing stored is deleted.
2. **The resting version**, by the id written down in step 4:
   `pnpm exec wrangler rollback <id of the resting version> --name yulalab-web`. Never without an id and never "the previous one": each
   change in the panel makes a version of its own, so the previous one may be the candidate with its forms open. The resting version is
   the same site with its forms closed and the same mail settings, so waiting mail still leaves. It builds and uploads nothing, so no guard runs and no new signature is needed. It helps against a fault of the
   forms or of a later repair; a fault that both versions share needs a repair or line 3.
3. **The old target**, only with the founder's word (`cloudflare-rollback.md` section 3), and only if its permanent address answers, its
   certificate is valid and it carries the **current legal texts**. The texts of the candidate name the new host, so an old target
   that was not published again does not carry them: then there is no full way back over DNS, and the site stays on Cloudflare
   with its forms closed until the repair. The founder decides this in step 1, not in the hour of the fault.
   If the way is open: Links goes back with it; before the records change, line 1 and both mail timers closed. The old host's
   forms stay closed, so no mail timer is needed there. While DNS spreads, both targets must show the right text. Records written on
   Cloudflare stay in the database; nobody copies or deletes them.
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
| on the day of the first move | the one line of `src/data/host-move.ts`: it changes the published sentence on `/privacy/motion` and the recipients |
| in the full candidate, before step 1 | nothing by hand: the switch of the privacy notice changes the recipients (`src/data/privacy-facts.ts`) and the sentence of `src/app/[locale]/privacy/motion/page.tsx`; any other public text is found by the check |
| after the 72-hour reading, in one change | `README.md`, `CLAUDE.md`, `AGENTS.md` (deploy sections), `docs/operations/runbook.md` (sections on the old host's deploy, credits and scheduled functions), `production-profile.md`, `docs/legal-completeness.md`, `docs/purge-kill-switch.md`, `docs/security/components-and-exceptions.md`, `error-reports.md`, `content-security.md`, `registry-expiry.md`, `acceptance-2.0.md`, `.env.example`, comments in `src/app/api/purge/route.ts`, `src/server/purge-switch.ts`, `src/data/motion-consent-config.ts`, `next.config.mjs` |
| only when the old target is given up | `netlify.toml`, `netlify/`, `.github/netlify/`, the plugin in `package.json` and its CI contract, the host branches in `src/server/platform.ts`, `src/server/rate-limit.ts`, `src/lib/preview-robots.ts`, `src/middleware.ts` |
| never | `NOTICE` and other notes about what was true at the time |

## Not proven here

Nothing on this page was tried on an account: tokens, secrets, DNS, certificate, the time a version change takes, the deletion Worker's
connection to a hosted database. The rehearsal on the real account does that before the go.
What was tried, on one computer with made-up people: the switches in their order and half of them, the 42 deletion requests, and line 1
and the resting version in the middle of traffic ([opening-rehearsal.md](opening-rehearsal.md)).
