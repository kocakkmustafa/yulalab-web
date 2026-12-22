# Closing a data request (staff)

State 2026-12-22 (YL-064): code and tests only. The live site has no completion credential set by this change, no
flag was opened and no real request was closed.

`POST /api/data-request/complete` marks ONE verified, still open request as done. It writes `completed_at` and
`assigned_to`, nothing else. The purge may then delete the record at its normal date instead of holding it open.
It does not delete or export anything in a product: do that work first, then close the record.

## The call

Header `Authorization: Bearer <DATA_REQUEST_COMPLETION_SECRET>`, JSON body, all three fields required:

| Field | Value |
|---|---|
| `requestId` | the id of the request |
| `assignedTo` | internal id of the employee (`staff-1`); never a name or an address |
| `product` | `"lifeos"`, `"motion"`, or `null` when the request names no product |

| Answer | Meaning |
|---|---|
| 200 `completed: true` | this call closed the record |
| 200 `completed: false` | this call closed nothing: unknown id, not verified, already closed, or another product |
| 400 | the body is malformed; nothing was looked up |
| 401 | no, wrong or expired permission. The answer is the same whether or not the record exists |
| 429 | too many calls from this address; wait a minute |
| 503 | storage is not configured or failed. The record is never half written. If the connection broke while the answer was on its way, it may already be closed: call again, and `completed: false` then needs a look at the record |

## The permission

- Two variables, both needed: `DATA_REQUEST_COMPLETION_SECRET` and `DATA_REQUEST_COMPLETION_EXPIRES_AT` (UTC,
  `2027-01-31T00:00:00Z`). An unset, unreadable or past instant refuses every call.
- At expiry set a NEW secret and a new instant together. Moving only the instant revives the old secret.
- When an employee leaves, or the secret may have been seen, replace it at once.
- Setting either value on the live site is a founder step.

## Known limits

- The secret is shared by the staff. It proves "someone authorised", not who: `assignedTo` is what the caller says.
- It is not tied to one record or one product: until it expires it can close any open record whose id and product the
  caller knows. A permission per record, usable once, needs a safe way to hand it to the employee. That way is the
  staff notice (YL-063), which has no template and no recipient yet.
