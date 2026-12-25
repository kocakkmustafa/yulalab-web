# Mail quotas (YL-062)

**Off by default.** The limits are configuration without a default; no number in this document, the code or the tests is a
provider's. Without a quota every mail follows the fixed budgets of `src/server/mail-admission.ts` only, and the hourly
count below runs beside them. An active quota needs migration `0015`, a month limit also `0021`.

## What exists

| Limit | Fixed, always | With a quota | Where it is checked |
|---|---|---|---|
| Hour | not for mails; 100 data requests per hour | the account's hour | intake and sending |
| Day | 100 mails in 24 hours: 40 staff, 60 verification | the provider's own day | intake and sending |
| Month | none | the account's month, counted in `mail_quota_hours` | intake and sending |
| Other products | none | a fixed part of every account limit is left free; what they really send is not visible to us | with each limit |
| Recipient | at most 5 stored requests per address in 24 hours, each up to 5 mails if answers get lost (25) | mails per address and day | sending |

"Intake" is `admitLead` and `admitDataRequest`; "sending" is the drain (`mail.ts`), before every claim and before the summary.

## Configuration

Read by `src/server/mail-quota.ts`. A quota only tightens the fixed budgets; a larger number never raises them.

| Variable | Meaning | Allowed |
|---|---|---|
| `MAIL_QUOTA_ENABLED` | the switch | `1`; `0` or empty is off |
| `MAIL_QUOTA_HOUR`, `_DAY`, `_MONTH` | limit of the whole provider account | whole number from 1; empty or `unknown` |
| `MAIL_QUOTA_MONTH_START` | `2027-01:120`: our own count runs since January 2027, and the provider had counted 120 mails in that month before | month and whole number; only with a month limit |
| `MAIL_QUOTA_OTHER_PRODUCTS_PERCENT` | part of each limit kept for the other products | 0 to 95; required with an account limit |
| `MAIL_QUOTA_RECIPIENT_DAY` | verification mails to one address per day | whole number from 5, because the intake stores up to 5 requests a day; empty or `unknown` |
| `MAIL_QUOTA_TIME_ZONE` | whose hour, day and month | `UTC` or `Europe/Istanbul`; required with any limit |

- **Unknown** is its own state: such a limit is not enforced and never read as zero or as endless.
  On with no limit known at all: one log line.
- **Broken** (a wrong value, a misspelt `MAIL_QUOTA_…` name, half a statement, more in an hour than in a day or in a day
  than in a month, or fewer than 5 mails left for the website): nothing of the configuration is applied, the fixed
  budgets stay, and the log names the variables, never their values.
- **A month limit** is accepted only when the running month is counted from its first day: the count has an hour from
  before the month (every run that reaches the queue with a configured provider writes one, also without a mail), or `MAIL_QUOTA_MONTH_START` names the running or an earlier month. Its figure is added in the month it names;
  mails that are in the figure and in our count are counted twice, which is the safe side. Otherwise, or without the
  table, the whole configuration is refused (`quotaState: "refused"`), the fixed budgets stay, and the log says why.
- Periods are calendar periods. Istanbul is UTC+3: the hours change together, day and month three hours earlier than in
  UTC. A month that starts on a billing date needs code first.
- **A provider that counts any 24 hours** instead of a day (Google Workspace does) needs no code: a day limit can let twice
  its own part through within 24 hours, half before midnight and half after. So enter at most half of the provider's number,
  and as the part of the others what the person and other programs send from the same mailbox. The fixed limit of 100 mails
  counts any 24 hours already and always stays, with either sender.

## When a limit is full

A full limit defers a queued mail: nothing is marked, no attempt is spent, and it leaves when a period with room begins.

1. **Verification mail of a data request** goes first and may use the own part except the summary's places. Its link lives 24 hours **from
   sending**, so waiting does not shorten it.
2. **Single lead note**, and the note about a verified data request (staff-notice.md, off by default): staff mail gets 40 % of the own part (as today), and notes stop before the summary does.
3. **Summary**, which also carries the warnings: one place a day, 31 a month, never more than half of the staff part.

If verification mails use all the rest, single notes stop completely until there is room.

Longer than the mail's life:

- A **new data request** that would wait more than 24 hours, counting those already waiting, is refused with 429 and
  the contact address but without `Retry-After` (nobody can promise a time), writes its own log line and raises the
  warning mail. A 202 is only for a mail that leaves in
  about a day. The answer is the same for every address.
- An **accepted request** can wait up to its 30-day queue life. If it is purged without ever having got its mail, the
  purge (`/api/purge`, not `purge_expired()` by hand) writes one log line, without personal data.
- A **new lead** is stored as today (180 days). If its note would wait more than 24 hours at that moment, it goes into
  the next summary. A note already queued stays a single note; older than 30 days it is purged unsent, the lead stays.

## What an operator sees

`GET /api/mail` answers with `quotaState` (`off`, `unknown`, `broken`, `refused`, `active`), `quotaWaiting` (queue rows the
quota holds back now, the rows of a due summary included) and `quotaStuck`. Waiting is not a fault: the answer stays 200. When the quota itself
has held one of them for more than 48 hours, `quotaStuck` is true, the answer is 503 and a log line says so. An hour counts only if a
limit for that mail was used up by its end, read from what left; time lost to the provider or to missing runs does not count.
Past hours are measured with today's limits, and a starting figure (`MAIL_QUOTA_MONTH_START`) with the whole of its month: right
after switching on, the report can therefore name an old mail that had waited for something else. While a limit is full, the
summary mail carries a warning line.

## What counts

A mail counts from the moment its send marker is committed, in the hour of that marker. The lock
`yulalab:mail-quota:global` is held from the check to that commit, so the last free place goes to one sender only.

| What happens | Count |
|---|---|
| accepted, or outcome unknown | stays |
| clearly refused, or never handed over although it was marked | taken off again, in the hour of the marker |
| sent again after an unknown outcome | counts again |
| released by an operator (`mail-recovery.md`) | nothing is taken off: the mail may have left |
| summary over many leads | one mail |
| data request sent again while the first is open | one mail, though nobody is mailed; so our number can be higher than the provider's |

There are two counts and the larger one is used: the queue rows, which are deleted after 30 days, and the table
`mail_quota_hours` (migration `0021`): the hour and two numbers, `verification` and `staff`, no address, no request. It is
written always, also with the switch off, in the commit of the marker (`src/server/mail-count.ts`). It never decides
about a mail: if it fails or takes longer than 300 ms, the mail goes and one log line says that it was not counted.
Without the table everything works as before. Rows older than 62 days are deleted by `/api/purge` (`mailCounts` in its
answer) and by `purge_expired()`.

Known gap: a mail marked in the last seconds of a period may reach the provider in the next one. Set the limits with some
margin.

## Switching on

1. Migrations `0015` and `0021`, then the code. The count starts with the first run that reaches the queue.
2. The numbers of the sender named in `src/data/mail-provider-switch.ts`, and how it counts: calendar or rolling periods, which time zone, what the other products send.
3. The limits, all in one place: settings of the site at the host, without a commit ([`settings.md`](settings.md)). For the month either wait for a month counted from its first day, or enter `MAIL_QUOTA_MONTH_START`.
4. `MAIL_QUOTA_ENABLED=1` in the reviewed settings file of the site, and a deploy; the next answer of `/api/mail` must say `quotaState: "active"` (`null`: that
   run did not get to it, look at the next).

Way back: `MAIL_QUOTA_ENABLED=0`. Waiting mails then follow the fixed budgets again.
