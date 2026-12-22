# Error reports without personal data

YL-078, local part, 2026-12-22. What the server writes when something fails, what it may never write, and the
switch for the one-line report. Read from the code and proven by `tests/error-report.test.ts` and
`tests/error-report-leak.test.ts`; nothing here was measured on the live site.

## The report

One line in the existing log, only while `ERROR_REPORTS_ENABLED` is exactly `1`. Off by default; off writes no
report line at all. No provider, no storage, no new data collection.

`{"event":"server_error","class":"database_error","release":"<40-hex or null>","route":"/api/leads","time":"<ISO time>"}`

| Value | Where it comes from | Otherwise |
|---|---|---|
| `class` | fixed list: `control`, `database_error`, `database_unreachable`, `timeout`, `mail_provider`, `code_error`, `unknown` | `unknown` |
| `release` | commit of the build, checked for its form | `null` |
| `route` | pattern on a fixed list, for example `/[locale]/projects/[slug]`; a test compares the list with `src/app` | `other` |
| `time` | clock of the server | |

Never written: message, stack, cause, any property of the error, address, query, token, header, mail, name, IP,
user agent, form field. Uncaught errors arrive through `onRequestError` in `src/instrumentation.ts`; its request
argument is not read.

`database_unreachable` means a refused or broken network connection. In this code that is almost always the database,
but a mail provider that cannot be reached carries the same codes.

## Framework lines, always on in production

Next.js prints an uncaught error whole: message, stack, cause and every property, which for a refused database row is
the complete row. It has no setting for this. `register()` therefore wraps the console of a production server: text
and numbers pass, an error becomes `[TypeError, details withheld]`, any other object `[object withheld]`. This does
**not** depend on the switch, because turning reports off must not bring the raw error back.

The price: the live log no longer shows the message and the stack of an uncaught error. With the report on, class,
route and release say where to look; the error is then reproduced locally, where whole errors are still printed.

Limits: a plain text passed to the console is printed as it is, so `throw "text"` would be too. Our code throws no
strings, and the source test refuses a log call that is given an error, a request or input.

## Inventory

| Place | Writes today | Personal data possible |
|---|---|---|
| `src/app/api/purge`, `mail`, `events` | fixed text, error name, SQLSTATE; the report | before: only if an error's `name` or `code` were set to free text; now no |
| `src/server/mail.ts` | fixed texts; error name in two lines; the report | same as above |
| `src/server/leads.ts` `redactWriteFailure`, used by `/api/leads` | error name and SQLSTATE | before: `code` was printed unchecked; now no |
| `src/server/data-requests.ts` | one fixed JSON line | no |
| `src/server/altcha.ts`, `intake-switches.ts`, `src/app/api/challenge` | fixed text with one of two reasons, or the name of a switch | no |
| `src/app/api/leads` | fixed texts; `redactWriteFailure`; the report | no |
| `src/app/api/data-request`, `data-request/complete` | fixed texts, error name; the report | before: only if a `name` were free text; now no |
| `src/server/db.ts`, connection that breaks while idle | before: no listener, so an uncaught exception printed whole with the connection object; now fixed text, error name, the report | before: connection details; now no |
| Next.js: uncaught error in a route or page, uncaught exception, rejected promise | before: the whole error; now the withheld form | **before: yes**; now no |
| `src/app/api/health`, `health/deep`, `rss*`, `version.json`, verify and consent pages, middleware | nothing of their own | no |
| `netlify/lib/call-cron-route.ts`, `netlify/functions` | fixed text, route, status, error name | no |
| `workers/mail-trigger` | fixed reason or status; throws a fixed text with the status | no |
| Error pages (`not-found`, `global-not-found`, the built-in 500 page) | nothing; there is no `error.tsx` | no |
| `ExperienceErrorBoundary` (browser) | nothing; React prints to the visitor's own console | stays in the browser |
| `scripts/**` | operator commands and CI, no visitor data | not part of the running site |

API answers carry fixed words only (`{"error":"storage_unavailable"}`), never an error text.

Outside the code, not checked here: the host's own request log. Netlify and Cloudflare may record address, query and
IP of a request themselves; that belongs to the hosting settings and the privacy text. The tokens of the mailed links
are in the address fragment, which a browser does not send.

## Control error

On this machine: `ERROR_REPORTS_ENABLED=1 pnpm exec tsx scripts/ops/control-error.ts` writes exactly one line with
class `control`; without the variable it writes nothing; with `NODE_ENV=production` it refuses. It is a command, not
a route, so the site gains no address that produces errors.

Left for the founder's live step of YL-078: set `ERROR_REPORTS_ENABLED=1` at the host and see one real report there.
How a control error is raised on the live site is not decided here; the command cannot do it on purpose.

## Browser errors: what would be needed, not built

An error in the visitor's browser is not seen by us today. A collector would be new data collection and needs, in
this order:

1. the privacy text (YL-073): what is sent, why, the legal basis, how long it is kept, and whether consent is needed;
2. an address of our own with origin check, body cap and quota like `/api/events`, no cookie and no session value;
3. the same four values only, class and route from the fixed lists, decided on the server; never message, stack,
   address or user agent, because browser extensions and page content put free text there;
4. a sampling rate and a daily ceiling, so that one broken visitor cannot fill the log;
5. a retention time for the log at the host, and this leak test extended to that route.
