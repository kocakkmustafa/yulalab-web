# Product cards and pages: audit (YL-024 slice b, 2026-12-22)

Scope: every product card (home, products index, row card) and product page, in all 14 languages. Sources compared: `public/portfolio-registry.json` (generated from `src/data/public-registry.ts`; README names it as the public registry), `src/data/projects/*.ts` (links), `src/data/product-showcase.ts` (roadmap labels) and the vault `projects/<slug>/status.md` (read only).
Guard: `tests/product-cards-all-locales.test.ts` (status, button target, text, 14 languages x 7 products).

## Status and buttons (same in all 14 languages; verified by the test)

| Product | Registry | Pill shown | Primary button -> target | Other buttons | Matches |
|---|---|---|---|---|---|
| LifeOS | live (iOS live, Android coming-soon) | Live | "Open in the App Store" -> `apps.apple.com/app/id6771527233` (registry ios surface, verified 2026-11-18) | Support mail; no Play button (none exists) | yes (vault: 1.6.1 in App Store, Play only closed test) |
| Ostinato | live (iOS) | Live | App Store -> `apps.apple.com/app/id6794717868` (verified 2026-12-01) | Support mail | yes |
| Braavolabs | beta (web + iOS live) | Beta | "Open Braavolabs" -> `braavolabs.com`; App Store pill -> `apps.apple.com/us/app/braavolabs/id6771440905` | Support mail | yes |
| Gravita, Lissom, JabLab, Choreia | research (no surfaces) | Coming soon | none drawn (no store link, no primary button) | "Notify me at launch" mail, support mail | pill/links yes; text see Questions |
| all 7 | card button `/projects/<slug>` | | opens the product page of the same language | | yes |

No store button leads to a closed-test listing; no research product has a store link anywhere; every real link is https. The ProjectConfig store URLs equal the registry URLs (also `registry-projectconfig-sync.test.ts`).

## Promises in the text

| Where | Text | Verdict |
|---|---|---|
| Braavolabs page hero (`product.braavolabs.lede`, 14 languages) | said in the present tense: a coding agent and "an AI company of ready-made agents running on your computer" | **wrong**: the page's own showcase labels both "On the roadmap" (`product-showcase.ts`), and `pitch3Title` says "Next up: Company". Fixed in this slice: the sentence now names chat, scheduled tasks and run cost as present and the two others as on the roadmap. |
| LifeOS, Ostinato, Braavolabs other text | store, account, trial, lesson counts | consistent with registry and showcase flags (Ostinato counts are WEB-239's, untouched) |
| Home and index cards | labels come from the registry lifecycle | consistent |
| Gravita, Lissom, JabLab, Choreia pages | "Coming soon · App Store and Google Play", 14-day trial, membership, lesson counts, "This applies once the app is published" | not provably wrong, but not backed either: see Question 1 |
| `projectsIndex.intro` "Seven products" | | not false (seven exist); see Question 2 |
| `projectsIndex.shippedNote/researchNote/researchHeading/researchToggle`, `product.*.interfaceNote`, `product.burunfarki` | | unused by any component (dead text, not shown). Left; removing needs a key-parity change in 14 files for no visible gain. Burun Farki is not part of the team's work. |

## Questions for the founder (with a recommendation)

1. **Do the four research products (Gravita, Lissom, JabLab, Choreia) keep "Coming soon" and store/trial wording?** Vault `projects/motion/status.md` says they are frozen and will be rebuilt from scratch (decision 2026-12-17, ON HOLD, nothing starts until he says), so the 117/129/120/88 lesson counts, the 14-day trial and "coming soon to App Store and Google Play" describe the old build and promise a store release nobody has dated. Recommendation: keep the four pages for now (no wrong store button exists), and when he decides, either show them as "In research" with no store/trial/count wording, or take them off the site until the rebuild has a date. Not changed here because the right text depends on that choice.
2. **Index intro "Seven products".** Recommendation: leave until Question 1 is decided; then say "Three products you can use, four in research" in all languages.
3. **Product numbers in the page kicker** ("Product 01, 03 ... 08": number 02 was Burun Farki, which is no longer on the site, so the series skips 02 and the numbers do not follow the index order). Not changed: cosmetic, 14 files; recommendation: renumber 1-7 in index order together with Question 2.
