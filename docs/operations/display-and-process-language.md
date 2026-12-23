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
| Contact page | `contact/page.tsx`, `supportsLeadIntake` | form | form (YL-066) | no | the form in the page language; while intake is closed a notice and the mail address |
| Studio page | `studio/page.tsx`, same check | form | form (YL-066) | no | the same |
| Consulting page | `consulting/page.tsx`, same check | form | form (YL-066) | no | the same; while intake is closed only the mail address, in every language |
| Lead form, client | `leadLanguages` | as it is | `en`, with the page language beside it | no | a sentence at the form: the interface language does not promise the language of the answer |
| Lead route | `POST /api/leads` | accepted | 400 for `locale`, accepted as `displayLocale` | no | the site sends it only as `displayLocale` |
| Lead row | `leads.locale`, CHECK `tr`, `en` | as sent | `en`; the page language in `leads.display_locale` | - | - |
| Same lead again in another language | `createLead` | first receipt | - | **yes** | `leads.locale` keeps the language of the first one |
| Lead note to us | `lead_internal_route`, always `tr` | the note names the page language | the same | no | staff see in which language the person read the page (from migration `0021` on) |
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
| Staff notice of a data request | `data_request_staff_notice` | off by default; `tr`, names the page language (staff-notice.md) | - | - | - |
| Anonymous events | `attributions.locale` | 14 values since 0006 | 14 values | - | display language, not part of this contract |

Which rows exist: only the CHECK and the code were read, not the live database. `leads.locale` can hold only `tr` and
`en`. The queue has no CHECK, but every writer in the code stores `tr` or `en`.

`null` as the language of a data request counts as "no language" (`??`), also for `displayLocale`.

## The forms in 14 languages (YL-066)

Contact, consulting and studio use two forms, `LeadForm` and `StudioApplicationForm`. Whether they are there is decided by
`LEADS_ENABLED` alone (studio also `STUDIO_ENABLED`), read at build time.

| Page language | Switch off: contact | Switch off: studio | Switch off: consulting | Switch on, all three | Texts missing |
|---|---|---|---|---|---|
| `tr`, `en` | mail addresses | "closed" and the way to contact | mail address | form and mail address | none |
| `es-419`, `pt-BR`, `de`, `fr`, `ja`, `ar`, `it`, `ko`, `id`, `pl`, `hi`, `zh-Hans` | notice "no form in this language yet" and mail addresses | the same notice and the mail address | mail address | form and mail address | none; `replyLanguageNote` was added in both forms |

- **Success** is shown only for a 201 with a receipt number. Everything else keeps what was typed and says what is known:

| Answer | Contact, consulting | Studio |
|---|---|---|
| intake closed (503, named) | closed, address | closed, address |
| 429 | limit reached, address | the same |
| 403 origin, unknown 4xx, a 400 for something no field shows | could not send, address | could not send, address |
| 413 | message too long; focus goes to the message | could not send, address |
| 403 challenge | check refused, address | the same |
| spam check down (503, named) | cannot record now, address | could not send, address |
| other 5xx, lost connection, 15 s without an answer, 2xx without a receipt | not confirmed, may have been recorded; same content again is safe | the same |
| 400 for a field, no consent | the sentence at that field and at the button; focus goes to the field, unless the person has moved on | the same, to the first of several |

- **Narrow screen:** fields have 16 px text (below that iOS zooms in on focus). **Right to left:** the hidden trap field sits
  on the start side (with `left` the Arabic page became 9999 px wide), the mail field stays left to right, receipt numbers
  are isolated.
- **Before `LEADS_ENABLED` is switched on:** migration `0019`, the approved privacy text (last section), the form texts read
  in every language (done by an AI session, 2026-12-23, `language-reading.md`; the founder chose on that day to have no outside reader). Way back: switch off and build again; stored rows stay readable.
- Tests: `tests/forms-page-languages.test.tsx` (each form, language and answer), `tests/locale-pages.test.tsx` (switch on and
  off), `e2e/contact.spec.ts` (de, ar, ja at 320 and 390 px) and
  `e2e/consulting.spec.ts`, in the CI job with the switch on. That job reports and does not block, and it does not switch the
  studio on: the open studio form has no browser test.

## Adding a process language (YL-067)

1. The texts in `PROCESS_MAILS` (`process-mails.md`) and the approved mail template: `TEMPLATE_CATALOG` does not compile
   without it, `PROCESS_MAILS` neither. Set its variable BEFORE the code goes
   live: one missing template holds the verification mails of all languages.
2. A migration that widens `leads_locale_check`. Until it is applied, a lead in the new language fails to store.
3. `PROCESS_LOCALES`, the expected values in the tests, and `langNotice`, which names Turkish and English.

## The page language in the record (YL-065 b and c)

Why: with the forms open in 14 languages (YL-066) a German page stores `en`, and nobody could tell it from an English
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

### The staff note and the page language

The note to our inbox is Turkish and names the page language behind the topic: `… · Sayfa dili: de` (`resolveRecipient` in
`mail.ts`). The provider's template prints the topic as text, so it did not change. Only a language code of ours is
printed; an empty or unknown value sends the note without it. The mail role may read `leads.display_locale` since migration
`0021`; before it the note stays as it was. The summary mail names no language.

### Before `LEADS_ENABLED` is switched on

The privacy page has to describe both columns, the page language and the language of the record, in 14 languages (YL-073,
text owner). `tests/privacy-lead-anchor.test.ts` lists `display_locale` as waiting for its wording: empty that list with the text.
