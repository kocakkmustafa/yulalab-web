# Mail quotas (YL-062a)

**Off, and not ready to be switched on.** The provider's real plan and quota are unknown (YL-014). No number in this
document, the code or the tests is the provider's. Before the switch may be set: the real numbers, both REQUESTs below,
and a founder decision. Today every mail follows the fixed budgets of `src/server/mail-admission.ts` only.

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
| `MAIL_QUOTA_RECIPIENT_DAY` | verification mails to one address per day | whole number from 1; empty or `unknown` |
| `MAIL_QUOTA_TIME_ZONE` | whose hour, day and month | `UTC` or `Europe/Istanbul`; required with any limit |

- **Unknown** is its own state: such a limit is not enforced and never read as zero or as endless.
- **Broken** (a wrong value, half a statement, or fewer than 5 mails left for the website): nothing of the configuration
  is applied, the fixed budgets stay, and the log names the variables, never their values.
- Periods are calendar periods. Istanbul is UTC+3: the hours change together, day and month three hours earlier than in
  UTC. If the provider counts otherwise (a rolling window, a billing date), this must be changed first.

## When a limit is full

A full limit defers; nothing is marked, no attempt is spent, and the mail leaves when the period ends.

1. **Verification mail of a data request** goes first and may use the whole own part. Its link lives 24 hours **from
   sending**, so waiting does not shorten it.
2. **Single lead note**: staff mail gets 40 % of the own part (as today), and notes stop before the summary does.
3. **Summary**: one place a day, 31 a month, kept inside the staff part (never more than half of it).

Longer than the mail's life:

- A **new data request** that would wait more than 24 hours (a used-up month) is refused with 429 and the contact
  address, and raises the warning mail. A 202 is only for a mail that leaves in about a day. If the whole account limit
  is used up, the warning mail waits too; the route's log line does not.
- An **accepted request** waits up to its 30-day queue life; after that it expires as today, with a log line and a line
  in the summary.
- A **new lead** is always stored (180 days). If its note would wait more than 24 hours it goes into the next summary.
  A note older than 30 days is purged unsent; the lead itself stays.

## What counts

A mail counts from the moment its send marker is committed. A clear refusal clears the marker, so it takes no place. An
uncertain verification mail counts every attempt, like in the fixed budget. A summary is one mail. The lock
`yulalab:mail-quota:global` gives the last free place to one sender only.

Limits of the count: outbox rows are purged 30 days after they were created, and a row can go earlier with an erased
lead. So in the last days of a month the month's count can be **too low**. Hour and day are affected only by an erasure.

## REQUEST 1: owner of `mail.ts` and `mail-types.ts`

Without it the switch changes only the intake. In `drainOutbox`, right after `BEGIN_BOUNDED` and before the claim:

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

In `sendLeadDigest`, after the interval check and before the rows are selected:

```ts
if (quota) {
  await lockMailQuota(queries);
  if ((await readMailRoom(queries, quota)).freeAt("summary") !== null) { await queries.query("COMMIT"); return; }
}
```

The lock is held until `commitMarkerAndLock` commits. Without a quota no statement is added, so
`tests/mail-budget.test.ts` stays as it is. Also wanted: `quotaState` (`off`, `unknown`, `broken`, `active`) and
`quotaWaiting` in `DrainResult`, so that a deferral is visible outside the log. `tests/mail-quota.test.ts` runs the real
drain with the claim part of this change; the summary part is not tested there.

## REQUEST 2: migration writer (after YL-065b and YL-061g)

An exact month needs a count that outlives the outbox rows. No personal data:

- Table `mail_quota_hours`: `hour timestamptz PRIMARY KEY` (start of the hour; whole hours fit both time zones),
  `verification int NOT NULL DEFAULT 0 CHECK (verification >= 0)`, `staff int NOT NULL DEFAULT 0 CHECK (staff >= 0)`.
- Rights: mail role SELECT, INSERT, UPDATE; intake role SELECT; purge role SELECT, DELETE. Row level security with one
  policy per role, as for the other tables. No other index.
- Purge: rows older than 62 days.
- Code after it: add 1 in the commit that sets the marker; take it off in the hour of that marker when the send was
  clearly refused or never started. `readMailRoom` then sums this table instead of the outbox.

Also needed, by the owner of `.env.example`: the seven variables above, all empty.
