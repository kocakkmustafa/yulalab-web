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
| Data request without a language | `UNSTATED_PROCESS_LOCALE` | `tr`, as before |
| Page language with the form | `displayLocale` in the request, checked with `isLocale` | optional; unknown is refused (400) |
| Page language in the record | `display_locale` on `leads` and `data_requests` (migration `0019`) | empty means "not recorded" |
| Language of an answer to a stored record | `answerLocaleFor(display_locale, stored process language)` | see "The page language in the record" |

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
| Deletion form | `deletionRequestPayload` | as it is | `en` | no | the form in the page language plus `langNotice`: the mail comes in English (wrong once our own text is switched on, see `process-mails.md`) |
| Data-request route | `POST /api/data-request` | accepted | 400 `locale` | no | the site never sends it |
| Data-request route, no language | same | `tr` | `tr` | **yes** | a caller that is not our form gets a Turkish mail |
| Queue row | `event_outbox.payload_json.locale`, no CHECK | as sent | `en` (from the form) | no | the page language is in `data_requests.display_locale` since `0019` |
| Same request again in another language | `createDataRequest` | duplicate | duplicate | **yes** | the mail stays in the language of the first request |
| Verification mail | `mail-render.ts`, `templateFor` | in its own language | English; with our own text switched on, the page language where we have a text | no | announced by `langNotice` while the switch is off; every mail: `process-mails.md` |
| Stored value unknown | `resolveRecipient` in `mail.ts` | - | - | **yes** | no mail; for staff the mail monitor stays red (503 while `blocked` > 0) without the cause, until the purge removes the row |
| Link in the mail | `dataRequestVerificationUrl` | `/tr/...` or `/en/...` | `/en/...`; in our own text the language of the mail | **yes** | from the provider's template an English page, although the page exists in 14 languages; from our own text the page in the language of the mail |
| Turkish link opened | `/tr/...`, then a redirect that sets the language | Turkish page | - | no | YL-067 a; before, a browser set to German showed the German page. It still does when the browser refuses cookies: the redirect keeps the language in one |
| Confirmation page | `data-request/verify/route.ts` | 14 languages | 14 languages | - | not narrowed; a wrong prefix is a 404 |
| Completion of a request | `POST /api/data-request/complete` | no mail, no language | - | - | nothing is sent to the person today |
| Staff notice of a data request | `data_request_staff_notice` | parked, never sent | - | - | - |
| Anonymous events | `attributions.locale` | 14 values since 0006 | 14 values | - | display language, not part of this contract |

Which rows exist: only the CHECK and the code were read, not the live database. `leads.locale` can hold only `tr` and
`en`. The queue has no CHECK, but every writer in the code stores `tr` or `en`.

`null` as the language of a data request counts as "no language" (`??`), also for `displayLocale`.

## Adding a process language (YL-067)

1. The texts in `PROCESS_MAILS` (`process-mails.md`) and the approved mail template: `TEMPLATE_CATALOG` does not compile
   without it, `PROCESS_MAILS` neither. Set its variable BEFORE the code goes
   live: one missing template holds the verification mails of all languages.
2. A migration that widens `leads_locale_check`. Until it is applied, a lead in the new language fails to store.
3. `PROCESS_LOCALES`, the expected values in the tests, and `langNotice`, which names Turkish and English.

## The page language in the record (YL-065 b and c)

Why: once YL-066 opens the forms in 14 languages, a German page stores `en`, and nobody could tell it from an English
page again. Staff would not know in which language to answer, and a completion mail (up to 90 days later, when the
queue row is gone) would have no language at all. Rejected: the page language in `leads.locale` (it changes the meaning
of a column that old code reads as a process language) and only in the queue row (deleted too early).

Migration `0019_display_locale.sql`: `display_locale text NULL` on `leads` and `data_requests`, with a CHECK on the shape
only, so a 15th language needs no migration. No default, no backfill, no row, right or rule changes. It needs `0016` and
the settings `yulalab.mail_role` and `yulalab.purge_role`, and stops if mail could write the column or purge read it.

- **Stored is only what the caller said.** The three forms send `displayLocale`. A caller that does not (another program,
  a page loaded before the release) gets `NULL`. This differs from the request of slice a, which stored the process
  language instead: a German page from before the release sends only `en`, and `en` would then be a false page language.
- **Reader rule:** `answerLocaleFor`. A known page language decides; empty or unknown leaves the stored process language,
  so every old row means what it meant; when that is gone too the result is `null`: hold it for staff. Nothing calls it
  yet, the first reader is the completion mail. **One step comes before it for a mail to a person: our own mail text in
  the page language, if there is one.** A page language without such a text would go through `processLocaleFor`. That is
  `personMailLocale` (`process-mails.md`), and the verification mail uses it (YL-067 c): `mail.ts` reads `display_locale`
  with the request and hands it on as `MailMessage.displayLocale`, a required field. It has an effect only with
  `MAIL_SITE_TEXT_ENABLED=1`; the provider's templates stay in the process language.
- Without `0019` the mail code reads the page language as empty and sends as before.
- The same form sent again from a page in another language keeps the first page language, like `locale`.
- **Order:** the migration first, then the code. The other way round works too: the code asks the catalog inside its
  transaction, stores the record without the page language and logs `display_locale_not_stored` (no content).
- **Busy tables:** `0019` waits at most 400 ms for each table, then stops with nothing changed (`lock timeout`): a lead has
  1 s for the database. Run it again when the backup or the long query is over.
- **Way back:** the previous code names its columns and works with `0019` in place; its rows get `NULL`. Drop the columns
  only if they must go (command in the header of `0019`); that loses only the page languages.
- **A page that is open during a rollback** still sends `displayLocale`, which the previous route refuses (400
  `unknown_field`, nothing stored). The person sees an error; a reload fixes it. Roll back while `LEADS_ENABLED` is off
  or accept this for the open pages.
- Tests: `tests/display-locale-column.test.ts` (roll-out and way back with the real roles), `tests/db-role-matrix.test.ts`.

### Request: the staff note names the page language

Not done, it needs new text. The note to our inbox is a template stored at the mail provider; it knows `receiptId`,
`route` and `intent` and has no place for a language. Until the template gets one line for it (for example "Sayfa dili:
{{pageLanguage}}"), staff read `leads.display_locale`. The code change is then one value in `resolveRecipient` (`mail.ts`,
the mail role can already read the column).

### Request to YL-073: `/privacy` in 14 languages, before `LEADS_ENABLED` is switched on

- It calls `leads.locale` "the page language". The forms open only in Turkish and English today, so that is still true;
  it stops being true with YL-066. The page language and the language of the record need two separate wordings.
- The data-request record needs the same; it has no field list there. For it the difference exists as soon as
  `LEADS_ENABLED` is on: the deletion form then opens in all 14 languages. No test checks that record against the page.
- It says the queue record carries the language and is used to send a receipt. For leads the code does neither today.
- Decide whether `CURRENT_NOTICE_VERSION` (`src/lib/consent.ts`) must be raised with it.
- `tests/privacy-lead-anchor.test.ts` now sees columns of later migrations and lists `display_locale` as waiting for its
  wording: empty that list with the text.
