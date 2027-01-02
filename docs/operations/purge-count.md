# Counting what is past its period (YL-074)

Before anything is deleted, somebody has to know how many rows a deletion would take and how old they are. The count answers that and
can change nothing. It has two parts, because the runs of a public repository are public:

| | The job | The script |
| --- | --- | --- |
| Start | Actions, "Check that expired data can be counted (manual, read-only)" (`purge-count.yml`) | `pnpm exec tsx scripts/ops/purge-count-report.ts` on an own machine |
| Answers | can every table with a period be counted? | how many rows are due, how old, how spread |
| Shows | one word per table, **never a number** | the numbers, no row, no address, no exact time |
| Needs | secret `YULA_COUNT_DATABASE_URL`, variable `YULA_DATABASE_SCHEMA` | the same two in the terminal. The same address for both: it begins with `postgres://` or `postgresql://` and holds no question mark and nothing after one (a question mark inside the password is written `%3F`). Each checks the server by itself |

Both need all migrations up to `0026`; `0027` changes nothing here. Both use the count role: it reads numbers from views, no table, and can
change nothing (`empty-target-accesses.md`, section 3).

## Three answers that are not the same

| Word | Meaning | Job and script |
| --- | --- | --- |
| `readable`, with 0 in the script | the table was read completely, nothing is due | green, a number |
| `not readable` | the table is there, but the count does not see its rows. Without this check it would look like 0 | red, no number at all |
| `missing` | the table is not in this schema: a migration is missing or it is the wrong schema | red, no number at all |

`db/operations/read-count-visibility.sql` finds the word from the catalog, not from the rows: who reads the table through the views, the right
on each column they use, the row rules, both views. A target that stands in only one of the two views is `not readable` too: a migration
was run again without the later one that adds the target; run that one again. After a wanted rollback of the later one (its table is gone),
the count view still names the target and the count stays red until a small migration takes the name out; never run `0010` again for that.
No answer (also: no such schema), an unknown word or a total that is not the sum of its steps is red too.

## Run the script

The address is a secret: it is typed hidden, never into a command, a chat or a note. An address that turns the encryption or the check of
the server off (`sslmode=disable`, `no-verify`, ...) is refused, except for a database on the same machine.

```
read -rs YULA_COUNT_DATABASE_URL; export YULA_COUNT_DATABASE_URL
export YULA_DATABASE_SCHEMA=<schema>
pnpm exec tsx scripts/ops/purge-count-report.ts
unset YULA_COUNT_DATABASE_URL
```

A provider with a certificate authority of its own: put `NODE_EXTRA_CA_CERTS=<full path of its certificate file>` before `pnpm exec` in the third line. The same goes
for `visit-report.ts` and `field-speed-report.ts`. The check stays on; a certificate that does not fit is refused.

It stops with exit 1 and "this is not a zero" when it has no complete answer. The numbers do not go into this repository, an issue or a log.

## Read the result

- **due**: the rows a deletion would take at this moment, the same number as `purge_expired(true)`.
- **oldest** and the steps (today, 1-6, 7-29, 30-89, 90-364, 365 and more): whole days since the period **ended**, not since the row was
  written. Days change at midnight UTC.
- **no date**: rows that never fall due because they carry no date. They are not in "due" and no deletion takes them.
- `data_requests_expired` is closed, not deleted: the old confirmation link ends, the request stays until its own date. The same request can
  stand in `data_requests_deleted` as well, so the script leaves this line out of its total.
- Consents go with their message and mails with their request; they are not counted on a line of their own.
- A count of 1 still shows on which day that one row fell due. It names nobody.

The result is a moment: a run a day later can show more. Count again right before a deletion.

## A new table with a period

A target added to `purge_due_schedule` and `purge_pending_counts` appears in both parts without a change here. Add its table to the list at
the top of `read-count-visibility.sql` as well: only then is it called `missing` when it is not there at all.
