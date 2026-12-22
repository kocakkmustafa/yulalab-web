# Product visuals: inventory and provenance (YL-024 slice a, 2026-12-22)

Founder permission (2026-12-21 20:44): real product screenshots taken with fake/demo data and no personal data may be used.
Result of this slice: **no new image was added**, because no further screen with a provable origin exists (see "Gap"). Nothing on the site changed.

## What the site shows today

| Surface | Source | Kind | Format |
|---|---|---|---|
| Transparency page (`src/app/[locale]/transparency/page.tsx`) via `DevelopmentPreviewSection` (ostinato, lifeos, choreia, jablab, gravita, lissom); not on the product pages | `developmentPreviews` in `src/data/product-presentations.ts` | real development-build captures, dated 2026-10-16 | PNG master + committed WebP twins (`-480w/-828w/-1206w`, WEB-016, `src/lib/preview-webp.ts`) |
| Product page `DesignPreviewSection` (`ProductPage.tsx`) (lifeos x6, braavolabs x5) | `designPreviews` | design boards, labelled as design (not app screens) | PNG master + WebP twins |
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

## Gap (left as is)

- **LifeOS in-app screens (WEB-014):** the product page still shows six design boards plus one first-start capture. `ventures/lifeos/app` holds no store screenshots (only Flutter test goldens, which are test renders, not product screens) and has no built simulator app (`build/` holds only a device ipa/xcarchive, no simulator `.app`). A capture needs a new simulator build with demo data and the shared simulator lock: a separate task.
- **Braavolabs:** only design boards on the site; two older captures (`screenshot-audit-trail.png`, `screenshot-builder.png`) had no proven origin and were removed in YL-024 (the git history keeps them). No app screen found in `ventures/braavolabs`.
- **Old store sets** (`ventures/ostinato/app/docs/store/screenshots`, `ventures/gravita/app/docs/store/screenshots`, 2026-08-16): their own READMEs say they are historical and not valid for today's product (28 lessons / 31 movements, old scope). Not used: they would show claims that are not true today.
- `ventures/choreia/app/docs/evidence/.../screenshots`: evidence images of "not built" states; not suitable as showcase.
- AVIF: not added; WebP twins already cut each PNG to 2-36 % of its bytes, and no new asset was produced.
