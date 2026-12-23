# Maintenance: what is looked after, how often, by whom (YL-110)

Every row has an owner: **session** is Yulalab Orchestration through its item sessions; **Yula Lab, founder** is named where only the founder can act: a sign-in to a registrar, host, store or mail provider, a secret, or money. This page holds no state of a live system: panel values, plans and quotas are kept in the private notes.

## Table

| What | How often | Who | How it is noticed | If it is missed |
|---|---|---|---|---|
| `security.txt` Expires line (`public/.well-known/security.txt`, now 2027-11-01; RFC 9116 allows at most one year) | once a year; renew before 2027-09-20 (42 days before) | session | `renewal-watch.yml` looks every day and is red from 2027-09-20 until it is renewed on main (GitHub sends a mail per red run; the live file is read in step 4 of "Renewal"); `tests/security-txt.test.ts` is red from the same day at every change | Scanners treat an expired file as absent or stale; the file is public and the date is a promise. Renew `Expires` (at most 365 days ahead) and this table in one commit |
| Public registry claims (`expiresAt`, earliest 2027-01-13) and store manifest (earliest 2027-02-20) | before the earliest date; see `registry-expiry.md` | session | `pnpm verify:claims` warns early, then fails the build | Statements are withheld from the exported registry; builds fail |
| Dependency audit (production, high and above) and the OSV scan | every merge, and in the quarterly review when nothing merged (CI has no timer) | session | jobs in `ci.yml` (audit gate, OSV-Scanner) | A new advisory is found only at the next merge or review; a red audit blocks merges until the dependency is raised |
| Dependency age (framework, React, database driver, Cloudflare adapter, test tools) | every quarter | session | list by `pnpm outdated`, run by the session; no automatic alarm | Security fixes arrive late; bigger upgrades later. Not measured automatically |
| Translations and public texts (14 languages) | with every text change | session | `verify:translations` and the copy tests in CI | A language shows missing or stale text |
| Public claims and legal pages (terms, privacy, accessibility) | every quarter, and with each product release | session drafts; **Yula Lab, founder** decides | dates inside the texts, claims check | A published statement no longer matches the product |
| Backups and restore drill | restore drill every quarter once backups run; see `backup-restore.md` | session prepares; **Yula Lab, founder** holds the keys | the backup job's result; a drill record | An untested backup may not restore |
| Scheduled jobs (mail drain, heartbeat) | continuously | session | `job-heartbeat.yml` alarm; failed-run mail | Mails wait in the queue; heartbeat reports the gap. GitHub stops schedules after 60 days without repository activity |
| Domain registration | before the end date shown at the registrar | **Yula Lab, founder** | registrar's own reminder mail | The domain lapses: site, mail and store links stop |
| TLS certificate | the host renews by itself | host; session reads the end date | a read-only look at the certificate during each review | Browsers refuse the site |
| Host plan, credits and limits (Cloudflare or Netlify) | monthly | **Yula Lab, founder** reads the panel; session reads `runbook.md` | host mail and the panel | Deploys or requests stop at the limit |
| Provider accounts: mail sender, database, store accounts, signing certificates | quarterly | **Yula Lab, founder** | provider reminder mails | Mails, data or app updates stop |
| Secrets rotation | after any leak and once a year | **Yula Lab, founder** enters; session names the secret, never its value | secret scan (gitleaks) catches leaks in the repository | A leaked secret stays valid |
| Uptime and live headers | after each deploy and every month | session | live read compared with `tests/headers.test.ts` | A header or page fault stays unseen |
| Old branches and archive tags | after each release batch | session proves; **Yula Lab, founder** gives the delete word | branch list against `git worktree list` | Clutter; no data risk while an archive tag exists |

## Renewal

`security.txt`, once a year, from 2027-09-20 and before 2027-11-01:

1. Is the contact address still read by a person? A mail to it must arrive.
2. `Expires` in `public/.well-known/security.txt`: a new day, at most 365 days ahead (the test refuses more).
3. The same day and the day 42 days before it in the first row of the table above and in this section (the test asks for both in this file).
4. One commit, checks green, a release. Then read the address on the live site: 200 and the new day. Only the release renews the promise.

GitHub stops the timers of a public repository after 60 days without a change to it, this one included; what sees that is described in [`job-alarms.md`](job-alarms.md).

## Review of this table

A session reads this table once a quarter and after the move to a new host. The evaluation of the site as it stands (dependency age, advisories, pages, languages, known faults, dates) is kept in the private notes, with a named place for the look after the host move. A figure nobody measured is written "not measured", never estimated.
