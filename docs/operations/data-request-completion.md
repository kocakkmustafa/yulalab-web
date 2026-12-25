# Closing a data request (staff)

State 2026-12-22 (YL-064): code and tests only. The live site has no completion credential set by this change, no
flag was opened and no real request was closed.

`POST /api/data-request/complete` marks ONE verified, still open request as done. It writes `completed_at` and
`assigned_to` in the record, nothing else there; the database adds the proof row of `data-request-proof.md`. The purge may then delete the record at its normal date instead of holding it open.
An open record is not held for ever: 90 days after it was made the purge deletes it even if nobody closed it.
Closing a record does not delete or export anything in a product: do that work first, then close the record.
If the person filed again while you were working on the open request, look for new data in the product just before you close it (YL-064b).

The person who answers finds the open request, its address and this call as one line to copy in the reading desk ([`desk-read.md`](desk-read.md)).

## The call

Header `Authorization: Bearer <DATA_REQUEST_COMPLETION_SECRET>`, JSON body. The first three fields are required, the fourth is always sent (without it the proof says `not_stated`):

| Field | Value |
|---|---|
| `requestId` | the id of the request |
| `assignedTo` | internal id of the employee (`staff-1`); never a name or an address |
| `product` | `"lifeos"`, `"motion"`, or `null` when the request names no product. Access and correction requests, and the general deletion form, are always `null`; Ostinato requests are stored as `"motion"` |
| `result` | one word: `"fulfilled"`, `"partly_fulfilled"`, `"nothing_held"` or `"refused"`; another value is answered with 400. It stays for 3 years and cannot be changed afterwards |

| Answer | Meaning |
|---|---|
| 200 `completed: true` | this call closed the record. `proof: true` when its proof row is there, `false` when the database has no table for it yet |
| 200 `completed: false` | this call closed nothing: unknown id (also one the purge has deleted), not verified, already closed, or another product. Check the product before you conclude that it is closed |
| 400, 408, 413 | the body is malformed, too slow or over 512 bytes; nothing was looked up |
| 401 | no, wrong or expired permission, at the site or in the database (below). The answer is the same whether or not the record exists |
| 429 | too many calls from this address; wait a minute |
| 503 | storage is not configured or failed, the database lacks migrations `0011` (`product`) and `0012` (`assigned_to`), or the second step below was done and no key is stored. The record is never half written. If the connection broke while the answer was on its way, it may already be closed: call again, and `completed: false` then needs a look at the record |

## The permission

- Two variables, both needed: `DATA_REQUEST_COMPLETION_SECRET` and `DATA_REQUEST_COMPLETION_EXPIRES_AT` (UTC,
  `2027-01-31T00:00:00Z`). An unset, unreadable or past instant refuses every call.
- At expiry set a NEW secret and a new instant together. Moving only the instant revives the old secret.
- When an employee leaves, or the secret may have been seen, replace it at once. Treat the old one as alive until a
  call with it answers 401: a changed variable may reach the running site only with a new deploy (not verified).
- Setting either value on the live site is a founder step.

## The key in the database (YL-052f, migration `0023`)

The site compares the credential itself. With `0023` the database checks it once more and closes the record in its own function; after the
second step below, somebody who holds only the database login of the form cannot close a record any more. The function gets a proof (sha256 of a fixed text and the credential)
and keeps only the sha256 of that proof with an end date, in `data_request_completion_key`.

- Make the credential with `openssl rand -hex 32`. A short or guessable one could be guessed from what a stolen login sees; the script
  refuses anything under 32 characters.
- **New credential, or a new end date:** first `db/operations/set-completion-key.sql` (its header has the commands), then the two
  variables at the host, both times the same values. Until the new values reach the site, staff calls answer 401; nobody else notices.
- **Close at once** (somebody saw the credential): end the key in the database (header of the same file; it has to print one row), and replace the
  value at the host. The first acts at once, but only where the code that knows `0023` runs.
- 401 although the site's two variables are right: the key in the database is another one, or has ended, or the form login was given another
  default isolation level than `read committed`.
- After applying `0023` again, or restoring a backup: store the key again before anything else; an older backup holds the older key.
- No key stored: before the second step the site closes records in the old way; after it, it answers 503.

**Two steps, two releases.** `0023` takes no right away: old and new code both work with it. Only when the new code is live on every copy
and was read back, `db/operations/second-step-0023-request-rights.sql` takes the form login's right to change a request. From then on an older release cannot
confirm a link or close a record (503). Before putting an older release back, take the second step back: two lines in its header.

## Known limits

- The secret is shared by the staff. It proves "someone authorised", not who: `assignedTo` is what the caller says.
- The database check helps when a database login is lost alone. Who holds the site's whole environment holds the credential as well: then
  replace every value, not one.
- It is not tied to one record or one product: until it expires it can close any open record whose id the caller
  knows. The product guards against a mistake, not against misuse: there are only three values to try.
  A permission per record, usable once, needs a safe way to hand it to the employee. The staff notice (YL-063,
  staff-notice.md) brings the number and the product of the request, not a permission.
