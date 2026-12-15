# Health and version endpoints (WEB-182)

| Endpoint | Auth | Touches | Answer |
| --- | --- | --- | --- |
| `GET /api/health` | none | nothing (no database, secret or network) | `200 {"ok":true,"sha":<40-hex or null>}`, `Cache-Control: no-store` |
| `GET /api/health/deep` | `Authorization: Bearer <YULA_HEALTH_SECRET>` | one `SELECT 1` on the `intake` pool, 3 s timeout | `200 {"ok":true,"status":"ok"}`; `401` wrong or missing secret; `503` `disabled` (secret unset) or `db_unavailable` |
| `GET /version.json` | none | nothing; static, built at build time | `{"sha":<40-hex or null>,"builtAt":<ISO time>}` |

- `sha` comes from `buildSha()` in `src/server/platform.ts`; `null` when the provider exposes no commit.
- Env name: `YULA_HEALTH_SECRET`. It is its own secret: the deep endpoint never reads the cron or purge-role values, and `/api/purge` refuses the health secret.
- Bodies are fixed words only: no error text, no addresses, no secret values.
- Middleware is unchanged: its matcher already skips `/api/*` and dotted paths such as `/version.json`.
- Founder step: entering `YULA_HEALTH_SECRET` in the host is part of YENİ-21. Until it is set, the deep endpoint answers 503 `disabled`.
