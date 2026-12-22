# Adding a next product: record, test template, steps

What the code itself needs before a product may be shown as usable, which existing check notices
a gap, and the order a person follows. No product is added, shown or named by this page.
`tests/new-product-template.test.ts` (with `tests/fixtures/new-product-template.ts`) puts a
made-up product over the real repository and runs the repository's own checks on it; it is the
executable form of section 1.

Each product has its own id (slug). A product is never a variant of another one. Opening a product to the
public is a decision for the founder (section 3); everything else here is plain work.

## 1. Where a product must be known

"Part" is the name the template test uses. "Red today" is the existing check that fails when the
part is missing. **Build gate** means the step of `pnpm build` (`pnpm verify:translations`,
`pnpm verify:claims`), which runs on GitHub, not a unit test. **None** means no existing check
notices; the template test adds one (marked +) because it touches no foreign path.

| Part | Where (file:line) | Red today |
|---|---|---|
| `config` | `src/data/projects/<slug>.ts`, listed in `src/data/projects/index.ts:3-9` (imports) and `:13-21` (array). Sitemap, product page, footer and index read this array | `registry-projectconfig-sync.test.ts` (record without config, config without record); `product-index.test.ts:126`; `product-cards-all-locales.test.ts` (slug set) |
| `registry` | `src/data/public-registry.ts` (record: lifecycle, surfaces with source and dates, primary CTA, privacy/support/delete URLs, `updatedAt`). Rules in `src/lib/public-registry.ts:117` (`validateRecord`) | `public-registry.test.ts:213`, `claim-state.test.ts:375`, `product-links-block.test.tsx:102`; build gate `verify:claims` |
| `order` | `PRODUCT_ORDER` `src/lib/product-index.ts:68`, `SCENE_PRODUCT_ORDER` `:113` (scene order is a visual contract, `experience/` must not be touched) | `product-index.test.ts:122-127` for the first. The scene list: `src/app/[locale]/page.tsx:51-53` throws when its length differs from the product list (the build breaks), and `experience-locale-content.test.tsx:120-122` pins it to the seven known names (red on purpose; runs in the 3D mode job). The positions in `experience/` depend on the index, so a person who adds a product must read that file's note before touching the list |
| `status` | `status` in the config must show as the record's `lifecycle` (`src/lib/status-pill-key.ts:14`); no "coming soon" for a public product | `product-cards-all-locales.test.ts` (hand table `EXPECTED`: a new product turns it red until a row is added); `product-page-status.test.tsx` |
| `store-links` | `links` in the config and `surfaces` in the record must name the same live store page; no closed-test or TestFlight address (`src/lib/store-slots.ts:11` (`CLOSED_TEST_HREF`), `:50` (`storeLinksOf`)) | `registry-projectconfig-sync.test.ts`, `store-slots.test.tsx`, `product-cards-all-locales.test.ts` |
| `messages` | `product.<slug>` in `messages/<locale>.json`, all 14 languages (read by `ProductPage.tsx`: `eyebrow`, `lede`, pitch parts) | Build gate `verify:translations` (shape and placeholders). **No unit test** (+) |
| `content` | Every Turkish/English pair in the config, record and showcase needs a translation in the 12 `messages/content-<locale>.json` (`text()` in `src/lib/localized.ts:21` looks up the English sentence) | Build gate `verify:translations` (`scripts/verify-translations.ts:85`). **No unit test** (+) |
| `picture` | `public/projects/<slug>/icon.png` and `icon-512.webp` (house rule: `ProjectStrip.tsx:9,55` reads the webp for the listed slugs, else `icon.png`), named in `visuals` of the config | None by file name for a new product (+). The experience loader fails only at render |
| `picture-size` | If development previews exist: entry in `src/data/product-presentations.ts:12` (`developmentPreviews`), size in `src/data/image-dimensions.ts`, three WebP twins (`src/lib/preview-webp.ts`, widths `DEV_PREVIEW_WIDTHS`) | `image-dimensions.test.ts:24`, `preview-webp-twins.test.ts:62,123` |
| `picture-origin` | Every file under `public/projects/<slug>/` needs a receipt `.github/ci/reviewed/p-public%2Fprojects%2F<slug>%2F<file>.json` (hash, reason, evidence class); every preview names `sourceBuild`, `capturedAt`, alt text in tr and en. Product screenshots stay off research products | CI step `verify-published-source.py` (GitHub); `screenshot-honesty.test.ts:28,91`; the receipt part is also checked by the template test (+) |
| `privacy` | `privacyUrl` in the record: an own-site page under `src/app/[locale]/privacy/…` (the Motion family shares `/privacy/motion`; LifeOS, Braavolabs have their own). Sitemap list `src/app/sitemap.ts:11-30`, matrix `tests/fixtures/url-matrix.ts:39-52`, Turkish static pages `scripts/cloudflare-turkish-pages.mjs:20-32` | `static-contract.test.ts:103` (privacy pages exist), `seo-address-matrix.test.ts`, `cloudflare-turkish-pages.test.ts`; the delete page's existence is `product-links-block.test.tsx:105` |
| `support` | `supportUrl` (`/support`). Optional product questions: `src/data/support-faq.ts:15` (only from the showcase FAQ, at most five) | `support-faq.test.tsx:77` |
| `deletion` | `deleteAccountUrl` + `deleteAccountSource`, either both or neither (rule at `public-registry.ts:181-188`; the template also requires one for a live product, as all three live products have it). An own-site page `/delete-account/<name>`; the online request form needs `<name>` in `DELETION_PRODUCTS` (`src/lib/forms/deletion-request.ts:6`) and `DATA_REQUEST_PRODUCTS` (`src/server/data-requests.ts:36`) and, for a new name, a database constraint migration (`db/migrations/0011_data_request_product.sql`) | `product-links-block.test.tsx:89-96` (**fixed list of three: red on purpose** for a new address), `:105`; data-request tests for the constants |
| `hand-lists` | Slug lists kept by hand (the template names each anchor): `scripts/verify-switch.mjs:15`, `e2e/core-routes.spec.ts:49`, `tests/fixtures/url-matrix.ts:95` (`OG_PROJECT_SLUGS`), `next.config.mjs:212` (social-card redirect per project), `scripts/release/live-readback.py:41`, `e2e/experience-continuity.spec.ts:8`, `e2e/lab-transparency.spec.ts:8` | `og-image-locales.test.ts:186-193` (next.config list against the registry); `verify-switch.test.ts:41` compares two lists only with each other. **None for the others against the registry** (+) |
| fixed counts and lists | Tests that name today's products and turn red on purpose when one is added: `public-registry.test.ts:216-217` (seven records), `smoke.test.ts:16-17`, `og-image-locales.test.ts:174` (seven cards), `screenshot-honesty.test.ts:44-47` (which products may show a screenshot), `research-products.test.ts:141`, `product-cards-all-locales.test.ts` (`EXPECTED`), `product-links-block.test.tsx:89-96`, `product-index.test.ts:121` | These are the gate itself: update each table by hand, in the same change |
| `address-matrix` | Derived: sitemap (`src/app/sitemap.ts:68-100`) lists `/projects/<slug>` in 14 languages with alternates and `lastModified` from the record's `updatedAt`. `generateStaticParams` of `projects/[slug]/page.tsx:17` too | `seo-address-matrix.test.ts` (route list read from the code) |
| `events` | Derived: `PRODUCT_SLUGS` (`src/lib/analytics/events.ts:202`) and the outbound store host list come from the registry. By hand: `COUNTED_PRODUCTS` (`src/lib/analytics/pages.ts`), or the visits of its page are refused | `visit-count-pages.test.ts` compares that list with the registry; `analytics-events.test.ts:176` ("accepts every real registry slug") |
| mails, contact | **Nothing to add.** No mail template, quota or contact form code names a product; the template test fails if one starts to | `new-product-template.test.ts` (+) |

Optional, not required for a product to work (a default exists):

- `JsonLd.tsx:12` `APP_META` (category, OS): default "MobileApplication, iOS".
- `ProjectStrip.tsx:9` falls back to `icon.png`; `src/data/product-showcase.ts` (features, FAQ, price; `ostinato` at :271) may be empty (see `choreia` at :361).
- `scene3-products.ts:5` `FLAGSHIP_SLUGS`, `prototype/universe.ts:15,17` and `Scene6Trust.tsx:42-48,66`: homepage and prototype groupings. A new product appears there only by an explicit choice (copy decisions, founder).
- `src/data/motion-store-names.ts`: only for a product in the Motion family; its sentence "only X is published" (`motionPublishedSentence`) and the legal texts then change, which is a legal text decision, not template work.
- `src/data/legal-versions.ts`: a change to a legal page needs its version entry.

Also keep in step when relevant (hand lists the template does not check): `src/data/product-presentations.ts:173-185`,
`src/components/experience/useShowcaseTextures.ts:12-19` (experience, closed to this work), `e2e/experience.spec.ts:156`.
Not part of a product record: `public/portfolio-registry.json` (generated from the registry by `scripts/export-public-registry.ts`).

Honest limits of the template test: the 14-language `content` check scans the product's own
config, record and showcase, as the build gate does, not the legal pages. It does not read a
screenshot's pixels, does not open a store page, and does not render the product page; those stay
with the tests named above and with a person's eyes.

## 2. The template test

`tests/new-product-template.test.ts`, 35 cases, narrow (about 6 s):

1. The same `checkWorld()` runs on the real Ostinato and LifeOS and finds no missing part. This keeps
   the template honest: a rule that a real live product fails would not be a rule.
2. A made-up product (`zz-template`, only in `tests/fixtures/new-product-template.ts`) laid over the real
   repository passes every part.
3. For each of the 16 parts one change removes exactly that part, and exactly that part is named
   (with the language, file or address in the detail).
4. The derived parts (`address-matrix`, `events`) also fail on their own when the record is gone.

Existing checks used, not copied: `validateRegistry`, `diffCatalogue`, `diffContent`,
`extractRequiredPhrases`, `flatten`, `storeLinksOf`, `CLOSED_TEST_HREF`, `STATUS_PILL_KEY`,
`isComingSoon`, `previewWebpPath`, `DEV_PREVIEW_WIDTHS`, `DELETION_PRODUCTS`, the real `sitemap()` and
`parseEventPayload`. The language check uses the audit library `scripts/lib/locale-audit.ts`, not
`scripts/verify-translations.ts` (a script that runs on import and cannot be called); it restates that
script's ICU plural collapse and "same as English" allowlist. Run on the real Ostinato and LifeOS the
two agree (no part missing); on a new product the build gate stays the last word. Other rules are
restated in the test because the repository keeps them inside tests or components: the page-exists
check for own-site addresses, "every store link is a live registry surface", the picture file and
receipt rules, and the PNG header size of `image-dimensions.test.ts`.

To use it for a real product: put the product into the real files (section 1) and call
`checkWorld(realWorld("<slug>"))` (both exported from the test file). Run it when the record is
complete: while a product is still `research` with no delete address it names `deletion`
on purpose, since a research product is not shown as usable (its store part is not asked for).

## 3. Steps, in order

Needs the founder (nothing below happens before his word): the product's **name** and slug; the
decision to **open** it (`lifecycle` live or beta, store link shown); its **price** or subscription text
(the site shows store prices only; a change of price or subscription is his); the **store** step
(listing, review, release). Also his: any new spending (domain, accounts) and entering a secret.

Does not need him:

1. Reserve the slug in a branch (own id; never reuse another product's). Keep `lifecycle` "research"
   with no surfaces, no store link and no screenshots until he opens it; `validateRecord` refuses a
   store address on a research product's primary CTA.
2. `src/data/projects/<slug>.ts` and `index.ts`; `PRODUCT_ORDER` and `SCENE_PRODUCT_ORDER`.
3. `src/data/public-registry.ts`: record, `privacyUrl`, `supportUrl`, `updatedAt`; delete address only with its source.
4. Picture: icon (png and `icon-512.webp`), optional development previews with their build and date;
   `image-dimensions.ts`, WebP twins, `product-presentations.ts`.
5. Text in 14 languages: `product.<slug>` in the 14 `messages/<locale>.json`, and the phrases of the
   config/record/showcase in the 12 `messages/content-<locale>.json`. Wording of any claim, price or
   legal sentence is checked by a person who reads the language; a machine translation is a draft.
6. Legal and deletion: use the family's page if the product shares its account (and say so in the page text),
   or add a page and its sitemap, matrix and Turkish static-page entries; for an online deletion request
   add the product to `DELETION_PRODUCTS` and `DATA_REQUEST_PRODUCTS` and write the constraint migration
   (next free number; one writer at a time).
7. Hand lists (`COUNTED_PRODUCTS` in `src/lib/analytics/pages.ts`, `verify-switch.mjs`, `e2e/core-routes.spec.ts`, `url-matrix.ts`), and the hand tables of the
   tests named "red on purpose" (`product-cards-all-locales`, `product-links-block`, `store-slots`,
   `product-index`).
8. Receipts and pins: a receipt per picture file in `.github/ci/reviewed/`, then
   `python3 .github/ci/refresh-pins.py` (a file in the `EXPECTED` map of `verify-published-source.py`
   needs its hash and reason by hand).
9. Run `tests/new-product-template.test.ts` with the real product, then the tests of section 1 that touch what
   you changed; the full suite and `pnpm build` (which runs `verify:translations` and `verify:claims`) run on GitHub.
10. Hand over with the product still on `research` or hidden. **Then wait for the founder's word** to switch
    `lifecycle`/`status` to live or beta and fill `surfaces` from a dated public store readback (source and
    expiry per surface; `expiresAt` is a real re-check date, not a formality).
