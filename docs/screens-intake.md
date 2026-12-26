# The six app screens: one command (YL-024 c, YL-108)

Six real screens of LifeOS and Braavolabs (iPhone simulator, made-up data) go on the product pages and on the press page. The press page stays off (`NEXT_PUBLIC_PRESS_PAGE_ENABLED`); the product pages draw a screen only for a slot with a complete record, so nothing changes until the files and records exist.

## Folder in
`private/yl-024-screens/` of the workspace (outside every repository): `lifeos-today.png`, `lifeos-focus.png`, `lifeos-health-score.png`, `braavolabs-approval-queue.png`, `braavolabs-activity-audit.png`, `braavolabs-settings-budget.png` (raw, 1206 x 2622, no editing) and `facts.json` (`lifeos` and `braavolabs`, each with `tool`, `build` as `<product>@<commit>`, `capturedAt`, `usageConfirmedAt`, `usageConfirmedBy`: the session that looked, never "the founder confirmed").

## The command
```
node scripts/screens/intake.mjs            # from the checkout; --from, --facts, --out, --site, --check-only
```
It checks everything a machine can check, then writes all or nothing:
- each file: a PNG, exactly 1206 x 2622, opaque, not one flat colour, not the same picture as another, at most 1 800 000 bytes after it is written anew without simulator notes;
- the status bar strip (clock, island, icons) equal in all six, so no other time, no carrier name, no notification dot (a person who has looked may accept a difference with `--status-bar-looked-at`);
- the facts: real days, a commit-like build, the looking session named.

Files out: `public/projects/<product>/screens/<id>.png` and its `-480w`, `-828w`, `-1206w` WebP twins, and `src/data/product-screens-records.json` (sha256, bytes, size, origin, tool, build, dates, rights). Nobody types a record.

## What a person still has to look at
The command prints it and writes `report.md`, `contact-sheet.png` and `status-bars.png` next to the folder. Open each of the six at full size once: no real name, no account or notification, all English, **nothing cut off** (under the header, above the tab bar), clock 9:41 and no carrier, and the words true for the alternative texts (made-up sample entries, session, values, requests, events, limits).

## After the command
Lint, `tests/product-screens-yl024.test.tsx`, `tests/press-page.test.ts`, `tests/press-screens-yl108.test.ts`, `tests/screens-intake-yl024.test.ts`, receipts and tree pin, then the `CI RUN` line. The alternative texts of the six are in `messages/*.json` (`productScreens`, 14 languages); the press page uses the same ones.

## Press page
With records the press page shows each screen under its product (the site's own file, no second copy, a fixed-height box, the alternative text, format, pixels, size, capture date) and the founder-approved last sentence of the sentence of use comes back (`screenNote`, 14 languages). Without a record the page is as before.
