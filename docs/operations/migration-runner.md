# Migration runner (WEB-183)

`scripts/db/migrate.mjs` applies `db/migrations/*.sql` in the order of `db/operations/migration-order.json` and keeps a ledger.
It uses the existing `pg` dependency. **`apply` and `baseline` write to a test database only.** There is no live mode and no
live dry run; the live read-only plan needs the migration database address in Actions (YENI-24) and is a separate step.
The runbook (`docs/operations/runbook.md`) is unchanged.

## Ledger

`db/operations/migration-ledger.sql` creates `yulalab_migration_runner_ledger (name, sha256, applied_at, mode)` in the target
schema, from the runner's own bootstrap. It is not a numbered migration (`0011` belongs to WEB-061 d1, `0012` to WEB-064).
`mode` is `applied` (the runner ran the file) or `baseline` (a person proved it was applied earlier). The existing
`yulalab_migration_ledger` of 0004 is a different table and is not touched.

## Modes

| Command | What it does |
| --- | --- |
| `plan` | `BEGIN READ ONLY; ... ROLLBACK;` only. Lists each file as `applied`, `baseline`, `pending` or `skipped`, and prints every stop reason. Creates nothing. |
| `apply` | One atomic transaction per file: settings, the file, its ledger row, `COMMIT`. A file's own top-level `BEGIN;`/`COMMIT;` pair (0004_studio, 0005, 0006, 0007) is removed so the runner owns the transaction; any other count stops the run. |
| `baseline --files a.sql,b.sql --confirm-applied-by-human` | Writes `baseline` rows with the file's current digest. The proof that the files are applied is the human's; the runner checks nothing against the database. |

Exit codes: `0` clean, `1` stopped, `2` refused (target or address), `3` usage or configuration.

## Stops (exit 1)

- digest mismatch: a recorded file's bytes changed (`ozet-uyusmazligi`);
- a ledger row for a file that is not in the order file (`belirsiz`);
- a gap: an unrecorded file whose successor in the order is recorded (`bosluk`);
- a SQL error (that file's transaction is rolled back; earlier files stay recorded).

`0004_studio_qualified_event.sql` carries `"runner": "skip-after-0006"` in the order file. Once `0005_*` or `0006_*` is recorded
and it is not, the runner reports `skipped` and never runs it (it would narrow `attributions_event_name_check`). It is not a gap.

## Configuration (environment)

`MIGRATION_DATABASE_URL`; `YULA_MIGRATE_TARGET=test` (required for `apply`/`baseline`, and the address must be loopback or a unix socket);
`YULA_MIGRATE_SCHEMA` (default `public`); `YULA_MIGRATE_INTAKE_ROLE`, `_MAIL_ROLE`, `_PURGE_ROLE`, `_COUNT_ROLE`, `_VIEW_OWNER_ROLE`
(passed to the files as `yulalab.*` settings, as the `apply-*.sql` wrappers do). Test only: `YULA_MIGRATE_ORDER_FILE`, `YULA_MIGRATE_MIGRATIONS_DIR`.
The runner connects as the table-owning migration role; 0008/0010 additionally need that role to hold ADMIN (no SET, no INHERIT) on the view owner, the founder's set-up described in the `apply-0008`/`apply-0010` headers.

## Address gate (WEB-196)

The gate (`parseTarget` + `writeGuard`) parses the URL once and the driver is given exactly those fields (`host`, `port`, `user`,
`password`, `database`, `ssl`, `application_name`); the raw string is never handed to `pg`. Accepted hosts: `localhost`, `::1`,
a real IPv4 in `127.0.0.0/8` (`127.999.0.1`, `127.1`, `2130706433` are refused), or `?host=/dir` with an empty URL host.
Refused: any other query key (`HOST`, `%68ost`, `service`, `dbname`, `ssl`, `options`, `hostaddr`), a repeated key, a scheme other than
`postgres(ql)://` (e.g. `socket:`), a malformed percent-escape (exit 2), and
`PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE`, `NODE_PG_FORCE_NATIVE` (libpq would read `?service=` and multi-host strings).

**TLS (`?sslmode=`).** `require` and `verify-full` both turn TLS on and verify the server certificate against the system CAs
(`rejectUnauthorized: true`, host name checked; neither is weaker than `require` was on `main`); `disable` turns TLS off and is
accepted for a loopback or socket target only (a non-local target with `disable` exits 2); any other value is refused.
A non-local target (WEB-204) must name `sslmode=require` or `sslmode=verify-full` itself, in `plan` too: a URL without `sslmode`
is refused (exit 2) before any connection. The driver is always given an explicit `ssl` for a named `sslmode`, so an inherited
`PGSSLMODE` cannot weaken it. Only a loopback or socket target with no `sslmode` still passes no `ssl` option (the driver then
follows `PGSSLMODE`).

**Ambient variables (WEB-204).** `PGPORT`, `PGUSER`, `PGDATABASE` and `PGOPTIONS` must be unset in every mode (exit 2, the message
names them). The driver would fill any field the URL omits from them and the gate does not inspect them; refusing (not ignoring)
keeps the connected target exactly the URL, and `PGOPTIONS` cannot inject session settings. Put port, user and database in the URL.

**Credentials (WEB-233).** A non-local target (`plan` included) must carry both a user name and a password in the URL (exit 2 otherwise,
before any connection): without them the driver falls back to `USER`, `PGPASSWORD` and `PGPASSFILE`. So for a remote target the address,
port, user, password, database and TLS all come from the URL and nothing else. A loopback or socket target is the one exception to
"only from the URL": an omitted user or password there is still filled by the driver (`USER`, `PGPASSWORD`, `PGPASSFILE`), because
peer/trust authentication on a local test cluster has no password to write. The driver also reads settings that are not target fields
(`PGAPPNAME`, `PGCLIENT_ENCODING`, `PGSSLNEGOTIATION`, `PGREPLICATION`, `PGBINARY`, ...); they cannot change where or as
whom the runner connects and are not inspected.

**Trusted CAs (WEB-233).** These can widen the certificate authorities Node trusts, so for a non-local target (`plan` included) they must be
unset (exit 2, the message names them): `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_OPTIONS` (any
value: it can carry `--tls-*` flags), and the CLI flags `--use-openssl-ca` and `--use-system-ca` on the runner's own command line.
`--use-bundled-ca` narrows the set and is not refused. The runner refuses instead of warning because a warning cannot be seen in a CI log
nobody reads and the whole point of `sslmode=verify-full` is that the check means what it says. A loopback or socket target is not affected.

The tests in `tests/migration-runner.test.ts` run the runner with these eleven variables removed from its environment: `PGUSER`, `PGPORT`, `PGHOST`, `PGPASSWORD`, `PGPASSFILE`,
`PGSSLMODE`, `PGDATABASE`, `PGOPTIONS`, `PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE`; so a developer's shell cannot change what they prove.

**Real handshake (YL-051 b).** `tests/migration-runner-tls.test.ts` generates a throwaway CA, a second CA and server certificates with
`openssl` at test time (nothing committed, the directory is removed) and runs a minimal PostgreSQL TLS front end on loopback. With the
runner's own `ssl` object plus only the test CA: the right CA and a matching name (`localhost`, `127.0.0.1`) pass; a certificate for
another name, a certificate from an untrusted CA, and a `localhost`-only certificate dialled as `127.0.0.1` fail. The spawned runner
(`plan`) with Node's CA list only refuses the test CA; with `NODE_EXTRA_CA_CERTS` set to the test CA on `127.0.0.1` its own default
`connect` reaches the front end with the right certificate and is refused with the `localhost`-only one (after YL-051 a the test passes
`--throwaway-db db`, which a loopback target needs for a CA variable). A refused handshake means the client sent no startup message
in clear; the front end does not record what it received. `pg` sets a TLS server name only for a DNS host; for an IP address Node then checked the
certificate against `localhost`, so the IP itself was never checked. `withHostCheck` binds the identity check to the parsed host and the
runner's default `connect` uses it. The CI PostgreSQL service has no TLS (that would change `ci.yml`); a local run against PostgreSQL 18
with `ssl=on` gave the same results (YL-051 b receipt in the project notes; not repeated in CI). Not covered: an IPv6 (`[::1]`) handshake,
and a socket target with `sslmode=verify-full`, which cannot connect (PostgreSQL offers no TLS on a unix socket).

**Known residual risk: tunnels.** The gate checks the address, not what is behind it. It accepts any loopback port and any absolute
socket directory, so an `ssh -L 127.0.0.1:6543:<live>` forward or a proxy socket (e.g. `/cloudsql/...`) passes as "local" and
`apply`/`baseline` would then write to the remote database. The only defence is that `YULA_MIGRATE_TARGET=test` is set by a person who
knows where the port leads; no port or socket allow-list is enforced (CI uses one fixed local port). Never run the runner with a
forward to a live database open.

`plan` has no address gate (it is `BEGIN READ ONLY`); whether it gets one is decided with the live read-only plan (YENI-24). It does
use the explicit fields and refuses `NODE_PG_FORCE_NATIVE` and unsupported URL parameters.

## Not covered

The `apply-*.sql` wrappers (psql `\ir`, preflight, reference-schema rehearsal of 0001-0004) are not run by this runner; the atomic psql runner stays the path for them.
Live state, the `0005` row count and the role's row visibility are read by `read-live-state.sql` and a separate read-only query, not by this runner.

Tests: `tests/migration-runner.test.ts` (digest, order, mode guards without a database; a full 0001-0010 run against a disposable PostgreSQL).
