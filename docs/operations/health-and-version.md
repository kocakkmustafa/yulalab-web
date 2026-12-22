# Health and version endpoints (WEB-182)

| Endpoint | Auth | Touches | Answer |
| --- | --- | --- | --- |
| `GET /api/health` | none | nothing (no database, secret or network) | `200 {"ok":true,"sha":<40-hex or null>}`, `Cache-Control: no-store` |
| `GET /api/health/deep` | `Authorization: Bearer <YULA_HEALTH_SECRET>` | one `SELECT 1` on the `intake` pool, 3 s timeout | `200 {"ok":true,"status":"ok"}`; `401` wrong or missing secret; `503` `disabled` (secret unset) or `db_unavailable` |
| `GET /api/health/jobs` | `Authorization: Bearer <YULA_HEALTH_SECRET>` | one read-only query on the `mail` pool, 3 s timeout | `200 {"ok":true,"jobs":{"mail":{"waiting","summary","held","lastSent"},"purge":{"on","overdue"}}}`, whole minutes or `null`; `401`; `503` `disabled` or `ages_unavailable` (never "nothing waits"). For the alarm of `docs/operations/job-alarms.md` |
| `GET /version.json` | none | nothing; static, built at build time | `{"sha":<40-hex or null>,"builtAt":<ISO time>}` |

- `sha` comes from `buildSha()` in `src/server/platform.ts`: first `YULA_BUILD_SHA`, which `next.config.mjs` inlines at build from the provider's build variable (`COMMIT_REF` on Netlify, `WORKERS_CI_COMMIT_SHA` on Workers Builds; WEB-182), then the runtime variables; `null` when no full commit SHA is known.
- Env name: `YULA_HEALTH_SECRET`. It is its own secret: neither endpoint reads the cron or purge-role values, and `/api/purge` refuses the health secret.
- Bodies are fixed words only: no error text, no addresses, no secret values.
- Middleware is unchanged: its matcher already skips `/api/*` and dotted paths such as `/version.json`.
- Founder step: entering `YULA_HEALTH_SECRET` in the host is part of YENİ-21. Until it is set, the deep and the jobs endpoint answer 503 `disabled`.
