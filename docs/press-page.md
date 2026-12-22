# Press page (YL-108)

Address: `/press` (and `/<language>/press`). **Switch: `NEXT_PUBLIC_PRESS_PAGE_ENABLED`, off unless exactly `1`; it is off.** With it off, the address is a real 404 (the page calls `notFound()`; the address matrix, `tests/fixtures/url-matrix.ts`, holds one `switched-off` line per language) and nothing links to it: no navigation, sitemap or footer entry (a test walks `src` and `messages` for the address). The files under `/press/` stay reachable by their own address whatever the switch says (they are copies of files the site already serves); only the page is switched.

## Where things are
- `src/app/[locale]/press/page.tsx`, `src/components/press/PressView.tsx`: the page, a server component. No script, no client component; downloads are plain links with the `download` attribute.
- `src/data/press.ts`: the list of files (format, bytes, pixels, the site file each is a copy of), the switch, and `PRESS_USE_RULES_APPROVED` (false).
- `src/data/press-texts.ts`: all texts, 14 languages (not `messages/**`). Not read by native speakers yet.
- `src/lib/press.ts`: product rows built from `src/data/public-registry.ts` (name, state, App Store address, live version and the date it was read). Nothing about a product is written a second time; the four research products appear as research, with no store, version or file.
- `public/press/**`: byte copies of site files.

## What is on the page
1. A description of Yula Lab in three lengths (facts only: what the lab is, its aim, the founder's name as already on the site, 14 languages, light and dark themes).
2. Products in the site's one order, with state, version and read date from the record.
3. Downloads: the Yula Lab mark (vector drawn in this repository), the app icons of LifeOS, Braavolabs and Ostinato, the Braavolabs logo, and the three dated development captures (LifeOS first start, Ostinato home and lesson). Each shows its format and size.
4. A line that pictures without a recorded origin are not shown, a line that the rules of use are being confirmed, and the contact address from `src/data/company.ts`.

## Adding a picture
A file may be added only when its origin and right are recorded: an app icon or logo that is byte-identical to the product's own file, or a capture listed in `developmentPreviews` (`src/data/product-presentations.ts`, see `docs/product-visual-provenance.md`). Copy it to `public/press/`, add a row to `PRESS_FILES` and, for an icon or logo, to the recorded-origin list in `tests/press-page.test.ts`. The test compares bytes, size and pixel size with the original.

## Rules of use
The wording of what may be done with the files is not in this repository yet. Until it is approved, the page says only that the rules are being confirmed and that one asks first. When the wording exists, add it to `press-texts.ts` in all 14 languages, render it in `PressView.tsx`, and set `PRESS_USE_RULES_APPROVED` to true in the same commit.

## Checks
`tests/press-page.test.ts` (copies, sizes, recorded origins, registry use, 14 languages, the 404, the missing links, the rendered page without script). Keyboard, narrow screen, right to left and the three themes are by construction (links and headings in reading order, visible focus, logical spacing only, theme tokens only); a browser run of the page with the switch on is not part of CI while it is off.
