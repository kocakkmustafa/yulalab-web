<div align="center">

# Yula Lab — Umbrella Site

**[yulalab.com](https://yulalab.com)** · The public marketing and showcase site for Yula Lab — an independent product lab designing AI-native, data-driven products that simplify everyday life.

[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)](https://nextjs.org)
[![React](https://img.shields.io/badge/React-19-61dafb?logo=react)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript)](https://www.typescriptlang.org)
[![TailwindCSS](https://img.shields.io/badge/Tailwind-4-38bdf8?logo=tailwindcss)](https://tailwindcss.com)
[![License](https://img.shields.io/badge/license-Proprietary-lightgrey)](./LICENSE)

</div>

---

## What this is

A public product-lab site with an interactive portfolio, product pages, support and privacy information. Contact by email link is always there; the contact and request forms, data-request verification, attribution and the mail and retention handlers are in the source behind server-side switches, and their runtime configuration is separate from the public pages.

Project pages are fully static (no revalidation; `scripts/verify-render-mode.mjs` fails the build on any ISR route). Time-limited claims are withheld at export time by their `expiresAt` date, so a lapse needs a re-export, a new build and a deploy. Both expiry clocks, the first check day and the renewal rule: [`docs/operations/registry-expiry.md`](docs/operations/registry-expiry.md). API handlers and the standalone verification page are dynamic Node routes. `next-intl` supports `tr,en,es-419,pt-BR,de,fr,ja,ar,it,ko,id,pl,hi,zh-Hans` with `as-needed` locale prefixes (Turkish at the root). The public interface and verification page use these 14 languages; the forms open in all of them too, while a request is recorded and answered in Turkish or English ([`display-and-process-language.md`](docs/operations/display-and-process-language.md)). With intake switched off the pages show the email address instead. Appearance offers light, dark and system settings, stored per origin as `yula.appearance.v1`; no account or cross-domain synchronization is implied.

## The ventures we showcase

Seven products are listed on the site; the table below is written from the registry (`pnpm exec tsx scripts/write-readme-rows.ts`, check mode `--check`; a Google Play link or version appears only when the record has a live Android surface). The Burun Farkı product card was removed on 2026-11-18 (`/projects/burunfarki` redirects to `/projects`); only its privacy page stays reachable.

<!-- registry-rows:start (written by scripts/write-readme-rows.ts; do not edit by hand) -->
| Slug | Product | Category | Status | Version | Store |
| --- | --- | --- | --- | --- | --- |
| `lifeos` | LifeOS | Personal Life Operating System | Live | 1.6.1 | [App Store](https://apps.apple.com/app/id6771527233) |
| `braavolabs` | Braavolabs | Your Own AI Company | Beta | 1.2.0 | [App Store](https://apps.apple.com/us/app/braavolabs/id6771440905) |
| `ostinato` | Ostinato | Instrument & Music Practice Coach | Live | 1.0.2 | [App Store](https://apps.apple.com/app/id6794717868) |
| `gravita` | Gravita | Calisthenics & Strength Practice | In research |  |  |
| `lissom` | Lissom | Yoga & Mobility | In research |  |  |
| `jablab` | JabLab | Solo Martial Arts Practice | In research |  |  |
| `choreia` | Choreia | Solo Dance Practice | In research |  |  |
<!-- registry-rows:end -->

Each project is configured in [`src/data/projects/<slug>.ts`](./src/data/projects/) and rendered through [`ProductPage`](./src/components/projects/ProductPage.tsx). The homepage is a 2D showcase by default. The 3D experience scene ([`YulaExperience`](./src/components/experience/YulaExperience.tsx)) is compiled in only when the build sets `NEXT_PUBLIC_W8_EXPERIENCE=1` (only the value `1` enables it; unset means off), so a build without it does not load any of its code. The Cloudflare production profile refuses a build without the scene ([`production-profile.md`](docs/operations/production-profile.md)). Public claim dates and publication evidence live in [`public-registry.ts`](./src/data/public-registry.ts); a registry entry is not proof of another product's authenticated runtime or legal rights.

## Tech stack

| Layer        | Choice                                                                    |
| ------------ | ------------------------------------------------------------------------- |
| Framework    | **Next.js 16** App Router · React 19 · TypeScript 5.9                     |
| Styling      | TailwindCSS 4 · `@tailwindcss/typography` · per-project CSS variables     |
| Motion       | Framer Motion · CSS-only reveal hook for accessibility                    |
| Icons        | Lucide                                                                    |
| i18n         | `next-intl` 4 — 14 languages, TR default (see above)                      |
| SEO          | Dynamic [`sitemap.ts`](./src/app/sitemap.ts) + [`robots.ts`](./src/app/robots.ts) + OpenGraph + Twitter |
| Hosting      | Netlify with the pinned Next.js adapter                                  |
| Package mgr  | pnpm 10.33.0; Node.js 26.9.0 build, Node.js 24 function runtime            |

## Local development

```bash
pnpm install --frozen-lockfile
pnpm dev          # http://localhost:3000 (pnpm dev -p 3300 for the port in .claude/launch.json)
pnpm typecheck
pnpm lint
pnpm build
```

Optional environment variables:

```bash
# .env.local — only needed if you want to override the canonical origin
NEXT_PUBLIC_SITE_URL=https://yulalab.com
```

Metadata and the sitemap default to `https://yulalab.com`. Verification email
links always use that canonical origin. See [`.env.example`](./.env.example) for the optional server features.
The three DB roles, schema, sender/template bindings and challenge settings
must be configured and verified before enabling intake. Verification and mail
for already accepted requests may continue after new intake is disabled.

## Verification

Keep the `yulalab-links` repository checked out next to this repository in a directory named `links`; claim
checks inspect its `index.html` and `README.md`. The unit suite uses a dedicated
local PostgreSQL test database and creates/drops test schemas and roles. Use a
disposable database with the permissions in [CI](./.github/workflows/ci.yml),
never a production connection.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify:render-mode
pnpm exec playwright install chromium
pnpm exec playwright test --project=production --grep-invert @hardware-webgl
pnpm verify:links
pnpm audit --prod --audit-level high
```

End-to-end tests run in two modes, each against its own build. The **production mode** (project `production`) runs on a build
with `NEXT_PUBLIC_W8_EXPERIENCE` unset (the default 2D homepage) and is a required job. The **3D experience regression mode**
(project `w8-regression`) runs on a build made with `NEXT_PUBLIC_W8_EXPERIENCE=1`:

```bash
NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build
pnpm exec playwright test --project=w8-regression --grep-invert @hardware-webgl
```

A project run against the wrong build fails by design. CI runs both modes as separate jobs.

### Local database for the database-backed tests

`pnpm test` has no default connection: without `ATTRIBUTION_TEST_DATABASE_URL`
every database-backed test fails by design, and CI provides its own disposable
PostgreSQL 17. To run those tests locally, start a throwaway instance of your
own (PostgreSQL 17, like CI) on port 3390 with its own data directory, listening
on `127.0.0.1` only. Never use port 5432: on a shared development machine that
is somebody else's server, and these tests DROP and re-create schemas and roles.

```bash
PGDATA="$HOME/.local/share/yulalab-web/pg-test"
initdb -D "$PGDATA" -U postgres --auth=trust --encoding=UTF8
pg_ctl -D "$PGDATA" -o "-p 3390 -c listen_addresses=127.0.0.1" -l "$PGDATA/server.log" start
createdb -h 127.0.0.1 -p 3390 -U postgres yula_attribution_test
export ATTRIBUTION_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:3390/yula_attribution_test
pnpm test
pg_ctl -D "$PGDATA" stop
```

This recipe has not been run locally by the author (not verified); the
database-backed tests are verified in CI.

Browser tests include API interception for UI failure cases; these do not prove
real email delivery, account deletion or a provider deployment. A release needs
the final source/build identity, independent review, Security results and live
route/header readback as well as tests.

## Adding a new venture

1. Create `src/data/projects/<slug>.ts` and export a `ProjectConfig` (typed via [`src/lib/types.ts`](./src/lib/types.ts)).
2. Register it in [`src/data/projects/index.ts`](./src/data/projects/index.ts).
3. Drop visual assets into `public/projects/<slug>/`.
4. Add its public registry record and TR/EN product copy; keep the homepage's
   explicit product order consistent. Use real dated captures and claim sources.
5. Run `pnpm export:registry` and the verification commands above.

The route `/projects/<slug>` (English; `/tr/projects/<slug>` and the other languages under theirs) is generated automatically, and the dynamic sitemap picks it up on the next build.

## Project structure

```
src/
├── app/[locale]/                # All routes are locale-scoped (also privacy, terms, support, studio, lab, ...)
│   ├── page.tsx                 # Landing
│   ├── manifesto/page.tsx       # Vision · mission · values
│   ├── projects/page.tsx        # Index
│   ├── projects/[slug]/page.tsx # Showcase (generateStaticParams)
│   ├── contact/page.tsx
│   ├── not-found.tsx
│   └── layout.tsx               # Fonts, metadata, IntlProvider
├── app/sitemap.ts               # Dynamic sitemap.xml
├── app/robots.ts                # Dynamic robots.txt
├── app/api/                     # leads, data-request, events, challenge, mail, purge, health, field-speed
├── server/                      # Database-backed intake, mail and request-gate code
├── components/
│   ├── experience/              # 3D experience scene (only with NEXT_PUBLIC_W8_EXPERIENCE=1)
│   ├── layout/                  # Header, Footer, LocaleSwitcher
│   ├── landing/                 # Sections used on the home page
│   ├── projects/                # Reusable showcase blocks
│   ├── manifesto/, contact/     # Page-specific bits
│   └── common/                  # Atoms (icons, monogram, marks, banner)
├── data/
│   ├── company.ts               # Yula Lab identity (vision, mission, socials)
│   └── projects/                # One file per venture
├── i18n/                        # next-intl routing, navigation, request config
├── lib/                         # types.ts, utils.ts
└── middleware.ts                # next-intl locale routing
messages/
├── <locale>.json                # UI copy, one file per language (14)
└── content-<locale>.json        # Content copy (12 languages other than tr, en)
db/                              # migrations and operations scripts
netlify/functions/               # scheduled mail-drain and purge-daily
public/
├── brand/                       # Yula Lab logo / banner
├── projects/<slug>/             # Per-project brand assets
├── icon.svg, apple-icon.svg
└── manifest.webmanifest
```

## Accessibility & performance budgets

- Server-render everything that does not need client interactivity.
- All interactive elements have a `focusable` outline and keyboard-reachable
  behavior; `aria-label`s on icon-only buttons.
- Critical fonts use `display: swap` and `optimizePackageImports` is set for
  Lucide and Framer Motion to keep client bundles tight.
- Honors `prefers-reduced-motion` via the CSS-only reveal hook in
  [`src/components/common/useReveal.ts`](./src/components/common/useReveal.ts).

## Transactional mail admission

Both public producers take the same PostgreSQL transaction advisory lock before
checking capacity and writing their source, consent and outbox records. The
shared budget is 100 new mail jobs in a rolling 24-hour window and 100 pending
jobs. A lead costs one job and leads can use at most 40 of either budget, preserving
60 pending places for data-request verification even during a delivery outage.
The mail run has its own size: at most 10 mails per run (`DRAIN_BATCH_LIMIT`).

An exact lead retry within 24 hours, including across UTC midnight, returns its
existing receipt without new work. Changed content gets a new receipt only when
stored. Admission does not disclose address-only submission history. Above the
mail budget a lead is stored and its note waits; above the storage ceiling a lead
or a data request that cannot be stored is refused with 429 and the contact address,
never answered with 202.
Delivery, verification and normal queue cleanup do not refund recent admissions:
accounting uses the retained source rows. A trusted manual early erasure of those
rows changes that accounting and must be considered before such maintenance.

## Deployment

[yulalab.com](https://yulalab.com) uses the existing Netlify project
`yulalab-web` (`65a77e28-286e-415c-a0d1-fab7370a3c57`). The 2026-10-08
provider readback confirmed its Git connection to `kocakkmustafa/yulalab-web`:
`main` automatically publishes production, and pull requests enable deploy
previews. The last healthy deployment was
`6abe74c20082f700082a053c` at source
`66dd2ff9e048e71214cffabfc20b997aa0d8263c`; the retained preceding deployment
`6ab6a95798c19600083d6a5e` is a rollback reference, not a rollback performed
by this candidate.

The separately installed Netlify CLI, its lockfile, and local upload commands
have been removed. Publication uses the existing connected Git build. Local
verification uses the frozen product lock, `pnpm build`, and the existing
localhost tests; it does not produce or accept Netlify packages.

`netlify.toml` retains `pnpm build`, `.next`, the pinned Next.js adapter and
registry headers. A small native Build Plugin runs the existing render-mode
and artifact contracts after Netlify packages Functions and middleware. It
accepts exactly one complete layout before or after the managed adapter's
publish-directory swap. The contract receives the provider's
absolute output directories, checks the same ZIP, ESZIP, middleware, build-ID,
registry and explicit Node 24 runtime assertions, and fails the build before
deployment if any assertion fails. Python 3.11 or later is required for its
standard-library TOML parser. Provider execution of this plugin is unverified
until a permitted build actually completes it.

Next and its lint preset are pinned to 16.5.2, with the Netlify adapter pinned
to 5.16.10. The version refresh retains all existing lint rules and artifact assertions;
it does not remove the remaining lint and embedded-adapter braces paths.

Build Node is pinned to 26.9.0 and pnpm to 10.33.0. Verify the effective provider
versions in the build log. `AWS_LAMBDA_JS_RUNTIME=nodejs24.x` must be verified
in the provider environment; Netlify does not support this runtime setting in
`netlify.toml`. The artifact contract rejects a missing or different runtime.
Local native image compatibility exercises Next's own Sharp consumer, rather
than retaining the removed CLI's IPX server.

Before any branch push or PR, inspect every connected provider and GitHub
workflow trigger. The current repository runs GitHub Actions on pull requests
and on every push to `main`, and has no Vercel commit status; a free Netlify preview does not establish that
these other listeners are free or authorized. Do not publish production until
the exact candidate, independent review, dependency gates, provider package
proof and live TR/EN routes, API behavior, headers and CSP are accepted.
Record the actual deployment ID and final source revision separately.

The site renders no analytics script (the Vercel Web Analytics component was
removed; the site is hosted on Netlify). Any replacement needs its
own implementation and privacy review.

The hosting policy is free tier only; keep deployments within the Free
allowance and do not enable paid overage. Preserve API and verification CSP behavior.
There is no `vercel.json`. The Netlify-side schedulers are `netlify/functions/mail-drain.ts`
(hourly, `GET /api/mail`) and `netlify/functions/purge-daily.ts`
(01:00 UTC, `GET /api/purge`). Each calls its route with a bearer secret:
`MAIL_CRON_SECRET` for the mail run (`CRON_SECRET` while the first is not set),
`CRON_SECRET` for the deletion. The first calls only while `LEADS_ENABLED` is `1`,
the second only while `YULA_PURGE_ENABLED` is `1`. Their Cloudflare successors are
`workers/mail-trigger` and `workers/purge` (`docs/operations/cut-over.md`).
Proving delivery and retention is still a prerequisite for activating those
server workflows there.

## License

Proprietary. See [`LICENSE`](./LICENSE) for permitted use and trademark notice.

## Contact

- **Support and contact:** [support@yulalab.com](mailto:support@yulalab.com)
- **Founder:** [Mustafa Kaan Koçak](https://www.linkedin.com/in/mkkocak)
