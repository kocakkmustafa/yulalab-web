# Mail through Amazon SES, the reserve

A third sender beside Google and SendGrid, switched off. It takes over when Google cannot send for longer. No mail has been sent through it: the
tests answer in Amazon's place. What stands under "The account at Amazon" comes from Amazon's public pages (2027-01-01) and is not verified in an account.

**Nothing changes over by itself.** A person decides, changes the switch and builds. The site never tries a second sender: whoever did not answer may
have taken the mail, and then the person would get it twice. Until then mails wait in the queue, 30 days at most.

| With `"ses"` in `src/data/mail-provider-switch.ts` | Where |
|---|---|
| mails leave through the SES API, version 2, in Frankfurt (`eu-central-1`, fixed in the code) | `src/server/mail-ses.ts`, `src/server/mail-ses-auth.ts` |
| the same mails as with Google: our own text, plain, in the language of the page; `MAIL_SITE_TEXT_ENABLED` and the template ids are not read | `src/server/mail-content.ts` |
| the texts name Amazon, where the data lies (Frankfurt) and the list of addresses it no longer writes to | `src/data/mail-sender-ses.json` |
| tracking of opening and clicks is refused with every mail | `src/server/mail-ses.ts` |
| same queue, same limits, same rule "never twice"; `MAIL_EVENTS_PUBLIC_KEY` is not used | `tests/mail-ses-queue.test.ts` |

## Settings

| Name | What |
|---|---|
| `MAIL_SES_KEY_ID` | the name of a lasting access key (begins with `AKIA`) |
| `MAIL_SES_SECRET_KEY` | the secret key to it. Secret |

The address and the name in the mail stay `YULA_MAIL_FROM` and `YULA_FROM_NAME`. A setting that is missing or not usable: no mail leaves, no attempt is
spent, `GET /api/mail` counts `skipped` and names it in `missingConfig`, and the deletion form answers that it is closed. No other sender takes over.

## When to change over

| Google | Do |
|---|---|
| answers "limit reached" | wait: it ends within a day, and the mails wait |
| is down (`https://www.google.com/appsstatus`) | wait some hours first. A change takes a build, and another one back |
| has blocked the account or the key, or is down for a day | change over |

Look at the held mails first ([`mail-recovery.md`](mail-recovery.md)): a held one may have left through Google. Released after the change, it leaves through Amazon.

## The account at Amazon (once, long before it is needed)

The owner of the account does this; the key goes from there to the host and to nobody else.

1. An account, with a second factor for the sign-in. It asks for a card: the owner decides.
2. Region **Frankfurt**. Everything below holds for one region only.
3. SES > Identities: the domain `yulalab.com`, with DKIM. SES shows three DNS records: enter them, the records of the mailbox stay as they are. Wait for "Verified".
   "Email feedback forwarding" stays on: a mail that comes back then goes to the sender address.
4. SES > Account dashboard: request **production access** (transactional mails, a few a day, only to people who asked). Before that the account is in
   the "sandbox": mails to confirmed addresses only, 200 in 24 hours. It can take days and can be refused. **Without it the reserve is none.**
5. IAM: a user without sign-in and with these permissions only, and one access key for it:
   - `ses:SendEmail` and `ses:SendRawEmail`, for the domain from step 3;
   - `ses:ApplyTrackingConfigurationOverrides`, for `"Resource": "*"` (it cannot be narrowed to a domain). Every mail says that it must not be tracked, and
     Amazon asks for this permission of its own for that. **Without it every mail is refused** (403, "our account" in the table below).
6. Enter both settings at the host. They change nothing while the switch names somebody else.
7. SES > Account dashboard > Suppression list: read "An address that Amazon no longer writes to" below.

## What must be there at Google

The steps are in [`mail-google.md`](mail-google.md), "Settings" and "Switching on". For the change over nothing is needed there. The key at Google stays, for the way back,
unless it was the reason for the change: then delete it there first ([`cards/key-leaked.md`](cards/key-leaked.md)).

## Switching on

1. The account is out of the sandbox, the domain is "Verified", both settings stand at the host.
2. The sentences of `mail-sender-ses.json` have their approval.
3. `"ses"` in `mail-provider-switch.ts`, a commit of its own, with a new day and a company of Amazon for `mailSender` in `legal-recipients.ts`: the one the contract is with (it stands on the bill).
   The company of the sender before is refused, and the texts do not build with it.
4. Build and deploy. `GET /api/mail` names nothing in `missingConfig`.
5. One request of our own on the deletion page, one mail: sender, address, language, link, and in its header SPF, DKIM and DMARC "pass". One contact message of our own: the note is in the inbox.

Mails that waited leave now, by themselves and once. Requests from before keep their links.

**Way back:** the former name in the switch, its day and company, a new build; then step 5 again. Both settings may stay. Quickly and without a build: take `MAIL_SES_SECRET_KEY` out at
the host, or switch the key off in IAM. Mails then wait, and the deletion form is closed meanwhile.

The version that runs before the change is a safe way back only if its own sender works again ([`cloudflare-rollback.md`](cloudflare-rollback.md)).

## What Amazon answers, and what happens

| Answer | Meaning here |
|---|---|
| accepted | the row is done |
| 429, or 400 with a limit as its name (`LimitExceeded`, `Throttling`) | limit reached or too fast: the run stops, no attempt is spent, the next run tries again |
| 401, 403, 404; 400 `AccountSuspended`, `SendingPaused`, `MailFromDomainNotVerified`, a wrong signature; `MessageRejected` with "Email address is not verified" | our account: the run stops, no attempt is spent, a line in the log. 403 is also a permission of step 5 that is missing. The last one is a domain that is not set up, or the sandbox |
| any other 400 | this mail is refused: one attempt |
| no answer, 408, 5xx | unknown, because Amazon may have taken the mail: the run stops. A note to ourselves is held for an operator; a verification mail is sent again, at most five times in all ([`mail-recovery.md`](mail-recovery.md)) |

Neither key, signature, address nor Amazon's own words get into an error or a log line.

## "Accepted" is not "arrived"

As with Google: `delivered` means that Amazon took the mail. A mail that comes back is a message in the mailbox of the sender address. No copy of a sent mail is kept
there, and no report reaches the site.

**An address that Amazon no longer writes to.** After a hard bounce or a complaint Amazon keeps the address on the suppression list of the account and takes further mails
to it without delivering them, until somebody removes it. The person asks for a link, the site says it is on its way, and nothing comes. If somebody writes
that no mail arrives: look there, and remove the address when it is a right one.

## Limits

The site sends at most `MAIL_RUN_LIMIT` mails in 24 hours by itself, far below Amazon's limits outside the sandbox and below 200 in it. Amazon counts bounces and
complaints, and pauses an account with too many.

Sources: Amazon SES Developer Guide, "Service quotas errors", "Request production access", "Using the account-level suppression list", "Using configuration overrides", "Receiving Amazon SES
notifications by email"; SES API v2 Reference, "SendEmail".
