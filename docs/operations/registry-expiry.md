# Registry expiry: two separate clocks (YL-021, WEB-220)

Two files carry dates that lapse on their own. They are **independent**: renewing one does not renew the other. All dates are `YYYY-MM-DD`, valid **through** their own day (site zone `Europe/Istanbul`, `isExpired` in `src/lib/public-registry.ts`), so the effect starts the day after.

| Clock | Where | Earliest date | Valid through | First effect |
| --- | --- | --- | --- | --- |
| Claim expiry | `expiresAt` of each claim in `src/data/public-registry.ts`, exported to `public/portfolio-registry.json` | 2027-01-13 | 2027-01-13 | 2027-01-14 |
| Store manifest expiry | `expiresAt` of each row in `scripts/release/store-manifest.json` | 2027-01-17 | 2027-01-17 | 2027-01-18 |

The claim date comes first, so the claim clock bites first (four days earlier). The latest store row is 2027-01-30; the web surface row is 2027-01-19. Surfaces in the registry (`surfaces[].expiresAt`, 2027-01-17 to 2027-01-30) are a third, softer set: a stale surface only loses its "confirmed" marker (`statusConfirmed` in `src/lib/proof.ts`).

## Clock 1: claims (2027-01-13)

- **Site.** The site is fully static (`scripts/verify-render-mode.mjs`: no ISR, no `revalidate`). Nothing re-checks a date after the build. A claim that lapses after a build keeps the text that build was made with, until a **new build** is deployed. A new build made on or after 2027-01-14 withholds the claim (`isClaimPresentable`, `presentClaims` kind `lapsed`): no statement, no figure, at most a dated "window closed" marker.
- **Registry file.** `scripts/export-public-registry.ts` writes `public/portfolio-registry.json` with an `asOf` date (now 2026-12-04). Claims with `expiresAt` before `asOf` are exported withheld. A consumer must not show a statement when `expiresAt` is before today.
- **CI.** From 2027-01-14 `pnpm verify:claims` (required gate, runs `export-public-registry --check`) fails with "portfolio-registry.json bayat" on every PR, because a claim lapsed after the file's `asOf`. Fix: `pnpm export:registry` and commit (this withholds the lapsed claims), or, after re-verification, a new `expiresAt` and verified text in `src/data/public-registry.ts`, then export.
- **Early warning.** `verify:claims` already reports claims expiring soon.

## Clock 2: store manifest (2027-01-17)

- **CI.** `scripts/release/store-readback.py` (`check_entry`) answers `stale_record` for a row whose `expiresAt` is before today, so the daily store readback job (`.github/workflows/store-readback.yml`) turns red on every run from 2027-01-18. That workflow is **manual only** (`workflow_dispatch`, no schedule yet), so nothing turns red by itself until someone runs it. `.github/ci/test-store-readback.py` (in `ci.yml`) tests the script with fixed dates and does not read the real manifest dates.
- **Site.** No effect: neither the site nor the build reads the manifest.
- **Renewal.** Re-read each store page, update `version`, `verifiedAt`, `expiresAt` in the manifest, and keep the `surfaces` in `src/data/public-registry.ts` in step.

## Renewal rule (roadmap section 11)

1. The product owner supplies the evidence (store page, version, test or measurement, with its date).
2. Yulalab Orchestration (acc3) checks the evidence **the same day** and only then edits `verifiedAt` and `expiresAt`.
3. No automatic date extension: no script, workflow or bot moves an `expiresAt` forward. A date with no new evidence is left to lapse, and the claim is withheld.
4. A lapse only shows on the site after a new build and deploy.

## First check and owner

- **First check day: 2027-01-06** (one week before the earliest date, 2027-01-13).
- **Owner: Yulalab Orchestration (acc3).** On that day acc3 lists every `expiresAt` in both files, asks each product owner for evidence, and after each answer renews with evidence or lets the date lapse.
- **Escalation to the founder** only when a renewal is critical or an owner has not answered by 2027-01-10.

The dates in the table are pinned by `tests/registry-expiry-doc.test.ts`: it fails if they differ from the earliest `expiresAt` in each file, so a renewal must update this page in the same PR.
