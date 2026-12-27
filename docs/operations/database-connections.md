# Database connections of the site (YL-092)

Code: `src/server/database-scope.ts`, `src/server/db.ts`. Tests: `tests/database-scope.test.ts`,
`tests/database-scope-worker.test.ts` (in the Workers runtime), `tests/db-pool-unit.test.ts`, `tests/connect-within-db.test.ts`.

## The rule

| Runtime | A connection lives |
|---|---|
| Worker | as long as the request, timer run or work behind an answer that opened it |
| Node (`next start`, scripts, tests) | in a pool of its role, shared by all requests |

Cloudflare ties every socket to the request that opened it; another request cannot use it. So each route that
reaches the database is wrapped in `withDatabase`, and work given to `after` gets a wrapper of its own. Inside it each role has
one connection, opened at the first use and closed at the end, also after an error. Outside it `getPool` refuses on the
Worker. A new route without the wrapper is red in `tests/database-scope.test.ts`.

**Counting has a login of its own** (role `tally`, `YULA_TALLY_DATABASE_URL`, migration `0027`), used through `src/server/tally.ts` only. The login of the
forms has no right to count. Without that address, or with one that is not a login of its own, `/api/events` and `/api/field-speed` answer 503
`no_counting_login` and the log says why once per server; the site and the forms do not look at it.

The rest is the same on both: one access per role, the schema check, a verified certificate, one transaction on one connection.

## How many connections

On the Worker a request that uses the database holds one connection per role for as long as it runs, so the number open
at once = requests per second x seconds each. The database's own limit is the ceiling; beyond it a login is refused, the
form answers 503 and the browser keeps what was typed. There is no queue in between.
PostgreSQL calls the limit of a login approximate: of two connections that ask for the last place in the same instant it may refuse
both. The place is free then, and the next connection gets it.

Read at the providers on 2026-12-24, not tried on an account:

| | Connections |
|---|---|
| Supabase, Free and the smallest paid size | 60 direct, some of them used by the provider itself |
| Cloudflare, per request | 6 open at once |
| Hyperdrive, Workers Free | about 20 to the database per configuration, 100,000 queries a day |
| Hyperdrive, Workers Paid | up to 1,500 per configuration, the number is a setting; queries not limited |

A direct connection from a Worker needs a server certificate of a public authority, and we never switch that check off.
Supabase signs with an authority of its own, and its direct address answers on IPv6 only. For that provider the way
is Hyperdrive, which takes the authority's certificate as an upload and keeps a shared pool in front of the database.

## When connecting takes long

Connecting has a limit of its own (`src/server/connect-within.ts`), apart from the limit of the statements that follow (1.25 s for the proof
of work and for each count of the request gate, 1 s for each question of a message).

| Runtime | The proof of work, the request gate and a message wait for their connection | A connection that arrives later |
|---|---|---|
| Worker | 3 s, once per request | ends with the request, it can serve nobody else |
| Node | 1.25 s (a message without the steps before it: 1 s) | goes back to the pool unused; a form within the next 10 s takes it, then the pool closes it |

Past the limit the visitor gets the usual 503 and nothing was stored or counted. In the proof and the gate a connection is destroyed when a statement of
ours failed or was still under way. The pool itself gives up connecting after 5 s; a data request without the two steps before it waits that long. Tests: `tests/connect-within-db.test.ts`, and for the Worker `tests/database-scope-worker.test.ts`. A message
without the two steps before it (`acquireLeadClient` in `leads.ts`) and the mail run (`acquireClient` in `mail-budget.ts`) keep a late connection too.

**The mail run waits up to 5 s**, on both runtimes, because nobody waits in front of it. That time is part of the run, which stays as long as it was:

| | At most |
|---|---|
| the run, connecting included | 20 s |
| giving the lease back | 2 s |
| closing the connection, on the Worker (`CLOSE_LIMIT_MS`) | 1 s |
| together | 23 s |
| the timers that call it give up (`workers/mail-trigger`, `mail-drain.yml`) | 25 s |

A mail is started only while 13 s of the run are left (18 s without its reserve for the end). So with quick statements mails leave as long as connecting takes less than
about 4.5 s. Between that and 5 s the run connects but starts no mail; past 5 s it ends. Both answer 503 and the mails stay in the queue
(`mail-recovery.md`, step 2). Two runs without time for a mail still answer 200 with `budgetExhausted`: one whose statements were slow too, and one with
nothing but the daily summary waiting. The alarm sees them by the age of the mails (30 minutes, 26 hours). The provider's report (`/api/mail/events`) still waits 1 s. Test: `tests/mail-drain-connect.test.ts`.

## Who may use one without a proof

A form is sent with a proof of work, a run of ours with a secret. Three requests have neither, so each kind has places of its own
(`src/server/places.ts`), four at the same moment in one server (two for the counts), so that one server keeps the rest of its connections for the forms:

| Request | Before the database | Waits for a place | Finds none |
|---|---|---|---|
| the link of a data request | the seal in the link; then 30 a minute for the same link | 3 s | 503, the page offers to try again |
| a counted visit, a speed value | the visitor's yes, the closed list, 30 a minute for an address | 1 s, both share the places | 503, not counted; the visitor sees nothing |
| a delivery message of the mail provider | its size, and its signature | 1 s | 503, the provider sends it again |

A link holds its token, its end and a seal made with the key of the row (`sealDataRequestLink` in `data-request-seal.ts`). What is not sealed with our current
or previous key, or is past its end, is answered "not confirmed" without the database, in the words an unknown one gets. The row alone still decides about a sealed one.

- The end in the link is 25 hours after the last moment at which the mail could leave. The 24 hours a person has are counted in the row.
- The previous key stays in place until no mail waits with it **and** 24 hours have passed since the last one left. A leaked key goes at once: card
  [Key leaked](cards/key-leaked.md).
- A version of the site older than this one neither makes nor takes such a link. Once a link is mailed, do not go back behind it.
- Who waits comes in in the order of coming. Without that order one visitor could be overtaken until the time was up, while the database was fast.
- Places are counted in one server; Cloudflare may run several, and all share the limit of the login. The number for the whole site is therefore the limit of the
  login: 8 connections for `tally` (`prepare-empty-target.sql`; `0027` refuses more than 10), or the limit of its Hyperdrive configuration. When it is reached a visit
  is not counted, and that server leaves the database alone for 2 seconds. How several servers full of made-up visits meet the forms: `tests/tally-servers-db.test.ts`.
- The links use the login of the forms, so for them the places hold per server only; what is not sealed by us never gets that far.
- A form that gave up leaves the database too: `BEGIN` carries the time it waits for one answer (1 s a message, 3 s a data request), and
  PostgreSQL ends the question then, so the connection is free for the next one.

A new request without proof or secret needs a kind here (`tests/places.test.ts`).

## Several questions in one trip

All forms share one lock, because the places of a day are counted over all senders. While one form holds it the others wait, so
the time under it counts for each of them. A form therefore asks in three trips (`src/server/together.ts`):

1. `BEGIN` and what needs no lock: which columns and tables exist.
2. The lock, and in the same trip all that is read under it. PostgreSQL answers in order and each question sees what is stored
   at its own start, so nothing is read before the lock is there.
3. The rows and the `COMMIT`.

The lock is held for about one way to the database and back, not for one per question. `pg` can send several questions without waiting
(`pipeline`, on for the role `intake`); on the Worker all that is written in one turn leaves as one piece (`sendTogether` in `db.ts`).

- A question cannot use an answer of the same trip.
- If the database refuses a row, it turns the `COMMIT` sent with it into a `ROLLBACK`: nothing is stored, unless a savepoint between
  them healed the refusal. So a data request goes by the answer to the `COMMIT` alone. If that answer is missing or an error,
  nobody knows, and the form says so.
- A form that falls silent while it holds the lock is ended by the database after 5 s (`beginWithin`).
- What the lock protects is held by `tests/forms-at-once-db.test.ts`: read nothing before the lock that decides about a place.

**Through Hyperdrive each question waits for the last one.** Cloudflare's documents do not say whether several at once pass (read
2026-12-25). It is to be tried on the candidate with its real configuration; if it passes, `pipeline: !hyperdrive` in `makePool` becomes
`pipeline: true`. Until then the Worker has to run close to the database, and each question under the lock counts: a message asks 5
there, the lock and the `COMMIT` included, a data request 10. `tests/forms-at-once-db.test.ts` holds both numbers.

## Where the Worker runs

`"placement": { "region": "<cloud>:<region of the database>" }` in the Worker's configuration lets it run next to the database. It counts for
requests that run code; ready pages and files still come from the place nearest to the visitor. Cloudflare on Hyperdrive: "Each query adds
round-trip latency: 20-30ms from a distant region, or 1-3ms when placed nearby" (read 2026-12-25). It belongs into the same change as the ids of Hyperdrive.
`checkConfig` accepts it in the production file only, in exactly this form (`aws`, `gcp` or `azure`); whether the region is that of the database is compared by a person.
`cloudflare-proof.mjs production` knows the names of the ways to the database once this file holds them.

## Through Hyperdrive: prepared, switched off

Off means: no binding in `wrangler.production.jsonc`, and the role's address is an ordinary one. To switch it on:

1. In the database, as its admin and not as its owner (the step `role-paths`), for each of the three roles:
   `ALTER ROLE <role> SET search_path = <schema>`. Hyperdrive's documents do
   not say that the startup option we send otherwise reaches the database. The order counts: a connection Hyperdrive already holds keeps the
   old path, and the check below asks only one of them. So a role whose path changes later gets a new configuration, not the old one.
2. In Cloudflare one configuration per role, `intake`, `mail` and, before counting is switched on, `tally`, for the site's Worker never the purge or count role (the Worker
   `yulalab-purge` has a configuration of its own): direct address of the database (not the
   provider's pooler), **caching off** (`--caching-disabled`; it is on by default, and some of our SELECTs change rows),
   `verify-full` with the provider's certificate. The certificate takes two steps on Cloudflare's page "TLS/SSL certificates for Hyperdrive":
   the upload, and the second one that switches it on for the configuration. Connection limit 15 for `intake`, 5 for `mail` and 5 for `tally`; 5 is the
   smallest number Cloudflare takes, and it may go over the limit for a moment.
3. In `wrangler.production.jsonc`, by a reviewed change: `hyperdrive` with `YULA_INTAKE_HYPERDRIVE` and `YULA_MAIL_HYPERDRIVE`, each with its
   own id; `YULA_TALLY_HYPERDRIVE` with a third id only once counting has its login. `checkConfig` accepts exactly the two or the three.
4. The secrets `YULA_INTAKE_DATABASE_URL` and `YULA_MAIL_DATABASE_URL` (and `YULA_TALLY_DATABASE_URL`) become `postgres://<role>@hyperdrive.invalid/<database>`: no
   password, only the name of the role. That host exists nowhere, so the address opens nothing by itself.

On every new connection of a request, before any statement of ours, the code asks the database for its login, its name, `search_path` and encryption.
A wrong answer stops it: `database behind Hyperdrive refused: login`, `database`, `schema` or `encryption` in the log, 503 for the visitor.
It does not see whether caching is off or whether the certificate was verified: both are read in Cloudflare's panel. With the bindings
in place but ordinary addresses in the secrets the site connects directly, as if Hyperdrive were off: step 4 belongs to step 3.

What our code needs of a pooler in transaction mode, and has: `SET LOCAL` and `set_config(..., true)` inside a transaction,
`pg_advisory_xact_lock` and `pg_try_advisory_xact_lock`. Hyperdrive names all of them as supported ("Connection pooling", read
2026-12-24); locks of a session, `LISTEN` and `PREPARE` it does not. Our code uses no session lock, no `LISTEN`, no named prepared statement and no
session `SET`. Tried with wrangler's local stand-in, which passes a connection through and pools nothing. **Not tried: a real Hyperdrive.**
