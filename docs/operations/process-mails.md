# Mails the site can write (YL-067, YL-068)

Read from the code on 2026-12-22. All forms and mail are off; no mail has been sent through this code.

| Mail | Goes to | When | Subject, text, HTML | Language | Link | Values in it |
|---|---|---|---|---|---|---|
| `data_request_verification` | the person, address from `data_requests` | a data request was made | provider template, one per language; or our own text, see below | provider template: `tr`, `en`; our own text: all 14, see "Which language" | the verification page in that language, token in the fragment | link; the provider template also gets the request type (`access`, `delete`, `correct`) |
| `lead_internal_route`, one lead | our inbox | a lead was stored | provider template | `tr` | none | receipt id, route, intent. No name, address or message |
| `lead_internal_route`, summary (`digest`) | our inbox | notes waited or a limit was reached | same template; `intent` carries sentences from `sendLeadDigest` | `tr` | none | counts and fixed warnings |
| `data_request_staff_notice` | our side, one address per product, off by default | request verified | our own plain text (`staff-notice.ts`) | `tr` | none | kind of request, product, request number, date, page language. No address, nothing typed. See staff-notice.md |
| `lead_receipt` | nobody | old rows only | none, never claimed | - | - | - |

Every mail: from `yula@yulalab.com` with the name `YULALAB`, replies to the same address (`APPROVED_MAIL_IDENTITY`; the
brand is written "Yula Lab" elsewhere, a founder decision), no click or open tracking, one recipient. The completion of a
request sends nothing. The mail trigger Worker only calls the site.

## The words of today are not in this repository

The provider stores subject, text and HTML of its three templates. Nobody recorded them here, and whether they have a
plain-text part, or how they escape the values, was **not verified** (that needs the provider account). One value is
known to be a raw English word: `requestType` is `delete` in the Turkish mail too. If a template prints it as it is, the
person reads a code word: see "The request type".

So "the same as before" is proven for what the code sends: the whole request to the provider, field by field, in both
languages (`tests/mail-render.test.ts`). The one change is the Turkish link, which now names its language: the old
address showed the German page in a German browser (`e2e/data-request-verification.spec.ts`).

## The shared template

- `src/server/mail-render.ts`: one layout, three parts (subject, plain text, HTML). `src/server/process-mails.ts`: the
  mails to people, with their variables and texts.
- Every mail to a person is rendered before it is sent. If that is refused, nothing leaves: the row counts as a failed
  attempt, and after the last one it is reported as `dead`.
- `MAIL_SITE_TEXT_ENABLED`: only `1` sends our own text. Otherwise the provider's template is sent, as before. The template
  ids stay required in both cases.

| Place | What happens to a value |
|---|---|
| Subject | one line: line breaks and control characters become a space |
| Plain text | the same, so a value cannot start a new line |
| HTML | the same, then escaped and isolated with `<bdi>` |
| Link | must be exactly our page in the language of the mail, with the expected fragment; otherwise refused |
| All text values | direction marks removed, cut at the length of the variable between visible characters, empty is refused |

A missing variable, language or text does not compile, and is refused at run time. A translation that loses a variable,
names an unknown one, is too long or has a line break is refused too. Arabic is marked right to left, its address is a
left-to-right line of its own; long words wrap (looked at in a browser at 320 px, not in a mail client).

No mail of today has a value typed by a person. A mail client turns a typed `www...` into a link, and escaping cannot
prevent that. Do not put typed text into a mail to an address that is not verified yet.

## Before the switch is set to 1

1. Someone with provider access copies the stored templates (subject, plain text, HTML, `tr` and `en`) next to the texts in
   `process-mails.ts`. Where they differ, the founder or the text owner picks one. Ours are the published sentences of the
   verification page, not approved mail copy.
2. Decide the sentence and the button. They come from the page, where the button confirms. In the mail the button only
   opens that page, and the person must press a second one there: "This action confirms..." can make them stop too early.
3. Decide the proposed sentences below: the second button, the 24-hour limit, "ignore this mail", the request type.
4. One test mail in each language to our own inbox (rendering in real mail clients was not checked).

## Which language (YL-067 b, YL-068)

Our own text exists in all 14 page languages. Subject, plain text, HTML (`lang`), link and
the page behind the link are always one language (`tests/process-mails-languages.test.ts`).

`personMailLocale(stored, display)` in `process-mails.ts` decides: a known page language gets its own text, anything else leaves
the process language. None falls back to English. A new page language does not
compile without its text.

| Stored page language (`display_locale`) | Our own text | Provider template (switch off) |
|---|---|---|
| no column yet, `NULL`, or a value we do not know | the process language, `tr` or `en`, as today | process language |
| one of the 14 | that language | process language |

The page language is stored with the request (`data_requests.display_locale`, migration `0019`). `resolveRecipient` in
`mail.ts` reads it and `MailMessage.displayLocale` hands it to `siteText` in `mail-sendgrid.ts`. The field is required: a
place that forgets it does not compile. Mail to our own inbox has `null`. `locale` and `verificationUrl` stay in the process
language; the renderer moves the link to the language of the mail. The page language is not part of `dynamicTemplateData`:
with the switch off the provider gets the same request as before.

Before `0019` is applied the column reads as empty and every mail leaves in the process language. The mail role needs the
right to read the column.

An automatic second mail (`mail-recovery.md`) is rendered again from the same row, so it has the language of the first. Only a
change of the switch or of the texts between the two attempts changes it: have all texts deployed before the switch is set.

Tests from the stored row to the request body, switch on and off, with and without the column:
`tests/display-locale-column.test.ts`.

`accountDeletion.langNotice` (`messages/*.json`) says the mail comes only in Turkish and English. It becomes false in all
14 languages when the switch is on: then no language needs
such a notice. Remove it then, not before.

There is no number or date in the text. One that is added is written with `src/lib/locale-format.ts`; a test refuses every digit until then,
and must then compare with the formatted value.

## The request type (`access`, `delete`, `correct`)

- **Our own text** does not contain it, in any language: it is not passed on to the template, and a test looks for the three words.
- **The provider's stored templates** still get the code word as `requestType`, and what they do with it was not verified.
  Someone with provider access must look for `{{requestType}}` in the subject, the HTML and the plain text of the `tr` and
  the `en` template. If it is there, either remove it or replace it by a condition for each value, for example in Turkish
  `{{#equals requestType "delete"}}silme{{/equals}}`, and the same for `access` and `correct` (not tried here). English needs
  it too: "delete" is a code word there as well. Our code does not change for this; sending a translated word instead would change today's request.

## PROPOSAL, not approved, not in the code (founder question 11)

Turkish and English only; the other 12 languages follow after his yes.

| Sentence | tr | en |
|---|---|---|
| Second button on the page | Bağlantı bir sayfa açar. Doğrulamayı tamamlamak için o sayfadaki “Talebi doğrula” düğmesine basın. | The link opens a page. To finish, press “Verify request” on that page. |
| Time limit | Bağlantının süresi, bu e-posta gönderildikten {duration} sonra dolar. | The link expires {duration} after this email is sent. |
| Not asked for | Bu talebi siz yapmadıysanız bu e-postayı yok sayabilirsiniz. O sayfada onay verilmezse talep doğrulanmış sayılmaz. | If you did not make this request, you can ignore this email. Without confirmation on that page, the request does not count as verified. |
| Request type | Talep türü: {type} | Type of request: {type} |

- `{duration}` is "24 saat" / "24 hours", from `formatNumber(24, locale, { style: "unit", unit: "hour", unitDisplay: "long" })`.
  The limit stands in the SQL of `mail.ts` (`interval '24 hours'`); `VERIFICATION_WINDOW_HOURS` in `data-requests.ts` says the
  same but nothing uses it. Let the SQL and the text both use that constant, so that the text cannot name another time.
- The sentence names an end, not a guarantee: the link works once, and not at all while a mail with an unknown outcome is
  held for the operator (`mail-recovery.md`).
- The name of the button must stay the one of the page (`VERIFICATION_COPY[locale].button`).
- Order: the second-button sentence stands before the published paragraph, so that "This action" means the button on the page.
- Recommended with it: "not asked for" and the request type, because confirming lets a request, also a deletion, go ahead.
- `{type}` (erişim, düzeltme, silme / access, correction, deletion) comes from a list per language, never from the stored code word; an unknown value is refused.

## YL-068

`process-mail-texts.json` lists every text in all 14 languages for the person who checks a language. `ar`, `ja`, `ko`, `id`,
`hi` and `zh-Hans` are the published page sentences; **no native speaker has read them as mail text**. Languages follow
`SUPPORTED_LOCALES`: a new page language needs its texts in `process-mails.ts` and its column in that list.

Questions for a native reader (the sentences are the same on the page, so an answer changes both):

- All: "This action confirms..." above a button that only opens a page (step 2 before the switch).
- `ar`: does the subject ask the person to act, or say that the request is confirmed? Is the form of address `أكّد` right for everyone?
- `ja`: can `データのご依頼` be read as ordering data, and `依頼を確認` as "view the request"? The button lacks the polite `ご` of the heading.
- `ko`: is `인증` clearer than `확인`, which can also mean "view"? Does the paragraph sound translated?
- `id`: `Verifikasi` or `Verifikasikan` in the heading and on the button?
- `hi`: do `कार्रवाई पुष्टि करती है` and `अनुरोध का ईमेल पता` sound natural?
- `zh-Hans`: can `确认请求` be read as approving the request? Is `验证` clearer?

A new PROCESS language is something else: "Adding a process language" in `display-and-process-language.md`.
