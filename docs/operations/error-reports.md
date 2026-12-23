# Error reports without personal data

YL-078, local part, 2026-12-22. What the server writes when something fails, what it may never write, and the
switch for the one-line report. Read from the code and proven by `tests/error-report.test.ts` and
`tests/error-report-leak.test.ts`; nothing here was measured on the live site.
Two deliberately failing routes (a throwaway build, never committed) were called on a local `next start` and a local
Worker: neither log held the made-up mail or token, with the switch on or off, and the report named the right pattern.

## The report

One line in the existing log, only while `ERROR_REPORTS_ENABLED` is exactly `1`. Off by default; off writes no
report line at all. No provider, no storage, no new data collection.

`{"event":"server_error","class":"database_error","release":"<40-hex or null>","route":"/api/leads","time":"<ISO time>"}`

| Value | Where it comes from | Otherwise |
|---|---|---|
| `class` | fixed list: `control`, `database_error`, `connection_failed`, `timeout`, `mail_provider`, `intake_check_down`, `code_error`, `unknown` | `unknown` |
| `release` | commit of the build, checked for its form | `null` |
| `route` | pattern on a fixed list, for example `/[locale]/projects/[slug]`; a test compares the list with `src/app` | `other` |
| `time` | clock of the server | |

Never written: message, stack, cause, any property of the error, address, query, token, header, mail, name, IP,
user agent, form field. Uncaught errors arrive through `onRequestError` in `src/instrumentation.ts`; its request
argument is not read.

`connection_failed` is a refused, broken or timed-out network connection, to the database or to the mail provider.
`intake_check_down` is the proof or the quota of a form that could not be checked, usually because the database is down.
A connection that broke while idle belongs to no request, so its route is `other`.

## Framework lines, always on in production

Next.js prints an uncaught error whole: message, stack, cause and every property, which for a refused database row is
the complete row. It has no setting for this. `register()` therefore wraps the console of a production server: text
and numbers pass, an error becomes `[TypeError, details withheld]`, any other object `[object withheld]`. This does
**not** depend on the switch, because turning reports off must not bring the raw error back.

The price: the live log no longer shows the message and the stack of an uncaught error. With the report on, class,
route and release say where to look; the error is then reproduced locally, where whole errors are still printed. The
error number (digest) on Next.js's own error page can no longer be looked up in the log either.

Limits: a plain text passed to the console is printed as it is.

- Our own code: throws no strings, and the source test allows a log call only fixed text, the checked helpers and a
  short list of values read by hand.
- Netlify's adapter turns an error into text itself (message, cause, stack) if one escapes Next.js's own request
  handler, and Next.js prints an address with its query as text if a prebuilt page file cannot be read. No request
  that causes either was found; both are outside our code and stay open.
- The middleware runs in the host's edge runtime. That the guard is active there on Netlify was not verified. Our
  middleware reads only the path, the query and the language settings of the browser.

## Inventory

| Place | Writes today | Personal data possible |
|---|---|---|
| `src/app/api/purge`, `mail`, `mail/events`, `events` | fixed text, error name, SQLSTATE; the report | before: only if an error's `name` or `code` were set to free text; now no |
| `src/server/mail.ts` | fixed texts; error name in two lines; the report | same as above |
| `src/server/leads.ts` `redactWriteFailure`, used by `/api/leads` | error name and SQLSTATE | before: `code` was printed unchecked; now no |
| `src/server/data-requests.ts` | one fixed JSON line | no |
| `src/server/altcha.ts`, `intake-switches.ts`, `src/app/api/challenge` | fixed text with one of two reasons, or the name of a switch | no |
| `src/app/api/leads` | fixed texts; `redactWriteFailure`; the report | no |
| `src/app/api/data-request`, `data-request/complete` | fixed texts, error name; the report | before: only if a `name` were free text; now no |
| `src/server/db.ts`, connection that breaks while idle | before: no listener, so an uncaught exception printed whole with the connection object; now fixed text, error name, the report | before: connection details; now no |
| Next.js: uncaught error in a route or page, uncaught exception, rejected promise | before: the whole error; now the withheld form | **before: yes**; now no, except the limits above |
| `src/app/api/health`, `health/deep`, `health/jobs`, `rss*`, `version.json`, verify and consent pages, middleware | nothing of their own | no |
| `netlify/lib/call-cron-route.ts`, `netlify/functions` | fixed text, route, status, error name | no |
| `workers/mail-trigger` | fixed reason or status; throws a fixed text with the status, or the network error of its own call | no, there is no visitor in that Worker |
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

**On a production server**, still without an address that produces errors: every server process raises one control error
at its start while the variable `ERROR_REPORTS_CONTROL_UNTIL` holds a full UTC time that lies ahead by at most one hour,
for example `2026-12-22T19:30:00Z`. Any other value (empty, `1`, a past time, a time further ahead, another time zone, no
zone) does nothing, and nothing says so. A forgotten value ends by itself. The error holds made-up personal data on
purpose; it is made and caught in one place and can never stop a server. `ERROR_REPORTS_ENABLED` has to be on as well.
On a Cloudflare Worker the server part then starts with the first request instead of with the Worker, because a Worker has
no clock before (`scripts/cloudflare-start.mjs`).
Proven on a real `next start` by `e2e/error-report-server.spec.ts`, value by value by `tests/error-report.test.ts`.

Steps at the host (the founder's own, no personal data and no secret involved):

1. Set `ERROR_REPORTS_ENABLED` to `1` and `ERROR_REPORTS_CONTROL_UNTIL` to a UTC time half an hour ahead. Saving
   the variables starts the server anew; then open any address the server answers, for example `/api/health`.
2. Read the log: **one or more** lines with `"class":"control"`, `"route":"other"` and as `release` the commit
   that `/version.json` shows. More than one is expected: a host starts several processes, and each one writes its own.
   None of them may hold `control.person` or `example.com`.
3. Remove `ERROR_REPORTS_CONTROL_UNTIL`. No new line may appear.
4. Proof of the switch: with a new time in `ERROR_REPORTS_CONTROL_UNTIL` and `ERROR_REPORTS_ENABLED` set to `0`, open the
   address again: it answers, and no line appears. Then remove the time and leave the switch as decided.

## Browser errors: what would be needed, not built

An error in the visitor's browser is not seen by us today. A collector would be new data collection and needs, in
this order:

1. the privacy text (YL-073): what is sent, why, the legal basis, how long it is kept, and whether consent is needed;
2. an address of our own with origin check, body cap and quota like `/api/events`, no cookie and no session value;
3. the same four values only, class and route from the fixed lists, decided on the server; never message, stack,
   address or user agent, because browser extensions and page content put free text there;
4. a sampling rate and a daily ceiling, so that one broken visitor cannot fill the log;
5. a retention time for the log at the host, and this leak test extended to that route.
