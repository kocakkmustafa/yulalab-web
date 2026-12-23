# yulalab.com 2.0 acceptance table (YENİ-34)

Candidate commit: **to be filled at release** (the main commit every row below is re-read at; the last commit then adds only this table to it, [`final-candidate.md`](final-candidate.md)).
State of this table: written 2026-12-16 against `main` `9956b35b`. Latest green `main` CI run read read-only with `gh run list --branch main --workflow ci.yml --limit 3`: **49796546462** (merge #361, success, 21m41s), earlier 49786476040 (#357) and 49779389279 (#355), all success. Security scan on the same tip: run 49796546435, success. No test was re-run for this table; "met" below means the guard exists on `main` and the green CI run above covers it.

## How the table is used
1. At release the candidate SHA is written above and every row is re-checked on that SHA by an independent sample (H1, Main Projects Orchestration): a row is signed only with fresh evidence, never copied from this file.
2. Every `open` or `waits for founder` row that is not a P0/P1 becomes the P2 list shown to the founder; a P0 or P1 row blocks the release.
3. The one-page "2.0 READY" report is written only when P0 = 0, P1 = 0 and every row is `met` or carries a reasoned "not applicable". The public release and any price change wait for the founder's own word.
4. Status words: `met (evidence)`; `open: <roadmap ticket>`; `waits for founder: <key / live address / live data / money>`; `after switch` = needs the live 2.0 site; `after signature` = done after the last reading of the candidate, before the deploy; `not verified` = could not be checked here.

## 1. Scope
| Row | Threshold | Status |
|---|---|---|
| Site covers the product set (LifeOS, Braavolabs, Ostinato, four coming) and the store-required pages (privacy, terms, support, deletion) | every route in `src/app/[locale]/**` renders; claims match the registry | met (`pnpm verify:claims` inside `pnpm build`; `tests/public-registry.test.ts`, `tests/product-page-status.test.tsx`; CI 49796546462) |
| Forms and data requests work for users | contact form + 3 product deletion flows live | open: WEB-019, WEB-061 (b/c merged #337; d/e left); the forms also wait for live schema YENİ-30; waits for founder: live data (migrations on the live database) |
| 3D opening (W8) | flag on only by founder | waits for founder: YENİ-40 (W8 closure); flag-off build is what ships, gated by `w8-regression` job |

## 2. Code
| Row | Threshold | Status |
|---|---|---|
| Lint and typecheck | 0 errors | met (CI steps "Lint", "Typecheck", run 49796546462) |
| Unit coverage | floor lines 91 / branches 84 (`vitest.config.mts`) | met: CI is red below it |
| Next 16 | Next 16.5.2 is in; Next 15 support ends 2027-01-31 | in the code; live with the next release |
| Source pin: published tree unchanged except reviewed deltas | `refresh-pins.py --check`, `--receipts --check`, `verify-published-source.py` pass | met (CI step "Verify exact candidate tree ...", `.github/ci/README.md`) |
| Peer review of each change | a second session reviews each PR | met (PR history, merged #355 to #361; not verified here); the sample at H1 is the independent check |

## 3. Test
| Row | Threshold | Status |
|---|---|---|
| Unit tests with a real database | all pass, 0 skipped | met (CI step "All existing unit tests with disposable PostgreSQL 17", run 49796546462; 100+ files under `tests/`) |
| Browser e2e, production mode | all pass, no retries hiding failures | met, except the `@hardware-webgl` tests (separate local GPU gate) (job `Production mode work`, step "Production-mode localhost E2E", same run) |
| 3D regression mode | all pass | met (job `w8-regression`, "Zero failed, flaky or skipped e2e tests") |
| Required check cannot pass by skipping | gate job `build-and-test` red unless every job it needs succeeds (six since WEB-246 step 2) | met (`tests/ci-required-gate.test.ts`, merged #331, extended in WEB-246 step 2) |
| Flaky tests named | none left unexplained | open: WEB-017 (queue only; four known: `braavolabs-plan-demo.spec`, `migrations-order-security`, `migrations-rollback-restore`, `ostinato-rhythm-demo.spec`) |
| Real-device checks (iOS Safari, Android Chrome, text zoom) | pass | open: WEB-133, WEB-050; after switch (H1 device check) |

## 4. Security
| Row | Threshold | Status |
|---|---|---|
| Known vulnerabilities in the lockfile | OSV-Scanner clean | met (job `OSV-Scanner`, then in workflow `Security scan`, run 49796546435, now in `CI`; `tests/security-scan-workflow.test.ts`, merged #341) |
| Secrets in git history | gitleaks clean | met (job `gitleaks`, all fetched refs at that run; now the history of the checked-out commit, `--log-opts=HEAD`); both scans are jobs in `ci.yml` and part of the required `build-and-test` gate since WEB-246 step 2 |
| Dependency audit | production high+ fails the build | met, with one accepted risk in the full audit (braces GHSA-vfj7-8cjw-p6xm, `.github/ci/audit_gate.py`) (CI steps "Dependency audit (production, high+)" and "(including build and deployment tools, high+)") |
| Response headers (CSP, HSTS, etc.) | tests per route class | met (`tests/headers.test.ts`, `docs/cloudflare-static-headers.md`); gaps: open: YENİ-32 (CORP on unprefixed Turkish pages), WEB-218, WEB-236 |
| Live header measurement | live equals tested | after switch (YENİ-32, H1) |
| Production secrets in the host | entered, names only in repo | waits for founder: key (YENİ-21, YENİ-24, YENİ-29, YENİ-41) |
| `security.txt` | valid until 2027-11-01 | met (`public/.well-known/security.txt`, `tests/security-txt.test.ts`); renewal open: WEB-093 |
| Secret hygiene in notes and repo | no secret values | met (runbook rule, §8; gitleaks above) |

## 5. Data
| Row | Threshold | Status |
|---|---|---|
| Migrations ordered, roles separated, negative access tests | `tests/migration-order.test.ts`, `migrations-order-security.test.ts`, `forms-negative-db.test.ts`, `forms-negative-dsr-db.test.ts`, `db-role-split-mail-secret.test.ts` | met (CI unit step; DB-backed, run 49796546462) |
| Live schema equals repo (every file of `migration-order.json`) | read-back from the live database | waits for founder: live data (YENİ-30, YENİ-38 `0005`, WEB-049 `0006`, WEB-048 which database); after switch |
| Backup | daily, encrypted, RPO 24 h | open: YENİ-27 (scripts and guard tests on `main`: `scripts/backup/`, `tests/backup-scripts.test.ts`, merged #269); waits for founder: key (YENİ-28 backup key pair, YENİ-24 database address) |
| Timed restore drill | RTO 4 h | open: YENİ-27 (local drill procedure in `docs/operations/backup-restore.md`); a drill against the real backup: not verified |
| Account deletion end to end (3 products x 14 languages) | request, receipt, deletion, e2e | open: WEB-061 (d)(e), WEB-058 (waits for founder: live deletion on), WEB-206/WEB-205 (90 days: decided by the founder 2026-12-21, in the code and in `0013`; open: `0013` on live, the text on `/privacy` in 14 languages) |
| Retention purge | purge function tested, kill switch | met (`tests/purge-expired-function.test.ts`, `purge-switch.test.ts`, `docs/purge-kill-switch.md`); live run waits for founder: live data |

## 6. Scale
| Row | Threshold | Status |
|---|---|---|
| Home HTML size | under 40 KB | open: WEB-008 (not verified; only the JS budget is gated) |
| JS byte budget | first load: home 167000 B, projects 177000 B, lab 170000 B, at most 9 files each, home with the 3D opening 204000 B (`e2e/experience-first-view.spec.ts`); every script the home page asks for in the end 180000 B, with the opening 219000 B (`e2e/helpers/first-view-requests.ts`); total of all files 600000 B (`scripts/quality/js-budget.mjs`) | met as a regression guard, first-load caps = finished build of 2026-12-22 plus 3 to 5 %, less the message parser and framer-motion that left the browser files on 2026-12-23 (CI step "JS byte budget from built output"; `tests/js-budget.test.ts`) |
| Pages are static, no revalidate | enforced | met (`scripts/verify-render-mode.mjs`, CI step "Product render mode from built output") |
| 1,000 concurrent users, API p95 500 ms read / 1 s write | load test on a test environment | open: no roadmap row (not verified; no load test exists in the repo). Pages are static; only forms and `/api` are dynamic. H1 decides "not applicable with reason" or a ticket |
| Cold start 2.5-4 s | app start time | not applicable: the site is static pages, there is no app cold start; web LCP is the measure (row above / WEB-008) |
| Form quota and rate limit | 429 behaviour | met (429 in `tests/leads-route.test.ts`, `data-request-route.test.ts`, `forms-negative.test.ts`, `request-gate.test.ts`; bucket in `tests/rate-limit-bucket.test.ts`; runbook §7) |

## 7. UI
| Row | Threshold | Status |
|---|---|---|
| Lighthouse mobile and desktop | performance >= 80, accessibility >= 95, median of 3 runs | met as gate on `/tr`, `/en`, `/en/lab`, 2 valid runs of 3 accepted, outside the required `build-and-test` check (job `lighthouse`, `scripts/lighthouse.mjs`, `tests/lighthouse-gate.test.ts`); stricter LCP 2.5 s / INP 200 ms / CLS 0.1: open: WEB-008 (reported, not gated) |
| Accessibility on all routes | axe, keyboard at 320 px | met for all routes in tr/en/ar (`e2e/a11y-all-routes.spec.ts`, `a11y-keyboard-320.spec.ts`, `tests/axe-floor.test.ts`, merged #292) |
| Screen reader tour | one pass | open: WEB-023 (H1) |
| 14 languages, no missing keys, RTL | `verify:translations` in build | met (`scripts/verify-translations.ts`, `tests/locale-contract.test.ts`, `message-keys.test.ts`); all texts except the legal pages read by an AI session on 2026-12-23 (`docs/operations/language-reading.md`), no native-speaker review (founder's choice, 2026-12-23); the 14 language-storage sentences (WEB-216 closed 2026-12-18: the one loose Arabic term fixed, the rest accepted as a low note) |
| Responsive and mobile navigation | e2e | met (`e2e/responsive.spec.ts`, `mobile-navigation.spec.ts`) |
| Desktop and mobile acceptance on the live site | screenshots | after switch |

## 8. Resilience
| Row | Threshold | Status |
|---|---|---|
| Health and version endpoints | 200 `{"ok":true,"sha":...}` | met (`tests/health-routes.test.ts`, `docs/operations/health-and-version.md`, merged #250); live check after switch (WEB-182) |
| Scheduled-job heartbeat alarm | alarm on missed run | open: WEB-104 |
| Mail scheduler on GitHub Actions | live mail receipt | open: YENİ-25; waits for founder: key (YENİ-41, WEB-045 sender verification) |
| Rollback | rehearsed, DNS untouched | open: YENİ-26 (local rehearsal 2026-11-14 in `docs/yula-execution/TEST_EVIDENCE.md`; runbook §5 describes the Netlify path only) |
| Daily store and web readback | green | open: WEB-195 (the workflow is manual-only today; the manual runs of 2026-11-27..30 failed, not verified here; the daily schedule waits for one manual green run); WEB-214 |
| Uptime alarm | issue on down | not verified (runbook §4 describes it; no live check) |
| Crash reporting without personal data | free tier | open: no roadmap row (not verified; site collects no crash data today). H1 decides "not applicable" or a ticket |

## 9. Store and legal
| Row | Threshold | Status |
|---|---|---|
| Privacy and terms pages for LifeOS, Braavolabs, Ostinato, Motion | live, versioned | met on `main`; live: after switch (the live site is still the older release, runbook) (`src/app/[locale]/privacy/**`, `terms`, `src/data/legal-versions.ts`, `tests/legal-versions.test.tsx`, `legal-additions.test.tsx`, `motion-legal-copy.test.tsx`) |
| Store addresses resolve | 0 broken | met for App Store (WEB-149: 11 apps, 43 addresses, 0 broken); Play and a second network: open: WEB-149 |
| LifeOS 30-day AI record sentence | same day as automatic deletion | waits for founder: LifeOS final text and publish day (WEB-258) |
| Ostinato legal text corrections | 36 corrections | open: WEB-115 (queue), WEB-026 |
| Universal-link files for LifeOS | on `links.yulalab.com` | waits for founder: LifeOS Play fingerprint (WEB-174, links#13) |
| Legal accuracy sign-off | founder | not verified |

## 10. Release
| Row | Threshold | Status |
|---|---|---|
| No automatic deploy | every merge `[skip netlify]` or `release:` | met (job `deploy-gate`, `.github/ci/deploy-title-gate.py`) |
| Release branch mapped to `main` | content, legal, security on `main` | open: YENİ-13 (before the Cloudflare switch) |
| Cloudflare static preview | page parity, headers | open: YENİ-17 (config on `main`, #350), YENİ-19; waits for founder: live address (YENİ-20 "go", YENİ-22 DNS) |
| Post-switch URL matrix from two networks, mail in/out | all pass | after switch: WEB-007 |
| 72 h watch after switch | no P0/P1 | after switch |
| SBOM and license report | artifact per CI run | met (CI steps "Production SBOM and license report", merged #293) |
| Reproducible and signed build | same input gives the same output; signed | after signature: YL-084, two equal outputs and the signed file list of the last commit ([`final-candidate.md`](final-candidate.md)) |
| Candidate commit and live readback | live equals candidate | after switch (`python3 -I scripts/release/live-readback.py`) |

## 11. Documentation
| Row | Threshold | Status |
|---|---|---|
| Operations handbook | incident, rollback, secrets, founder cards | met (`docs/operations/runbook.md`); must be moved to the release branch before release (its own header); Cloudflare path not yet described: open: WEB-007 |
| Backup, health, migration docs | present | met (`docs/operations/backup-restore.md`, `health-and-version.md`, `migration-runner.md`) |
| README and CLAUDE.md match the site | no stale claims | not verified |
| Unverified items collected | list in runbook §9 | met (runbook §9) |

## 12. Market
| Row | Threshold | Status |
|---|---|---|
| Search basics | sitemap, robots, hreflang, structured data | met (`tests/sitemap-seo.test.ts`, `robots.test.ts`, `hreflang-x-default.test.ts`, `structured-data-schema.test.tsx`) |
| Honest claims | no unproved claim | met (`tests/cta-honesty.test.ts`, `claims-section.test.tsx`, `coming-soon-honesty.test.ts`) |
| First-party analytics | cookieless | open: WEB-009 (queue; needs live database and secrets) |
| Competitor watch | 10+ competitors, 30-day cadence | open: WEB-032 (queue) |
| Real-user Web Vitals | after 2.0 | not required for 2.0 (WEB-042, phase 6) |
