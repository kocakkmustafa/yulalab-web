# Store readback

YL-030 (WEB-195, 219, 220). One run reads everything the stores show about our products and compares it with our records.
It only reads public pages: no account, no secret, nothing written. **The daily timer is off.** The last days of the records are watched already: `record-dates.yml`, every day, without asking a store (`--dates`).

## What one run reads

`python3 -I scripts/release/store-readback.py --dry-run` prints the whole list without a request. Today 43 targets:

| Targets | Compared |
|---|---|
| App Store, 3 products in 3 countries (9) | name, version, price with currency, country; the lookup and the store page |
| Google Play, 3 products (3) | none is public yet, so a public page in one of the 3 countries is the wrong answer |
| Every page address a store holds (30), and the Braavolabs web row (1) | final address, language, and that it is the right page |

The list comes from two files that must agree: `scripts/release/store-manifest.json` (what a listing must show) and
`public/portfolio-registry.json` (the one record: stores, countries, addresses). A target that only one of them names is
red, so none can drop out quietly. Research products have no store row until they go live; then a missing row is red.

## Three answers

- **right**: read, and as recorded.
- **wrong**: read, and different (version, name, price, country, app gone, another page, suddenly public).
- **could not be read** (`unread`): nobody knows. No answer, refused, too many requests, cut off, time used up, a page in a
  form we do not know (also a consent, waiting or sign-in page), an ended record, or a target missing in one file. **It is never counted as right.**

Only "everything right and nothing to renew" is green. The report has, per target, what was expected, what was found and when.

## Starting it by hand

1. **On a computer, for the full report:** `python3 -I scripts/release/store-readback.py --report <file outside this repository>`.
   About two minutes.
2. **On GitHub:** Actions > "Daily store readback" > Run workflow. This proves that GitHub's machines can read the stores,
   which the timer needs. The log is public: unless everything is right it says only how many targets are
   wrong or could not be read, not which.

Politeness: each address is asked once per run, with at most two more attempts after a passing fault, 2 seconds between
two requests to a host (4 at Apple's lookup). A wait the server asks for is kept up to 30 seconds; a host that asks for
more, or still answers "too many requests" then, is left alone for the rest of the run. The client name is generic and
holds no contact.

## When it is red

1. Start it by hand on a computer and read the full report. The report and the difference belong into the internal notes, not into this
   repository, an issue or a pull request.
2. **wrong, and the store is right** (a new version is out): new evidence, then the record (next section).
3. **wrong, and the record is right:** the store entry or our page is repaired by the product's owner.
4. **could not be read:** try again an hour later. `unknown_layout` twice means that the store changed its page: the
   reading in the script is adapted, with a new made-up answer in `.github/ci/test-store-readback.py`. Never widen it until it passes.

## Renewal

Every record ends at most 60 days after it was read. From 7 days before the end each run is red and names the records under
"To renew", also when every target is right. This covers the manifest, the store reads, the product surfaces, the deletion
address and the claims of the registry (`registry-expiry.md` has the first dates).

- **Who:** the owner of the product brings the evidence; Yulalab Orchestration checks it the same day and enters it.
- **How:** a green or explained run by hand is the evidence for the store rows. In one change:
  1. `source` with the day of the read, `verifiedAt`, `expiresAt` (and what differs, for example the version) in the manifest
     and in `src/data/public-registry.ts` (a new version also as `liveVersion`);
  2. `pnpm export:registry` and `pnpm exec tsx scripts/write-readme-rows.ts`;
  3. the first dates in `registry-expiry.md`, and the read day that `tests/record-all-outputs.test.ts` and
     `tests/store-address-records.test.ts` name on purpose;
  4. receipts and tree pin (`.github/ci/README.md`).
- **A claim that is to lapse on purpose** stays in the list, and the run red, until its last day. The day after,
  `pnpm export:registry` takes its statement out of the published file, and with that change it is no longer listed.
- **A date alone is refused:** the script stops with exit code 2 when a manifest record's `source` does not name the day of
  `verifiedAt`, when it runs longer than 60 days, or when it lies in the future. `tests/registry-single-source.test.ts` and
  `tests/store-address-records.test.ts` hold the registry to the same. Nothing moves a date by itself. Neither check can see whether the evidence is real; that stays the work of the two roles.

## The daily timer: prepared, off

Before it goes on: one green run by hand in both places, and the founder's word on who gets the alarm and how.
Then, in one change:

1. `.github/workflows/store-readback.yml`: take the `#` away from the `schedule:` and the `- cron: '17 4 * * *'` line
   (07:17 in Istanbul).
2. `scripts/ops/job-heartbeat.mjs`: take `manualUntilScheduled: true` from the line of this workflow (a test forces it).
3. `.github/ci/test-store-readback.py`: turn the "manual only" test around (`assertIn` instead of `assertNotIn` for `schedule`).
4. The sentences that say it is off: the header of the workflow, the top and this section here, `registry-expiry.md`
   (clock 2) and `runbook.md` (section 4).
5. `.github/workflows/record-dates.yml` goes out, with its lines in `job-heartbeat.mjs`, `job-alarm.mjs`, `cut-over-triggers.mjs`,
   `settings.md`, `job-alarms.md`, `components-and-exceptions.md` and the tests: it watches the last days only until this timer does.

The first timed run is read by a person. **Way back:** put the `#` back and undo 2 to 5; nothing else depends on it.

**Who hears of a red run.** GitHub notifies the account that last changed the `cron` line, by mail if that account has mail for
Actions switched on. Once the alarms of `job-alarms.md` are on, the private alarm tells the responsible person too, when no
good run happened for 30 hours.

**GitHub stops the timers of a public repository after 60 days without activity**, and we found no promise that it says so.
Then the first watcher (`job-heartbeat.yml`) stops as well.
- With the alarms on, the second watcher notices: it lives in the private repository and reports a silent first watcher after 6 to 9 hours.
- Until then nothing reports it by itself. What prevents it: every record has to be renewed within 60 days, and a renewal is a
  change in this repository. At each renewal the date of the last timed run is looked at as well.
- Back on: Actions > the workflow > Enable workflow, for every timed workflow. The notices then go to whoever did that.

## What it does not see

- Countries other than Türkiye, the United States and Germany; ratings, pictures, descriptions and in-app prices.
- The fields of a store listing itself: which address a store holds is known from the last read of the record, not from this run.
- A wrong app id in a Google Play row would also answer "no public page". The ids are fixed by a test.
- That Google Play answers per country by the address alone is an assumption; the reading machine stands in one country.
- For a public Google Play listing only the name is compared, its page states no version we could rely on.
