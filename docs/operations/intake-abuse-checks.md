# Abuse checks of the public intake

YL-072 and YL-072b, 2026-12-22. What stands between the internet and our database today, route by route, and what a person
sees when a check refuses or is itself down. Read from the code, proven by the tests named below; nothing here was
measured on the live site. Opening order of the switches: `runbook.md` 7.2.

## Routes

| Check | Contact, consulting, studio: `POST /api/leads` | Data request, account deletion: `POST /api/data-request` | Challenge: `GET /api/challenge` | Funnel events: `POST /api/events` | Motion parent consent: `/[locale]/motion/consent` |
|---|---|---|---|---|---|
| Open only when | `LEADS_ENABLED=1` (studio also `STUDIO_ENABLED`) | `LEADS_ENABLED=1`; the mailed link works regardless, with its key | `ALTCHA_ENABLED=1` and a key of 32 bytes | always; new events need `EVENTS_V2_ENABLED` | always; the page only |
| Origin | own site only, else 403 | same | none, a challenge is public | own site and links hub, else 403 | decided by the Motion Core function |
| ALTCHA proof | needed while the flag is on; bound to the form, 5 minutes, once | same | issues it | none | none |
| Body cap | 16,384 bytes, counted while reading, 413 | 2,048 bytes, 413 | no body | 2,048 bytes, 413 | no body here |
| Slow body | cut after 5 s, 408 | same | no body | same | no body here |
| Content type | not judged; anything that is not a JSON object is 400 | same | no body | same | no body here |
| Fields | closed list, else 400; the value is never repeated | same | closed list of purposes | closed list | token stays in the address fragment and goes only to Motion Core |
| Quota per address, memory | 30 a minute per server instance, 429 | same | same | same | none here |
| Quota per address, database (`REQUEST_GATE_ENABLED=1`) | 3 an hour, 5 a day | 5 an hour, 4 a day | none | none | none here |
| Quota per IPv6 /56 and /48, database (same switch) | 10 and 30 a day | 15 and 45 a day | none | none | none here |
| Quota without a trusted address | one shared counter: 8 an hour, 15 a day | shared: 15 an hour, 30 a day | shared memory counter | falls back to the session value | none here |
| Overall ceiling | 120 a day, 429; above the mail budget the lead is stored and its note waits | 300 a day, 429; above the mail budget the mail waits | none | none | none here |
| Repeat | same person, subject, product and text within 24 hours: one record, same receipt | same address, type and product within 24 hours: one record, one mail, same answer; it takes a place in every ceiling like a new one | every challenge is new | not deduplicated | decided by Motion Core |
| Bot trap | hidden field; a hit looks like success and stores nothing | none | none | none | none |

`POST /api/data-request/complete` is for staff: secret, 512-byte body, and the same memory counter per address or /64. The mailed-link arm of `/api/data-request` has the
origin, body and memory checks, but no proof and no database quota: the token itself is the secret. The link is sealed; what is not ours is answered without the database, and
the same link is asked about 30 times a minute at most ([`database-connections.md`](database-connections.md)).

One address means one IPv4 address or one IPv6 /64, in the memory counter as well as in the database one.

**The wider network (YL-072b).** A customer gets a /56 (256 networks) or a /48 (65,536), so the database also counts both
once a day. The /48 bounds every customer; the /56 count keeps one home at a third of a /48 that many homes or phones
share. Each count only sees what the narrower ones let through, so one noisy network or home cannot shut its
neighbours out. IPv4 has no wider count.

**Switch values (YL-072b).** `ALTCHA_ENABLED` and `REQUEST_GATE_ENABLED` know `1` (on), `0` and empty (off). Any other
value, `true` and `1` with a space included, closes the contact, consulting, studio and deletion forms: consulting
and studio say so in words, contact and the deletion pages show the mail link without the form, the routes answer 503 `not_accepting_submissions`. The log (build and requests)
says `intake switch fault: <name> must be 1, 0 or empty`, never the value, at most
once a minute per process. The pages are made at build time and the routes read at run time, so set the switch for both
and redeploy; a value changed only at run time leaves the form visible and refusing. The mailed link of a data request keeps working, as long as its key is there.

**No minimum time.** There is no "too fast" rule, on purpose: autofill, password managers and assistive technology
can fill a form in a second, and a script can simply wait. The price of speed is the proof (about 256 attempts of
work for each submission) and the quota. Adding a rule would be a product decision, not a repair.

## When a check itself is down

Nothing is accepted in any of these cases, except where the row says that the outcome is unknown.

| What is down | Contact, consulting, studio | Data request |
|---|---|---|
| ALTCHA key missing or too short | 503 `challenge_unavailable`; nothing stored, and the form says so | 503 `temporarily_unavailable` with the address |
| Challenge cannot be fetched or solved in the browser | posts without a proof, 403 with the address; the next try asks for a new one | same |
| Database, use-once ledger or quota counter | 503 `storage_unavailable`; the form says the outcome is unknown and keeps the text | 503 `temporarily_unavailable` with the address |
| The answer to the COMMIT is missing | 503 `storage_unavailable`; it may be stored, the form says so and keeps the text | 503 `storage_unavailable` with the address; it may be stored |
| Clock unreadable | proof and quota refuse, 503 | same |
| Switch holds an unknown value | closed, see "Switch values" | same |
| Clock wrong by more than the proof allows (5 minutes ahead, 1 minute back) | 403 with the address | same |

Every answer that editing a field cannot cure is shown in a live region in the page's language, with a mail link next
to it. Focus returns to the send button (deletion form: to the address field) and moves to the confirmation on
success.

## What a person meets in each state, and what proves it

The three forms are contact (consulting uses the same one), studio and deletion. "States" is
`tests/intake-abuse-states.test.tsx`: all three forms, without a browser. "Browser" is `e2e/contact.spec.ts` and
`e2e/deletion-form.spec.ts`, which need a build with `LEADS_ENABLED=1` (CI job `leads-open-e2e`; it reports, it does not
block a merge). The studio form has no browser test of these states.

| State | What the person gets | Proof |
|---|---|---|
| Check running | nothing to solve or click; "sending" in the live region, a second Enter sends nothing | states |
| Check solved | nothing to notice; the proof goes along once | states; browser, with the real verifier |
| Proof too old | a new one is made before sending | states; `altcha-proof-hook.test.tsx` |
| Check failed | sent without a proof, refused with the mail link; the text stays, the next try makes a new proof | states; the refusal also in the browser |
| Body too large, too slow | refusal with the mail link (contact, too large: asks for a shorter message instead) | states; deletion form in the browser |
| Too many | same, "try again later" | states; deletion form in the browser |
| Same error again | the text is a new node each time, so the live region changes again | states; `account-deletion-request-form.test.tsx`; deletion form in the browser |
| Server away or fault | "we could not confirm that it arrived", with the mail link | states; browser |

Across the states, deletion form in the browser: keyboard only, accessible names, axe, 320 px without sideways scroll
(tr, en, ar), field text of 16 px, Arabic right to left, reduced motion. An answer never pulls focus away from another
place on the page. **Not proven by any test:** what a real screen reader says on a phone.

## Privacy

- Logs carry fixed text and an error class only: no address, mail, name, message, token or proof.
- Database counter: `HMAC(daily random salt, rule + day + address)`; the salt is deleted after two days and a row counts for at most 24 hours; it ends at the latest 15 minutes after its UTC day (the table allows 48 hours). The address is the IPv4 address, or the /64, the /56 and the /48 of an IPv6 one. Use-once ledger: a digest of the challenge signature, valid for about 20 minutes.
- **Ended is not yet deleted.** The daily purge (01:00 UTC, YL-061f, migration `0018`) deletes a count or proof 15 minutes
  after its end, so on a quiet site a count lives at most 25 hours, a proof 24 h 36 min and a salt 49 hours, plus the
  run's delay. A missed run adds 24 hours: nothing else deletes on a quiet site (runbook §6 says how to see it). The
  purge is OFF today; it must run before either switch is turned on.
- Every field: `request_gate_buckets` holds `key` (digest), `scope` (name of the rule), `window_start`, `hits`, `expires_at`;
  `request_gate_salts` holds `day`, `salt`, `created_at`. `tests/db-role-matrix.test.ts` fails when a migration adds a
  column. `tests/intake-abuse-db.test.ts` (tables of migrations 0001 to 0004 and 0009) sends one message and one data
  request with both checks on and compares every counter key with the salted digest; no row of any table and no log
  line holds an address or a part of one, a place, the browser's name or language header, the page of origin, or a part of the proof.
- In the browser the check stores nothing: no cookie, no local or session storage.
- Memory counter: `HMAC(random value of the process, address)`; never stored or logged.
- The privacy page does not yet name the counter and the ledger. That sentence must be live **before**
  `REQUEST_GATE_ENABLED` or `ALTCHA_ENABLED` is switched on (request in the YL-072 receipt).

## Known limits

- With `REQUEST_GATE_ENABLED` off only the memory counter holds, per server instance.
- Requests without a valid address share one counter per route: one such caller can use it up for the others.
- Spent proofs are deleted by the database clock and kept 15 minutes past their end. A web server more than 15 minutes
  behind the database could accept one again; quota and the repeat rule still hold. A web server that is ahead cannot
  delete one early (row rule of migration 0009). It can start a new quota window early.
- A caller who pays for the work and has many addresses gets through, up to the daily ceilings: 24 IPv4 addresses, or
  4 IPv6 /48 blocks, fill the 120 leads of a day; real people then get the 429 with the mail link.
- Three homes (/56) together can use up the 30 leads or 45 data requests of a /48 they share, and two networks the 10
  leads of a home; the others there then get the 429 with the mail link until 00:00 UTC.

## Tests

`tests/intake-abuse.test.ts` (IPv6 rotation, limiter keys, switch values, hostile e-mail value, wrong body type, unreadable clock),
`tests/intake-abuse-db.test.ts` (one proof in parallel, retry, altered proof, quota edge and reset, wider network, wrong clock, every stored field; needs a
disposable PostgreSQL), `tests/intake-abuse-forms.test.tsx` (what the person sees and where focus goes),
`tests/intake-abuse-states.test.tsx` and `e2e/deletion-form.spec.ts` (the table of states above). Already there:
`altcha*.test.*`, `request-gate*.test.ts`, `rate-limit*.test.ts`, `forms-negative*.test.ts`, `body-read-routes.test.ts`,
`data-request-route.test.ts`, `account-deletion-request-form.test.tsx`, `motion-consent-page.test.ts`.
