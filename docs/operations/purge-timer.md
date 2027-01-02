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
| `YULA_PURGE_HYPERDRIVE` | binding, absent | only for the way of the next section |

## Prepare it (step 5 of [`cut-over.md`](cut-over.md))

1. `pnpm exec wrangler deploy --config workers/purge/wrangler.jsonc`. The output lists the schedule and no address.
2. Enter `YULA_DATABASE_SCHEMA`. Leave the other two out.
3. After the next 01:00 UTC its log says `purge skipped: purge disabled`.

## Through Hyperdrive

Only for a provider that signs its database certificate with an authority of its own. A Worker cannot check such a certificate in a direct
connection, and the check is never switched off (an address that asks for it, such as `sslmode=no-verify`, is refused): every run would end with 503. `workers/purge/src/hyperdrive.ts` holds the way. Before "Open it":

1. The deletion role has its schema path: step `role-paths` of `scripts/db/new-database.mjs` ([`empty-target-accesses.md`](empty-target-accesses.md)).
2. The provider's certificate lies at Cloudflare once for the account (`pnpm exec wrangler cert upload certificate-authority --ca-cert <file> --name <name>`; it prints an id). It is a public file with exactly one certificate in it. Cloudflare's page names a second step after the upload, which switches the
   certificate on ("TLS/SSL certificates for Hyperdrive", read 2026-12-25): do it as written there on that day.
3. The founder makes one configuration for the deletion role alone, in Cloudflare's panel, so that the password is typed there and never into a
   command: direct address, caching off, `verify-full` with that certificate, the host word for word the one of the site's own database, limit 5 connections, the lowest Cloudflare takes (read 2026-12-25). The role itself allows 2,
   and one run needs one at a time; a run that is refused for it at the start says `no answer` and deletes nothing; refused later it says `purge: 503`:
   the steps before have deleted what was due, the next day's run takes the rest.
4. By a reviewed change `workers/purge/wrangler.jsonc` gets `"hyperdrive": [{ "binding": "YULA_PURGE_HYPERDRIVE", "id": "<id>" }]`, and the case in
   `tests/purge-worker.test.ts` that says "no binding" names it. Then `pnpm exec wrangler deploy --config workers/purge/wrangler.jsonc`.
5. `YULA_PURGE_DATABASE_URL` becomes `postgres://<deletion role>@hyperdrive.invalid/<database>`: no password, and a host that exists nowhere.

Before anything can be deleted the Worker asks the database for its login, its name, the schema path and encryption. A wrong answer ends the run:
`purge behind Hyperdrive refused:` with `address`, `binding`, `no answer`, `login`, `database`, `schema` or `encryption`. It does not see whether caching is off,
whether the certificate was checked, or **which host** the configuration points at: a second database with the same names (a rehearsal, the old one) gives the
same answers. All three are read in the panel before the binding is deployed. The site Worker never gets this binding.

Way back: an ordinary address in the secret; the binding is then not used. At once and for sure: section "Close it", and delete the configuration.

## Open it (only after the founder's written word for exactly this)

1. A fresh backup exists and was opened once. All migrations are applied; [`purge-count.md`](purge-count.md): the job is green, and the script shows how many rows per table are due and how old they are.
2. The founder enters `YULA_PURGE_DATABASE_URL`, then `YULA_PURGE_ENABLED`=`1`.
3. The same change does all four, and until then the check stays red. That commit is the record of the word.
   - `scripts/ops/cut-over-list.mjs`: the row `purge YULA_PURGE_ENABLED` turns to `on`.
   - `scripts/ops/cut-over-check.mjs`: the line "the deletion timer is open without the founder's word" leaves `contradictions`.
   - `scripts/ops/cut-over-rehearse.mjs`: the two cases "deletion timer open ..." are turned round, never deleted: each says "closed"
     where its name says "open", and sets `onSheet("purge", "YULA_PURGE_ENABLED", "off")`.
   - [`settings.md`](settings.md): the row `YULA_PURGE_ENABLED` turns to `on`.
4. After the next run: `purge: 200`, the line `request gate purge: {...}`, and a second count with nothing due.

`purge: 503` and a failed invocation: a step failed, or the access or the schema is missing, or `purge found no table for:` names a step whose migration is not applied. The log names the step and the class of the
error, never a row. The other steps have run. Cloudflare does not repeat a failed run; the next day's run takes what is left.

## Close it

Set `YULA_PURGE_ENABLED` to `0`. At once and for sure: delete the secret `YULA_PURGE_DATABASE_URL`. Neither brings a row back.

## Proven and not proven

`tests/purge-worker.test.ts` runs the bundled Worker in the Workers runtime against PostgreSQL: closed it deletes nothing, open only
what is due. Also through wrangler's local stand-in for Hyperdrive, which passes a connection through and pools nothing: a wrong path and a way
without encryption are refused, and against a server that speaks TLS the due row goes (run 2026-12-25; GitHub's test server speaks none, there the same
case shows the refusal). Not proven: the encrypted connection from Cloudflare to a hosted database, a real Hyperdrive, and the processor time of a large
first run on the plan in use.
