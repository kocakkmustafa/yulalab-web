# Product cards and pages: audit (YL-024 slice b, 2026-12-22)

Scope: every product card (home, products index, row card) and product page, in all 14 languages. Sources compared: `public/portfolio-registry.json` (generated from `src/data/public-registry.ts`; README names it as the public registry), `src/data/projects/*.ts` (links), `src/data/product-showcase.ts` (roadmap labels) and the vault `projects/<slug>/status.md` (read only).
Guard: `tests/product-cards-all-locales.test.ts` (data-level only: it reads registry, ProjectConfig and messages, it does not render the cards; 14 languages x 7 products).

## Status and buttons (same in all 14 languages; verified by the test)

| Product | Registry | Pill shown | Primary button -> target | Other buttons | Matches |
|---|---|---|---|---|---|
| LifeOS | live (iOS live, Android coming-soon) | Live | "Open in the App Store" -> `apps.apple.com/app/id6771527233` (registry ios surface, verified 2026-11-18) | Support mail; no Play button (none exists) | yes (vault: 1.6.1 in App Store, Play only closed test) |
| Ostinato | live (iOS) | Live | App Store -> `apps.apple.com/app/id6794717868` (verified 2026-12-01) | Support mail | yes |
| Braavolabs | beta (web + iOS live) | Beta | "Open Braavolabs" -> `braavolabs.com`; App Store pill -> `apps.apple.com/us/app/braavolabs/id6771440905` | Support mail | yes |
| Gravita, Lissom, JabLab, Choreia | research (no surfaces) | In research (YL-024b6; was "Coming soon") | none drawn (no store link, no primary button) | support mail only ("Notify me at launch" removed) | yes |
| all 7 | card button `/projects/<slug>` | | opens the product page of the same language | | yes |

No store button leads to a closed-test listing; no research product has a store link anywhere; every real link is https. The ProjectConfig store URLs equal the registry URLs (also `registry-projectconfig-sync.test.ts`).

## Promises in the text

| Where | Text | Verdict |
|---|---|---|
| Braavolabs page hero (`product.braavolabs.lede`, 14 languages) | said in the present tense: a coding agent and "an AI company of ready-made agents running on your computer" | **wrong**: the page's own showcase labels both "On the roadmap" (`product-showcase.ts`), and `pitch3Title` says "Next up: Company". Fixed in this slice: the sentence now names chat, scheduled tasks and run cost as present and the two others as on the roadmap. |
| LifeOS, Ostinato, Braavolabs other text | store, account, trial, lesson counts | consistent with registry and showcase flags (Ostinato counts are WEB-239's, untouched) |
| Home and index cards: status labels | come from the registry lifecycle | consistent |
| Braavolabs card text: `tagline` ("Chat, code, scheduled tasks and an AI company."), `short` ("A chat and coding agent ... an AI company of ready-made agents running on your computer") in `src/data/projects/braavolabs.ts` (+ `content-*.json` twins), and home scene 1 `home.scene1.signals.s1.result` ("A chat and coding agent takes it on") | same present-tense claim as the old hero line | **wrong, fixed in part 2 (YL-024b2, 2026-12-22):** tagline "Chat, scheduled tasks and the cost of every run."; short and home scene 1 result say chat agent, scheduled tasks and run cost as present, the coding agent and the AI company "on the roadmap" (short only); tr/en in `braavolabs.ts`, 12 `content-*.json` twins (English keys renamed), 14 `messages/<locale>.json`; locked by `tests/product-cards-all-locales.test.ts` |
| Gravita, Lissom, JabLab, Choreia pages | "Coming soon · App Store and Google Play", 14-day trial, membership, lesson counts, "This applies once the app is published" | **removed in YL-024b6 (2026-12-22)**: shown as "In research", see "YL-024b6" below |
| `projectsIndex.intro` "Seven products" | | **replaced in YL-024b6** by "Products you can use: {live}. In research: {research}." with both numbers computed from the data |
| `projectsIndex.shippedNote/researchNote/researchHeading/researchToggle`, `product.*.interfaceNote`, `product.burunfarki` | | unused by any component (dead text, not shown). Left; removing needs a key-parity change in 14 files for no visible gain. Burun Farki is not part of the team's work. |

## Founder questions 1 to 3: decided (decision 5, 2026-12-22), done in YL-024b6

1. Gravita, Lissom, JabLab and Choreia are shown as "In research" in all 14 languages, without store, trial, price, lesson counts or dates.
2. The index sentence says how many products you can use and how many are in research; both numbers come from the data.
3. The page kicker number is the position in `PRODUCT_ORDER` (`{n}` in the message, filled by `ProductPage`): 1 to 7, no gap.

## YL-024b6: where the four products are named, and what was done

The state is one value: `ProjectConfig.status = "research"` (new member of `ProjectStatus`; it mirrors the registry lifecycle `research`, checked by `tests/research-products.test.ts`). The pill (`status-pill-key.ts`), the product page (`ProductPage.tsx`), the index (`projects/page.tsx`, `ProductUniverse`, `product-universe.ts`), the home labels (`[locale]/page.tsx`) and the four landing scenes read it. Words: `status.research` in 14 `messages/<locale>.json`.

| Place | Was | Now |
|---|---|---|
| `src/data/projects/{gravita,lissom,jablab,choreia}.ts` | status coming-soon; tagline, short, description with lesson counts, free part, 14-day trial, membership, App Store / Google Play, "once the app is published"; four feature cards | status research; tagline "In research. No release date."; short = description = one sentence ("X is in research. The idea: ... It is not available and has no release date."); `features: []`; vision and mission kept (purpose only, shown on the noindex prototype page) |
| `src/data/product-showcase.ts` (four slugs) | features (counts, "once published", roadmap tags), FAQ (equipment, camera, belts), store price card | empty features and FAQ, no price (the Ostinato, LifeOS and Braavolabs entries are untouched); `CAMERA_TODAY` removed |
| `src/data/product-presentations.ts` | Lissom image description "0 of 60 lessons recorded" | count removed (14 languages); the four development-build screenshots and their other descriptions are kept: see the question below |
| `src/data/public-registry.ts`, `motion-store-names.ts` | lifecycle research, no surfaces, "Explore X" button; store names of the five Motion apps | unchanged: the registry is already right; `motion-store-names.ts` is not read by any page (store listing names, kept as data) |
| `messages/<locale>.json` `product.<slug>.*` (14) | eyebrow "Product NN . Coming soon . category", lede, pitch (3 parts), "In the app", "Access" table (free / subscription / trial / status), note, interfaceNote, "Coming soon" CTA, "Coming soon to the App Store and Google Play" | eyebrow "Product {n} . category"; lede = the research sentence; CTA title "In research" + "This app is not available and has no release date. Questions? Write to us."; contact button "Ask by email" (existing); disclaimer kept; pitch, spec table, note, interfaceNote and primary CTA keys removed |
| `messages/content-<locale>.json` (12) | 87 translated strings of the old texts | removed; the new tagline, four sentences and the Lissom image description added in 12 languages |
| `projectsIndex.intro`, `projectsIndex.summary` (14) | "Seven products, one discipline." / "{soon} coming soon" | "Products you can use: {live}. In research: {research}." (rest of the old sentence kept); summary "... {research} in research" |
| Filter on `/projects` | "Coming soon" | "In research" (`UNIVERSE_FILTERS` = all, live, beta, research) |
| "Notify me at launch" (product page, index panel, `/prototype`) | a mail that promises a launch | **removed** (not turned into a new line): the existing contact button ("Ask by email", support address) stays on every page; prototype mail subject no longer says "Notify me at launch" |
| Page titles, descriptions, Open Graph, Twitter, JSON-LD | read `tagline`, `short`, `description` | follow the new data text (no code change); JSON-LD already excludes products without a live surface |
| Home 2D cards, home scenes 1, 2, 4, 6, 3D opening | status label "Coming soon" from the lifecycle | label "In research" through `lifecycleLabels` and the scene status maps; `experience.*` messages carry no store, trial or count claim, nothing edited in `src/components/experience/**` |
| Sitemap, addresses | | unchanged; nothing redirected or removed |

Not changed, listed for others:

- **YL-018d (3D opening)**: `src/components/experience/ExperienceOverlay.tsx:253` shows `copy.portfolio.noPublicBuild`, which `[locale]/page.tsx` now fills with "In research"; the `data-lifecycle` text is the same label. `src/components/experience/useShowcaseTextures.ts:13` still loads the Gravita development-build screenshot (an image, not text). The old en/tr e2e lines in `e2e/experience.spec.ts` were updated to the new label.
- **YL-073 (legal pages)**: `terms/page.tsx:74,119`, `privacy/page.tsx:52,123,213`, `privacy/motion/page.tsx:25` and `delete-account/motion/page.tsx:28` name the four as "Motion apps" and describe the shared Motion account, free lessons and subscriptions in general. They say nothing dated, but they describe the four as if they ran; YL-073 should decide the wording. `support/page.tsx:115` (FAQ "Is this also true for the Motion apps") is scoped to "a published app" and is left; it still names the four in the question.
- **Prototype pages** (`/prototype/**`, noindex, design preview): the badge word "Coming soon" for research products is left (`components/prototype/copy.ts`); the "notify me" label was changed to "Write to us".
- The four development-build screenshots on the product pages (`product-presentations.ts`) show the old, frozen app. Their descriptions say "development build" and make no promise; whether to keep showing the old screens while the rebuild is on hold is a founder question.
- Burun Farki is not counted: it has no page on the site (`projects` has seven entries). If a page for it appears, `introCounts()` in `projects/page.tsx` changes the number by itself; the test pins 3 and 4 on purpose.

## Remaining gap

None for the three Braavolabs texts (part 2 done, no new claim; the translations were written in the session and not read by a native speaker, same as the other message edits). Open items are the founder questions above and two lines the part 2 brief did not cover (found by its review): `product.braavolabs.pitch3Body` says "It runs on your computer" under the title "Next up: Company" (present tense in the body, framed as upcoming by the title), and the category line "Your Own AI Company" reads as a promise; the home card taglines for all products show in English on the flag-off 2D home in non-English locales (existing behaviour, not caused by this change). The two remaining "from your phone" lines (`product.braavolabs.pitch2Body` and the showcase feature title "Visible costs, managed from your phone.", 14 languages each) were brought in line in YL-024b4 (2026-12-22): "from the web and the iOS app", the same wording as the hero line; locked by `tests/product-cards-all-locales.test.ts`. Found by the YL-024b4 search and not decided by this audit, left as is: `braavolabs.ts` `description` ("an operating system for small teams to build and manage AI agents and automations from a single panel", present tense), `product.braavolabs.eyebrow` ("Your own AI company", category line, out of scope), and the 1.2.0 FAQ answer in `product-showcase.ts:216` ("viewing its company panel ... from your phone", iPhone release text, scoped to a computer running Braavo).
