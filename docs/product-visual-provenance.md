# Product visuals: inventory and provenance (YL-024 slice a, 2026-12-22)

Founder permission (2026-12-21 20:44): real product screenshots taken with fake/demo data and no personal data may be used.
Result of this slice: **no new image was added**, because no further screen with a provable origin exists (see "Gap"). Nothing on the site changed.

## What the site shows today

| Surface | Source | Kind | Format |
|---|---|---|---|
| Transparency page (`src/app/[locale]/transparency/page.tsx`) via `DevelopmentPreviewSection` (ostinato, lifeos, choreia, jablab, gravita, lissom); not on the product pages | `developmentPreviews` in `src/data/product-presentations.ts` | real development-build captures, dated 2026-10-16 | PNG master + committed WebP twins (`-480w/-828w/-1206w`, WEB-016, `src/lib/preview-webp.ts`) |
| Product page `DesignPreviewSection` (`ProductPage.tsx`) (lifeos x6, braavolabs x5) | `designPreviews` | design boards, labelled as design (not app screens) | PNG master + WebP twins |
| Product page `ProductScreens` (`ProductPage.tsx`) (braavolabs x2; the third is for the press page) | `src/data/product-screens-records.json`, written by `scripts/screens/intake.mjs`; drawn only with the mark in `src/data/product-screens-released.json` | real app screens from the iPhone simulator, made-up data, 2026-12-27 | PNG master + WebP twins (`-480w/-828w/-1206w`) |
| Home / experience | `developmentPreviews: []` in `src/app/[locale]/page.tsx` (founder decision K1, 2026-10-31): icons only, no captures | none | n/a |
| OG images | `public/brand/og`, per product `og.png` | brand cards | PNG |

Width and height of every capture are in `src/data/image-dimensions.ts` (guarded by `tests/image-dimensions.test.ts`); twins are guarded by `tests/preview-webp-twins.test.ts`; honesty rules by `tests/screenshot-honesty.test.ts`; JS budget by `tests/js-budget.test.ts`. Alt texts exist in tr/en in the data file.
WEB-016 (WebP) and WEB-239 (Ostinato lesson counts, merged in #319/#323) were already done before this slice.

## Provenance of the real captures already on the site

All are 1206 x 2622 iOS Simulator/development-build captures of 2026-10-16. Source build is the `sourceBuild` field in the data file (the full commit id is shown on the transparency page under "Source build").

| File (`public/projects/...`) | Product | Source build | Content seen on 2026-12-22 (Read of the 828w twin) |
|---|---|---|---|
| `ostinato/preview-native-20261016.png` | Ostinato | development-ios-c4370ed3... | home, lesson catalogue, no user data |
| `ostinato/preview-written-lesson-20261016.png` | Ostinato | development-ios-9e425343... | written guitar lesson, static content |
| `lifeos/preview-onboarding-20261016.png` | LifeOS | development-ios-e0f85cac... | first-start screen, example insight text, no account |
| `choreia/preview-native-20261016.png` | Choreia | development-ios-aea5112d... | Salsa On1 lesson list, static content |
| `jablab/preview-native-20261016.png` | JabLab | see data file | course list, static content |
| `gravita/preview-native-20261016.png` | Gravita | see data file | Today tab, static course content, camera off |
| `lissom/preview-native-20261016.png` | Lissom | see data file | Hatha course page, 0/60 lessons, locked |

Staleness caveat (not verified today): the on-screen texts are dated 2026-10-16 builds (e.g. Ostinato "camera lessons and subscriptions are off in this version", LifeOS "no account / no e-mail"); the page already labels them as dated development captures and not as the current store version. Before any wider use, the product owners must confirm those texts still hold.

Personal-data check (viewed by eye): no name, e-mail, account, balance, photo or health value in any of the seven; only clock and status bar. Demo data: all are first-start or static catalogue screens of a fresh install, so there is no user data to leak; "demo data" is therefore true by construction, not by a seeded fixture. This list is a provenance statement of the existing files; I did not re-capture them.

## Pictures drawn from our own code (YL-082, 2026-12-22)

Ten pictures are drawn by scripts in this repository. The scripts were written by an AI coding session (Claude Code) on the founder's order; no picture generator, stock picture or downloaded texture is used. `node scripts/pictures/render.mjs` draws them again (all but the sky pass through Chromium, so another version of it may move single pixels; the pinned hashes are those of the committed files).

| File | Script | Commit | What goes into it |
|---|---|---|---|
| `public/brand/yulalab-banner.png` | `scripts/pictures/banner.mjs` | `560ba54b` | wordmark in Hanken Grotesk (OFL-1.1, `scripts/fonts`), an arc of light, plus marks |
| `public/brand/apple-icon.png`, `public/favicon.ico` | `scripts/pictures/icons.mjs` (run by itself, no browser) | `4d72eb7d` | our own mark, `public/apple-icon.svg` and `public/icon.svg` |
| `public/experience/stella-dawn.webp` | `scripts/pictures/sky.mjs` | `e2779a24` | computed clouds and sky, no input file |
| `public/experience/values-band-148030d7b566.webp` | `scripts/pictures/ribbon.mjs` | `560ba54b` | computed band of light; the committed app icons of our seven products |
| `public/projects/braavolabs/design-board-01-approvals.png` | `scripts/pictures/boards.mjs` | `560ba54b` | see below |
| `public/projects/braavolabs/design-board-02-runs.png` | `scripts/pictures/boards.mjs` | `560ba54b` | see below |
| `public/projects/braavolabs/design-board-03-run-audit.png` | `scripts/pictures/boards.mjs` | `560ba54b` | see below |
| `public/projects/braavolabs/design-board-04-risk-monitor.png` | `scripts/pictures/boards.mjs` | `898902d8` | see below |
| `public/projects/braavolabs/design-board-05-agent-autonomy.png` | `scripts/pictures/boards.mjs` | `560ba54b` | see below |

The five boards use the colours and the English interface labels of our own Braavolabs web app (whole sentences such as the reason of a stop are written for the board, after the product's own rules), the committed Braavolabs icon and Hanken Grotesk. All names, amounts, numbers and times are made up, and each board carries the words "Design board" and "Made-up data". They are drawings, not captures of the running app. The WebP twins (`-828w`, `-1200w`, `-1500w`) are made from the PNG by the same run. The origin of the app icons themselves is not part of this table (`docs/security/components.json`, product marks).

## Gap (left as is)

- **LifeOS in-app screens (WEB-014):** the product page still shows six design boards plus one first-start capture. `ventures/lifeos/app` holds no store screenshots (only Flutter test goldens, which are test renders, not product screens) and has no built simulator app (`build/` holds only a device ipa/xcarchive, no simulator `.app`). A capture needs a new simulator build with demo data and the shared simulator lock: a separate task.
- **Braavolabs:** beside the design boards the product page carries two app screens since 2026-12-27 (YL-024 c; tool, build, day, rights and sha256 in the records file); two older captures (`screenshot-audit-trail.png`, `screenshot-builder.png`) had no proven origin and were removed in YL-024 (the git history keeps them).
- **Old store sets** (`ventures/ostinato/app/docs/store/screenshots`, `ventures/gravita/app/docs/store/screenshots`, 2026-08-16): their own READMEs say they are historical and not valid for today's product (28 lessons / 31 movements, old scope). Not used: they would show claims that are not true today.
- `ventures/choreia/app/docs/evidence/.../screenshots`: evidence images of "not built" states; not suitable as showcase.
- AVIF: not added; WebP twins already cut each PNG to 2-36 % of its bytes, and no new asset was produced.
