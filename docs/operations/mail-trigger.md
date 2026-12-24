# Mail trigger: Cloudflare timer first, GitHub as backup (YL-061a)

Founder decision 2026-12-21: one timer on Cloudflare, with GitHub as the backup. Account setup and
secret entry are the founder's steps; everything up to them is in the repository, with the secret fields
left empty.

| | Primary | Backup |
|---|---|---|
| What | Cloudflare Worker `yulalab-mail-trigger` (`workers/mail-trigger/`) | GitHub Actions `.github/workflows/mail-drain.yml` |
| When | every 5 minutes (`*/5 * * * *`) | every 6 hours (`17 */6 * * *`) and by hand (Run workflow) |
| Calls | `GET <origin>/api/mail` with `Authorization: Bearer <MAIL_CRON_SECRET>` | the same |
| Watched by | Cloudflare cron events (Workers & Pages > yulalab-mail-trigger > Logs) | `job-heartbeat.yml` (alarm after 1000 min, about 16.7 h, without a scheduled run) |

Both can fire in the same minute. That is safe once YL-061c is on the site: the drain holds one consumer
lease, a second drain answers `200 {"busy": true}` and sends nothing (`docs/operations/mail-recovery.md`).
**Open the Worker (step 4) only after YL-061c is live on the host and migrations `0014` and `0015` are applied; deploying it closed is harmless.**

The Worker is narrow. It has no request handler, no route, no custom domain and no `workers.dev` URL, so
nothing can call it from outside. It has no database or other binding, no dependency of its own, and it
calls one path of the site; the daily question, once it is on, adds `/api/mail/timers` and GitHub's public run list. It is separate from the site's preview Worker (`wrangler.jsonc` at the repository root).

## Closed until every value is set

The Worker sends nothing unless all three are set; otherwise each run logs `mail-trigger skipped: ...`
and ends without error:

| Name | Kind | Value | Where it is set |
|---|---|---|---|
| `MAIL_CRON_SECRET` | secret | the same value as `MAIL_CRON_SECRET` on the site | `wrangler secret put` (founder) |
| `MAIL_DRAIN_BASE_URL` | variable (text) | the site origin, `https://yulalab.com` (https, no path) | dashboard (founder) |
| `LEADS_ENABLED` | variable (text) | `1` only while the site's forms are open, else `0` or absent | dashboard (founder) |

Two more variables belong to the daily question about GitHub's timers, which is off without them and never stops the mail
run: `TIMER_WATCH_ENABLED` and `TIMER_WATCH_REPOSITORY` (`job-alarms.md`, "The caller outside GitHub").

`workers/mail-trigger/wrangler.jsonc` holds no value at all. It sets `keep_vars: true`, so a later
`wrangler deploy` keeps the dashboard variables instead of wiping them; secrets always survive a deploy.
A set but malformed origin fails the run loudly. The Worker never sends the shared `CRON_SECRET`.
Note: a closed Worker (`skipped`) is not an error, so "forms open but the Worker still closed" does not
alarm; check the log after step 4.

## Founder steps (in order)

Run these from the repository root on the founder's machine. Nothing here was run by a session.

1. **Account.** Log in to the Cloudflare account that will own the Worker:
   `pnpm exec wrangler login` (opens the browser), then check with `pnpm exec wrangler whoami`.
   Cron Triggers are included in the Workers Free plan; 288 runs a day is well under its limits
   (not verified against the account's plan).
2. **Deploy the Worker (still closed).**
   `pnpm exec wrangler deploy --config workers/mail-trigger/wrangler.jsonc`.
   The output must list the schedule `*/5 * * * *` and no route or URL.
3. **Secret.** `pnpm exec wrangler secret put MAIL_CRON_SECRET --config workers/mail-trigger/wrangler.jsonc`,
   then paste the value when asked (it never goes on the command line or into a file).
4. **Open it, only when all of these are true:** the DNS switch to Cloudflare is done (before it, the
   Worker would call the Netlify site 288 times a day and spend its credit), YL-061c (the drain lease) is
   live on the host with migrations `0014` and `0015` applied, the settings of [`database-connections.md`](database-connections.md)
   are in place if the mail database is bound through it, and the site's forms are open (`LEADS_ENABLED=1` on the
   site Worker). Then, in the
   dashboard: Workers & Pages > yulalab-mail-trigger > Settings > Variables and Secrets > add the text
   variables `MAIL_DRAIN_BASE_URL` = `https://yulalab.com` and `LEADS_ENABLED` = `1`. No deploy is needed;
   a later deploy keeps them (`keep_vars`).
5. **GitHub backup.** Its three values are unchanged (runbook section 6b): the Actions secret
   `MAIL_CRON_SECRET`, the Actions variables `YULA_MAIL_DRAIN_BASE_URL` and `YULA_LEADS_ENABLED=1`.

## How to verify

- Workers & Pages > yulalab-mail-trigger > Logs (or `pnpm exec wrangler tail yulalab-mail-trigger`):
  every 5 minutes either `mail-trigger skipped: leads_closed` / `not_configured` (closed), or
  `GET /api/mail: 200` (drained). An error means the drain answered something else: `401` means the secret
  differs from the site's, and `503` means skipped, blocked, failed, uncertain or dead rows, a lease that was
  not taken or released cleanly (`aborted`), or no database.
  Read the drain's counts on the site (`docs/operations/mail-recovery.md`).
- With the forms open, a test request gets its verification mail within about 5 minutes.
- GitHub: Actions > "Mail drain (backup, inert until keys)" > Run workflow ends green
  (`GET /api/mail: 200`, also while the Worker is draining: the second drain is `busy`).

## How to turn it off

- **Stop sending, keep the Worker:** set `LEADS_ENABLED` to `0` in the dashboard. The next run is `skipped`.
- **Stop the timer for good:** delete the Worker: `pnpm exec wrangler delete --config workers/mail-trigger/wrangler.jsonc`.
  (Removing the `triggers` key and running `wrangler triggers deploy` does NOT remove a deployed cron;
  only `"crons": []` does, and the next deploy from the repository brings the cron back.)
- **Emergency:** delete the Worker's secret (`pnpm exec wrangler secret delete MAIL_CRON_SECRET --config workers/mail-trigger/wrangler.jsonc`);
  the Worker is closed at once. The GitHub backup keeps draining every 6 hours. To stop that too,
  disable the workflow (Actions > Mail drain > ... > Disable workflow); `job-heartbeat.yml` then turns red, which is expected.

## Known limits

- Cloudflare does not retry a failed cron run. The next one comes 5 minutes later.
- A mail whose provider answer was lost is held for an operator: every run is red until then (`mail-recovery.md`, step 5).
  A data-request verification is sent again by itself first, at most 5 attempts in total (YL-061c3).
  The lease only stops two drains at once (`mail-recovery.md`).
- `200` can also mean `busy`. A dead run or a stuck lock cannot cause that for longer than 60 s; the run after a dead one
  answers `leaseTakenOver` and logs it (`mail-recovery.md`, step 4).
- Until the alarm of `docs/operations/job-alarms.md` is switched on, no watcher covers the Cloudflare timer. If it stops, the GitHub backup still drains every
  6 hours, and the heartbeat watches that backup. The external uptime alarm (WEB-007) does not see mail.
- The daily question about GitHub's timers runs inside this Worker: if the Worker stops, nobody asks.
