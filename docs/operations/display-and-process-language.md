# Display language and process language (YL-065)

Two languages, one contract in `src/i18n/process-locale.ts`:

- **Display language**: the language of the page. 14 values (`SUPPORTED_LOCALES`).
- **Process language**: the language in which the system records and answers a form. Today `tr` and `en`, the
  languages with an approved mail text.

| Rule | Name | Today |
|---|---|---|
| Page language to process language | `processLocaleFor` | itself when it is a process language, otherwise the fallback |
| Fallback | `PROCESS_FALLBACK_LOCALE` | `en` |
| Value from outside (request body, stored row) | `isProcessLocale` | unknown is refused (400) or the row is held; the server never maps it |
| Mail to our own inbox | `STAFF_PROCESS_LOCALE` | `tr` |
| Data request without a language | `UNSTATED_PROCESS_LOCALE` (not used yet by the two places below) | `tr`, as before |

Every stored `locale` of a lead or data request is a process language. Old rows keep that meaning.

## Where the 14 page languages are narrowed

"12" = the languages other than `tr` and `en`.

| Step | Place | tr / en | 12 | Silent? | What the person sees |
|---|---|---|---|---|---|
| Contact page | `contact/page.tsx`, `supportsLeadIntake` | form | no form | no | a notice in the page language and the mail address |
| Studio page | `studio/page.tsx`, same check | form | no form | no | the same kind of notice |
| Consulting page | `consulting/page.tsx`, same check | form | no form | **yes** | only the mail address; nothing says that a form exists in other languages |
| Lead form, client | `submitLead`, `StudioApplication` | sent as it is | refused before the network | no | "form closed" (reachable only if the page check is passed by) |
| Lead route | `POST /api/leads` | accepted | 400 `locale` | no | the site never sends it |
| Lead row | `leads.locale`, CHECK `tr`, `en` | as sent | no row | - | - |
| Same lead again in another language | `createLead` | first receipt | - | **yes** | `leads.locale` keeps the language of the first one |
| Lead note to us | `lead_internal_route`, always `tr` | the note has no language in it | - | **yes, for staff** | staff must read `leads.locale` to know the language of the person |
| Deletion form | `deletionRequestPayload` | as it is | `en` | no | the form in the page language plus `langNotice`: the mail comes in English |
| Data-request route | `POST /api/data-request` | accepted | 400 `locale` | no | the site never sends it |
| Data-request route, no language | same | `tr` | `tr` | **yes** | a caller that is not our form gets a Turkish mail |
| Queue row | `event_outbox.payload_json.locale`, no CHECK | as sent | `en` (from the form) | **yes** | the page language is lost here |
| Same request again in another language | `createDataRequest` | duplicate | duplicate | **yes** | the mail stays in the language of the first request |
| Verification mail | `templateFor` | own template | English | no | announced by `langNotice` |
| Stored value unknown | `resolveRecipient` in `mail.ts` | - | - | **yes** | no mail; for staff the mail monitor stays red (503 while `blocked` > 0) without the cause, until the purge removes the row |
| Link in the mail | `dataRequestVerificationUrl` | `/data-request/verify` or `/en/...` | `/en/...` | **yes** | an English page, although the page exists in 14 languages |
| Turkish link opened | `next-intl` detection | page follows the cookie or the browser language | - | **yes** | the link names no language, so a browser set to German shows the German page |
| Confirmation page | `data-request/verify/route.ts` | 14 languages | 14 languages | - | not narrowed; a wrong prefix is a 404 |
| Completion of a request | `POST /api/data-request/complete` | no mail, no language | - | - | nothing is sent to the person today |
| Staff notice of a data request | `data_request_staff_notice` | parked, never sent | - | - | - |
| Anonymous events | `attributions.locale` | 14 values since 0006 | 14 values | - | display language, not part of this contract |

Which rows exist: only the CHECK and the code were read, not the live database. `leads.locale` can hold only `tr` and
`en`. The queue has no CHECK, but every writer in the code stores `tr` or `en`.

## Places still to change

These files were being changed by YL-072, YL-072b and YL-064b. They still carry their own rule, with the same result
(tested for all 14 languages). `tests/process-locale.test.ts` lists them with exact counts: remove the entry with the change.

| File | Now | Then |
|---|---|---|
| `src/app/api/leads/route.ts` | `body.locale !== "tr" && body.locale !== "en"` | `!isProcessLocale(body.locale)` |
| `src/app/api/data-request/route.ts` | `body.locale ?? "tr"`, then the same comparison | `body.locale ?? UNSTATED_PROCESS_LOCALE`, `!isProcessLocale(locale)` |
| `src/lib/forms/lead-submission.ts` | `supportsLeadIntake` compares by itself | `return isProcessLocale(locale)`, type `ProcessLocale` |
| `src/server/data-requests.ts` | `"tr" \| "en"` and `?? "tr"` | `ProcessLocale` and `?? UNSTATED_PROCESS_LOCALE` |

`null` as the language of a data request counts as "no language" today (`??`). Keep it.

## Adding a process language (YL-067)

1. The approved mail template: `TEMPLATE_CATALOG` does not compile without it. Set its variable BEFORE the code goes
   live: one missing template holds the verification mails of all languages.
2. A migration that widens `leads_locale_check`. Until it is applied, a lead in the new language fails to store.
3. `PROCESS_LOCALES`, the expected values in the tests, and `langNotice`, which names Turkish and English.

## Does slice b need a column? Yes, before YL-066

Slice a needs none. Once YL-066 opens the forms in 14 languages, a German page stores `en`, and nobody can tell it from
an English page again. Staff then do not know in which language to answer, and a completion mail (up to 90 days later,
when the queue row is gone) has no language at all.

Rejected: storing the page language in `leads.locale` (it would change the meaning of the column, and old code reads it
as a process language); storing it only in the queue payload (it is deleted before a completion mail, and a lead's staff
answer does not go through it); storing both languages on the data request (the process language follows from the page
language, and should follow the newest contract when the mail is sent; the few rows without one are held, see below).

Request for one additive migration, next free number (0016 is YL-061d, 0017 is YL-061e), in the form of `0011`
(own transaction, `lock_timeout`, search path pinned):

```sql
ALTER TABLE leads ADD COLUMN IF NOT EXISTS display_locale text NULL
    CONSTRAINT leads_display_locale_shape CHECK (display_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$');
ALTER TABLE data_requests ADD COLUMN IF NOT EXISTS display_locale text NULL
    CONSTRAINT data_requests_display_locale_shape CHECK (display_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$');
```

- No default and no backfill: `NULL` means "page language not recorded". Old rows are not touched.
- The CHECK is a shape, not a list, so a 15th language needs no migration; the route checks with `isLocale`.
- No new grant: intake has table-level INSERT and mail table-level SELECT (0004). Mail must not get UPDATE on it, and the
  purge role must not get SELECT. The migration should assert both, so it needs 0016 first (0004 gave purge every column).
- Register it in `db/operations/migration-order.json` and `db/operations/read-live-state.sql`.
- Order: the migration first, then the code that writes the column. New code always writes it, also for a caller that
  names only a process language or none (then that language), so `NULL` comes only from old code.
- Going back (slice c): the old code names its columns, so it works with the new column in place; its rows get `NULL`.
  Drop the column only if it must go; that loses only the page language.
- Reader rule: check with `isLocale` first, then `processLocaleFor(display_locale)`. When it is `NULL` or unknown, use the
  stored process language (`leads.locale`, or the queue row while it exists). When that is gone too, hold the mail for
  staff: a guess would answer a Turkish request in English.
- Before it is written to, `/privacy` in 14 languages (text owner, legal approval):
  - it calls `leads.locale` "the page language" today. That stops being true with YL-066, so the page language and the
    language of the record need two separate wordings;
  - it needs the same for the data-request record, which has no field list there;
  - it says the queue record carries the language and is used to send a receipt. For leads the code does neither today;
  - decide whether `CURRENT_NOTICE_VERSION` (`src/lib/consent.ts`) must be raised with it;
  - `tests/privacy-lead-anchor.test.ts` reads only `0002` and will not notice the new columns; extend it.
