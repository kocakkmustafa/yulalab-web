# yulalab.com 2.0 acceptance table (YL-084)

Candidate commit: `28ddd0b01825a87a87846068d77d21e6523d4942` (the main commit every row below is re-read at; the last commit then adds only this table to it, [`final-candidate.md`](final-candidate.md)).
State of this table: written 2026-12-29 against `main` `28ddd0b0`. It is read for the first move, the finished site with its forms closed ([`cut-over.md`](cut-over.md)), and for the full version. Read again on 2026-12-28 at `74ad73f3` was every row whose named files or tests changed since `5c6b9f50`; a row whose files are the same stands as it was read before. `28ddd0b0` differs from `74ad73f3` by the day of the move, its receipts and the pin. The list of jobs of CI run **52445552737** was opened: every job green, only the deploy gate skipped. Where a row names "CI 52445552737", the named step or test belongs to that run and was looked up in `ci.yml` of the commit. Runs that are named with another commit are older, and the row says so. The numbers YL-001 to YL-110 are the rows of the internal task list.

## How the table is used
1. At release the candidate SHA is written above and every row is re-checked on that SHA by an independent sample (YL-090): a row is signed only with fresh evidence, never copied from this file.
2. Every `open` or `waits for founder` row that is not a P0/P1 becomes the P2 list shown to the founder; a P0 or P1 row blocks the release.
3. The one-page "2.0 READY" report is written only when P0 = 0, P1 = 0 and every row is `met` or carries a reasoned "not applicable". The public release and any price change wait for the founder's own word.
4. Status words: `met (evidence)`; `open: <YL row that carries the open part>`; `waits for founder: <key / live address / live data / money>`; `after switch` = needs the live 2.0 site; `after signature` = done after the last reading of the candidate, before the deploy; `not verified` = could not be checked here.

## 1. Scope
| Row | Threshold | Status |
|---|---|---|
| Site covers the product set (LifeOS, Braavolabs, Ostinato, four coming) and the store-required pages (privacy, terms, support, deletion) | every route in `src/app/[locale]/**` renders; claims match the registry | met (`e2e/a11y-all-routes.spec.ts` opens every address of the sitemap in tr, en and ar and asks for 200; routes outside the sitemap: `e2e/burunfarki-removed.spec.ts`, `e2e/prototype.spec.ts`, `tests/press-page.test.ts`; `e2e/core-routes.spec.ts`; `pnpm verify:claims` inside `pnpm build`; `tests/public-registry.test.ts`, `tests/product-page-status.test.tsx`; CI 52445552737) |
| Forms and data requests work for users | contact form + 3 product deletion flows live | after switch: YL-087 (in the code: the contact form and the deletion forms of LifeOS and Motion in 14 languages, Braavolabs forwards to its own page, browser tests with intake switched on and an answer made up by the test, `e2e/deletion-form.spec.ts`, `e2e/contact.spec.ts`. The steps before the move have their own rows: live schema, secrets, mail receipt) |
| 3D opening (W8) | flag on only by founder | met (the founder decided on 2026-12-21 that the opening belongs to 2.0; `scripts/cloudflare-profile.mjs` refuses a production build that leaves it out, `tests/cloudflare-production-profile.test.ts`; YL-098 is closed; how it runs stands in the rows for browser tests and Lighthouse) |

## 2. Code
| Row | Threshold | Status |
|---|---|---|
| Lint and typecheck | 0 errors | met (CI steps "Lint" and "Typecheck", CI 52445552737) |
| Unit coverage | floor lines 91 / branches 84 (`vitest.config.mts`) | met (floors in `vitest.config.mts`: lines 91, branches 84; CI job `unit`, step "All three parts together, with the coverage floor", CI 52445552737) |
| Next 16 | Next 16.5.2 is in; Next 15 support ends 2027-01-31 | after switch: YL-086 reads the released version (16.5.2 is in `package.json`) |
| Source pin: published tree unchanged except reviewed deltas | `refresh-pins.py --check`, `--receipts --check`, `verify-published-source.py` pass | met (CI steps "Verify exact candidate tree with only documented workflow replacement", "Verify web publication baseline and reviewed delta; unchanged Links" and, for the receipts, "Netlify artifact contract regression fixtures with Python optimization"; `.github/ci/README.md`; CI 52445552737) |
| Peer review of each change | a second session reviews each PR | after switch: YL-090 (the independent sample is taken there, the repository itself holds no record of who read a change) |

## 3. Test
| Row | Threshold | Status |
|---|---|---|
| Unit tests with a real database | all pass, 0 skipped | met (CI jobs `unit-shard` with their own PostgreSQL 17 and `unit`, step "Zero skipped, todo or failed unit tests", CI 52445552737) |
| Browser e2e, production mode | all pass, no retries hiding failures | met (CI job `production-e2e-gate`, CI 52445552737, one attempt per test; the 7 tests tagged `@hardware-webgl` run outside CI: all passed on 2026-12-28 at `74ad73f3` on a real graphics card, Chrome with Metal, one attempt each, against a production build of the first move with the 3D opening on, in one run with the row below) |
| 3D regression mode | all pass | met (job `w8-regression-gate` over ten shards, CI 52445552737; the 26 tests tagged `@hardware-webgl` run outside CI: all passed on 2026-12-28 at `74ad73f3` on a real graphics card, Chrome with Metal, one attempt each, against a production build of the first move; five of them are among the seven of the row above) |
| Required check cannot pass by skipping | gate job `build-and-test` red unless every job it needs succeeds (six since WEB-246 step 2) | met (`tests/ci-required-gate.test.ts`; `build-and-test` needs eight jobs and ran green, CI 52445552737) |
| Flaky tests named | none left unexplained | open: YL-085 (every red of 2026-12-26 to 2026-12-28 that went green without a change is named: (1) a change of language did not go to the section, both WebKit jobs, runs 52132345938 and 52135246959: a fault of the page, repaired in #611; (2) the early press on a link, runs 52115657182 and 52125819699: the test missed its moment, repaired in #607; (3) unit tests cut at 15 minutes, runs 52128400989 and 52132373666: three parts instead of two, #608; (4) the contrast of the product wall in WebKit: a picture that fails to load, the wall now stands dark until its picture is in. (5) the list of tests per part, run 51939176850: lists that ran side by side shared one cache, repaired in #589; (6) the download of the secret scanner was refused once, run 51946579276: it is tried again, #590; (7) two visits blocked each other in the counter, run 51871997059: a fault of the migration, repaired in #584; (8) one request of twenty without an answer in the closing act of the opening rehearsal, run 52029836017: the wait for a database connection, YL-110. Left: for (4) the cause is likely, not proven in the run that was red; and `e2e/experience-phone-texts.spec.ts` can hang in WebKit, where the required checks do not run it, because `document.fonts.ready` never answers there while the scripts are held: a fault of the test, its repair is planned) |
| Real-device checks (iOS Safari, Android Chrome, text zoom) | pass | met (our own look in an iPhone simulator, home in three languages, a page about privacy and a change of language on 2026-12-27, a product page and contact on 2026-12-28 at `74ad73f3`, with the opening on; in Chrome 149 in an Android 17 emulator on 2026-12-28 at `74ad73f3` home, a product page, contact, two privacy pages, the menu and a change of language. The emulator brings no WebGL canvas to its screen, a plain one of one colour neither; so the 3D opening was read from the frame that Chrome had drawn there, and it is the same picture as in Chrome on a computer. Done by tests: Chrome as a Pixel 7 in the CI job `mobile-e2e`, opening off, WebKit as an iPhone 15 and Firefox in the CI job `engines-e2e`, page zoom at 200 % in `e2e/experience-everyone-reflow-motion.spec.ts`; enlarged text alone was not tested. No real phone took part: the founder uses the site on real phones as an ordinary user, and that holds no row) |

## 4. Security
| Row | Threshold | Status |
|---|---|---|
| Known vulnerabilities in the lockfile | OSV-Scanner clean | met (job `osv-scanner` on `pnpm-lock.yaml`, no ignore file in the repository; `tests/security-scan-workflow.test.ts`; CI 52445552737) |
| Secrets in git history | gitleaks clean | met (job `gitleaks`, history of the checked-out commit, CI 52445552737; the four reviewed fingerprints in `.gitleaksignore` each carry their reason) |
| Dependency audit | production high+ fails the build | met (CI steps "Dependency audit (production, high+)" and "Dependency audit (including build and deployment tools, high+)", CI 52445552737; the wider audit of build tools accepts exactly one known finding, braces GHSA-vfj7-8cjw-p6xm, `.github/ci/audit_gate.py`) |
| Response headers (CSP, HSTS, etc.) | tests per route class | met (`tests/headers.test.ts`, both ways of serving a page, and the pages at the root; `docs/cloudflare-static-headers.md`; CI 52445552737) |
| Live header measurement | live equals tested | after switch: YL-050, YL-086 |
| Production secrets in the host | entered, names only in repo | waits for founder: key: YL-037, YL-054, YL-055, YL-069, YL-070, YL-079, YL-094 |
| `security.txt` | valid until 2027-11-01 | met (`public/.well-known/security.txt`, Expires 2027-11-01; `tests/security-txt.test.ts` raises the alarm 42 days before; the renewal is in the table of `maintenance.md`, YL-110; CI 52445552737) |
| Secret hygiene in notes and repo | no secret values | met (gitleaks 8 with hidden values on 2026-12-26: the whole history of `ab64622a` and the folder of the notes, every hit looked at, no secret value found; rule: runbook §8) |

## 5. Data
| Row | Threshold | Status |
|---|---|---|
| Migrations ordered, roles separated, negative access tests | `tests/migration-order.test.ts`, `migrations-order-security.test.ts`, `forms-negative-db.test.ts`, `forms-negative-dsr-db.test.ts`, `db-role-split-mail-secret.test.ts` | met (the five tests named in this row, with the database of the CI jobs `unit-shard`, CI 52445552737) |
| Live schema equals repo (every file of `migration-order.json`) | read-back from the live database | open: YL-057, YL-058, YL-059, YL-060 (up to `0019`), YL-052, YL-074, YL-092, YL-103 (`0020` to `0027`; `0025` goes with YL-074, `0027` with YL-092); can only be shown on the live database |
| Backup | daily, encrypted, RPO 24 h | open: YL-054, YL-055 (scripts and guards are in the code: `scripts/backup/`, `tests/backup-scripts.test.ts`, `backup-restore.md`) |
| Timed restore drill | RTO 4 h | open: YL-056 (the drill on a throw-away database is described in `backup-restore.md`) |
| Account deletion end to end (3 products x 14 languages) | request, receipt, deletion, e2e | open: YL-075, YL-087 (request, receipt and completion are tested in the code: `tests/data-request-flow.test.ts`, `data-request-complete-route.test.ts`, `data-request-product-route.test.ts`, `e2e/deletion-form.spec.ts`. Walked with made-up people on a local server, YL-080; kept at most 90 days, `0013`) |
| Retention purge | purge function tested, kill switch | met (`tests/purge-expired-function.test.ts`, `tests/purge-switch.test.ts`, `docs/purge-kill-switch.md`; CI 52445552737; the live run belongs to YL-075) |

## 6. Scale
| Row | Threshold | Status |
|---|---|---|
| Home HTML size | under 40 KB | met (limit in CI since YL-041: 40000 bytes as Zstandard and as Brotli, all 14 languages, opening off in `scripts/quality/js-budget.mjs`, on in `e2e/experience-first-view.spec.ts`; CI 52445552737; Gzip is only reported there, with the opening on the English and the Turkish page stay under 40 KB of 1024 bytes as the site's own server sends them and the other twelve languages are above it; which compression counts and why: `docs/operations/speed-comparison.md`) |
| JS byte budget | first load: home 167000 B, projects 177000 B, lab 170000 B, at most 9 files each, home with the 3D opening 200000 B (`e2e/experience-first-view.spec.ts`); every script the home page asks for in the end 180000 B, with the opening 219000 B (`e2e/helpers/first-view-requests.ts`); total of all files 600000 B (`scripts/quality/js-budget.mjs`) | met (CI step "JS byte budget from built output", `tests/js-budget.test.ts`, CI 52445552737; first-load caps: the finished build of 2026-12-22 plus 3 to 5 %, less the message parser and framer-motion that left the browser files on 2026-12-23; with the 3D opening: `e2e/experience-first-view.spec.ts` in the job `w8-regression`) |
| Pages are static, no revalidate | enforced | met (`scripts/verify-render-mode.mjs`, CI step "Product render mode from built output", CI 52445552737) |
| 1,000 concurrent users, API p95 500 ms read / 1 s write | load test on a test environment | open: YL-039 (threshold, on the test machine: 1,000 and 1,100 visitors at once with reads and writes, all scenarios passed with either mail sender at `602c60ca`, 2026-12-24, runs 51469080033 and 51469136472; the limits: `load-scenarios.md`. On the preview of the new host, 2026-12-26 at `94bc8c9f`: the processor time of each kind of read that needs the server part was within its limit, no request was stopped, and pages are files that the host serves by itself. Not proven there: many visitors at once, at most 8 requests ran together, which concerns the first move too; and the forms with the mail run, which are closed in the first move) |
| Cold start 2.5-4 s | app start time | not applicable (the site is static pages, there is no app cold start; web LCP is the measure, YL-041) |
| Form quota and rate limit | 429 behaviour | met (429 in `tests/leads-route.test.ts`, `data-request-route.test.ts`, `forms-negative.test.ts`, `request-gate.test.ts`; bucket in `tests/rate-limit-bucket.test.ts`; CI 52445552737) |

## 7. UI
| Row | Threshold | Status |
|---|---|---|
| Lighthouse mobile and desktop | performance >= 80, accessibility >= 95, median of 3 runs | open: YL-085 (The opening off: job `lighthouse`, `/`, `/tr` and `/lab`, phone and desktop, three runs each, CI 52445552737. The first view on a phone with the scene running, 2026-12-28 at `74ad73f3`, `/`, `/tr` and `/contact`, three runs each on a graphics card, limit 2.5 s: slowed line 1.6, 1.6 and 1.5 s, HTTP/2 2.0, 2.0 and 2.2 s; performance 91 to 100, accessibility 100. The two states by `.github/workflows/speed-compare.yml`, run 52329039490 at `74ad73f3`, eleven rounds: with the opening on, which is what ships, the job is green; with it off every row of performance, accessibility and first view is met, and one row of the taps is not: a press on the menu of the home page while it loads, on a phone, 288 ms, limit 200 ms, the same as before the change (`48299001`). Left: that press in the plainer version. What counts and why: `speed-comparison.md`) |
| Accessibility on all routes | axe, keyboard at 320 px | met (all addresses in tr, en and ar with the opening off, and the keyboard at 320 px: `e2e/a11y-all-routes.spec.ts`, `e2e/a11y-keyboard-320.spec.ts`, `tests/axe-floor.test.ts`; the home page with the 3D opening, contrast over the scene included: `e2e/experience-everyone-*.spec.ts`; CI 52445552737) |
| Screen reader tour | one pass | after switch: the founder listens to the home page once with the screen reader of a phone, as an ordinary user (done by tests: what the browser hands to a screen reader is read in tr, en and ar, `e2e/experience-everyone-tree.spec.ts`. No real screen reader was heard. This was moved behind the switch by decision, the live site is no condition for it) |
| 14 languages, no missing keys, RTL | `verify:translations` in build | met (`scripts/verify-translations.ts` inside `pnpm build`, `tests/locale-contract.test.ts`, `tests/message-keys.test.ts`, CI 52445552737; the texts of that morning, legal pages apart, were read by an AI session on 2026-12-23, `language-reading.md`, and by no native speaker, the founder's choice of that day; for texts that came later this row names the key check alone) |
| Responsive and mobile navigation | e2e | met (`e2e/responsive.spec.ts`, `e2e/mobile-navigation.spec.ts`, CI 52445552737) |
| Desktop and mobile acceptance on the live site | screenshots | after switch: YL-086, YL-088 |

## 8. Resilience
| Row | Threshold | Status |
|---|---|---|
| Health and version endpoints | 200 `{"ok":true,"sha":...}` | met (`tests/health-routes.test.ts`, `health-and-version.md`, CI 52445552737; the live answer is read in YL-086) |
| Scheduled-job heartbeat alarm | alarm on missed run | open: YL-077 (code and tests are in: `job-alarms.md`, `tests/job-alarm-chain.test.ts`) |
| Mail scheduler on GitHub Actions | live mail receipt | open: YL-070, YL-094 (after the move a Worker of its own calls it, `mail-trigger.md`; the receipt of a real mail can only be shown on the live system) |
| Rollback | rehearsed, DNS untouched | met (rehearsed on the preview Worker on 2026-12-23, one version back and forward again, DNS untouched: after each change 47 checks on 14 addresses, status, language and redirects, every one right; what the rehearsal left out, procedure and times: `cloudflare-rollback.md`; on the host of the move it is tried again in step 4 of `cut-over.md`) |
| Daily store and web readback | green | met (`store-readback.yml` runs every day; first timed run 51577071870 on 2026-12-24: 43 targets read, 42 right, 1 a known difference that is named with its last day, 0 wrong; later days are read at the last reading; `store-readback.md`; YL-030 is closed) |
| Uptime alarm | issue on down | after switch: YL-050 (the alarm for the new address can only be shown on the live site) |
| Crash reporting without personal data | free tier | after switch: YL-078 (server errors: in the code, switched off until its own step after the move, `error-reports.md`. Decided 2026-12-25: 2.0 collects no errors from the visitor's browser) |

## 9. Store and legal
| Row | Threshold | Status |
|---|---|---|
| Privacy and terms pages for LifeOS, Braavolabs, Ostinato, Motion | live, versioned | after switch: YL-086 (in the code with their versions: `src/data/legal-versions.ts`, `tests/legal-versions.test.tsx`) |
| Store addresses resolve | 0 broken | met (the same daily reading asks every store address, 0 wrong on 2026-12-24, run 51577071870; `tests/store-address-records.test.ts`; YL-030 is closed) |
| LifeOS 30-day AI record sentence | same day as automatic deletion | after switch: YL-096 (closes with an event of the LifeOS app, on its own day, and is one of the five tasks named on the last page, `scripts/ops/last-reading.mjs`) |
| Ostinato legal text corrections | 36 corrections | after switch: YL-086 reads the texts that the full version publishes (all 36 points were gone through one by one, 12 of them were left out with a reason, and YL-026 is closed) |
| Universal-link files for LifeOS | on `links.yulalab.com` | after switch: YL-095 (closes with an event of the LifeOS app, on its own day, and is one of the five tasks named on the last page, `scripts/ops/last-reading.mjs`) |
| Legal accuracy sign-off | founder | waits for founder: his own sign-off, on the page of YL-090 |

## 10. Release
| Row | Threshold | Status |
|---|---|---|
| No automatic deploy | every merge `[skip netlify]` or `release:` | met (job `deploy-gate`, `.github/ci/deploy-title-gate.py`; it reads the title of the pull request before the merge; read with `git log --first-parent`: every merge since 2026-12-12 carries one of the two marks; read again on 2026-12-26) |
| Release branch mapped to `main` | content, legal, security on `main` | met (each of the 63 commits that only the old branch had was mapped to `main` on 2026-12-16, all 63 accounted for; YL-099 is closed: the branch was retired on 2026-12-26, the tag `archive/release-2026-12` keeps its last commit) |
| Cloudflare static preview | page parity, headers | met (pages, languages, headers and redirects of the preview are read and right; pages that stay up while the server part fails are proven on finished local Worker builds; the founder's key steps at the host were walked on 2026-12-28: the key of the preview reaches the preview only and is refused at the released site) |
| Post-switch URL matrix from two networks, mail in/out | all pass | after switch: YL-050 |
| 72 h watch after switch | no P0/P1 | after switch: YL-089 |
| SBOM and license report | artifact per CI run | met (CI step "Production SBOM and license report", CI 52445552737) |
| Reproducible and signed build | same input gives the same output; signed | after signature: YL-084, two equal outputs and the signed file list of the last commit ([`final-candidate.md`](final-candidate.md)) |
| Candidate commit and live readback | live equals candidate | after switch: YL-086 (`python3 -I scripts/release/live-readback.py`) |

## 11. Documentation
| Row | Threshold | Status |
|---|---|---|
| Operations handbook | incident, rollback, secrets, founder cards | met (`runbook.md` for the host of today, with rollback §5, secrets §8 and founder cards §11; `cards/README.md` with nine incident cards, `cut-over.md` and `cloudflare-rollback.md` for the next one) |
| Backup, health, migration docs | present | met (`backup-restore.md`, `health-and-version.md`, `migration-runner.md`) |
| README and CLAUDE.md match the site | no stale claims | after switch: YL-089 (read against the code on 2026-12-23, stale lines repaired, the lines on deployment change after the 72 hours, `cut-over.md`) |
| Unverified items collected | list in runbook §9 | met (runbook §9, 18 points) |

## 12. Market
| Row | Threshold | Status |
|---|---|---|
| Search basics | sitemap, robots, hreflang, structured data | met (`tests/sitemap-seo.test.ts`, `tests/robots.test.ts`, `tests/hreflang-x-default.test.ts`, `tests/structured-data-schema.test.tsx`, CI 52445552737) |
| Honest claims | no unproved claim | met (`tests/cta-honesty.test.ts`, `tests/claims-section.test.tsx`, `tests/coming-soon-honesty.test.ts`, CI 52445552737) |
| First-party analytics | cookieless | after switch: YL-079 (code and tests are in, switched off. `cut-over.md` keeps it off on the day of the move, its first real totals come after it) |
| Competitor watch | 10+ competitors, 30-day cadence | open: YL-110 (decided 2026-12-25: one short look a month by a session of ours, the first in January 2027; until that look is there nothing is met, and it says how many of the ten it covers) |
| Real-user Web Vitals | after 2.0 | after switch: YL-103 (`field-speed.md`) |
