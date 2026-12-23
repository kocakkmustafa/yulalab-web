# Purge kill switch (WEB-162)

Live deletion is off by default. `GET /api/purge` and the Netlify scheduled
function `purge-daily` do nothing unless the server-side variable
`YULA_PURGE_ENABLED` is exactly `1`. Unset, empty, `true`, `0`, ` 1` and every
other value mean off, regardless of `CRON_SECRET` or the database role URLs.

- Off: `/api/purge` checks the bearer secret first (wrong or missing: 401, no
  hint about the switch), then answers 503 `{"purged":null,"reason":"purge_disabled"}`
  before any storage check, opens no database connection and deletes no row.
  `purge-daily` logs `skipped: purge disabled` and never calls the route.
- On: behaviour is unchanged, except that `purge-daily` with `CRON_SECRET` or `URL`
  missing sends no request and answers 500 `misconfigured` (the log names only the
  missing variable). While off, the answer stays 200 whatever is missing.
- After the move to Cloudflare the daily caller is the Worker `workers/purge`, which reads the same switch from its own
  settings ([`operations/purge-timer.md`](operations/purge-timer.md)); it is prepared and closed.
- Turning it on needs the founder's explicit word (irreversible deletion on live
  data). The variable name is listed, without a value, in `.env.example`.

## Outside the switch

`YULA_PURGE_ENABLED` guards only `GET /api/purge` and `purge-daily`. These
paths delete data and do not read it (checked against the source on `main`):

- `.github/workflows/purge-db.yml` (manual). Trigger is `workflow_dispatch`
  only: no schedule, no push, no pull request. `dry_run` defaults to `true`; a
  real run needs `dry_run=false` and the `confirm` input set to `purge-expired`.
  It ends green without doing anything when the secret
  `YULA_PURGE_DATABASE_URL` is not set. Otherwise it calls `purge_expired()` on
  the database directly (`psql`), without the website and without
  reading `YULA_PURGE_ENABLED`. It shows words only, never a count: its log is public. Since WEB-177 the job is bound to
  the GitHub environment `purge-prod` (`environment: purge-prod`): the founder is
  the required reviewer and only `main` may deploy to it, so every run (even one
  that would end "skipped") waits for the founder's approval and cannot run from
  another branch. The secret is entered only as a `purge-prod` environment
  secret, not a repository secret. `tests/purge-db-workflow.test.ts` keeps the
  line in place.
- `.github/workflows/purge-count.yml` is read-only: it says per table whether
  what is due can be counted, without a number, with a role that cannot delete
  (secret `YULA_COUNT_DATABASE_URL`). Nothing to switch. The numbers:
  [`operations/purge-count.md`](operations/purge-count.md).
- Mail drain (`/api/mail`, `mail-drain`, `src/server/mail.ts`) maintains its own
  queue. `drainOutbox` deletes an `event_outbox` row whose recipient cannot be
  resolved, and a verification mail whose request is not waiting any more;
  `sendLeadDigest` deletes deferred internal lead notes whose lead was erased. It never deletes lead or request data itself.
- The request gate (`src/server/request-gate.ts`, active only when
  `REQUEST_GATE_ENABLED` is `1`) deletes expired `request_gate_buckets` rows
  and the `request_gate_salts` rows of the days before yesterday, as a best-effort
  sweep when a request opens a window (`sweepSql`).
