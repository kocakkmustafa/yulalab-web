# Registry expiry: two separate clocks (YL-021, WEB-220)

Two files carry dates that lapse on their own. They are **independent**: renewing one does not renew the other. All dates are `YYYY-MM-DD`, valid **through** their own day (site zone `Europe/Istanbul`, `isExpired` in `src/lib/public-registry.ts`), so the effect starts the day after.

| Clock | Where | Earliest date | Valid through | First effect |
| --- | --- | --- | --- | --- |
| Claim expiry | `expiresAt` of each claim in `src/data/public-registry.ts`, exported to `public/portfolio-registry.json` | 2027-01-13 | 2027-01-13 | 2027-01-14 |
| Store manifest expiry | `expiresAt` of each row in `scripts/release/store-manifest.json` | 2027-02-20 | 2027-02-20 | 2027-02-21 |

The claim date comes first, so the claim clock bites first (38 days earlier). Every store row, the Braavolabs web row and the Braavolabs delete-account link were renewed on 2026-12-22 by the YL-012 live read (same fields read again: store listing and live version in TR, US and DE; web status code and final address), so they all lapse on 2027-02-20. The Apple store address records (`storeAddressReads` in `src/data/public-registry.ts`, exported under `storeAddresses`) carry the same read date and end date; the Google Play records were not read and carry no date. The Android surface of LifeOS was not read again and stays at 2027-01-17. Surfaces in the registry (`surfaces[].expiresAt`, 2027-01-17 to 2027-02-20) are a third, softer set: a stale surface only loses its "confirmed" marker (`statusConfirmed` in `src/lib/proof.ts`). A fourth date is the Braavolabs delete-account link, `deleteAccountExpiresAt` 2027-02-20 in `src/data/public-registry.ts`: after it the link is no longer shown (`visibleDeleteAccountUrl`).

## Clock 1: claims (2027-01-13)

- **Site.** The site is fully static (`scripts/verify-render-mode.mjs`: no ISR, no `revalidate`), and its pages carry no time-limited claim text (that script fails the build if they do). What goes stale is the published `/portfolio-registry.json`, which still carries each claim's statement until it is re-exported. Nothing re-checks a date after a build, so any change needs a **new export, commit, build and deploy**.
- **Registry file.** `scripts/export-public-registry.ts` writes `public/portfolio-registry.json` with an `asOf` date (now 2026-12-23). Claims with `expiresAt` before `asOf` are exported withheld. A consumer must not show a statement when `expiresAt` is before today.
- **CI and build.** From 2027-01-14 `pnpm verify:claims` (required CI gate, and the first step of `pnpm build`, so a Netlify or CI build too) runs `export-public-registry --check` and fails with "portfolio-registry.json bayat", because a claim lapsed after the file's `asOf`. Every PR, push to `main` and deploy build stays red until `pnpm export:registry` is run and committed (this withholds the lapsed claims), or, after re-verification, a new `expiresAt` and verified text go into `src/data/public-registry.ts` and are exported.
- **Early warning.** `verify:claims` already reports claims expiring soon.

## Clock 2: store manifest (2027-02-20)

- **CI.** `scripts/release/store-readback.py` (`check_target`) answers `stale_record` for a row whose `expiresAt` is before today, so the daily store readback job (`.github/workflows/store-readback.yml`) turns red on every run from 2027-02-21. Since YL-030 a run is red from 7 days before the end of **any** record of both files, so the claims of clock 1 make it red from 2027-01-06 on (`store-readback.md`, "Renewal"). That workflow is **manual only** (`workflow_dispatch`, no schedule yet), so it says nothing by itself; until its timer is on, `.github/workflows/record-dates.yml` looks at the same dates every day at 05:27 UTC, asks no store, and is red from the same day on (2027-01-06, then 2027-02-13). `.github/ci/test-store-readback.py` (in `ci.yml`) tests the script against fixed days and never calls `check_target` for today, so the real dates do not turn CI red.
- **Site.** No effect: neither the site nor the build reads the manifest.
- **Renewal.** Start the readback by hand (`store-readback.md`), update `source`, `version`, `verifiedAt`, `expiresAt` in the manifest, and keep the `surfaces` in `src/data/public-registry.ts` in step.

## Renewal rule (roadmap section 11)

1. The product owner supplies the evidence (store page, version, test or measurement, with its date).
2. Yulalab Orchestration (acc3) checks the evidence **the same day** and only then edits `verifiedAt` and `expiresAt`.
3. No automatic date extension: no script, workflow or bot moves an `expiresAt` forward. A date with no new evidence is left to lapse, and the claim is withheld.
4. A lapse only shows on the site after a new build and deploy.
5. A date alone is never a renewal: `tests/registry-single-source.test.ts` fails when `verifiedAt` is not named in the entry's own `source` / `buildOrCommit`, when `expiresAt` is more than 60 days after `verifiedAt` (the longest window in use on 2026-12-22, not a stated policy), or when the store manifest rows disagree with the registry. This forces the evidence text and the dates to change in one diff; it cannot judge whether the new evidence is real, which stays the owner's check above. For an unchanged commit re-read on a new day, write that day into `source`.

## First check and owner

- **First check day: 2027-01-06** (one week before the earliest date, 2027-01-13).
- **Owner: Yulalab Orchestration (acc3).** On that day acc3 lists every `expiresAt` in both files, asks each product owner for evidence, and after each answer renews with evidence or lets the date lapse.
- **Escalation to the founder** only when a renewal is critical or an owner has not answered by 2027-01-10.

The dates in the table are pinned by `tests/registry-expiry-doc.test.ts`: it fails if they differ from the earliest `expiresAt` in each file, so a renewal must update this page in the same PR.
