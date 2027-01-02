# The note about a verified data request (YL-063)

When a person opens the link in their verification mail, one row `data_request_staff_notice` is queued in the same
statement. This is the mail that tells our side about it. **Off by default**; there is no address in the code.

## Configuration

Read by `src/server/staff-notice.ts`; the format of the provider's reports is in `src/server/mail-sendgrid-events.ts`.

| Variable | Meaning | Needed |
|---|---|---|
| `STAFF_NOTICE_ENABLED` | the switch: `1` is on, empty or `0` is off | - |
| `STAFF_NOTICE_TO` | gets requests without a product, and those of a product without its own address | with the switch |
| `STAFF_NOTICE_TO_LIFEOS`, `STAFF_NOTICE_TO_MOTION` | the desk of one product; Ostinato is `motion` | no |
| `MAIL_EVENTS_PUBLIC_KEY` | the mail provider's **public** key for signed events, see "Did it arrive?" | no, but recommended |

- **Off:** nothing is sent; the row, with the product in it, waits in the queue without a fault until the switch is on or the purge takes it (30 days). A note queued by a release before this one names no product and goes to `STAFF_NOTICE_TO`: look the product up in the request.
- **On, but `STAFF_NOTICE_TO` is missing or any value is wrong:** the whole notice is refused. Nothing is sent, no attempt
  is spent, `GET /api/mail` answers 503 and names the variables in `missingConfig`, never their values. A wrong address of
  one product is not quietly replaced by the common one.
- An address is one plain address. A typing mistake that is a valid address cannot be seen by the code: send a test first.

## What is in it

Plain text in Turkish, our own words, no template at the provider: the kind of request, the product, the number of the
request, when it came in, and the language of the page. **Not** in it: the person's address or anything they wrote. The number
and the product are what `POST /api/data-request/complete` needs (data-request-completion.md). The address is read with [`desk-read.md`](desk-read.md). Logs hold neither the
recipient, nor the number, nor the address.

## When it leaves

- Right after the answer to the opened link, in the background of the same request (`after` in
  `src/app/api/data-request/route.ts`): one ordinary, bounded mail run. The person never waits for it and never sees it fail.
- If that run is cut off, or another one is working, the timer of `/api/mail` sends it. One consumer at a time, so it is sent once.
  The timers call only while `LEADS_ENABLED=1`. With closed forms a link can still be opened; if its own run fails then,
  nothing repeats it and nothing reports it: after closing the forms, call `/api/mail` by hand until `remaining` is 0.
- After the verification mails and before the lead notes. It shares the 39 single staff mails of a day with them, so the
  day still ends at 100 mails; while the switch is on, a lead note may therefore wait a day. A quota (mail-quotas.md)
  treats it like a lead note.
- A clear refusal is tried again, at most 5 times in total. After an unknown outcome it is **held**, not repeated.
- `/api/health/jobs` counts it like any other mail while the switch is on: it raises the alarm after 30 minutes, and at once when it is held (`job-alarms.md`).
- A note that has not left after 24 hours: `staffNoticeOverdue`, 503 and a log line in every run.
- If the request is gone, its note is passed over and the purge deletes it. A request that was completed before its note
  left still gets one: this role may not read the completion, so the note says "if the record is not closed yet".

## Did it arrive?

The provider's "accepted" is not "delivered": a full or misspelt mailbox answers later.

- **Without the key** an accepted note counts as delivered. A bounce is only visible at the provider.
- **With Google or Amazon as the sender** the key is not used: the site gets no reports, and a mail that comes back lies in the mailbox ([`mail-google.md`](mail-google.md), [`mail-ses.md`](mail-ses.md)).
- **With the key** the note stays open until the provider reports `delivered` to `POST /api/mail/events`. Two hours without
  a word, or a `bounce` or `dropped` (also after a `delivered`), make it a held row: every run answers 503 until an operator
  has looked (mail-recovery.md, step 5). A lost answer is settled the same way, without a second mail.

The route takes only bundles signed with the provider's key (ECDSA over the time stamp and the exact body), and only when that time stamp is
less than two days away from our clock: the provider repeats a bundle for up to 24 hours. It reads the
queue id, the kind and the time of an event; the addresses in the bundle are not logged, stored or answered. It changes only
rows of this one type, and only for the send the event belongs to (`yulalab_send`). If it answers 503, the provider sends the bundle again.

A body is read before its signature can be checked, so it is limited: 800,000 bytes, four at once in one server (`src/server/places.ts`), 5 seconds each. The provider posts
"within approximately 30 seconds or when the batch size reaches 768 kilobytes" (its page "Event Webhook Overview", read 2026-12-25). Who finds no place within a second gets
503; the provider repeats a bundle for up to 24 hours.

## Switching on

1. Migrations up to `0021`, then the code, still off.
2. The recipient's address into `STAFF_NOTICE_TO`. Somebody must really read it: a request has a legal deadline.
3. At the provider: signed events for `delivered`, `bounce` and `dropped` to `/api/mail/events`, and its public key into
   `MAIL_EVENTS_PUBLIC_KEY`. If the account already reports to another address, leave this step out rather than replace it.
4. `STAFF_NOTICE_ENABLED=1`. The next `GET /api/mail` must not name one of these variables in `missingConfig`.
5. One made-up request of our own, link opened: the note is there within a minute. With the key, look at
   the row as the mail role: `delivered_at` must be set within a few minutes. `held: 0` alone proves nothing, a note without
   the provider's word counts as held only after two hours.

Back: `STAFF_NOTICE_ENABLED=0`. Notes that have not left wait; nothing is lost. Notes that still wait for the provider's
word then count as held (step 5 of mail-recovery.md).

**Not verified:** a real mail, a real signed event, and the work after the answer on the real host. All tests use an
imitated provider and made-up addresses.
