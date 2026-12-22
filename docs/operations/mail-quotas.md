# Mail quotas (YL-062a)

**Off, and not ready to be switched on.** The provider's real plan and quota are unknown (YL-014). No number in this
document, the code or the tests is the provider's. Before the switch may be set: the real numbers, REQUESTs 1 and 3, for
a month limit also REQUEST 2, migration 0015 on the database (without it the forms would answer 503), and a founder
decision. Today every mail follows the fixed budgets of `src/server/mail-admission.ts` only.

## What exists

| Limit | Exists | Where | Tested | Missing |
|---|---|---|---|---|
| Hour | not for mails; only requests per network, and 100 data requests per hour | `request-gate.ts` `GATE_RULES`, `data-requests.ts` | yes (those) | built here, needs REQUEST 1 |
| Day | yes, fixed: 100 = 40 staff + 60 verification, rolling 24 h | `mail-admission.ts`; the 60 also at sending, `mail.ts` `DATA_REQUEST_HAS_ROOM` | yes | the provider's own day: built here, needs REQUEST 1 |
| Month | no | | | built here as a lower bound; exact only with REQUEST 2 |
| Other products | no | | | built here: a fixed part is left free; what they really send is not visible to us |
| Recipient | at intake: at most 5 stored requests per address in 24 h, each up to 5 mails if answers get lost (25) | `data-requests.ts`, `mail.ts` | yes | a limit on mails per address: built here, needs REQUEST 1 |

## Configuration

Read by `src/server/mail-quota.ts`. A quota only tightens the fixed budgets; a larger number never raises them.

| Variable | Meaning | Allowed |
|---|---|---|
| `MAIL_QUOTA_ENABLED` | the switch | `1`; `0` or empty is off |
| `MAIL_QUOTA_HOUR`, `_DAY`, `_MONTH` | limit of the whole provider account | whole number from 1; empty or `unknown` |
| `MAIL_QUOTA_OTHER_PRODUCTS_PERCENT` | part of each limit kept for the other products | 0 to 95; required with an account limit |
| `MAIL_QUOTA_RECIPIENT_DAY` | verification mails to one address per day | whole number from 5, because the intake stores up to 5 requests a day; empty or `unknown` |
| `MAIL_QUOTA_TIME_ZONE` | whose hour, day and month | `UTC` or `Europe/Istanbul`; required with any limit |

- **Unknown** is its own state: such a limit is not enforced and never read as zero or as endless.
  On with no limit known at all: one log line.
- **Broken** (a wrong value, a misspelt `MAIL_QUOTA_…` name, half a statement, more in an hour than in a day or in a day
  than in a month, or fewer than 5 mails left for the website): nothing of the configuration is applied, the fixed
  budgets stay, and the log names the variables, never their values.
- Periods are calendar periods. Istanbul is UTC+3: the hours change together, day and month three hours earlier than in
  UTC. If the provider counts otherwise (a rolling window, a billing date), this must be changed first.

## When a limit is full

A full limit defers a queued mail: nothing is marked, no attempt is spent, and it leaves when a period with room begins.

1. **Verification mail of a data request** goes first and may use the own part except the summary's places. Its link lives 24 hours **from
   sending**, so waiting does not shorten it.
2. **Single lead note**: staff mail gets 40 % of the own part (as today), and notes stop before the summary does.
3. **Summary**, which also carries the warnings: one place a day, 31 a month, never more than half of the staff part.

If verification mails use all the rest, single notes stop completely until there is room.

Longer than the mail's life:

- A **new data request** that would wait more than 24 hours, counting those already waiting, is refused with 429 and
  the contact address, writes its own log line and raises the warning mail. A 202 is only for a mail that leaves in
  about a day. The answer is the same for every address.
- An **accepted request** can wait up to its 30-day queue life. If it expires behind a full quota, today's code would
  delete it with nothing but the purge's `expired` number: the drain never claims it. That is REQUEST 3.
- A **new lead** is stored as today (180 days). If its note would wait more than 24 hours at that moment, it goes into
  the next summary. A note already queued stays a single note; older than 30 days it is purged unsent, the lead stays.

## What counts

A mail counts from the moment its send marker is committed. A clear refusal clears the marker, so it takes no place. An
uncertain verification mail counts every attempt, like in the fixed budget. A summary is one mail. The lock
`yulalab:mail-quota:global` gives the last free place to one sender only.

Limits of the count: outbox rows are purged 30 days after they were created, and a row can go earlier with an erased
lead. The month's count can therefore be **too low**: a mail that waited ten days and left on the 1st is no longer counted
after about the 20th. So no month limit without REQUEST 2. Two smaller gaps for every period: an operator's release
(`mail-recovery.md`) clears the marker and the attempts, so up to 5 mails that may have left are no longer counted; and
a mail marked in the last seconds of a period may reach the provider in the next one. Set the limits with some margin.

## REQUEST 1: owner of `mail.ts` and `mail-types.ts`

Without it the switch changes only the intake. Import `lockMailQuota`, `readMailRoom` (`mail-admission`) and
`activeMailQuota`, `type ActiveMailQuota` (`mail-quota`). In `drainOutbox`, right after `BEGIN_BOUNDED` and before the claim:

```ts
const quota = activeMailQuota(); // once per run, before the loop
// per row:
let open: string[] = deliverable;
let waiting: string[] = [];
if (quota) {
  await lockMailQuota(queries);
  const room = await readMailRoom(queries, quota);
  open = deliverable.filter((type) => room.freeAt(type === "lead_internal_route" ? "note" : "verification") === null);
  waiting = room.recipientFull;
}
// claim parameters: $2 = [...handled, ...waiting], $3 = open; the SQL stays as it is
```

In `sendLeadDigest`, which must be given `quota` as a new argument, after the interval check and before the rows are selected:

```ts
if (quota) {
  await lockMailQuota(queries);
  if ((await readMailRoom(queries, quota)).freeAt("summary") !== null) { await queries.query("COMMIT"); return; }
}
```

The lock is held until `commitMarkerAndLock` commits. Without a quota no statement is added, so
`tests/mail-budget.test.ts` stays as it is. Also wanted: `quotaState` (`off`, `unknown`, `broken`, `active`) and
`quotaWaiting` in `DrainResult`, and a warning line in the summary when a limit is full (today it would name no cause). `tests/mail-quota.test.ts` runs the real
drain with the claim part of this change; the summary part is not tested there.

## REQUEST 2: migration writer (after YL-065b and YL-061g)

An exact month needs a count that outlives the outbox rows. No personal data:

- Table `mail_quota_hours`: `hour timestamptz PRIMARY KEY` (start of the hour; whole hours fit both time zones),
  `verification int NOT NULL DEFAULT 0 CHECK (verification >= 0)`, `staff int NOT NULL DEFAULT 0 CHECK (staff >= 0)`.
- Rights: mail role SELECT, INSERT, UPDATE; intake role SELECT; purge role SELECT, DELETE. Row level security with one
  policy per role, as for the other tables. No other index.
- Purge: rows older than 62 days.
- Code after it: add 1 in the commit that sets the marker; take it off in the hour of that marker when the send was
  clearly refused or never started. An operator's release takes nothing off. `readMailRoom` then sums this table instead
  of the outbox; the recipient limit keeps reading the outbox.
- Counting runs always, also with the switch off. A month limit may be set only after one full counted month, or after
  the provider's own figure for the running month was entered; otherwise the month looks free although it is not.

## REQUEST 3: owners of the other files

- `data-requests.ts`, purge: a fixed log line, without personal data, when a purged request never got its verification
  mail (`verification_sent_at IS NULL` and still `pending`).
- `src/app/api/data-request/route.ts`: a refusal for the quota is logged as "storage ceiling reached" and answered with
  `Retry-After: 3600`. It needs its own reason, and no promise of one hour.
- `.env.example`: the seven variables above, all empty.
