# Press page (YL-108)

Address: `/press` (and `/<language>/press`). **Switch: `NEXT_PUBLIC_PRESS_PAGE_ENABLED`, off unless exactly `1`; it is off.** With it off, the address is a real 404 (the page calls `notFound()`; the address matrix, `tests/fixtures/url-matrix.ts`, holds one `switched-off` line per language) and nothing links to it: no navigation, sitemap or footer entry (a test walks `src` and `messages` for the address; the list of known error-report routes is the one place that names it). The files under `/brand/press/` stay reachable by their own address whatever the switch says (they are copies of files the site already serves); only the page is switched.

## Where things are
- `src/app/[locale]/press/page.tsx`, `src/components/press/PressView.tsx`: the page, a server component. No script, no client component; downloads are plain links with the `download` attribute.
- `src/data/press.ts`: the list of files (format, bytes, pixels, the site file each is a copy of), the switch, and `PRESS_USE_RULES_APPROVED`.
- `src/data/press-texts.ts`: all texts, 14 languages (not `messages/**`). Read by an AI session on 2026-12-23 (`docs/operations/language-reading.md`), not by a native speaker.
- `src/lib/press.ts`: product rows built from `src/data/public-registry.ts` (name, state, App Store address, live version and the date it was read). Nothing about a product is written a second time; the four research products appear as research, with no store, version or file.
- `public/brand/press/**`: byte copies of site files.

## What is on the page
1. A description of Yula Lab in three lengths: the site's own short description, plus the founder's name as already on the site, plus the site's mission words (both taken from `src/data/company.ts` and its translations, so they follow the site), plus one line on products still in research.
2. Products in the site's one order, with state, version and read date from the record.
3. Downloads: the Yula Lab mark (the site's own vector), the app icons of LifeOS, Braavolabs and Ostinato, and the Braavolabs logo. Each shows its format and size.
4. The sentence of use (approved), a line that pictures without a recorded origin are not shown, and the contact address from `src/data/company.ts`.

There is no screen picture on the page until the six app screens of YL-024 c are in (`docs/screens-intake.md`): then each shows under its product as the site's own file with a complete record, and the approved sentence about screen pictures (`screenNote`) comes back after the sentence of use. The text below about adding a picture applies to other files. Screen pictures wait for new, checked captures; when they come, each needs a recorded origin like the files above. The sentence about dated screen pictures was removed from the rules in all 14 languages for that reason; add it back together with the first screen picture.

The "One sentence" line shows only the first sentence of the site's short description (it is two sentences in some languages); Short and Long carry the full text. The Long text introduces the mission with a short lead (`missionLead`). Every picture box has a fixed height (`h-44`), so the page does not jump when a picture loads.

## Adding a picture
A file may be added only when its origin and right are recorded: an app icon or logo that is byte-identical to the product's own file, or a capture with a recorded build and date (`docs/product-visual-provenance.md`). Copy it to `public/brand/press/`, add a row to `PRESS_FILES` and, for an icon or logo, to the recorded-origin list in `tests/press-page.test.ts`. The test compares bytes, size and pixel size with the original. A picture with alt text needs the text in all 14 languages.

## Rules of use
The sentence of use is `rules` in `src/data/press-texts.ts` (14 languages, `{email}` is replaced by the contact address). `PRESS_USE_RULES_APPROVED` (true) selects it; with false the page says only that the rules are being confirmed. Approving the rules does not switch the page on.

## Checks
`tests/press-page.test.ts` (copies, sizes, recorded origins, registry use, 14 languages, the 404, the missing links, the rendered page without script). Keyboard, narrow screen, right to left and the three themes are by construction (links and headings in reading order, visible focus, logical spacing only, theme tokens only); a browser run of the page with the switch on is not part of CI while it is off.
