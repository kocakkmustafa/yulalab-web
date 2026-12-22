# Deletion timer (YL-045)

Prepared, closed. Automatic deletion of live data starts only on the founder's own word; deleted rows do not come back.

| | Primary | Reserve |
|---|---|---|
| What | Cloudflare Worker `yulalab-purge` (`workers/purge/`) | `.github/workflows/purge-db.yml`, by hand |
| When | daily, `0 1 * * *` (01:00 UTC, 04:00 in Istanbul) | one run at a time, each approved by the founder |
| Does | the steps of `GET /api/purge`, inside itself | `purge_expired()` in the database |
| Watched by | its cron events; [`purge-count.md`](purge-count.md) counts what is due without deleting | the run in the Actions list |

**Why a Worker of its own.** The access that may delete (`YULA_PURGE_DATABASE_URL`) must not lie in the public site Worker. This
one has no address and no request handler, so nothing can call it from outside, and it holds no other access. It bundles the
route's code (`src/app/api/purge/route.ts`) instead of calling the site: same steps, same switch, and no shared secret exists that
could be stolen to start a deletion. `/api/purge` on the site stays closed: without `CRON_SECRET` it answers 401 to everybody.

A step added to the route reaches this Worker with **its** next deploy, not with the site's. Deploy both from the same commit.

| Name | Kind | Meaning |
|---|---|---|
| `YULA_PURGE_ENABLED` | variable, dashboard | exactly `1` = on; anything else = off. Only the founder sets it |
| `YULA_PURGE_DATABASE_URL` | secret | the deletion role's access, nothing else |
| `YULA_DATABASE_SCHEMA` | secret (so that it survives a deploy) | schema of the tables |

## Prepare it (step 5 of [`cut-over.md`](cut-over.md))

1. `pnpm exec wrangler deploy --config workers/purge/wrangler.jsonc`. The output lists the schedule and no address.
2. Enter `YULA_DATABASE_SCHEMA`. Leave the other two out.
3. After the next 01:00 UTC its log says `purge skipped: purge disabled`.

## Open it (only after the founder's written word for exactly this)

1. A fresh backup exists and was opened once. All migrations are applied; [`purge-count.md`](purge-count.md): the job is green, and the script shows how many rows per table are due and how old they are.
2. The founder enters `YULA_PURGE_DATABASE_URL`, then `YULA_PURGE_ENABLED`=`1`.
3. The same change turns the row `purge YULA_PURGE_ENABLED` in `scripts/ops/cut-over-list.mjs` to `on` and takes the line "the deletion timer is
   open without the founder's word" out of `contradictions` in `cut-over-check.mjs`; until then the check stays red. That commit is the
   record of the word.
4. After the next run: `purge: 200`, the line `request gate purge: {...}`, and a second count with nothing due.

`purge: 503` and a failed invocation: a step failed, or the access or the schema is missing. The log names the step and the class of the
error, never a row. The other steps have run. Cloudflare does not repeat a failed run; the next day's run takes what is left.

## Close it

Set `YULA_PURGE_ENABLED` to `0`. At once and for sure: delete the secret `YULA_PURGE_DATABASE_URL`. Neither brings a row back.

## Proven and not proven

`tests/purge-worker.test.ts` runs the bundled Worker in the Workers runtime against PostgreSQL: closed it deletes nothing, open only
what is due. Not proven: the encrypted connection from Cloudflare to a hosted database, whose certificate must come from a
public authority or the run ends with 503, and the processor time of a large first run on the plan in use.
