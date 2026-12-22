# Boundary matrix on the Cloudflare Worker

YL-038. `scripts/cloudflare-boundary.mjs` asks a running Worker for every address in one list and compares each answer with what must stand there. The list is data (`buildMatrix()`), made from the same sources as the site: page list, sitemap, languages, project texts, the contract matrix `tests/fixtures/url-matrix.ts`. A new page, product or language is in it by itself.

## Running it

```bash
pnpm cf:build                                                                      # makes .open-next (heavy; on GitHub)
node --import tsx scripts/cloudflare-boundary.mjs local --report boundary.json     # serves that build itself, port 3352
node --import tsx scripts/cloudflare-boundary.mjs http://localhost:3351            # a server that already runs here
node --import tsx scripts/cloudflare-boundary.mjs --remote https://<preview host>  # the preview address
```

- `--production`: the build may be indexed. Without it every answer must carry `noindex`.
- Exit 0: every row green. 1: at least one red. 2: refused or stopped, nothing is proven.
- Any host but this computer needs `--remote` and `https`. Only `GET` and `HEAD` are sent, no secret, no form, no mail. The token in the list is made up. A redirect to another host is read and not followed.
- Run it from the commit the site was built from: the expected texts come from the checkout. The last lines name both commits. If they differ, red texts prove nothing.
- An address behind Cloudflare Access cannot be checked: the command has no way to sign in, and every row turns red.

## What each group proves

| Group | Rows | Proves |
| --- | --- | --- |
| page | every public page in 14 languages | status 200, `lang`, `dir`, canonical, 14 counterparts and `x-default`, title and description, share title, text and picture (absolute, our host), one main heading, the text in the first HTML without script, in the right writing, not the text of another language, cache rule |
| picture | every share picture | 200, PNG, 1200 × 630, not empty |
| links | `/links` and `/<language>/links`, the way back from the links site | target with the right `?lang=`, no open redirect; a visitor who comes back lands in the chosen language |
| demo | Lab and the three product pages with a demo, in Turkish, English and Arabic | reload, wrong and empty token give the same page; the demo or a plain link to it is in the first HTML; no token in the answer |
| device | four pages with a phone's browser name | the same page as on a computer |
| verification | the two verification routes in 14 languages; reload, wrong and empty token in three | `no-store`, never from a store, `no-referrer`, a new script key per answer, nothing loaded from elsewhere, a sentence for visitors without script, no token in answer or local log |
| language | addresses without a language | saved choice first, then the browser |
| redirect, canonical-alias, not-found, static-file, api | the contract matrix | status, target, status of the target, type, cache |

`--report` writes every row with its expectation and what came back. The field `script` says what a visitor without script gets: `not needed` (all of it), `for the action` (the page can be read, a button needs script), `to be read` (the text comes by script), `-` (no page).

`tests/cloudflare-boundary.test.ts` gives the command a made-up site: all rows green, then one fault at a time, and every rule turns red once. A rule added without such a fault fails that test.

## The day change in Istanbul

The day of the site is the one in Istanbul; it changes at 21:00 UTC. `tests/istanbul-day-change.test.ts` asks one millisecond before and at that moment, with a given clock, on machines in four time zones: site day, expiry of claims, store places and the outside deletion address, registry export and its check, sitemap, feeds, version file.

On a Worker only this can be read, by the clock of the moment of the run: no date of the registry, sitemap, feeds or version file lies in the future, and nothing in the registry that has ended is still told. The pages are made at build time, so an expiry takes effect with the next build (`registry-expiry.md`); a red `day-expired` row means that build is due.

## What it does not prove, and what does

| Boundary | Where |
| --- | --- |
| security headers, cookies, `POST` with a made-up token | `scripts/cloudflare-headers-check.mjs` (local) |
| search closed or open, names, secrets, version and health | `scripts/cloudflare-proof.mjs` (local) |
| Turkish pages when the server fails | `scripts/cloudflare-ready-check.mjs` (local) |
| demos and verification in use, with script | `e2e/lab-demos.spec.ts`, `e2e/data-request-verification.spec.ts` |
| the pages of the links site itself | the links repository |
| a real token, a real mail | nobody here; needs the database and the mail provider |
| the token in the logs of Cloudflare | not readable from outside; look at the log of the preview after the run |

The text of the "not found" page comes by script; the first answer has only the status and an empty frame.
