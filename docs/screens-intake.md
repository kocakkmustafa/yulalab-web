# The six app screens: one command (YL-024 c, YL-108)

Six real screens of LifeOS and Braavolabs (iPhone simulator, made-up data) have a place on the product pages and on the press page. The press page stays off (`NEXT_PUBLIC_PRESS_PAGE_ENABLED`); the product pages draw a screen only for a slot with a complete record and the mark "in the released version" (below), so a product without them shows nothing.

State 2026-12-27: the three of Braavolabs are in, two of them (`approval-queue`, `activity-audit`) with the mark; the three of LifeOS are not in.

## Folder in
`private/yl-024-screens/` of the workspace (outside every repository): `lifeos-today.png`, `lifeos-focus.png`, `lifeos-health-score.png`, `braavolabs-approval-queue.png`, `braavolabs-activity-audit.png`, `braavolabs-settings-budget.png` (raw, 1206 x 2622, no editing) and `../../../private/yl-024-screens/facts.json` (seen from the checkout; `lifeos` and `braavolabs`, each with `tool`, `build` as `<product>@<commit>`, `capturedAt`, `usageConfirmedAt`, `usageConfirmedBy`: the session that looked, never "the founder confirmed").

## The command
```
node scripts/screens/intake.mjs            # from the checkout; --from, --facts, --out, --site, --check-only, --status-bar-looked-at, --product lifeos|braavolabs
```
It checks everything a machine can check, then writes all or nothing:
- each file: a PNG, exactly 1206 x 2622, opaque, not one flat colour, not the same picture as another, at most 1 800 000 bytes after it is written anew without simulator notes, and each WebP twin at most 40 % of it (quality 84; where that is too heavy the exact twin, else the best quality that fits, never under 60);
- the status bar strip (clock, island, icons) equal in every pair of the set (the pictures taken now and those of the other product already in), so no other time, no carrier name, no notification dot (a person who has looked may accept a difference with `--status-bar-looked-at`);
- the facts: real days, a commit-like build, the looking session named.

Files out: in `public/projects`, for each product straight in its folder, one PNG named "iphone-" and the id of its slot (not in a folder below: the header rules take a deeper address for a page, and other sites could not show the picture), and its `-480w`, `-828w`, `-1206w` WebP twins, and `src/data/product-screens-records.json` (sha256, bytes, size, origin, tool, build, dates, rights). Nobody types a record.

## One product at a time (`--product lifeos` or `--product braavolabs`)
LifeOS does not have to wait for Braavolabs. With the word the command asks for all three places of that product only (a missing or wrong picture of it still stops everything and nothing is written), reads only that product's facts, and leaves the other product exactly as it is: files, twins, records, page, alternative texts. Taking the second product later gives the same files and the same `product-screens-records.json` as taking both together, byte for byte, and the same verdict (the status bar is compared in every pair of the set and the duplicate check also sees the other product's pictures; the file is written in the order of the places, every other record is copied as it stands; `tests/screens-intake-yl024.test.ts` proves both orders on invented pictures). A picture that is the same as one already in for the other product is refused, as when both are taken together. Without the word the command wants all six, as before.

A value-less `--product` or an unknown word is refused. A record file or a recorded picture that cannot be read is a fault, nothing is written. The command ends, and its report ends, by naming the places that still have no picture ("NOT COMPLETE: the set of six is not complete. braavolabs: 3 app places without a picture (...)"), so nobody takes the half set for complete.

**What a visitor sees with one product only:** the product with its screens and their marks shows them under its pictures (two columns on a phone and three from 640 px width, each box reserved by the picture's own size; the column rule and the reserved box are by construction in the classes and attributes, no browser measured them, the site's alternative text and caption in the visitor's language, 14 languages). The other product's page shows no app screens at all: no frame, no heading, no "coming soon" (the component draws nothing for a product without a record or a mark, `tests/screens-one-product-yl108.test.tsx` checks all 14 languages). The press page shows cards only for the product that is in, with the approved screen sentence, and stays off (switch `NEXT_PUBLIC_PRESS_PAGE_ENABLED`, not part of this).

## What a person still has to look at
The command prints it and writes a report, `contact-sheet.png` and `status-bars.png` into the folder of `--out` (by itself "intake-out" inside the folder of the captures). Open each picture of the run at full size once (three with `--product`, six without; each product has its own report and its own two sheets, with "-" and the name of the product at the end of the file name): no real name, no account or notification, all English, **nothing cut off** (under the header, above the tab bar), clock 9:41 and no carrier, and the words true for the alternative texts (made-up sample entries, session, values, requests, events, limits).

## The mark "in the released version"
A product page speaks to people who install the app today, so it draws only screens they find there: the same screen with the same content; a small difference in how it is laid out is no obstacle, a missing or added section is. After the command somebody compares each picture with the source of the released version and writes the mark by hand into `src/data/product-screens-released.json`: path, sha256 of the picture (from its record), version, commit read, day. No mark, no picture on the product page; the picture then waits for the press page, which needs the record only and names the capture date. The mark holds for those bytes and that version: a new capture, or a new version in `src/data/public-registry.ts`, needs a new comparison (the test turns red). `tests/screens-released-yl024.test.tsx` checks it.

## After the command
Lint, `tests/product-screens-yl024.test.tsx`, `tests/press-page.test.ts`, `tests/press-screens-yl108.test.ts`, `tests/screens-intake-yl024.test.ts`, `tests/screens-released-yl024.test.tsx`, receipts and tree pin, then the `CI RUN` line. The alternative texts of the six are in `messages/*.json` (`productScreens`, 14 languages); the press page uses the same ones.

## Press page
With records the press page shows each screen under its product (the site's own file, no second copy, a fixed-height box, the alternative text, format, pixels, size, capture date) and the founder-approved last sentence of the sentence of use comes back (`screenNote`, 14 languages). Without a record the page is as before.
