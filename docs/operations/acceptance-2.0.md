# yulalab.com 2.0 acceptance table (YL-084)

Candidate commit: **to be filled at release** (the main commit every row below is re-read at; the last commit then adds only this table to it, [`final-candidate.md`](final-candidate.md)).
State of this table: written 2026-12-23 against `main` `31971ca5`. This is a rehearsal of the last reading, not the last reading. Read again were the rows whose files changed since `534e8a9d`; a row whose files are the same stands as it was read there. CI run **51355332917** tested `6354492e`, whose files are the same as those of `31971ca5` (compared in git); that all its 32 checks are green is the word of the record of the merge, its list of jobs was not opened here and is read at the last reading (`scripts/ops/last-reading.mjs`). Read job by job were CI 51277818601 (`818f17ec`, every job green) and the two clean outputs, run 51277818801. Where a row names "CI 51355332917", the named step or test belongs to that run. The numbers YL-001 to YL-110 are the rows of the internal task list; the older WEB and YENİ numbers are no longer used here. **On 2026-12-24 six rows were changed** after #551 (files as at `a50aa16c`): the 3D opening, both browser rows, flaky tests and the two LifeOS rows; all others stand as read above. That CI 51462913091 of that change is green is the word of the record of the merge. **On 2026-12-25 two rows were changed** by decision, without a new reading: crash reporting and competitor watch.

## How the table is used
1. At release the candidate SHA is written above and every row is re-checked on that SHA by an independent sample (YL-090): a row is signed only with fresh evidence, never copied from this file.
2. Every `open` or `waits for founder` row that is not a P0/P1 becomes the P2 list shown to the founder; a P0 or P1 row blocks the release.
3. The one-page "2.0 READY" report is written only when P0 = 0, P1 = 0 and every row is `met` or carries a reasoned "not applicable". The public release and any price change wait for the founder's own word.
4. Status words: `met (evidence)`; `open: <YL row that carries the open part>`; `waits for founder: <key / live address / live data / money>`; `after switch` = needs the live 2.0 site; `after signature` = done after the last reading of the candidate, before the deploy; `not verified` = could not be checked here.

## 1. Scope
| Row | Threshold | Status |
|---|---|---|
| Site covers the product set (LifeOS, Braavolabs, Ostinato, four coming) and the store-required pages (privacy, terms, support, deletion) | every route in `src/app/[locale]/**` renders; claims match the registry | met (`e2e/a11y-all-routes.spec.ts` opens every address of the sitemap in tr, en and ar and asks for 200; routes outside the sitemap: `e2e/burunfarki-removed.spec.ts`, `e2e/prototype.spec.ts`, `tests/press-page.test.ts`; `e2e/core-routes.spec.ts`; `pnpm verify:claims` inside `pnpm build`; `tests/public-registry.test.ts`, `tests/product-page-status.test.tsx`; CI 51355332917) |
| Forms and data requests work for users | contact form + 3 product deletion flows live | after switch: YL-087 (in the code: the contact form and the deletion forms of LifeOS and Motion in 14 languages, Braavolabs forwards to its own page, browser tests with intake switched on and an answer made up by the test, `e2e/deletion-form.spec.ts`, `e2e/contact.spec.ts`. The steps before the move have their own rows: live schema, secrets, mail receipt) |
| 3D opening (W8) | flag on only by founder | open: YL-098 (the founder decided on 2026-12-21 that the opening belongs to 2.0; `scripts/cloudflare-profile.mjs` refuses a production build without it; merged, its last small points with #551; the speed with the scene running was read on 2026-12-23 at `fbba658a`, and is read once more on the candidate; left: the closed preview and a reading there) |

## 2. Code
| Row | Threshold | Status |
|---|---|---|
| Lint and typecheck | 0 errors | met (CI steps "Lint" and "Typecheck", CI 51355332917) |
| Unit coverage | floor lines 91 / branches 84 (`vitest.config.mts`) | met (floors in `vitest.config.mts`: lines 91, branches 84; CI job `unit`, step "Both halves together, with the coverage floor", CI 51355332917) |
| Next 16 | Next 16.5.2 is in; Next 15 support ends 2027-01-31 | after switch: YL-086 reads the released version (16.5.2 is in `package.json`) |
| Source pin: published tree unchanged except reviewed deltas | `refresh-pins.py --check`, `--receipts --check`, `verify-published-source.py` pass | met (CI steps "Verify exact candidate tree with only documented workflow replacement", "Verify web publication baseline and reviewed delta; unchanged Links" and, for the receipts, "Netlify artifact contract regression fixtures with Python optimization"; `.github/ci/README.md`; CI 51355332917) |
| Peer review of each change | a second session reviews each PR | after switch: YL-090 (the independent sample is taken there, the repository itself holds no record of who read a change) |

## 3. Test
| Row | Threshold | Status |
|---|---|---|
| Unit tests with a real database | all pass, 0 skipped | met (CI jobs `unit-shard` with their own PostgreSQL 17 and `unit`, step "Zero skipped, todo or failed unit tests", CI 51355332917) |
| Browser e2e, production mode | all pass, no retries hiding failures | open: YL-085 (CI job `production-e2e-gate`, CI 51462913091; the 7 tests tagged `@hardware-webgl` run outside CI: passed on a real graphics card on 2026-12-23 at `fbba658a`, which is in `main`; the opening has changed since, so they run once more on the candidate) |
| 3D regression mode | all pass | open: YL-085 (job `w8-regression-gate`, ten parts, CI 51462913091; the 24 tests tagged `@hardware-webgl` run outside CI: passed on a real graphics card on 2026-12-23 at `fbba658a`, which is in `main`; the opening has changed since, so they run once more on the candidate) |
| Required check cannot pass by skipping | gate job `build-and-test` red unless every job it needs succeeds (six since WEB-246 step 2) | met (`tests/ci-required-gate.test.ts`; `build-and-test` needs eight jobs and ran green, CI 51355332917) |
| Flaky tests named | none left unexplained | met (five whole runs of `main` one after the other on `31971ca5`, run 51357496814, attempts 1 to 5: every job green and under 10 minutes, and the gates stop an unstable test by themselves) |
| Real-device checks (iOS Safari, Android Chrome, text zoom) | pass | open: YL-085 |

## 4. Security
| Row | Threshold | Status |
|---|---|---|
| Known vulnerabilities in the lockfile | OSV-Scanner clean | met (job `osv-scanner` on `pnpm-lock.yaml`, no ignore file in the repository; `tests/security-scan-workflow.test.ts`; CI 51355332917) |
| Secrets in git history | gitleaks clean | met (job `gitleaks`, history of the checked-out commit, CI 51355332917; the four reviewed fingerprints in `.gitleaksignore` each carry their reason) |
| Dependency audit | production high+ fails the build | met (CI steps "Dependency audit (production, high+)" and "Dependency audit (including build and deployment tools, high+)", CI 51355332917; the wider audit of build tools accepts exactly one known finding, braces GHSA-vfj7-8cjw-p6xm, `.github/ci/audit_gate.py`) |
| Response headers (CSP, HSTS, etc.) | tests per route class | met (`tests/headers.test.ts`, both ways of serving a page, and the Turkish pages at the root; `docs/cloudflare-static-headers.md`; CI 51355332917) |
| Live header measurement | live equals tested | after switch: YL-050, YL-086 |
| Production secrets in the host | entered, names only in repo | waits for founder: key: YL-037, YL-054, YL-055, YL-069, YL-070, YL-079, YL-094 |
| `security.txt` | valid until 2027-11-01 | met (`public/.well-known/security.txt`, Expires 2027-11-01; `tests/security-txt.test.ts` raises the alarm 42 days before; the renewal is in the table of `maintenance.md`, YL-110; CI 51355332917) |
| Secret hygiene in notes and repo | no secret values | met (gitleaks 8 with hidden values on 2026-12-23: the whole history of this branch and the folder of the notes, no finding in either; rule: runbook §8) |

## 5. Data
| Row | Threshold | Status |
|---|---|---|
| Migrations ordered, roles separated, negative access tests | `tests/migration-order.test.ts`, `migrations-order-security.test.ts`, `forms-negative-db.test.ts`, `forms-negative-dsr-db.test.ts`, `db-role-split-mail-secret.test.ts` | met (the five tests named in this row, with the database of the CI jobs `unit-shard`, CI 51355332917) |
| Live schema equals repo (every file of `migration-order.json`) | read-back from the live database | open: YL-057, YL-058, YL-059, YL-060 (up to `0019`), YL-052, YL-062, YL-074, YL-103 (`0020` to `0026`; `0025` goes with YL-074); can only be shown on the live database |
| Backup | daily, encrypted, RPO 24 h | open: YL-054, YL-055 (scripts and guards are in the code: `scripts/backup/`, `tests/backup-scripts.test.ts`, `backup-restore.md`) |
| Timed restore drill | RTO 4 h | open: YL-056 (the drill on a throw-away database is described in `backup-restore.md`) |
| Account deletion end to end (3 products x 14 languages) | request, receipt, deletion, e2e | open: YL-075, YL-087 (request, receipt and completion are tested in the code: `tests/data-request-flow.test.ts`, `data-request-complete-route.test.ts`, `data-request-product-route.test.ts`, `e2e/deletion-form.spec.ts`. Walked with made-up people on a local server, YL-080; kept at most 90 days, `0013`) |
| Retention purge | purge function tested, kill switch | met (`tests/purge-expired-function.test.ts`, `tests/purge-switch.test.ts`, `docs/purge-kill-switch.md`; CI 51355332917; the live run belongs to YL-075) |

## 6. Scale
| Row | Threshold | Status |
|---|---|---|
| Home HTML size | under 40 KB | met (limit in CI since YL-041: 40000 bytes as Zstandard and as Brotli, all 14 languages, opening off in `scripts/quality/js-budget.mjs`, on in `e2e/experience-first-view.spec.ts`; CI 51355332917; Gzip is reported only, with the opening on it is above 40 KB in 13 languages; which compression counts and why: `docs/operations/speed-comparison.md`) |
| JS byte budget | first load: home 167000 B, projects 177000 B, lab 170000 B, at most 9 files each, home with the 3D opening 200000 B (`e2e/experience-first-view.spec.ts`); every script the home page asks for in the end 180000 B, with the opening 219000 B (`e2e/helpers/first-view-requests.ts`); total of all files 600000 B (`scripts/quality/js-budget.mjs`) | met (CI step "JS byte budget from built output", `tests/js-budget.test.ts`, CI 51355332917; first-load caps: the finished build of 2026-12-22 plus 3 to 5 %, less the message parser and framer-motion that left the browser files on 2026-12-23; with the 3D opening: `e2e/experience-first-view.spec.ts` in the job `w8-regression`) |
| Pages are static, no revalidate | enforced | met (`scripts/verify-render-mode.mjs`, CI step "Product render mode from built output", CI 51355332917) |
| 1,000 concurrent users, API p95 500 ms read / 1 s write | load test on a test environment | open: YL-039 (on the test machine all 11 scenarios passed at commit `a42a453d`, run 51203519190: 1,100 visitors at once, p95 16 ms read and 141 ms write, `load-scenarios.md`; the same on the new host comes with this row) |
| Cold start 2.5-4 s | app start time | not applicable (the site is static pages, there is no app cold start; web LCP is the measure, YL-041) |
| Form quota and rate limit | 429 behaviour | met (429 in `tests/leads-route.test.ts`, `data-request-route.test.ts`, `forms-negative.test.ts`, `request-gate.test.ts`; bucket in `tests/rate-limit-bucket.test.ts`; CI 51355332917) |

## 7. UI
| Row | Threshold | Status |
|---|---|---|
| Lighthouse mobile and desktop | performance >= 80, accessibility >= 95, median of 3 runs | met (speed comparison 51411894868 on `984d649f`, 3D opening on and off, `/`, `/tr`, `/en`, `/en/lab` on the phone and the last three on the desktop, 11 rounds: lowest median performance 91, accessibility 100; one desktop run of `/en` is missing. CI job `lighthouse`: `/tr`, `/en`, `/en/lab`, two valid runs of three are enough, and it stands outside the required `build-and-test`. LCP 2.5 s and CLS 0.1 have no gate there; `speed-comparison.md` judges them, says which figure counts for the LCP on the phone, and by it the same run is within both; its taps, a laboratory value, are within 200 ms, INP of real visitors is not measured) |
| Accessibility on all routes | axe, keyboard at 320 px | met (all addresses in tr, en and ar with the opening off, and the keyboard at 320 px: `e2e/a11y-all-routes.spec.ts`, `e2e/a11y-keyboard-320.spec.ts`, `tests/axe-floor.test.ts`; the home page with the 3D opening, contrast over the scene included: `e2e/experience-everyone-*.spec.ts`; CI 51355332917) |
| Screen reader tour | one pass | open: YL-085 (the browser's accessibility tree in tr, en and ar is tested, `e2e/experience-everyone-tree.spec.ts`; a real screen reader was not heard) |
| 14 languages, no missing keys, RTL | `verify:translations` in build | met (`scripts/verify-translations.ts` inside `pnpm build`, `tests/locale-contract.test.ts`, `tests/message-keys.test.ts`, CI 51355332917; the texts of that morning, legal pages apart, were read by an AI session on 2026-12-23, `language-reading.md`, and by no native speaker, the founder's choice of that day; one button text came later, "Stop the movement, open the plain page") |
| Responsive and mobile navigation | e2e | met (`e2e/responsive.spec.ts`, `e2e/mobile-navigation.spec.ts`, CI 51355332917) |
| Desktop and mobile acceptance on the live site | screenshots | after switch: YL-086, YL-088 |

## 8. Resilience
| Row | Threshold | Status |
|---|---|---|
| Health and version endpoints | 200 `{"ok":true,"sha":...}` | met (`tests/health-routes.test.ts`, `health-and-version.md`, CI 51355332917; the live answer is read in YL-086) |
| Scheduled-job heartbeat alarm | alarm on missed run | open: YL-077 (code and tests are in: `job-alarms.md`, `tests/job-alarm-chain.test.ts`) |
| Mail scheduler on GitHub Actions | live mail receipt | open: YL-014, YL-044, YL-062, YL-070, YL-094 (after the move a Worker of its own calls it, `mail-trigger.md`; the receipt of a real mail can only be shown on the live system) |
| Rollback | rehearsed, DNS untouched | met (rehearsed on the preview Worker on 2026-12-23, one version back and forward again, DNS untouched: after each change 47 checks on 14 addresses, status, language and redirects, every one right; what the rehearsal left out, procedure and times: `cloudflare-rollback.md`; on the host of the move it is tried again in step 4 of `cut-over.md`) |
| Daily store and web readback | green | open: YL-030 |
| Uptime alarm | issue on down | after switch: YL-050 (the alarm for the new address can only be shown on the live site) |
| Crash reporting without personal data | free tier | after switch: YL-078 (server errors: in the code, switched off until its own step after the move, `error-reports.md`. Decided 2026-12-25: 2.0 collects no errors from the visitor's browser) |

## 9. Store and legal
| Row | Threshold | Status |
|---|---|---|
| Privacy and terms pages for LifeOS, Braavolabs, Ostinato, Motion | live, versioned | after switch: YL-086 (in the code with their versions: `src/data/legal-versions.ts`, `tests/legal-versions.test.tsx`) |
| Store addresses resolve | 0 broken | open: YL-030 |
| LifeOS 30-day AI record sentence | same day as automatic deletion | after switch: YL-096 (closes with an event of the LifeOS app, on its own day, and is one of the five tasks named on the last page, `scripts/ops/last-reading.mjs`) |
| Ostinato legal text corrections | 36 corrections | open: YL-026 |
| Universal-link files for LifeOS | on `links.yulalab.com` | after switch: YL-095 (closes with an event of the LifeOS app, on its own day, and is one of the five tasks named on the last page, `scripts/ops/last-reading.mjs`) |
| Legal accuracy sign-off | founder | waits for founder: his own sign-off, on the page of YL-090 |

## 10. Release
| Row | Threshold | Status |
|---|---|---|
| No automatic deploy | every merge `[skip netlify]` or `release:` | met (job `deploy-gate`, `.github/ci/deploy-title-gate.py`; it reads the title of the pull request before the merge; read with `git log --first-parent` on 2026-12-23: every merge since 2026-12-12 carries one of the two marks) |
| Release branch mapped to `main` | content, legal, security on `main` | after switch: YL-099 (the old branch is retired after the first live audit, YL-050) |
| Cloudflare static preview | page parity, headers | open: YL-031, YL-032, YL-034, YL-039 (its second measurement on the host decides whether YL-091 to YL-093 are needed) |
| Post-switch URL matrix from two networks, mail in/out | all pass | after switch: YL-050, YL-044 |
| 72 h watch after switch | no P0/P1 | after switch: YL-089 |
| SBOM and license report | artifact per CI run | met (CI step "Production SBOM and license report", CI 51355332917) |
| Reproducible and signed build | same input gives the same output; signed | after signature: YL-084, two equal outputs and the signed file list of the last commit ([`final-candidate.md`](final-candidate.md)) |
| Candidate commit and live readback | live equals candidate | after switch: YL-086 (`python3 -I scripts/release/live-readback.py`) |

## 11. Documentation
| Row | Threshold | Status |
|---|---|---|
| Operations handbook | incident, rollback, secrets, founder cards | met (`runbook.md` for the host of today, with rollback §5, secrets §8 and founder cards §11; `cards/README.md` with eight incident cards, `cut-over.md` and `cloudflare-rollback.md` for the next one) |
| Backup, health, migration docs | present | met (`backup-restore.md`, `health-and-version.md`, `migration-runner.md`) |
| README and CLAUDE.md match the site | no stale claims | after switch: YL-089 (read against the code on 2026-12-23, stale lines repaired, the lines on deployment change after the 72 hours, `cut-over.md`) |
| Unverified items collected | list in runbook §9 | met (runbook §9, 18 points) |

## 12. Market
| Row | Threshold | Status |
|---|---|---|
| Search basics | sitemap, robots, hreflang, structured data | met (`tests/sitemap-seo.test.ts`, `tests/robots.test.ts`, `tests/hreflang-x-default.test.ts`, `tests/structured-data-schema.test.tsx`, CI 51355332917) |
| Honest claims | no unproved claim | met (`tests/cta-honesty.test.ts`, `tests/claims-section.test.tsx`, `tests/coming-soon-honesty.test.ts`, CI 51355332917) |
| First-party analytics | cookieless | after switch: YL-079 (code and tests are in, switched off. `cut-over.md` keeps it off on the day of the move, its first real totals come after it) |
| Competitor watch | 10+ competitors, 30-day cadence | open: YL-110 (decided 2026-12-25: one short look a month by a session of ours, the first in January 2027; until that look is there nothing is met, and it says how many of the ten it covers) |
| Real-user Web Vitals | after 2.0 | after switch: YL-103 (`field-speed.md`) |
