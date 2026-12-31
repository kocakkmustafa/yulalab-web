# Counting visits without personal data (YL-079)

How many visits lead to a product, a store or a form. **Built, off by default.** Whether a switch is on or a
migration applied somewhere is not written here. The records and periods are also in `data-recipients-and-periods.md`.

## Way of one event

1. A page calls `track()` (`src/lib/analytics/client.ts`), which sends one small message to `POST /api/events`
   with `sendBeacon`. links.yulalab.com has its own script and sends to the same address.
2. The server checks it (`src/lib/analytics/events.ts`) and writes one row into the table `attributions`
   (`src/server/attribution.ts`), with a login that can do nothing else (`src/server/tally.ts`). A trigger of the table takes a place of the day first:
   a day has room for 20,000 rows ("The day has a limit").
3. The purge run deletes a row 30 days after it was written (up to a day later; `YULA_PURGE_ENABLED`, off by default).

## What may be counted

Closed lists, asked in the browser before sending and on the server before storing. Anything else is refused with a
fixed reason, and neither the table nor the log keeps the value.

| Event | On these pages | Sent by |
|---|---|---|
| `home_view` | home | `TrackView` |
| `home_primary_cta` | home | `ExperienceOverlay` |
| `product_view` | product page; product page of the links hub | `TrackView`; hub |
| `product_primary_cta` | home, product list, product page, hub | `TrackedLink`, `ExperienceOverlay`; hub |
| `store_outbound` | product list, product page, hub | `TrackedLink`; hub |
| `studio_view`, `studio_application_started`, `studio_application_submitted` | studio | `TrackView`, `StudioApplication` |
| `lead_form_started`, `lead_form_submitted` | contact, consulting | `LeadForm` |

The database knows six more names (`EVENT_NAMES`). No page sends them, so the server refuses them.

| Field | Allowed |
|---|---|
| `v`, `event`, `locale` | 1; the table above; one of the 14 languages |
| `page` | one of the pages above (`src/lib/analytics/pages.ts`), without parameters or fragment |
| `product` | one of the products of the public registry |
| `target` | an address that we publish; stored as we publish it, not as it was sent |
| `targetCategory` | `store`, `web` or `internal`; the server works it out itself |
| `source`, `medium`, `campaign`, `content` | a tag from `src/lib/analytics/campaign-tags.ts`; any other becomes `other` |
| `session` | 32 random hexadecimal characters; only its digest is stored |

There is no field for a text, a name, an address or an account.

**Never counted:** data request, verification, parental consent, account deletion, privacy, terms, support and every
page not listed. A sent contact form is counted without its content or topic, and not at all when the topic is privacy.
That a form was started is counted before the topic is known. `tests/visit-count-pages.test.ts` walks through every
address of `tests/fixtures/url-matrix.ts`.

A new page or product starts uncounted: add it in `pages.ts` (a test compares the products with the registry). A new
campaign: add its tag in `campaign-tags.ts` before the link goes out, never one that differs per recipient.

## What the session value can and cannot tell

The browser makes a random value per tab and keeps it in the session storage of that tab. The server stores only a
keyed digest (HMAC, `ATTRIBUTION_SECRET`) whose key also contains the day in Istanbul.

- It can tell that several events came from the same tab on the same day.
- It cannot connect two days, two browsers, the hub and the site, or two tabs opened separately. A duplicated tab
  carries the same value.
- It does not say who that was. The row keeps the day only, not the time, so a sent form cannot be put next to a contact
  message by the second. On a day with a single sent form, whoever may read both tables can still guess that the two
  belong together. The login of the report can read neither.
- Whoever has the secret **and** the value out of the tab could compute the digests of that tab. The value is sent
  with each event but never stored or logged by our code.
- It lasts as long as the row, 30 days. With very few visitors one digest can stand for one visit whose steps and
  pages are visible together; it still carries no name, address or device.

The browser also sends the usual headers, among them the address of the page (`Referer`, with its parameters). Our
code neither stores nor logs them. The IP address is used in memory for the limit of 30 messages a minute, and is not stored with the event. What the
host's own request log keeps is a hosting setting.

## Who is not counted

On the site:

| | In the browser | On the server |
|---|---|---|
| no yes to the visit count (below) | nothing is read except the browser's signal and the stored choice, nothing kept or sent; a value left in the tab is removed | 204, the body is not read, nothing stored |
| Global Privacy Control or Do Not Track, also over a yes | same | same |
| the message is blocked, or there is no `sendBeacon` | lost; no second way is tried | nothing arrives |

The page works the same in every case: an event is never waited for.

The hub has a script of its own. For its messages the right-hand column is the rule: the server drops a refused one
whatever the script did. Before the hub is switched on, its script has to follow the left-hand column too (step 6 of "Switch").

## The choice

One question for the visit count and the speed measurement (`field-speed.md`), because both are asked at the same moment.
Two answers, because they are two purposes: "both" is one press, and each can be answered alone and changed alone.

- **Both switches off: no page shows anything of it.** With one on, only that one is asked for.
- Until the answer nothing is counted or measured. The question lies over the lower part of the page; the page stays usable.
  No and yes are two equal buttons next to each other, nothing is ticked in advance.
- The answer is one cookie per purpose, `yula_count_visits` and `yula_count_speed`, `yes` or `no`. The server sets it, for 12
  months from the answer (the page writes a no itself first, so that it holds at once); looking at it does not prolong it. After that, or when cookies are deleted, the question comes
  again. After a no it does not. On yulalab.com the cookies also hold for links.yulalab.com.
- Changing it: the last link of the legal list in the footer of every page (the few pages without a footer
  neither count nor measure). After a no the tab's value is removed at once, in the other open tabs too, or at the latest
  when such a tab is seen again; nothing more is sent from any of them. Without JavaScript the link leads to `/api/events/opt-out`, the same choice as a page.
- A browser with Global Privacy Control or Do Not Track is not asked; the signal is the no.
- Who took a browser out before there was a question (cookie `yula_uncounted=1`) has said no to the count and is not asked
  about it again until that cookie ends. A new answer to the count takes its place and removes it.
- A yes counts the page that is open; the speed measurement starts with the next page load.
- Only what has no answer yet is asked: after an answer to one purpose alone, after an old no to the count, or when a
  second purpose is switched on later, the question is about the other one only. The footer always shows both.
- What was counted before cannot be taken out: nothing connects it to a person. It goes after 30 days.

Texts in 14 languages: `src/data/measurement-choice-texts.ts`. Code: `src/lib/measurement-choice.ts`,
`src/components/layout/MeasurementChoice.tsx`, `src/app/api/events/opt-out/route.ts`. In a browser:
`e2e/measurement-on.spec.ts` (CI job `measurement-e2e`, its own build) and `e2e/measurement-off.spec.ts`.

**Our own visits:** nothing is counted without a yes. Say no once in each browser of each device; that is
possible only while a switch is on. A browser inside another app has its own cookies.

## The day has a limit

At most **20,000 rows a day**, all servers together, day as in the report (Istanbul). Exceeded by 0: the database counts a row in the same transaction that
stores it, under the lock of one of eight counters (`visit_day_places`, migration `0027`), 2,500 rows each. A row takes a counter that nobody holds, so rows do not
wait for each other, except for a moment at the first row of a day and at the last few places. A row that waits holds no counter, so two rows
never block each other for good. That holds for one row in a transaction, as the site stores them: keep it so.

- After the last place a message is dropped: 204, the visitor sees nothing, nothing in the log. The next day begins empty by itself.
- The counters hold the day, eight numbers and when each was full. Nothing of a visitor. They go when a day begins 32 days later or more, not with the purge.
  Deleting visits gives no place back.
- The number stands in one place, `day_limit` in `take_visit_place()`. To change it: a new migration that replaces the function.
- Whoever sends made-up events can fill a day: one address may send 30 a minute to each server. Then the numbers of that day end early; the forms are not touched and the visits stay under 20,000 a day,
  so at most about 620,000 rows in the 31 days they are kept (while the purge runs), at about 380 bytes each with their indexes: some 240 MB. The login stores no visit dated more than 48 hours back.
- Speed values have no such limit: their table stays small (counters of a week), but each value is one write.

## Switch

`NEXT_PUBLIC_ATTRIBUTION_ENABLED`, on only with exactly `1`, fixed at build. Off: no page sends and the route answers
404. The hub has its own (`var ENABLED`). In this order:

1. migration 0006 is there, then `EVENTS_V2_ENABLED=1`. Without it home, forms and every language except Turkish and
   English are left out (204);
2. migration `0027` is there and its login is on the site as `YULA_TALLY_DATABASE_URL`. A database made before `0027` gets the role first, by its admin:
   `CREATE ROLE <tally> LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8;`, `GRANT CONNECT ON DATABASE <d> TO <tally>;`. The file goes in with
   `db/operations/apply-one-file.sql`, then `\password <tally>`, then `access-backup.sql` once more: without it the backup may not read the new table and stops.
   On the Worker the login goes through a Hyperdrive configuration of its own, `YULA_TALLY_HYPERDRIVE` ([`database-connections.md`](database-connections.md), "Through Hyperdrive"). Without the address 503 `no_counting_login`; there is no way back to the login of the forms;
3. `ATTRIBUTION_SECRET` is set (without it 503, nothing stored), the purge is on and one real run was seen;
4. the privacy text that describes this count is published in all languages;
5. the variable and `EVENTS_V2_ENABLED` are set to `1` under `vars` in `wrangler.production.jsonc`; the build reads them there. The same commit says it everywhere else, or the candidate check stays red:
   the rows of both in `scripts/ops/cut-over-list.mjs` and `settings.md` to `1`, there also `YULA_TALLY_DATABASE_URL` and `ATTRIBUTION_SECRET` to `there`; in `cut-over-rehearse.mjs` the case "visit count on"
   turned round (off is the fault then), and the swap of "build made with other settings"; the expected states in `tests/cut-over-check.test.ts`. On a later day than the privacy text: a new `NEXT_NOTICE_VERSION`, because
   the paragraphs about the count appear with it;
6. the site may go first. The hub stays off until its script follows the same rules as `client.ts`: ask for the browser's signal and for `yula_count_visits=yes` before anything is
   kept or sent, no second way beside `sendBeacon` (it would send no cookie), only listed tags, one value per page load
   when storage is blocked. Until then clicks on the hub are missing in the report, so it says nothing about the way
   from the hub to a store.

Way back: switch off, new build. The rows go by themselves after 30 days.

Answers: 202 stored, 204 no yes, or a browser signal (or schema not there yet, or a full day), 400/408/413 not the agreed message, 403
other site, 404 off, 429 too many, 503 no storage, no login for counting, or no free place for a second ([`database-connections.md`](database-connections.md)).

## Report

`pnpm exec tsx scripts/ops/visit-report.ts`, reads only, with `YULA_DATABASE_SCHEMA` and `YULA_COUNT_DATABASE_URL`, the login
of the purge count and the speed report. All three check the server and refuse an address that turns the check off or names a second server
(`sslmode=disable`, `no-verify`, `host=`, ...): the report then ends with `RangeError`. A provider
with a certificate authority of its own: `NODE_EXTRA_CA_CERTS=<full path of its file>` before the command. The
last 30 days in Istanbul with the running one, so no day is partly deleted.

    2026-01-05  any event                                           12 visits     31 messages
    2026-01-05    product_view · ostinato                            7 visits      9 messages
    2026-01-06  full from 14:32, no total
    2026-01-06    product_view · ostinato                         1204 visits   1310 messages until 14:32

A full day has no total: its lines say what was counted until that minute, and nothing about the rest of the day. The minute comes from the view `visit_full_days`.

**Who can read:** nobody reads the table for this. The login of the site may only write; the count login may, beside its
views, only call `visit_totals(days)` (migration `0024`): day, event, product and the two numbers, for 1 to 30 days. Asked every few seconds it
would show when a number grows, so this login is for the reports only. The function belongs to a role
without login. If that role ever saw only a part of the rows, the function stops with 42501 instead of showing a number that is too small.
42883: `0024` is not applied, or the schema name is wrong. 42P01: `0027` is not applied. 25000: the day changed while it was counting, start it again. 42501 right after `0020` was run again: run `0024` again too.

- `visits`: different tabs that did this on that day. A repeated click, a reload or a message that arrives twice
  changes nothing. **Not persons**: one person with two tabs, or on two days, is two visits; a duplicated tab is the same visit.
- `messages`: stored rows; higher than `visits` when something was repeated.
- `any event` is not the sum of the lines below it, because one visit does several things. It is not all visits of the
  site either: opening the product list, contact, consulting or the start page of the hub is no event, so somebody who
  does only that is in no line.
- A visit that goes on past midnight in Istanbul is one visit on each of the two days.
- Lines of different days must not be added up to "visitors of the month".

Checked with a known number of visits on a real PostgreSQL, also with double sending, a cut connection and the change
of day: `tests/visit-count-db.test.ts`; the function, the real roles and the script: `tests/visit-totals-db.test.ts`;
the login and the limit of a day: `tests/tally-login-db.test.ts`; several servers at once: `tests/tally-servers-db.test.ts`.

## Limits of the numbers

- Too low: visitors who did not say yes or who block, lost messages, messages in a crowd that found no free place (503, not in the log), everything after a day was full, and more than 30 messages a minute from one connection (a
  large office or mobile network can share one).
- Too high: robots, link previews and monitoring that run the page like a browser; only those that say so
  (`navigator.webdriver`) are left out, and a page the browser opened in advance counts only when it is shown. Speed
  tests of our own against the live site count too. Anyone can also send made-up events that fit the lists; the limits
  only slow that down, and 20,000 of them end the day. The numbers are for our
  own work, not proof for a public claim.
- With storage blocked in the browser, each page load is a visit of its own.
- A day without a line, or with a small number, can be a quiet day, a day with the switch off, or a failure. The report
  cannot tell which.
- Someone who comes from the hub to the site is two visits.
