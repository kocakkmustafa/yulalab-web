# Mails the site can write (YL-067, YL-068)

Read from the code on 2026-12-22. All forms and mail are off; no mail has been sent through this code.

| Mail | Goes to | When | Subject, text, HTML | Language | Link | Values in it |
|---|---|---|---|---|---|---|
| `data_request_verification` | the person, address from `data_requests` | a data request was made | provider template, one per language; or our own text, see below | provider template: `tr`, `en`; our own text: all 14, see "Which language" | the verification page in that language, token in the fragment | link; the provider template also gets the request type (`access`, `delete`, `correct`) |
| `lead_internal_route`, one lead | our inbox | a lead was stored | provider template | `tr` | none | receipt id, route, intent. No name, address or message |
| `lead_internal_route`, summary (`digest`) | our inbox | notes waited or a limit was reached | same template; `intent` carries sentences from `sendLeadDigest` | `tr` | none | counts and fixed warnings |
| `lead_internal_route`, timer note (`timer`) | our inbox | a timer at GitHub stands still, or GitHub gives no answer (`job-alarms.md`), off by default | our own plain text (`timer-note.ts`) with either sender | `tr` | none | which of our two watchers, time of its last timed run. No person |
| `data_request_staff_notice` | our side, one address per product, off by default | request verified | our own plain text (`staff-notice.ts`) | `tr` | none | kind of request, product, request number, date, page language. No address, nothing typed. See staff-notice.md |
| `lead_receipt` | nobody | old rows only | none, never claimed | - | - | - |

Every mail: from `yula@yulalab.com` with the name `Yula Lab`, replies to the same address (`APPROVED_MAIL_IDENTITY`),
no click or open tracking, one recipient. The completion of a request sends nothing. The mail trigger Worker only calls
the site.

**The sender name has no switch.** `YULA_FROM_NAME` at the host must be exactly `Yula Lab`, the value in the code. With the
former name `YULALAB` the configuration counts as invalid: no mail leaves, neither to a person nor to our inbox, the rows
wait in the queue (a verification at most 30 days), and a new data request is refused with 503 and not stored. So the value changes together with the build that holds this code, and changes back with a way back
to an older build. It applies to the provider's templates and to our own text.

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
   verification page and the three sentences below.
2. A person reads the three sentences of the mail, Turkish and English first ("The three sentences of the mail").
3. One test mail in each language to our own inbox (rendering in real mail clients was not checked).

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
`mail.ts` reads it and `MailMessage.displayLocale` hands it to `ownText` in `mail-content.ts`. The field is required: a
place that forgets it does not compile. Mail to our own inbox has `null`. `locale` and `verificationUrl` stay in the process
language; the renderer moves the link to the language of the mail. The page language is not part of `mailValues`:
with the switch off the provider gets the same request as before.

Before `0019` is applied the column reads as empty and every mail leaves in the process language. The mail role needs the
right to read the column.

An automatic second mail (`mail-recovery.md`) is rendered again from the same row, so it has the language of the first. Only a
change of the switch or of the texts between the two attempts changes it: have all texts deployed before the switch is set.

Tests from the stored row to the request body, switch on and off, with and without the column:
`tests/display-locale-column.test.ts`.

`accountDeletion.langNotice` (`messages/*.json`) says the mail comes only in Turkish and English. It becomes false in all
14 languages when the switch is on: then no language needs
such a notice. Remove it then, not before. With Google or Amazon as the sender ([`mail-google.md`](mail-google.md)) our own texts always go, and the form leaves the notice out by itself.

The only number in the text is the lifetime of the link; a test compares it with `src/lib/locale-format.ts` (spaces aside)
and refuses every other digit.

## The request type (`access`, `delete`, `correct`)

- **Our own text** does not contain it, in any language: it is not passed on to the template, and a test looks for the three words.
- **The provider's stored templates** still get the code word as `requestType`, and what they do with it was not verified.
  Someone with provider access must look for `{{requestType}}` in the subject, the HTML and the plain text of the `tr` and
  the `en` template. If it is there, either remove it or replace it by a condition for each value, for example in Turkish
  `{{#equals requestType "delete"}}silme{{/equals}}`, and the same for `access` and `correct` (not tried here). English needs
  it too: "delete" is a code word there as well. Our code does not change for this; sending a translated word instead would change today's request.

## The three sentences of the mail (YL-067 e)

In all 14 languages in `process-mails.ts`, behind the switch; the meaning is approved (founder, 2026-12-22).

| Paragraph | English | What keeps it true |
|---|---|---|
| 1, new | The link in this email only opens a page. To finish, press “Verify request” on that page. | the name is `VERIFICATION_COPY[locale].button`; a test compares them |
| 2, from the page | This action confirms that the email address on the request belongs to you. | the same as on the page. It stands after 1, so "This action" is the button on the page, not the one in the mail |
| 3, new | The link is valid for 24 hours. | `VERIFICATION_WINDOW_HOURS`; a test compares the text and the SQL of `mail.ts` with it |
| 4, new | If you did not make this request, you can ignore this email. | only an address confirmed on the page counts as verified |

- They belong to this mail, not to the layout: a new mail without a link or without a second button does not get them.
- The 24 hours start when the provider has taken the mail. The sentence names the end, it does not promise more: the link
  works once, and not at all while the outcome of the mail is unknown: during the automatic retries (`retrying`) and while it
  is held for the operator (`mail-recovery.md`). A person whose first mail did arrive can meet the failure text in that time.
- The button of the mail has the same name as the one on the page, as before. Paragraph 1 says what each of them does.
- The request type is not in our own text; it was not part of the approval.

## YL-068

`process-mail-texts.json` lists every text in all 14 languages. An AI session read them on 2026-12-23 (YL-029,
`language-reading.md`); no native speaker has read them. Languages follow `SUPPORTED_LOCALES`: a new page language needs
its texts in `process-mails.ts` and its column in that list. Subject, heading, paragraph 2 and button are the same on the page,
so a change there changes both.

What the reading decided:

- All: paragraph 1 says "the link", because the plain-text form of the mail has no button. The button to press is named and is on the page.
- `en`, `tr`: "the email address on the request"; in Turkish subject and heading use the same form of address as the body.
- `ar`: the subject read like "confirmation of the data request", as if it were done; it now asks, like the heading.
- `ja`: `データのご依頼` could be read as ordering data; it is now `データに関するご依頼`. The button `依頼を確認` stays: the heading and the sentence above it say what it does.
- `hi`: the sentence about the address was a word-for-word copy of the English one and is rewritten with the same meaning.
- `ko` (`확인`), `id` (`Verifikasi`) and `zh-Hans` (`确认`) stay: usual words for this step, and the same on the page and in the mail.

A new PROCESS language is something else: "Adding a process language" in `display-and-process-language.md`.
