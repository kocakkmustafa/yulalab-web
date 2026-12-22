# Closing a data request (staff)

State 2026-12-22 (YL-064): code and tests only. The live site has no completion credential set by this change, no
flag was opened and no real request was closed.

`POST /api/data-request/complete` marks ONE verified, still open request as done. It writes `completed_at` and
`assigned_to`, nothing else. The purge may then delete the record at its normal date instead of holding it open.
An open record is not held for ever: 90 days after it was made the purge deletes it even if nobody closed it.
Closing a record does not delete or export anything in a product: do that work first, then close the record.
If the person filed again while you were working on the open request, look for new data in the product just before you close it (YL-064b).

## The call

Header `Authorization: Bearer <DATA_REQUEST_COMPLETION_SECRET>`, JSON body, all three fields required:

| Field | Value |
|---|---|
| `requestId` | the id of the request |
| `assignedTo` | internal id of the employee (`staff-1`); never a name or an address |
| `product` | `"lifeos"`, `"motion"`, or `null` when the request names no product. Access and correction requests, and the general deletion form, are always `null`; Ostinato requests are stored as `"motion"` |

`result` is a fourth field: always send it. It is the one word that stays as the proof (`data-request-proof.md`).

| Answer | Meaning |
|---|---|
| 200 `completed: true` | this call closed the record |
| 200 `completed: false` | this call closed nothing: unknown id (also one the purge has deleted), not verified, already closed, or another product. Check the product before you conclude that it is closed |
| 400, 408, 413 | the body is malformed, too slow or over 512 bytes; nothing was looked up |
| 401 | no, wrong or expired permission. The answer is the same whether or not the record exists |
| 429 | too many calls from this address; wait a minute |
| 503 | storage is not configured or failed, or the database lacks migrations `0011` (`product`) and `0012` (`assigned_to`). The record is never half written. If the connection broke while the answer was on its way, it may already be closed: call again, and `completed: false` then needs a look at the record |

## The permission

- Two variables, both needed: `DATA_REQUEST_COMPLETION_SECRET` and `DATA_REQUEST_COMPLETION_EXPIRES_AT` (UTC,
  `2027-01-31T00:00:00Z`). An unset, unreadable or past instant refuses every call.
- At expiry set a NEW secret and a new instant together. Moving only the instant revives the old secret.
- When an employee leaves, or the secret may have been seen, replace it at once. Treat the old one as alive until a
  call with it answers 401: a changed variable may reach the running site only with a new deploy (not verified).
- Setting either value on the live site is a founder step.

## Known limits

- The secret is shared by the staff. It proves "someone authorised", not who: `assignedTo` is what the caller says.
- It is not tied to one record or one product: until it expires it can close any open record whose id the caller
  knows. The product guards against a mistake, not against misuse: there are only three values to try.
  A permission per record, usable once, needs a safe way to hand it to the employee. The staff notice (YL-063,
  staff-notice.md) brings the number and the product of the request, not a permission.
