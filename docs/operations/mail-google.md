# Mail through Google Workspace (YL-094)

A second sender beside SendGrid, switched off. No mail has been sent through it: the tests answer in Google's place.
If Google cannot send for longer, a person changes over to Amazon SES: [`mail-ses.md`](mail-ses.md).

One switch: `MAIL_PROVIDER` in `src/data/mail-provider-switch.ts`, `"sendgrid"` today. It is a constant and not a setting of the
host, because the pages are built ahead: what the privacy texts say about the sender, and what the sender does, come from the same build.

| With `"google"` | Where |
|---|---|
| mails leave through the Gmail API, with the permission `gmail.send` and no other | `src/server/mail-google.ts`, `src/server/mail-google-auth.ts` |
| every mail is our own text, plain text, in the language of the page; `MAIL_SITE_TEXT_ENABLED` and the template ids are not read | `src/server/mail-content.ts` |
| the texts name Google; the note under the deletion form that mails come in two languages only is gone | `src/data/mail-sender-google.json`, `AccountDeletionRequestForm.tsx` |
| `MAIL_EVENTS_PUBLIC_KEY` is not used | `src/server/staff-notice.ts` |

## Settings

| Name | What |
|---|---|
| `MAIL_GOOGLE_KEY` | the whole key file (JSON) of the service account. Secret |
| `MAIL_GOOGLE_USER` | the Workspace user in whose name the mails leave: the user itself, not an alias of it |

The address and the name in the mail stay `YULA_MAIL_FROM` and `YULA_FROM_NAME`. If that address is an alias, it must be a "send mail as" address of the user:
otherwise Gmail puts the user's main address in its place. Only a test mail shows it.

A setting that is missing or not usable: no mail leaves, no attempt is spent, `GET /api/mail` counts `skipped` and names it in `missingConfig`, and the
deletion form answers that it is closed. SendGrid never takes over, even if its key is still there.

## What Google answers, and what happens

| Answer | Meaning here |
|---|---|
| accepted | the row is done |
| 429, or 403 with a limit as its reason | limit reached or too fast: the run stops, no attempt is spent, the next run tries again |
| 401, any other 403, 404, 400 "failed precondition"; or the token is refused | our account: the run stops, no attempt is spent, a line in the log. An access token that was refused is thrown away |
| any other 400 | this mail is refused: one attempt |
| no answer, 408, 5xx | unknown, because Google may have taken the mail: the run stops. A note to ourselves is held for an operator; a verification mail is sent again, at most five times in all ([`mail-recovery.md`](mail-recovery.md)) |

Nothing of the mail has left while the token is asked for, so every failure there is a certain "not sent", silence too. The token lives in the memory of
one process, for less than an hour. Neither key nor token, address or Google's own words get into an error or a log line.

## Limits

The mails share the daily limit of that user's own mailbox: a limit that is hit stops the person's own mails as well, for up to a day. The site
stays far below it by itself: at most `MAIL_RUN_LIMIT` mails in 24 hours, a number in the code. The `MAIL_QUOTA_...` settings only make it
smaller (`tests/mail-google-queue.test.ts`). Another program that sends as the same user needs a limit of its own.

## "Accepted" is not "arrived"

`delivered` in the answer of `GET /api/mail`, `lastSent` in `/api/health/jobs` and `delivered_at` in the queue mean: Google took the mail. There is no report
afterwards. A mail that comes back is a message in the mailbox of the sending user: somebody has to read it. A copy of every mail,
with the person's address, stays under "Sent"; no job of this site deletes it.

## Switching on

1. The two settings stand at the host. The key file is entered by its owner, never sent to anybody.
2. `data_requests.display_locale` is there (migration 0019) and the mail role may read it: otherwise every mail leaves in Turkish or English while no page says so.
3. `"google"` in `mail-provider-switch.ts`, a commit of its own. With the next privacy texts: the day of `mailSender` in `legal-recipients.ts` is new, and both companies there are the same.
4. Build and deploy. `GET /api/mail` names nothing in `missingConfig`.
5. One request of our own on the deletion page, one mail: sender name and address, language, link. One contact message of our own: the note is in the inbox.

A staff notice that still waits for a report of SendGrid counts as held from then on (step 5 of `mail-recovery.md`).

**Way back:** `"sendgrid"` and a new build. Quickly and without a build: take `MAIL_GOOGLE_KEY` out at the host (deleting the key at Google alone is not enough: an access token already handed out works for up to an hour more). Mails wait in the queue, 30 days at most, and
the deletion form is closed meanwhile.
