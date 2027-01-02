# Data about a person: fields, recipients, periods (YL-073)

What the code of this repository does with data about a person. It says nothing about which switch is on or which
migration is applied somewhere, and it is no legal text. The periods and recipients are also in
`src/data/privacy-facts.ts`; `tests/privacy-facts.test.ts` compares both with the code.

## Records in the database

One PostgreSQL database, separate from every product database (`.env.example`). Its address comes from the environment
(`src/server/db.ts`), so the code names neither the provider nor the country.

| Record | Fields | Why | Deleted | Switch, default |
|---|---|---|---|---|
| Contact message, `leads` | number, date, name, email, company (optional), topic, product, message, process language, page language, status, expiry date, matching value (SHA-256 of email, message, topic, product and day). Studio adds budget band, timing and decision role to the message text (`src/lib/forms/lead-submission.ts`) | to answer | `contactDays` after creation; `purgeExpiredLeads` | `LEADS_ENABLED`, off; Studio also `STUDIO_ENABLED`, off |
| Notice that was read, `lead_consents` | number, contact number, notice version, time, basis | to show which privacy notice the person said they had read. The box in the form says "read", not "agree" | with the contact message | same |
| Data request, `data_requests` | number, email, type, product, state, SHA-256 of the link code, name of the key, page language, internal code of the person in charge, times of creation, sending, expiry, completion and deletion | to check the address and handle the request. The form on the site asks for deletion only; the route also takes access and correction | `requestDays`; verified and still open: until completed, at most `openRequestDays`; never before the link in a mail has run out (`linkHours`); `purgeDataRequestResidue` | form and new requests: `LEADS_ENABLED`; a link already sent keeps working |
| What stays of a completed data request, `data_request_proofs` (migration `0025`) | number of the request, day of completion, result (one word of a fixed list). No name, address, text or product, and no digest of one. Until the request itself is deleted the number is in both records | to show that the request was handled | `requestProofYears` after completion; `purgeRequestProofs` | written when a request is completed; `data-request-proof.md` |
| Sending queue, `event_outbox` | number, kind, number of the record it belongs to, attempts, times of creation, sending, delivery and deletion. Contact: record number, reference number, internal label, topic. Data request: mail language, name of the key; a second row once the request is verified, for the note to ourselves, holding at most the name of the product. A data request sent again: a row that belongs to no record and says only "sent again"; it keeps the place of a mail, and nobody is mailed. No name, address or message | to send mail once | `queueDays` after creation; after a delivery at least `deliveredHours` more; `purgeExpiredOutbox` | with the record |
| Event, `attributions` | number, version, session pseudonym (HMAC of a random tab token, new key input every day in Istanbul), event name, product, language, campaign tags from a fixed list, page path from a fixed list, link address as we publish it, link class (store, web, internal), day in Istanbul without the time, expiry date. Also from links.yulalab.com. Details: `visit-count.md` | to count what leads to a store or product | `eventDays`; `purgeExpiredAttributions` | `NEXT_PUBLIC_ATTRIBUTION_ENABLED`, off |
| Request limit, `request_gate_buckets` | HMAC of the IP address (IPv6: of the /64, /56 and /48 network) with the key of the day, name of the limit, number of attempts, start and end | against abuse of the two forms | ends after at most `limitHours`; removed after that by a later form request, or by the purge run (15 minutes after the end at the earliest) | `REQUEST_GATE_ENABLED`, off |
| Key of the day, `request_gate_salts` | day, random key | the digests of two days cannot be compared | from the second UTC day after its own, by the purge run or by a later form request | same |
| Used proof, `request_gate_buckets` | SHA-256 of the solved task's signature, times | a proof counts once | ends after at most `proofMinutes`, then like the row above | `ALTCHA_ENABLED`, off |

Without personal data, so in no row above: `mail_quota_hours` (migration `0021`) holds an hour and two numbers, how many
verification mails and how many mails to ourselves left in it. No address, no request, no contact message. It is kept 62
days (`mail-quotas.md`).

Also without personal data: `visit_day_places` (migration `0027`) holds a day, eight numbers that together say how many visits were stored on it, and the moment each
was full. No address, no session value, no page. The rows of a day go when a new day begins 32 days later or more (`visit-count.md`).

Also without personal data: `field_speed_counts` (migration `0022`) holds the week, the kind of device, the kind of page,
the measure, the step the value falls into, and how often that was seen. No address, no identifier, no exact page, no site
version, no time of day; of one page load at most one value is counted. A row is deleted `speedWeeks` after the start of its
week by the daily run below. The measurement is behind `NEXT_PUBLIC_FIELD_SPEED_ENABLED`, off (`field-speed.md`). `data_request_completion_key` (migration `0023`) holds one row: a digest that checks the staff credential, and its end.

**The deletion itself** is a daily run (`netlify/functions/purge-daily.ts`, 01:00 UTC) behind `YULA_PURGE_ENABLED`, off
by default; a person can also run it (`.github/workflows/purge-db.yml`). A record is therefore gone with the first run
after its date, up to a day later, and a missed run adds a day. With daily runs a count of the request limit lives about
25 hours, a proof up to 24 hours 36 minutes, a daily key about 49 hours.

## Not in the database

| What | Data | Where and how long |
|---|---|---|
| Limit per minute (`src/server/rate-limit.ts`) | HMAC of the IP address, key made at start | memory of the server process; counts for `memorySeconds`, the digest stays until 10,000 are held or the process ends; always on for the form, event and speed routes |
| Check against robots (`src/server/altcha.ts`) | a task from our own server, solved in the browser; no other service, no cookie | the task is valid for 5 minutes |
| Error line (`src/server/error-report.ts`) | kind of error, site version, route pattern, time; no address, no text of a person | log of the host; `ERROR_REPORTS_ENABLED`, off |
| Request log of the host | not written by our code | setting and period of the host; not visible from the code |
| Language cookie `NEXT_LOCALE` (`src/i18n/routing.ts`) | language code, after a choice only | browser, at most 12 months after the choice |
| Appearance `yula.appearance.v1` (`src/lib/theme.ts`) | light, dark or system | local storage, until changed or cleared; never sent |
| `yula.session`, `yula.utm` (`src/lib/analytics/client.ts`) | random token; campaign tags | session storage of the tab; only with the event switch on and after a yes to the visit count (cookie below), never with Global Privacy Control or Do Not Track; removed when the yes is taken back |
| Cookies `yula_count_visits`, `yula_count_speed` (`src/lib/measurement-choice.ts`) | `yes` or `no`, the visitor's own answer, the same for everybody who answered the same | browser, only after the visitor answered; 12 months from the answer, or until changed; also sent to links.yulalab.com. An older `yula_uncounted` (`1`: not counted) is read as a no to the count and never set; it ends by itself or with a new answer |
| 3D page (`src/components/experience/`) | that the sound question was answered; page address and scroll position for the way back | session storage of the tab; never sent |
| Verification page | the link code, from the part of the address after `#`; removed from the address bar, sent to our own server after a click | nothing stored in the browser |
| Motion parental consent page | code from the link; the page shows the teen's masked address and sends the decision | goes from the browser straight to the consent service of Motion; this site stores nothing |
| Backup (`.github/workflows/db-backup.yml`) | the schema named in `YULA_DATABASE_SCHEMA`; without that name every schema of the database; encrypted before it is written | the approved private target (not chosen yet), `backupDays`; only started by hand |

## Recipients

| Recipient | Gets | From the code | Country, from the provider's public pages (read 2026-12-22) |
|---|---|---|---|
| Netlify (host) | every request with IP address and browser name; runs our server code | `netlify.toml`, `netlify/functions/` | company in San Francisco, USA; says data may be stored outside the country of collection ([privacy](https://www.netlify.com/privacy/)) |
| Provider of the database | the records above | not named | not known from the code |
| Twilio SendGrid | verification mail: address, kind of request, link, queue number. Notes to ourselves: reference number, internal label, topic or a count, never name, address or message. Opening and clicks are not tracked | `src/server/mail-sendgrid.ts` | "Twilio stores all Email Activity data in the United States" ([source](https://www.twilio.com/docs/sendgrid/ui/analytics-and-reporting/email-activity-feed.md)) |
| Google Workspace | mail that a person writes to our addresses, and the notes to ourselves. As the sender ([`mail-google.md`](mail-google.md), switched off) in place of SendGrid: verification mail with address and link, without the queue number; a copy of every mail stays there | addresses in `src/server/mail-identity.ts`; that the mailbox is there is not visible in the code | any country where Google or its subprocessors have facilities ([terms](https://cloud.google.com/terms/data-processing-addendum)) |
| Amazon SES | only as the sender ([`mail-ses.md`](mail-ses.md), switched off), in place of the other two: verification mail with address and link, notes to ourselves; an address that refuses mail stays on a list there | `src/server/mail-ses.ts` | Frankfurt, Germany: the region is fixed in the code (`mail-ses-auth.ts`) |
| Supabase | on the Motion consent page: IP address, code, decision | `src/data/motion-consent-config.ts` | the region chosen for the project; not visible in the code |
| Provider of the private target | encrypted backup file | not named (`db-backup.yml` reads the address from a secret) | not known from the code |

On our side the person who answers reads open contact messages and confirmed, open data requests on their own Mac, with a login that can only read these
([`desk-read.md`](desk-read.md)). Nothing of it is stored there, and nothing past its date is shown.

The browser loads nothing from other companies: the content policy allows our own address only, and on the consent page
also the consent service (`next.config.mjs`, `motion/consent/route.ts`). There is no receipt mail to the person after a
contact message (`src/server/leads.ts`).

## Periods

| Name in `privacy-facts.ts` | Value | Decided in |
|---|---|---|
| `contactDays` | 180 days | migration 0002, `set_lead_retention` |
| `queueDays` | 30 days | migration 0002; `VERIFICATION_QUEUE_RETENTION_DAYS` |
| `deliveredHours` | 24 hours | `src/server/mail.ts` |
| `requestDays` | 30 days | `DATA_REQUEST_RETENTION_DAYS` |
| `openRequestDays` | 90 days | `VERIFIED_OPEN_REQUEST_MAX_DAYS`; migration 0017 |
| `requestProofYears` | 3 years | `REQUEST_PROOF_YEARS`; migration 0025 |
| `linkHours` | 24 hours | `VERIFICATION_WINDOW_HOURS` |
| `eventDays` | 30 days | migration 0001 |
| `limitHours` | 24 hours | longest window in `GATE_RULES` |
| `proofMinutes` | 20 minutes | `ALTCHA_TTL_SECONDS` and `REPLAY_GRACE_SECONDS` |
| `memorySeconds` | 60 seconds | `WINDOW_MS` in `rate-limit.ts` |
| `speedWeeks` | 13 weeks | `FIELD_SPEED_RETENTION_DAYS` (91 days); migration 0022 |
| `backupDays` | 7 days | a rule at the provider of the private target; `--keep-days` in `backup-age.yml` turns red when copies stay longer |

## The next legal texts

One switch, `PRIVACY_NOTICE_LIVE` in `src/data/privacy-notice-switch.ts` (off), shows all of them together:

| File | Holds |
|---|---|
| `src/data/privacy-notice-text.json` | the site privacy notice in 14 languages, and the values it was written for |
| `src/data/mail-sender-google.json` | what these texts say in place of it when Google sends the mails (`mail-provider-switch.ts`) |
| `src/data/mail-sender-ses.json` | the same for Amazon |
| `src/data/legal-text.json` | paragraphs of the terms and of the app privacy and deletion pages in 14 languages, and the notes of what changed |
| `src/data/privacy-facts.ts` | `PUBLISHED_RECIPIENTS` with the switch off, `NEXT_RECIPIENTS` with it on |
| `src/data/legal-wording.json` | names and forms of address in published texts that are otherwise unchanged, as pairs per page and language |
| `src/data/legal-places.ts` | filled for a release |
| `src/data/legal-recipients.ts` | filled for a release: the day each recipient was gone through, and which company of a group the notice names |
| `src/data/legal-steps.ts` | days of the paragraphs that have a day of their own, and which of them comes after which |
| `src/data/terms-starts.ts` | for each significant change of the terms the first day it applies |

- Not part of this switch: the "in brief" block under the date of the five privacy pages (`src/data/privacy-brief.json`, 14 languages). Each
  page has its own day in `src/data/privacy-brief-switch.ts` (all `null`); `src/lib/privacy-brief.ts` stops the build when the page has no version
  of that day or later. Before a day is set, compare the lines with the text of the page again.
- Off: every page is byte for byte the page without these files (`tests/legal-text.test.tsx`), and the words of `/privacy`
  are pinned per language (`tests/privacy-page-frozen.test.tsx`).
- On: `src/lib/privacy-notice.ts` and `src/lib/legal-text.ts` check the texts while the pages are built. Same values and
  numbers in all languages, values equal to the code, every period and recipient mentioned, every line and recipient filled, a way
  to complain in the section on rights, no day still to come. A text that is not right stops the build.
- The pages take `text`, `nextText` and `addedText` from `legalPage(...)`, which puts the wording of `legal-wording.json` in. The earlier
  terms at the end of the page keep the words of their day.
- A page that is changed by itself later gets its version in `legal-versions.ts` as always, with `afterTexts: true`.
- A later sentence of the notice can have a condition as well as a step (`when` in `later`): `databaseCopies`, the daily copies the
  provider of the database makes by itself, is shown from its day and only while the form is open. It gets its day before the forms open,
  after the plan (the text says 7 days) and the place of the copies were verified at the provider; no check stops a build without it.
- The version stored with a contact message follows the same switch (`src/lib/consent.ts`).
- A paragraph of the notice can depend on a feature (`NOTICE_CONDITIONS`): forms, request limit, check against robots,
  events, speed, the opening of the home page. With the notice and the opening on, the build stops when the notice does not
  name what the opening keeps in the tab. The pages are built ahead, so a changed switch needs a new build.
- A paragraph with a step (`legal-steps.ts`) is shown from the day written there. A name that no paragraph uses is an error.
  A sentence of the site notice also needs a notice version of that day or later. `when`: shown when all the steps have
  their day; `any`: when one has; `unless`: not shown when all have; `none`: not shown when one has. A step in `LEGAL_STEP_AFTER` has a day only
  together with the step it builds on, the same day or later.
- `LEGAL_COMPANIES` in `legal-recipients.ts` holds `usa` or `ireland` for two recipients. Both names are in
  `privacy-notice-text.json` under `companies`; without a choice the build stops. A text names the chosen one as `{mailSenderCompany}` or `{mailboxCompany}`.
- `addedText` is for a paragraph the published page does not have; with the switch off it gives nothing.
- Section 13 of the terms promises notice at least 30 days before a significant change takes effect. Every note of the terms in
  `legal-text.json` says `wait` (a significant change of the terms) or `words` (no significant change, so no waiting time). For each day with a `wait` note `terms-starts.ts`
  holds the day the last person was told (`told`) and the first day the new terms apply (`from`), more than 30 days after it;
  without it the build stops. The page names that day and keeps the earlier terms readable at its end. If telling people takes
  longer than planned, write the real day and move `from`.
- A step may change the terms again before `from`: "What changed" then keeps naming, in every language, all that differs from the terms in force.
  `ageLifeos`, `ageBraavolabs` and `accountName` can come in any order: from the first age step on, the words on people under 18
  speak of the Motion apps only, with the name the account has on that day.
- **The terms in force, with the switch off too.** `scripts/ops/terms-in-force-texts.json` holds the terms people have today in 14 languages.
  While the switch is off the page shows exactly these. `changes` is empty; it could name what a build may show differently without a first day. The guard of a production deploy
  (`cloudflare-profile.mjs`) reads the finished page of every language and refuses one that says anything else, unless it names the first day
  of new terms and keeps the terms in force below them. `tests/terms-in-force.test.tsx` asks the same of the source.
  - A change of the terms: a new text in `legal-text.json` with a `wait` note. No significant change: the plain text of the page, a line in
    `changes` with its reason and class (`words`, `fact`, `better`, `corrected`), and a version in `legal-versions.ts`.
  - `src/data/terms-in-force.json` holds the two paragraphs and the spelling of the name that the plain texts of the page no longer have.
  - After `from` nothing is to be done: the earlier terms stay readable below. With the next significant change `texts` becomes the terms that
    apply at that time and `changes` becomes empty, in the same commit.
  - `node scripts/ops/terms-copy.mjs <saved page.html>` compares a saved copy of the published page with the same list: same, different with
    the first difference, or not decided. It reads files only, and compares the words in the main part of the page.
  - It does not judge whether a class is right or whether people were told. A build outside `build-production` has only the test.
- `LEGAL_TEXT_DAY` in `legal-steps.ts` is the day the texts are first shown. It never changes; only the site notice gets newer
  versions (`NEXT_NOTICE_VERSION`).
- The texts are read on the server only (`tests/client-content-catalogue.test.ts`).

Order: `legal-places.ts`, `legal-recipients.ts`, `NEXT_NOTICE_VERSION`, `LEGAL_TEXT_DAY` and `terms-starts.ts` in one commit; the switch in the next, together with the tests that quote the
earlier pages. Way back: switch off, new build. Forms, the check against robots, the request limit and the measurements are
switched on only after the notice that describes them is live.
