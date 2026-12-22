# Abuse checks of the public intake

YL-072, 2026-12-22. What stands between the internet and our database today, route by route, and what a person
sees when a check refuses or is itself down. Read from the code, proven by the tests named below; nothing here was
measured on the live site. Opening order of the switches: `runbook.md` 7.2.

## Routes

| Check | Contact, consulting, studio: `POST /api/leads` | Data request, account deletion: `POST /api/data-request` | Challenge: `GET /api/challenge` | Funnel events: `POST /api/events` | Motion parent consent: `/[locale]/motion/consent` |
|---|---|---|---|---|---|
| Open only when | `LEADS_ENABLED=1` (studio also `STUDIO_ENABLED`) | `LEADS_ENABLED=1`; the mailed link works regardless | `ALTCHA_ENABLED=1` and a key of 32 bytes | always; new events need `EVENTS_V2_ENABLED` | always; the page only |
| Origin | own site only, else 403 | same | none, a challenge is public | own site and links hub, else 403 | decided by the Motion Core function |
| ALTCHA proof | needed while the flag is on; bound to the form, 5 minutes, once | same | issues it | none | none |
| Body cap | 16,384 bytes, counted while reading, 413 | 2,048 bytes, 413 | no body | 2,048 bytes, 413 | no body here |
| Slow body | cut after 5 s, 408 | same | no body | same | no body here |
| Content type | not judged; anything that is not a JSON object is 400 | same | no body | same | no body here |
| Fields | closed list, else 400; the value is never repeated | same | closed list of purposes | closed list | token stays in the address fragment and goes only to Motion Core |
| Quota per address, memory | 30 a minute per server instance, 429 | same | same | same | none here |
| Quota per address, database (`REQUEST_GATE_ENABLED=1`) | 3 an hour, 5 a day | 5 an hour, 4 a day | none | none | none here |
| Quota without a trusted address | one shared counter: 8 an hour, 15 a day | shared: 15 an hour, 30 a day | shared memory counter | falls back to the session value | none here |
| Overall ceiling | 120 a day, 429; above the mail budget the lead is stored and its note waits | 300 a day, 429; above the mail budget the mail waits | none | none | none here |
| Repeat | same person, subject, product and text within 24 hours: one record, same receipt | same address, type and product within 24 hours: one record, same answer | every challenge is new | not deduplicated | decided by Motion Core |
| Bot trap | hidden field; a hit looks like success and stores nothing | none | none | none | none |

`POST /api/data-request/complete` is for staff and belongs to YL-064. The mailed-link arm of `/api/data-request` has the
origin, body and memory checks, but no proof and no database quota: the token itself is the secret.

One address means one IPv4 address or one IPv6 /64, in the memory counter as well as in the database one.

**No minimum time.** There is no "too fast" rule, on purpose: autofill, password managers and assistive technology
can fill a form in a second, and a script can simply wait. The price of speed is the proof (about 256 attempts of
work for each submission) and the quota. Adding a rule would be a product decision, not a repair.

## When a check itself is down

Nothing is accepted in any of these cases.

| What is down | Contact, consulting, studio | Data request |
|---|---|---|
| ALTCHA key missing or too short | 503 `challenge_unavailable`; nothing stored, and the form says so | 503 `temporarily_unavailable` with the address |
| Challenge cannot be fetched or solved in the browser | posts without a proof, 403 with the address; the next try asks for a new one | same |
| Database, use-once ledger or quota counter | 503 `storage_unavailable`; the form says the outcome is unknown and keeps the text | 503 `temporarily_unavailable` with the address |
| Clock unreadable | proof and quota refuse, 503 | same |
| Clock wrong by more than the proof allows (5 minutes ahead, 1 minute back) | 403 with the address | same |

Every answer that editing a field cannot cure is shown in a live region in the page's language, with a mail link next
to it. Focus returns to the send button (deletion form: to the address field) and moves to the confirmation on
success.

## Privacy

- Logs carry fixed text and an error class only: no address, mail, name, message, token or proof.
- Database counter: `HMAC(daily random salt, rule + day + address)`; the salt is deleted after two days and a row lives at most 48 hours. Use-once ledger: a digest of the challenge signature, for minutes.
- Memory counter: `HMAC(random value of the process, address)`; never stored or logged.
- The privacy page does not yet name the counter and the ledger. That sentence must be live **before**
  `REQUEST_GATE_ENABLED` or `ALTCHA_ENABLED` is switched on (request in the YL-072 receipt).

## Known limits

- With `REQUEST_GATE_ENABLED` off only the memory counter holds, per server instance.
- `/api/events` without a valid address counts by a value the caller chooses.
- A server whose clock runs more than a minute ahead of the others may clear a spent proof early; that proof could then be used
  once more until it expires. Quota and the repeat rule still hold.
- A caller who pays for the work and has many addresses gets through, up to the daily ceilings. One IPv6 customer (/56)
  holds 256 counted networks and 24 of them fill the 120 leads of a day; real people then get the 429 with the mail link.
- Only the exact value `1` switches `ALTCHA_ENABLED` and `REQUEST_GATE_ENABLED` on. `true` leaves them off without a word:
  after switching, check that `/api/challenge` answers 200 and that a lead without a proof gets 403.

## Tests

`tests/intake-abuse.test.ts` (IPv6 rotation, limiter keys, hostile e-mail value, wrong body type, unreadable clock),
`tests/intake-abuse-db.test.ts` (one proof in parallel, retry, altered proof, quota edge and reset, wrong clock; needs a
disposable PostgreSQL), `tests/intake-abuse-forms.test.tsx` (what the person sees and where focus goes). Already there:
`altcha*.test.*`, `request-gate*.test.ts`, `rate-limit*.test.ts`, `forms-negative*.test.ts`, `body-read-routes.test.ts`,
`data-request-route.test.ts`, `account-deletion-request-form.test.tsx`, `motion-consent-page.test.ts`.
