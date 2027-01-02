# Anonymous speed measurement (YL-103)

How fast the site is for real visitors: loading (LCP), reaction (INP) and layout stability (CLS), as a 75th
percentile per device kind, always next to the sample size. **Built, off by default.** Proven by
`tests/field-speed.test.ts` (browser script, server), `tests/field-speed-db.test.ts` (table, report and purge on a real
PostgreSQL) and `tests/count-tables-db.test.ts` (roll-out and way back of the migration).

## Switch

`NEXT_PUBLIC_FIELD_SPEED_ENABLED`, on only with exactly `1`. The pages are ready-made files, so the script needs a new
build; the value is fixed there for pages and server. Off:
the inline script in the page head is byte for byte the old one, no request is made, and `POST /api/field-speed`
answers 404. A build that does not know its commit sends nothing even when on.

Before switching on, in this order:
1. the table exists (migration `0022`), and so do `0027` and its login on the site (`YULA_TALLY_DATABASE_URL`, `visit-count.md`, "Switch");
2. the daily clean-up is itself switched on (`YULA_PURGE_ENABLED`, off by default) and one real run was seen that answers
   `speedCounts` with a number (`null` means: no table);
3. the privacy text that describes it and the choice is published in all languages (YL-073);
4. the variable is set to `1` under `vars` in `wrangler.production.jsonc`; the build reads it there, and in the same commit in the other places that `visit-count.md`, "Switch", 5 names (here the case "speed measurement on");
5. only then the switch, with a new build; check once in the browser's tools that Back is still instant (the message is
   sent while the page is being left).

## What is sent

One message per page load, when the page is first hidden or left. Every value is from a fixed list:

| Field | Values |
|---|---|
| `v` | 1 |
| `release` | commit of the build; the server takes only the version it runs itself, and does not store it |
| `device` | `phone`, `tablet`, `desktop`; from touch or mouse and one screen limit (600), the size itself is not sent |
| `page` | `home`, `products`, `product`, `lab`, `notes`, `note`, `about` |
| `lcp` | milliseconds, rounded up to 100, at most 10000 |
| `inp` | milliseconds, rounded up to 10, at most 2000 |
| `cls` | hundredths, rounded up, at most 100 |

Never sent as a field: address, parameters, product or note name, language, time, id, user agent. As
referrer only the site's own origin goes along. The request carries the cookies of the site, because the server asks for the
yes as well; it reads nothing else from them and stores none. Apart from the visitor's answer the browser stores nothing. Like every request it shows the
server the IP address, user agent and language headers; our code uses the IP only for the limit of 30 per minute, in
memory and hashed with a key that lives as long as the process, and reads the others not at all. What the host's own
request log keeps is a hosting setting (`error-reports.md`).

Nothing is measured or sent when:
- the visitor has not said yes to the speed measurement (`visit-count.md`, "The choice"). The script asks for that first,
  before it reads anything, and again before sending; the server drops a message without it. A yes takes effect with the
  next page load;
- the browser asks for it: Global Privacy Control or Do Not Track. The server also drops such a request;
- the page is not in the list above. Left out on purpose: contact, consulting, studio, start, data request, consent,
  deletion, privacy, terms, support. A new page is unmeasured until someone adds it;
- the visitor moved from a measured page to one of those without a new page load and leaves from there;
- the page was opened in the background or prerendered.

The server refuses every unknown field and every value outside the lists, also a number finer than the step.

## What is stored

Counters, not visits: week, device, page kind, metric, value step, number.

**Of one page load one value is counted.** The server draws one of the three measures by chance, before it looks at what
was sent, and drops the other two. So no two counters come from the same page load: even with a single visitor in a week the
table does not show that a slow loading and a slow reaction met on the same page. Drawing before looking keeps the
numbers right: a measure that is often missing (INP needs a click) does not make another one count more often. The price
is a sample of about a third of the page loads.

**The version is not stored.** It would split a week into small groups. To compare two versions, compare weeks.

A counter of 1 can exist inside the table. It says "one page load of this kind on this kind of device, this week, had this
speed". Who can see it: the table owner and a backup; the login for counting sees the running week, because it counts there. The
report never shows it. Not claimed: that nobody could ever link one. Whoever reads the raw table again and again AND holds
the host's request log (address and time of each message) could tie one value to one address while there is little traffic.
So the host's log stays short, and the database logs no statement parameters.

Answers: 202 taken (also when the drawn measure was not sent and nothing is counted), 204 no yes, or browser signal, 400/408/413 not the agreed message, 403 other site, 404 off, 429 too many,
503 no storage, no login for counting, or no free place for a second (nothing in the log). Until the table exists no value is kept: the answer is 503 with the fixed error line in the log, or 202 when nothing was to
be counted.

## Report

    pnpm exec tsx scripts/ops/field-speed-report.ts [--page product]

Reads only, with the count role of migration `0008` (`YULA_COUNT_DATABASE_URL`, `YULA_DATABASE_SCHEMA`). That role
reaches no table: it reads the view `field_speed_report`, which gives the 75th percentile and the sample size in full
tens, for the four full weeks before this one. The running week is left out, so that reading it every day does not
show what one day added. Where fewer than 100 values were counted for a device kind and metric the view has no row,
and the report says `too few` without saying how many. No other account or service is needed. Run it on your own
machine: the repository and its workflow logs are public, and the numbers do not belong there (a test keeps the
workflow that uses the same role away from the view).

    LCP phone    p75 <= 2300 ms  good  (n = 410 or a few more)
    LCP tablet   too few  (n < 100)

Usual limits for "good": LCP 2500 ms, INP 200 ms, CLS 0.10.

## Limits of the numbers

- 100 values are not 100 people: one visitor can open many pages.
- `all` minus the shown page kinds tells roughly (in tens) how many values the kinds without a line have, not their speed.
- Anyone can send made-up values that fit the lists; the limit per address only slows that down. The numbers are a
  hint for our own work, not proof for a public claim.
- Browsers without these interfaces are missing; one that supports only some sends only those.
- A visitor who comes back to a hidden tab is not measured again. INP and CLS end when the page changes inside the
  site; a click that itself changes the page may be missing.
- Visitors who did not say yes, or with GPC or DNT, are missing by design. Those who say yes may differ from the others.
- CLS is sent only with an LCP, so a page left while still empty does not count as stable.
- An unknown address below `/projects/` or `/notes/` shows the not-found page and counts as `product` or `note`.
- A visitor who changes the page and comes back without any measurable event in between is counted on.

## Table

Migration `0022_field_speed_counts.sql`: table, checks, rights, row rules, purge and report view. The login for counting (`0027`; before that file the form role) counts in the
running week: it cannot read, add or change any other week and cannot delete. The mail role has no right.

**Lifetime: 13 weeks from the start of the week, then deleted by the next run of the daily clean-up (92nd day at the
earliest).** `/api/purge` has its own step (`purgeFieldSpeed`, answer `speedCounts`, failure name `speed-counts`); the manual
`purge_expired()` does the same (target `field_speed_counts`). The clock is never ahead of the database's, and a row rule keeps
the purge role from anything younger. A backup keeps its copy as long as the backup itself lives.

Way back: switch off and new build, then the rollback in the header of the migration, never with `CASCADE`: that would take the
purge views along and stop the deletion of personal data.
