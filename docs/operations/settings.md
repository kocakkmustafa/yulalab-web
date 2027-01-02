# Settings and timers on one page (YL-083)

Names and wanted states, never a value. What each state means on the day of the move, and the command that checks it: [`cut-over.md`](cut-over.md).
The state is the wanted one of the full candidate, not that of any live system.

Not a second source: the lists are `scripts/ops/cut-over-list.mjs` and `scripts/ops/cut-over-triggers.mjs`. `node scripts/ops/doc-check.mjs`
compares every row here with them (name, place, kind, state, time; not the words under "What it does"), in both directions, and is red in CI when one differs. Change the list first, then the row.

State: `there` / `missing` for a secret; `either` = known, decides nothing on that day.

## Wanted in `wrangler.production.jsonc` on the day of the move

Of these the file holds only `NEXT_PUBLIC_JOURNEY_PAGES` yet, beside three demo switches ([`production-profile.md`](production-profile.md)).

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `LEADS_ENABLED` | file | switch | 1 | contact form, consulting form, data request form (account deletion) |
| `STUDIO_ENABLED` | file | switch | true | studio form and its page |
| `ALTCHA_ENABLED` | file | switch | 1 | check against robots; needs ALTCHA_HMAC_KEY and the privacy notice |
| `REQUEST_GATE_ENABLED` | file | switch | 1 | request limit that all servers share; needs the privacy notice |
| `NEXT_PUBLIC_ATTRIBUTION_ENABLED` | file | switch | 0 | visit count; own step later; the Links page only after its own script asks the visitor |
| `EVENTS_V2_ENABLED` | file | switch | 0 | second generation of the visit count; own step later |
| `NEXT_PUBLIC_FIELD_SPEED_ENABLED` | file | switch | 0 | speed measurement; own step later, the last one |
| `NEXT_PUBLIC_PRESS_PAGE_ENABLED` | file | switch | 0 | press page (YL-108); OFF until the founder says otherwise |
| `NEXT_PUBLIC_JOURNEY_PAGES` | file | switch | 1 | new look of the products list and the text pages (YL-104); opened by the founder on 2026-12-25 |
| `NEXT_PUBLIC_JOURNEY_SCENE` | file | switch | 0 | scroll scene of the projects list (YL-106); OFF until the founder says otherwise |
| `ERROR_REPORTS_ENABLED` | file | switch | 0 | error reports; own step later |
| `MAIL_SITE_TEXT_ENABLED` | file | switch | 0 | our own mail texts; off = the texts stored at the mail provider |
| `MAIL_QUOTA_ENABLED` | file | switch | 0 | mail limits from the provider's numbers; off = the fixed budgets |
| `YULA_PURGE_ENABLED` | file | switch | 0 | automatic deletion; OFF until the founder says otherwise |
| `YULA_DATABASE_SCHEMA` | file | text | yulalab_private | schema of the site's tables |
| `YULA_MAIL_FROM` | file | text | yula@yulalab.com | sender address |
| `YULA_FROM_NAME` | file | text | Yula Lab | sender name; must be the name the code expects, or no mail leaves |
| `YULA_REPLY_TO` | file | text | yula@yulalab.com | answer address |
| `YULA_LEADS_INTERNAL_ADDRESS` | file | text | yula@yulalab.com | where the note to ourselves goes |

## Secrets of the site Worker `yulalab-web`

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `YULA_HEALTH_SECRET` | site | secret | there | opens the deep health answer |
| `YULA_INTAKE_DATABASE_URL` | site | secret | there | the forms write with this access |
| `ALTCHA_HMAC_KEY` | site | secret | there | 32 bytes or more |
| `ALTCHA_HMAC_KEY_PREVIOUS` | site | secret | missing | only while the key is being changed |
| `DATA_REQUEST_TOKEN_CURRENT_KEY_ID` | site | secret | there | name of the key below |
| `DATA_REQUEST_TOKEN_CURRENT_SECRET` | site | secret | there | signs the link of the verification mail |
| `DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID` | site | secret | missing | only while the key is being changed |
| `DATA_REQUEST_TOKEN_PREVIOUS_SECRET` | site | secret | missing | only while the key is being changed |
| `DATA_REQUEST_COMPLETION_SECRET` | site | secret | there | our side can close a data request |
| `DATA_REQUEST_COMPLETION_EXPIRES_AT` | site | secret | there | end of the line above; an ended time closes the staff route |
| `YULA_MAIL_DATABASE_URL` | site | secret | there | the mail run reads the queue with this access |
| `MAIL_CRON_SECRET` | site | secret | there | opens the mail run; a NEW value, see the row of the old host |
| `SENDGRID_API_KEY` | site | secret | there | sends the mail |
| `SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR` | site | secret | there | stored mail text, while our own texts are off |
| `SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN` | site | secret | there | stored mail text, while our own texts are off |
| `SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR` | site | secret | there | stored text of the note to ourselves |
| `MAIL_GOOGLE_KEY` | site | secret | either | sends the mail while the switch says Google: the key file of the service account; then `there`, and the four SendGrid rows above `either` ([`mail-google.md`](mail-google.md)) |
| `MAIL_GOOGLE_USER` | site | secret | either | the user in whose name Google sends |
| `MAIL_SES_KEY_ID` | site | secret | either | sends the mail while the switch says Amazon, the reserve: the name of the access key ([`mail-ses.md`](mail-ses.md)) |
| `MAIL_SES_SECRET_KEY` | site | secret | either | the secret key to that name |
| `YULA_TALLY_DATABASE_URL` | site | secret | either | counting visits and speeds writes with this access; only needed once a count is on, the forms never use it |
| `ATTRIBUTION_SECRET` | site | secret | either | only needed once the visit count is on |
| `MAIL_QUOTA_HOUR` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_DAY` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_MONTH` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_OTHER_PRODUCTS_PERCENT` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_RECIPIENT_DAY` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_TIME_ZONE` | site | secret | missing | number of the mail limits, which are off |
| `MAIL_QUOTA_MONTH_START` | site | secret | missing | number of the mail limits, which are off |
| `CRON_SECRET` | site | secret | missing | opens the deletion route; never on this Worker |
| `YULA_INTAKE_HYPERDRIVE` | site | secret | missing | the prepared way through Hyperdrive is a binding in the reviewed file, both roles or none; never a secret |
| `YULA_MAIL_HYPERDRIVE` | site | secret | missing | the prepared way through Hyperdrive is a binding in the reviewed file, both roles or none; never a secret |
| `YULA_TALLY_HYPERDRIVE` | site | secret | missing | the same for counting, only next to the two others; never a secret |
| `YULA_PURGE_DATABASE_URL` | site | secret | missing | access that may delete; never on this Worker |
| `YULA_COUNT_DATABASE_URL` | site | secret | missing | access of the count job; never on this Worker |
| `YULA_MOTION_CONSENT_ENDPOINT` | site | secret | missing | tests only: would send parents' consents to another address |
| `YULA_PLATFORM` | site | secret | missing | the Worker is recognised without it |
| `UX_PROTOTYPE` | site | secret | missing | opens draft pages |
| `ERROR_REPORTS_CONTROL_UNTIL` | site | secret | missing | only during the test of the error reports |
| `STAFF_NOTICE_ENABLED` | site | secret | there | `1`: tells our mailbox that a data request was confirmed; the privacy notice says so, and without it nobody of us is told |
| `STAFF_NOTICE_TO` | site | secret | there | the mailbox that gets that note; without it the note is refused |
| `STAFF_NOTICE_TO_LIFEOS` | site | secret | missing | not used: one mailbox for every product |
| `STAFF_NOTICE_TO_MOTION` | site | secret | missing | not used: one mailbox for every product |
| `MAIL_EVENTS_PUBLIC_KEY` | site | secret | either | checks delivery messages of the mail provider |

## The mail timer `workers/mail-trigger`

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `MAIL_CRON_SECRET` | trigger | secret | there | the same new value as on the site Worker |
| `LEADS_ENABLED` | trigger | switch | before off, after on | opens the 5-minute timer; before the move it would call the old host |
| `MAIL_DRAIN_BASE_URL` | trigger | text | before missing, after right | address of the site, without a path |
| `TIMER_WATCH_ENABLED` | trigger | switch | off | asks GitHub once a day whether our timers there still run; own step later |
| `TIMER_WATCH_REPOSITORY` | trigger | text | either | for that question: `owner/name` of the public repository |

## The deletion timer `workers/purge`

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `YULA_PURGE_ENABLED` | purge | switch | off | opens the daily deletion timer; OFF until the founder says otherwise |
| `YULA_DATABASE_SCHEMA` | purge | text | right | stated = the timer Worker exists and stands ready |
| `YULA_PURGE_DATABASE_URL` | purge | secret | either | the access that may delete lies here and nowhere else |
| `CRON_SECRET` | purge | secret | missing | the Worker makes its own for each run |
| `YULA_PURGE_HYPERDRIVE` | purge | text | either | a binding, only for a database whose certificate comes from the provider's own authority ([`purge-timer.md`](purge-timer.md)) |

## Secrets and variables of the repository's Actions

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `MAIL_CRON_SECRET` | github | secret | there | the same new value as on the site Worker |
| `YULA_LEADS_ENABLED` | github | switch | before off, after on | opens the 6-hour backup of the timer |
| `YULA_MAIL_DRAIN_BASE_URL` | github | text | before missing, after right | address of the site, without a path |
| `YULA_PURGE_DATABASE_URL` | github | secret | missing | not among the repository's own secrets: its only place is the environment `purge-prod`, where every run waits for the founder's approval |
| `YULA_COUNT_DATABASE_URL` | github | secret | either | count job, reads only |
| `YULA_DATABASE_SCHEMA` | github | text | either | count job |
| `YULA_BACKUP_DATABASE_URL` | github | secret | either | backup job |
| `YULA_BACKUP_AGE_RECIPIENT` | github | secret | either | backup job |
| `YULA_BACKUP_TARGET_URL` | github | secret | either | backup job, private target |
| `YULA_BACKUP_TARGET_REGION` | github | secret | either | backup job, private target |
| `YULA_BACKUP_TARGET_KEY_ID` | github | secret | either | backup job, private target |
| `YULA_BACKUP_TARGET_SECRET` | github | secret | either | backup job, private target |
| `YULA_BACKUP_PG_MAJOR` | github | text | either | backup job |
| `YULA_DATABASE_CA` | github | text | either | backup and count job: the public certificate of a provider with an authority of its own |
| `YULA_JOBS_BASE_URL` | github | text | either | alarm for late jobs |
| `YULA_ALARM_TOKEN` | github | secret | either | alarm for late jobs |
| `YULA_ALARM_REPOSITORY` | github | secret | either | alarm for late jobs |
| `YULA_JOB_ALARM_ENABLED` | github | switch | either | alarm for late jobs |
| `YULA_HEALTH_SECRET` | github | secret | either | alarm for late jobs |

## The old host

| Name | Place | Kind | State | What it does |
|---|---|---|---|---|
| `MAIL_CRON_SECRET` | old | pair | other | compared with the new site: an old timer calls the address of the site, which is the new site after the move |
| `LEADS_ENABLED` | old | switch | off | forms of the old site; off also stops its mail timer |
| `YULA_PURGE_ENABLED` | old | switch | off | off stops its deletion timer |

## Timers

"prepared timer": written in the file as a comment, does not run. After the move: `keeps` going, `opens` in its own step, `off`.

| File | Kind | When (UTC) | After the move | What it does |
|---|---|---|---|---|
| `netlify/functions/mail-drain.ts` | timer | `0 * * * *` | off | old mail timer, hourly; calls `/api/mail` at the main address of the old site, which is the new site after the move |
| `netlify/functions/purge-daily.ts` | timer | `0 1 * * *` | off | old deletion timer, daily; calls `/api/purge` the same way |
| `workers/mail-trigger/wrangler.jsonc` | timer | `*/5 * * * *` | opens | new mail timer, every 5 minutes; closed until its variables are set |
| `workers/purge/wrangler.jsonc` | timer | `0 1 * * *` | keeps | new deletion timer, daily; deployed closed and deletes nothing until the founder's word |
| `.github/workflows/mail-drain.yml` | timer | `17 */6 * * *` | opens | backup of the new mail timer, every 6 hours; does nothing until its three values exist |
| `.github/workflows/job-heartbeat.yml` | timer | `40 */3 * * *` | keeps | watches that the backup mail timer still runs; it calls GitHub only |
| `.github/workflows/job-heartbeat.yml` | prepared timer | `7,22,37,52 * * * *` | keeps | the same watcher every 15 minutes, for the alarm about late mail; written down but not active |
| `.github/workflows/db-backup.yml` | prepared timer | `17 */6 * * *` | keeps | encrypted backup every 6 hours, written down but not active |
| `.github/workflows/backup-age.yml` | prepared timer | `47 * * * *` | keeps | hourly look at the age of the newest encrypted copy, written down but not active |
| `.github/workflows/store-readback.yml` | timer | `17 4 * * *` | keeps | daily look at the store pages; it changes nothing |
| `.github/workflows/renewal-watch.yml` | timer | `25 5 * * *` | keeps | daily look whether security.txt is renewed in time; reads one file, calls nothing |
| `scripts/ops/alarm-repository/watch.yml` | timer | `10 */3 * * *` | opens | second watcher, in its own repository |
