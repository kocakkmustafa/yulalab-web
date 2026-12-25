# Store readback

YL-030 (WEB-195, 219, 220). One run reads everything the stores show about our products and compares it with our records.
It only reads public pages: no account, no secret, nothing written. **It runs every day at 07:17 in Istanbul**, and by hand.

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

`rootLang` of `yulalab.com` in the manifest names the language of our addresses without a language: `tr` while the published site is
from before YL-LANG, `en` from the day a version with it is live. Change it that day, or every one of these addresses is red the next morning; back
to `tr` after a way back to an older version.

## Three answers

- **right**: read, and as recorded.
- **wrong**: read, and different (version, name, price, country, app gone, another page, suddenly public).
- **could not be read** (`unread`): nobody knows. No answer, refused, too many requests, cut off, time used up, a page in a
  form we do not know (also a consent, waiting or sign-in page), an ended record, or a target missing in one file. **It is never counted as right.**

A **known difference** (below) is counted apart, never as right.
Only "everything right or known, and nothing to renew" is green. The report has, per target, what was expected, what was found and when.

## Starting it by hand

1. **On a computer, for the full report:** `python3 -I scripts/release/store-readback.py --report <file outside this repository>`.
   About two minutes.
2. **On GitHub:** Actions > "Daily store readback" > Run workflow. This proves that GitHub's machines can read the stores,
   which the timer needs. The log is public: unless everything is right it says only how many targets are
   wrong or could not be read, not which.
3. **Only the last days of the records:** `python3 -I scripts/release/store-readback.py --dates` asks no store and takes a second.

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

## A known difference

`knownDifferences` in the manifest holds a difference whose repair takes its time and whose owner knows it. Without it, one such
row would make every run red, and a second, new fault would go unseen. One entry covers **one value of one field** (name,
version or price) of one App Store row: what stands there today, what is wanted, a neutral reason, the day it was added and a last day.

- The run stays green and says "42 right, 1 known difference", never "43 right". A red run in public says "right or known" in one number,
  so that the count does not tell which row is the faulty one.
- **Any other value** of this field, on either of the two pages that are read, and every other field are red as ever. A known name
  must be the whole name on the store page, with only the ending the store itself writes behind it.
- **The wanted value is there:** red too, "take the entry out". A notice in a green run would be read by nobody, and an entry
  that stays would let the old value come back unseen. Take the entry out, receipts and pin, done.
- **After the last day** it is red. The last day is at most 60 days after `addedAt`; a longer time needs a new decision, not a moved day.
- An entry that fits no row, has no day or another fault stops the run before anything is read (exit code 2).

The repository is public: the reason says what the page shows, no plan and no name.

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

## The daily timer

`17 4 * * *` in `.github/workflows/store-readback.yml`: 07:17 in Istanbul; GitHub may start it hours late. The first timed run
is read by a person.

**A red day is a mail every day** until the cause is repaired or the record is renewed. No target is taken out
to get silence; the only exception is a known difference, one value with a last day.

**Way back**, in one change (nothing else depends on it):

1. `.github/workflows/store-readback.yml`: a `#` at the start of the `schedule:` line and of the `cron` line.
2. `scripts/ops/job-heartbeat.mjs`: `manualUntilScheduled: true` on the line of this workflow (a test forces it).
3. `.github/ci/test-store-readback.py`: the test of the two triggers.
4. `scripts/ops/cut-over-triggers.mjs` and the table in `settings.md`: "prepared timer" instead of "timer" (a test forces it).
5. The sentences that say it is on: the header of the workflow, the top and this section here, `registry-expiry.md` (clock 2),
   `runbook.md` (section 4) and `docs/security/components-and-exceptions.md` (scheduled workflows).
6. `tests/components-allowlist.test.ts` (list of scheduled workflows) and `tests/public-run-output.test.ts` (the print of
   `job-heartbeat.mjs`), then receipts and tree pin (`.github/ci/README.md`).
7. Without this timer nobody warns before a record ends. The workflow "Records that end soon", which this timer replaced,
   comes back from the git history, with its lines in the watcher, the alarm, the list of triggers, `settings.md`,
   `job-alarms.md`, `components-and-exceptions.md` and the tests.

**After switching it on**, until the first timed run, `job-heartbeat.yml` counts from the later of the two dates GitHub keeps for
the workflow (created, updated). If both are older than 30 hours it says `never_ran` and is red. That ends with the first timed
run; a run by hand does not count.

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
