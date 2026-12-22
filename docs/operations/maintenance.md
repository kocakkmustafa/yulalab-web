# Maintenance: what is looked after, how often, by whom (YL-110)

Owner of the technical part: Yulalab Orchestration (acc3), through its item sessions. Steps that need a sign-in to a registrar, host, store or mail provider, a secret, or money are the founder's; they are marked **founder**. This page holds no state of a live system: panel values, plans and quotas are kept in the private notes.

## Table

| What | How often | Who | How it is noticed | If it is missed |
|---|---|---|---|---|
| `security.txt` Expires line (`public/.well-known/security.txt`, now 2027-11-01; RFC 9116 allows at most one year) | once a year; renew before 2027-09-20 (42 days before) | session | `tests/security-txt.test.ts` is red from 2027-09-20, but CI runs only on a change, so the quarterly review below reads the date too | Scanners treat an expired file as absent or stale; the file is public and the date is a promise. Renew `Expires` (at most 365 days ahead) and this table in one commit |
| Public registry claims (`expiresAt`, earliest 2027-01-13) and store manifest (earliest 2027-01-17) | before the earliest date; see `registry-expiry.md` | session | `pnpm verify:claims` warns early, then fails the build | Statements are withheld from the exported registry; builds fail |
| Dependency audit (production, high and above) and the OSV scan | every merge, and in the quarterly review when nothing merged (CI has no timer) | session | jobs in `ci.yml` (audit gate, OSV-Scanner) | A new advisory is found only at the next merge or review; a red audit blocks merges until the dependency is raised |
| Dependency age (framework, React, database driver, Cloudflare adapter, test tools) | every quarter | session | list by `pnpm outdated`, run by the session; no automatic alarm | Security fixes arrive late; bigger upgrades later. Not measured automatically |
| Translations and public texts (14 languages) | with every text change | session | `verify:translations` and the copy tests in CI | A language shows missing or stale text |
| Public claims and legal pages (terms, privacy, accessibility) | every quarter, and with each product release | session drafts; the lawyer and the **founder** approve | dates inside the texts, claims check | A published statement no longer matches the product |
| Backups and restore drill | restore drill every quarter once backups run; see `backup-restore.md` | session prepares; **founder** holds the keys | the backup job's result; a drill record | An untested backup may not restore |
| Scheduled jobs (mail drain, heartbeat) | continuously | session | `job-heartbeat.yml` alarm; failed-run mail | Mails wait in the queue; heartbeat reports the gap. GitHub stops schedules after 60 days without repository activity |
| Domain registration | before the end date shown at the registrar | **founder** | registrar's own reminder mail | The domain lapses: site, mail and store links stop |
| TLS certificate | the host renews by itself | host; session reads the end date | a read-only look at the certificate during each review | Browsers refuse the site |
| Host plan, credits and limits (Cloudflare or Netlify) | monthly | **founder** reads the panel; session reads `runbook.md` | host mail and the panel | Deploys or requests stop at the limit |
| Provider accounts: mail sender, database, store accounts, signing certificates | quarterly | **founder** | provider reminder mails | Mails, data or app updates stop |
| Secrets rotation | after any leak and once a year | **founder** enters; session names the secret, never its value | secret scan (gitleaks) catches leaks in the repository | A leaked secret stays valid |
| Uptime and live headers | after each deploy and every month | session | live read compared with `tests/headers.test.ts` | A header or page fault stays unseen |
| Old branches and archive tags | after each release batch | session proves; **founder** gives the delete word | branch list against `git worktree list` | Clutter; no data risk while an archive tag exists |

## Review of this table

A session reads this table once a quarter and after the move to a new host. The evaluation of the site as it stands (dependency age, advisories, pages, languages, known faults, dates) is kept in the private notes, with a named place for the look after the host move. A figure nobody measured is written "not measured", never estimated.
