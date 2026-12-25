# Boundary matrix on the Cloudflare Worker

YL-038. `scripts/cloudflare-boundary.mjs` asks a running Worker for every address in one list and compares each answer with what must stand there. The list is data (`buildMatrix()`), made from the same sources as the site: page list, sitemap, languages, project texts, the contract matrix `tests/fixtures/url-matrix.ts`. A new page, product or language is in it by itself.

## Running it

```bash
YULA_BUILD_SHA=$(git rev-parse HEAD) pnpm cf:build                                                                      # makes .open-next (heavy; on GitHub)
node --import tsx scripts/cloudflare-boundary.mjs local --report boundary.json     # serves that build itself, port 3352
node --import tsx scripts/cloudflare-boundary.mjs http://localhost:3351            # a server that already runs here
node --import tsx scripts/cloudflare-boundary.mjs --remote https://<preview host>  # the preview address
```

- `--production`: the build may be indexed. Without it every answer must carry `noindex`.
- Exit 0: every row green. 1: at least one red. 2: refused or stopped, nothing is proven.
- Any host but this computer needs `--remote` and `https`. Only `GET` and `HEAD` are sent, no secret, no form, no mail. The token in the list is made up. A redirect to another host is read and not followed.
- Run it from the commit the site was built from: the expected texts come from the checkout. If `/version.json` names another commit or none, the row of that file is red (`commit`), and then neither red nor green rows say anything about this checkout. Build with `YULA_BUILD_SHA=$(git rev-parse HEAD)`.
- An address behind Cloudflare Access cannot be checked: the command has no way to sign in, and every row turns red.

## What each group proves

| Group | Rows | Proves |
| --- | --- | --- |
| page | every public page in 14 languages | status 200, `lang`, `dir`, canonical, 14 counterparts and `x-default`, title and description, on a shared link the page's own title and text (the home page: those of the site; a product: its name with its short line), language, kind and name of the site, and the picture (absolute, our host), one main heading, the text in the first HTML without script, in the right writing, no part in another language (up to a tenth of the sentences is let through), nothing loaded from another host, cache rule |
| part | every script, style, font, icon and picture the pages name | 200, the right type, not empty: a page whose script is missing is dead |
| picture | every share picture | 200, PNG, 1200 × 630, not empty |
| links | `/links` and `/<language>/links`, the way back from the links site | target with the right `?lang=`, no open redirect; a visitor who comes back lands in the chosen language |
| demo | Lab and the three product pages with a demo, in Turkish, English and Arabic | reload and a token in the query give the same page; the demo can be read in the first HTML, in the Lab also a plain link to it; no token in the answer. The run demo of Braavolabs opens only from its card in the Lab; the Braavolabs page has the plan demo |
| device | four pages with a phone's browser name | the same page as on a computer |
| verification | the two verification routes in 14 languages; reload and a token in the query, made up or empty, in three; the Turkish mail address in a German browser | `no-store`, never from a store, `no-referrer`, a new script key per answer and no script without it, or (ready file, YL-092) a policy that names exactly the fingerprints of the page's own scripts and style, a script that reads the token, its buttons, the one address its script may ask, nothing loaded from elsewhere, a sentence for visitors without script, no token in answer or local log |
| language | addresses without a language | saved choice first, then the browser; the legal, support and product pages and the project list (YL-039): always the Turkish file |
| redirect, canonical-alias, not-found, static-file, api | the contract matrix | status, target, status of the target, type, cache |

`--report` writes every row with its expectation and what came back. The field `script` says what a visitor without script gets: `not needed` (all of it), `for the action` (the page can be read, a button needs script), `to be read` (the text comes by script), `-` (no page).

`tests/cloudflare-boundary.test.ts` gives the command a made-up site: all rows green, then one fault at a time, and every rule turns red at least once. A rule added without such a fault fails that test.

## The day change in Istanbul

The day of the site is the one in Istanbul; it changes at 21:00 UTC. `tests/istanbul-day-change.test.ts` asks one millisecond before and at that moment, with a given clock, on machines in four time zones: site day, expiry of claims, store places and the outside deletion address, registry export and its check, sitemap, feeds, version file.

On a Worker only this can be read, by the clock of the moment of the run: no date of the registry, sitemap, feeds or version file lies in the future, no claim that has ended is still told in the registry, and the pages were not built before the end of an outside deletion address that is over now. An ended store place stays in the registry with its date; whoever shows it must compare the date. The pages are made at build time, so an expiry takes effect with the next build (`registry-expiry.md`); a red `day-expired` row means that build is due.

## What it does not prove, and what does

| Boundary | Where |
| --- | --- |
| security headers, cookies; a `POST` with a made-up token leaves it in no answer and no log (not: that it is refused) | `scripts/cloudflare-headers-check.mjs` (local Worker) |
| search closed or open, names, secrets, version and health | `scripts/cloudflare-proof.mjs` (local) |
| 11 Turkish pages when the server fails | `scripts/cloudflare-ready-check.mjs` (local) |
| demos and verification in use, with script | `e2e/lab-demos.spec.ts`, `e2e/lab-braavolabs-demo.spec.ts`, `e2e/data-request-verification.spec.ts`, `e2e/motion-consent.spec.ts`: against `next start`, with a made-up verification service, not on the Worker |
| the links site itself, also without script | the links repository: `.github/ci/static-day-boundary.test.cjs` reads its file, not a served page |
| what a verification page says to a wrong or missing token | the two verification specs above: the mail puts the token behind `#`, which no server sees |
| a real token, a real mail | nobody here; needs the database and the mail provider |
| the token in the logs of Cloudflare | not readable from outside; look at the log of the preview after the run |

The text of a page is compared with the same page in the other languages. A part that is missing in all 14 at once is not seen here, nor is a missing part that leaves a page at 65 % of the middle length of the 14 (28 % in Japanese, Korean and Chinese, which are shorter). Text hidden by a stylesheet counts as text; text hidden on the element itself does not.

The text of the "not found" page comes by script; the first answer has only the status and an empty frame.
