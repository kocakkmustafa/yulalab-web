# Event cards (YL-083)

One card per incident of the site on Cloudflare. A new session, or a person who has never seen this repository, takes the one card that fits
and needs nothing else. Every card has the same six parts: You see, First look, Do, Stop when, Done when, Only the founder.

From the first move until the forms open there is one page for "the site is broken": [`plainer-version.md`](../plainer-version.md). It sends you to a card where one fits.

Forms fail or mails stop: first `curl -sS -i https://yulalab.com/api/health`. The number `1103` in the body decides between two cards that look alike.

| You see | Card |
|---|---|
| no page opens, or every page is an error | [Site down](site-down.md) |
| a warning about the name or the certificate, before any page | [Domain or certificate](domain-or-certificate.md) |
| the site opens but is wrong since the last deploy or panel change | [Wrong deploy](wrong-deploy.md) |
| pages open, everything that needs the Worker answers `1103` | [Spending limit](spending-limit.md) |
| pages open, every form fails | [Database away](database-away.md) |
| forms work, mails do not arrive | [Mail stuck](mail-stuck.md) |
| rows past their date are still there | [Purge stopped](purge-stopped.md) |
| somebody saw a secret, or it lies in a public place | [Key leaked](key-leaked.md) |
| no new copy, or the data is lost | [Backup needed](backup-needed.md) |

Two at once: a leaked key first, then the site, then the database, then the rest. If a card sends you to another card, finish the other one first, unless the card says when.

## Rules on every card

- `<...>` is a place to fill in. Values of secrets are typed by the founder into the panel or into a hidden prompt, never into a command line,
  a chat, a note or a commit.
- Commands run from the root of a checkout of `main`, after `pnpm install --frozen-lockfile`. `pnpm exec wrangler` needs the founder's
  login on this machine; everything it does can also be done in the panel under Workers & Pages.
- Write down the time (UTC), what you saw and each step you did, in a note of the incident **outside this repository** (it is public; the
  notes of the team). Numbers and names only, no data of a person.
- The site is in place on Cloudflare only after the move ([`cut-over.md`](../cut-over.md)). Before it, [`runbook.md`](../runbook.md)
  describes the old host.

## How they were proven

A fresh session got one card and a broken copy on one machine (local server, local database, made-up data) and nothing else. Where it got
stuck the card was repaired, and another fresh session tried again. The panel, the DNS and the providers were pretended, so names of buttons
and the time a change needs to arrive are not proven. The files, the SQL and the answers of the site's own code are.

| Card | The fault in the copy | Recovered from the card alone |
|---|---|---|
| Site down | a new version throws, and a change in the panel lies on top of it | 1st session |
| Wrong deploy | page and header gone; the version before it has a closed form | 1st session |
| Database away | a forgotten program holds every connection; a second copy: the login of the forms is locked | 2nd session (the first got there with knowledge of its own); 1st session |
| Mail stuck | the timer has an old secret, the provider refuses the sender, dead and held mails | 3rd session |
| Purge stopped | the right to delete is missing on one table | 2nd session; again with today's way to count, 4th session |
| Key leaked | three secrets in a public commit, a stranger is connected | 1st session; again after the review, 2nd session: every old value dead, every new one in; it left out the test form because a stop rule was not clear |
| Backup needed | copies stop because of a new table; the database is lost | 1st session; 2nd session |
| Domain or certificate | the certificate ended, a `CAA` record stops the new one, `www` has no record | 1st session |
| Spending limit | not tried on a copy: the block exists only at the host. Written from the host's own pages and read once by a session that did not know it | - |

Of the sessions that did not get there, three met a fault of the copy itself (mail twice, purge once), two a fault of the card (lost database: what the new admin
must be able to do; purge: a stop rule that fitted a healthy table).
After its last trial each card was changed once more, by what that session wrote down and by a review of all cards against the code; no session tried those last words again.
The SQL that came in with the review was run on the copy, with an admin that is no superuser.

`node scripts/ops/doc-check.mjs` compares the names, files, commands and figures in the cards with the code, on every pull request.
