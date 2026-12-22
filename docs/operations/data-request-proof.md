# What stays of a handled data request (YL-063)

Code, one migration (`0025_data_request_proofs.sql`) and tests. This page describes what the code does; it says nothing
about where the migration is applied or which switch is on.

## Three values, three years

When a data request is closed, the database writes one row into `data_request_proofs`:

| Field | Value |
|---|---|
| `request_number` | the number (id) of the request |
| `closed_on` | the day it was closed, UTC, without the time |
| `result` | one word: `fulfilled`, `partly_fulfilled`, `nothing_held`, `refused`, or `not_stated` |

No name, no address, no text, no kind of request, no product, no staff id, and no hash of any of them. There is no field
for a remark, and the database refuses any other word. The request itself, its mail rows and everything else keep their own, shorter
periods (`data-recipients-and-periods.md`).

A request that is never closed leaves nothing: not confirmed, expired, or deleted open after 90 days. A request closed
before the migration was applied leaves nothing either.

## Stating the result

`POST /api/data-request/complete` (`data-request-completion.md`) takes one more field, `result`: `"fulfilled"`,
`"partly_fulfilled"`, `"nothing_held"` or `"refused"`. Always send it. Without it the request is closed as before and the
proof says `not_stated`; a proof cannot be changed afterwards. With it the answer has one more value, `proof`: `true` when
the row was written, `false` when nothing was closed or the table does not exist yet.

The row is written by a trigger in the same transaction, so there is never a closed request without its proof or the
other way round, whichever way it is closed. Whoever closes one by hand in SQL states the result in the same transaction:
`SELECT set_config('yulalab.request_result', 'fulfilled', true);`.

## The deletion

Three years after `closed_on`, to the day (a 29 February ends on a 28 February), the row is due. The daily run `/api/purge`
deletes it in a step of its own and answers with the number only (`requestProofs`; `null` when the table does not exist; a failure is
`request-proofs` in `failed`). It hangs on the same switch as the rest, `YULA_PURGE_ENABLED`, off by default. The function
`purge_expired()` and the counting view know the table as the target `data_request_proofs`. The database itself refuses to
delete a younger row, whatever the caller asks.

## Reading a proof

No login can read the number or the result, and the table owner sees no row either. To answer "was request X handled?",
as the table owner, in one transaction that is taken back:

```sql
BEGIN;
SET LOCAL lock_timeout = '400ms';
ALTER TABLE data_request_proofs NO FORCE ROW LEVEL SECURITY;
SELECT closed_on, result FROM data_request_proofs WHERE request_number = '<number>';
ROLLBACK;
```

End it with `ROLLBACK` at once: until then no request can be closed.

## Limits

- Until the request itself is deleted, its number is in both tables, so the proof still belongs to a person for that time.
  After that the number leads to nothing in the database. An encrypted backup made before keeps the request until the
  backup is deleted.
- Outside the database the number may live longer: in the note to ourselves (`staff-notice.md`) and in anything written to the
  person. Keep no list that ties a number to a name.
- The number proves something only to somebody who names it.
- After a restore from an older backup the proofs written since that backup are lost. A request that is open again in the
  restored data although its proof exists keeps the first proof when it is closed again: the old day and word stay, and
  `proof` in the answer is `true` for that old row.

## Order and way back

Apply it before the first request is closed: a request closed earlier never gets a proof. `0025` needs `0022`. `0023` and `0024` may be there or not, before or after it: the trigger writes the row whether the function
`complete_data_request()` or the older statement closes the request. The site may run with the old or the new code before, during and after. It locks
`data_requests` for a moment and stops after 400 ms with nothing changed if it cannot; run it again. The way back is in the header of the file; it discards the proofs.
