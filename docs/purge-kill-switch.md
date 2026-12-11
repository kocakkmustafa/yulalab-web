# Purge kill switch (WEB-162)

Live deletion is off by default. `GET /api/purge` and the Netlify scheduled
function `purge-daily` do nothing unless the server-side variable
`YULA_PURGE_ENABLED` is exactly `1`. Unset, empty, `true`, `0`, ` 1` and every
other value mean off, regardless of `CRON_SECRET` or the database role URLs.

- Off: `/api/purge` checks the bearer secret first (wrong or missing: 401, no
  hint about the switch), then answers 503 `{"purged":null,"reason":"purge_disabled"}`
  before any storage check, opens no database connection and deletes no row.
  `purge-daily` logs `skipped: purge disabled` and never calls the route.
- On: behaviour is unchanged.
- Turning it on needs the founder's explicit word (irreversible deletion on live
  data). The variable name is listed, without a value, in `.env.example`.
- Not covered: `/api/mail` and `mail-drain` (they only drop a queue row with no
  resolvable recipient) and the `vercel.json` crons.
