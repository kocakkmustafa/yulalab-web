# Mails the site can write (YL-067)

Read from the code on 2026-12-22. All forms and mail are off; no mail has been sent through this code.

| Mail | Goes to | When | Subject, text, HTML | Language | Link | Values in it |
|---|---|---|---|---|---|---|
| `data_request_verification` | the person, address from `data_requests` | a data request was made | provider template, one per language; or our own text, see below | `tr`, `en` | the verification page in that language, token in the fragment | request type (`access`, `delete`, `correct`), link |
| `lead_internal_route`, one lead | our inbox | a lead was stored | provider template | `tr` | none | receipt id, route, intent. No name, address or message |
| `lead_internal_route`, summary (`digest`) | our inbox | notes waited or a limit was reached | same template; `intent` carries sentences from `sendLeadDigest` | `tr` | none | counts and fixed warnings |
| `data_request_staff_notice` | nobody | request verified | none, parked until the purge | - | - | YL-063 |
| `lead_receipt` | nobody | old rows only | none, never claimed | - | - | - |

Every mail: from `yula@yulalab.com` with the name `YULALAB`, replies to the same address (`APPROVED_MAIL_IDENTITY`; the
brand is written "Yula Lab" elsewhere, a founder decision), no click or open tracking, one recipient. The completion of a
request sends nothing. The mail trigger Worker only calls the site.

## The words of today are not in this repository

The provider stores subject, text and HTML of its three templates. Nobody recorded them here, and whether they have a
plain-text part, or how they escape the values, was **not verified** (that needs the provider account). One value is
known to be a raw English word: `requestType` is `delete` in the Turkish mail too. If the Turkish template prints it as
it is, that mail mixes two languages.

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
names an unknown one, is too long or has a line break is refused too. Arabic is marked right to left; long words wrap (tested in the HTML, not in a mail client).

No mail of today has a value typed by a person. A mail client turns a typed `www...` into a link, and escaping cannot
prevent that. Do not put typed text into a mail to an address that is not verified yet.

## Before the switch is set to 1

1. Someone with provider access copies the stored templates (subject, plain text, HTML, `tr` and `en`) next to the texts in
   `process-mails.ts`. Where they differ, the founder or the text owner picks one. Ours are the published sentences of the
   verification page, not approved mail copy.
2. Decide the sentence and the button. They come from the page, where the button confirms. In the mail the button only
   opens that page, and the person must press a second one there: "This action confirms..." can make them stop too early.
3. Decide whether the mail also needs these; none of them has a text yet: how long the link works (24 hours), "ignore
   this mail if you did not ask", and which kind of request it is.
4. One test mail in each language to our own inbox (rendering in real mail clients was not checked).

## Slice b and YL-068

`process-mail-texts.json` is the list for the translator. The page already has the same four sentences in all 14
languages. For each language also follow "Adding a process language" in `display-and-process-language.md`.
