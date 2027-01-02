# Cloudflare production profile (YL-031)

Status 2026-12-22: defined, never deployed. The live site stays on Netlify. No secret value appears here; only names.

## What is defined

| | Preview | Production |
|---|---|---|
| File | `wrangler.jsonc` (default of every tool) | `wrangler.production.jsonc` (only with `--config`) |
| Worker | `yulalab-web-preview` | `yulalab-web` |
| Address | workers.dev, public, noindex | none: `workers_dev` off, no route, no domain |
| Build | `pnpm cf:build` | `node scripts/cloudflare-profile.mjs build-production` |
| Search | closed: header on Worker pages and static files, robots tag in the HTML | open |
| 3D opening | as the build variable says | on; off only in the plainer version, when the reviewed file says so ([`plainer-version.md`](plainer-version.md)) |
| Token variable | not needed (Workers Builds) | `CLOUDFLARE_PRODUCTION_API_TOKEN` |

`robots.txt` stays open on the preview on purpose: a crawler that may not fetch a page never sees its noindex.
The robots tag is written at build time; a page the preview Worker renders at run time carries the header for sure; the error pages have a tag of their own.

## The guards (`scripts/cloudflare-profile.mjs`)

Each profile file names its guard as wrangler's `build` command, so wrangler runs it before `deploy`, `versions upload`
and `--dry-run`; a refusal stops the command. The guard reads the built files, not the shell's claims about them.

Production is refused when:
- the 3D opening of the build is not what the file says (`NEXT_PUBLIC_W8_EXPERIENCE`): on when the file does not name it, off when it holds `"0"`; no other value is allowed;
- the build carries noindex in its site-wide headers or on the two sampled home pages (`/`, `/tr`), or its `robots.txt` (the file and the copy in the page cache) closes the site or names another host;
- `robots.txt`, the sitemap, a feed or `/version.json` is not in the asset folder, so the Worker would have to answer it (YL-039);
- the checkout is not clean, its commit is not on main's own line (local `origin/main`), or the build is of another commit;
- a `.env*` or `.dev.vars*` file lies next to the build, its values are already inside the Worker, or another
  git-ignored file lies in `src`, `public` or `messages`;
- the installed packages are not those of `pnpm-lock.yaml`;
- a preview variable or Worker name is used, or the profile file differs from its fixed list (so no other binding);
- the token was not taken from `CLOUDFLARE_PRODUCTION_API_TOKEN`, or an old or account-wide key is set;
- it runs in an automatic job (`CI`, `WORKERS_CI`, `GITHUB_ACTIONS`, `NETLIFY`);
- the server part was not taken out of the Worker's first file, is of another build, lacks one of its texts, or the profile lacks what loading it late needs:
  the three settings and a `compatibility_date` from 2026-11-17 on (YL-093, [`../cloudflare-preview.md`](../cloudflare-preview.md); the same for the preview);
- the page cache is not filled (`wrangler deploy` used instead of `opennextjs-cloudflare deploy`);
- `YULA_RELEASE_LIST` and `YULA_RELEASE_SIGNATURE` do not name the file list of exactly this output and the founder's signature over it
  (YL-084, [`final-candidate.md`](final-candidate.md)). Asked last, when nothing else is wrong. There is no switch that leaves it out. The
  key is named in `scripts/ops/release-signers.txt` since 2026-12-25; without a signature made with it
  the guard refuses every production deploy that is started as written below.

`build-production` first deletes `.open-next` and the generated images in `public` (leftovers of another branch), and
`.open-next` again when it refuses, so a refused build cannot be deployed later.

The preview is refused when its build is not noindex in all three places, when a local `.env*` file is inside the Worker, when it uses the production name or a
production variable, or when its profile file gained anything outside its fixed list.

Adding a binding is a change of the list in `checkConfig`, with review. One is prepared: the two database bindings of
[`database-connections.md`](database-connections.md), both or none. The file holds neither.

**Settings (YL-045).** Besides the three demo flags, `vars` of the production file may hold the names of `CANDIDATE_VARS`, each only with
a value the code knows; the preview file may not. `build-production` gives the switches among them to the build, so the
pages and the Worker cannot disagree. Today the file holds one of them, the new look of the products list and the text pages
(`NEXT_PUBLIC_JOURNEY_PAGES`, YL-104); every form is off. The closed preview gets the same look from `pnpm cf:build`. The guard reads
the look out of the finished build and refuses another one, and the scroll scene in both; the Netlify site is built without it. It also reads the
terms in every language and refuses new ones without their first day ([`data-recipients-and-periods.md`](data-recipients-and-periods.md)). Which state each must have on the day of
the move, and the check for it: [`cut-over.md`](cut-over.md).

## What the founder does (only after his word "geç"; order matters)

1. **Worker.** Cloudflare > Workers & Pages: create an empty Worker named `yulalab-web`. Switch its workers.dev
   address off. Do not connect a repository to it. (A token for one Worker cannot create it.)
2. **Token.** Manage Account > Account API Tokens: scope "Specified Workers" = `yulalab-web` only, role "Editor".
   Keep it as `CLOUDFLARE_PRODUCTION_API_TOKEN` in the password manager, never in a file of the repository.
3. **Preview token.** If the preview ever gets its own: same screen, `yulalab-web-preview` only, kept as
   `CLOUDFLARE_PREVIEW_API_TOKEN`. An account-wide "Workers Scripts" token can write both Workers: do not use one.
4. **Secrets** on `yulalab-web` (panel, type "Secret"). Now: `YULA_HEALTH_SECRET`. Only when forms open:
   `YULA_INTAKE_DATABASE_URL`, `YULA_MAIL_DATABASE_URL` (or their Hyperdrive bindings), `MAIL_CRON_SECRET`,
   `SENDGRID_API_KEY` (or, with the switch on Google, `MAIL_GOOGLE_KEY` and `MAIL_GOOGLE_USER`; on Amazon, `MAIL_SES_KEY_ID` and `MAIL_SES_SECRET_KEY`), `ALTCHA_HMAC_KEY`, `DATA_REQUEST_TOKEN_CURRENT_SECRET`, `DATA_REQUEST_COMPLETION_SECRET`,
   and only for a count `ATTRIBUTION_SECRET` and `YULA_TALLY_DATABASE_URL`; the complete list is what `node scripts/ops/cut-over-check.mjs sheet` prints under "site". Never here: `CRON_SECRET`, `YULA_PURGE_DATABASE_URL`, the count role.
5. **DNS** last, with the switch step: record the present records first (`cloudflare-rollback.md` section 3), then add
   `yulalab.com` and `www` under the Worker's Domains & Routes.

## The deploy, for the operator, after "geç"

In a clean checkout of main, after the Git manager's fetch:

```bash
pnpm install --frozen-lockfile
node scripts/cloudflare-profile.mjs build-production
node scripts/ops/release-list.mjs make ../release-<commit>.json   # the founder signs it: final-candidate.md
node scripts/ops/cut-over-check.mjs candidate --expect-sha <commit>   # must end with CANDIDATE GREEN (cut-over.md)
node scripts/cloudflare-proof.mjs production   # must end with 0 failed
node scripts/ops/release-list.mjs check ../release-<commit>.json --expect-sha <commit> --signature ../release-<commit>.json.sig   # SAME AND SIGNED; once more after the deploy
export CLOUDFLARE_ACCOUNT_ID=...   # Workers & Pages > overview; not a secret, kept out of the repository
export YULA_RELEASE_LIST=../release-<commit>.json YULA_RELEASE_SIGNATURE=../release-<commit>.json.sig   # the guard asks for both
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_PRODUCTION_API_TOKEN" pnpm exec opennextjs-cloudflare deploy --config wrangler.production.jsonc --message "$(git rev-parse HEAD)"
```

Run all of it from the root of that same checkout, with the bare file name: with a path to another checkout, wrangler
runs the guard here and uploads the other one. `--message` writes the commit into the version, so that a way back can be chosen by
`wrangler versions view` ([`cards/wrong-deploy.md`](cards/wrong-deploy.md)); it goes through to wrangler and changes nothing else. Add no other option or script name: `--name`, `--route`, `--domain`,
`--var`, `--env`, `--assets` and a script name override the file and the guard cannot see them. `wrangler versions deploy`, `rollback`, `triggers
deploy`, `secret` and `delete` build nothing, so they run no guard; the one-Worker token is what limits them. So the way back to a
version that is already there, by its id, needs no new signature (read in wrangler 4.173.1).

## The proof (`scripts/cloudflare-proof.mjs`)

One command on a finished build, in a clean checkout. It does not contact Cloudflare: wrangler runs locally and its
deploy command only as a dry run, with an empty home folder and a made-up token. For production it runs before the signature: the guard
must then refuse for the missing signature and for nothing else, and the bundle is read from a second dry run of the copy without the guard.

```bash
YULA_BUILD_SHA=$(git rev-parse HEAD) pnpm cf:build && node scripts/cloudflare-proof.mjs preview      # before a preview
node scripts/cloudflare-profile.mjs build-production && node scripts/cloudflare-proof.mjs production  # before "geç"; HEAD must be on main
```

Without a free machine: Actions, "Build and proof of one commit" (`.github/workflows/proof-run.yml`), Run workflow, by hand. `preview` runs the
first line above on the commit asked for. `trial` fills made-up facts of the day into the copy on the runner (`scripts/ops/trial-candidate.mjs`),
builds the production output with the forms on, and runs the candidate check and the proof. It says nothing about the real facts,
publishes nothing and keeps no output; the table stands on the page of the run. `trial-first-move` does the same for the first move
([`cut-over.md`](cut-over.md), "The first move"): forms closed, and the day of the move is the only made-up fact.

It prints one line per row and `N rows, 0 failed` (exit 0). Any `FAIL`: do not publish; the reason stands below the row.

| Row | Preview | Production |
|---|---|---|
| Source | clean checkout, packages of the lockfile, no local `.env`; the build names the checked-out commit | the same, and the commit is on main |
| Search | every address of the build answers, with the noindex header, every page also with the tag | every address answers and none is closed, except the two private pages and error pages; every sitemap page answers 200 and is open |
| Names | the Worker gets `ASSETS` and the three demo flags, nothing else; no file of the upload names the production Worker, token variable or profile, or holds a value for a secret | the same against the preview; it also gets `NEXT_PUBLIC_JOURNEY_PAGES`, the new look |
| Refused | copies broken on purpose: production Worker name, a binding to it, a production variable, a live route, noindex missing on files or on Worker answers | 3D opening other than the file says, 3D opening not stated, closed for search, a route, a timer, the preview name |
| Publishing | no workflow, script or setting in the repository holds a command that publishes or changes a Worker (known spellings, `publishers` in the script) | the same |
| Foreign pictures | the Worker fetches no picture of another site; a control past our wrapper shows that the row can fail | the same |
| Small enough to start in time | the Worker's first file and the whole upload stay under `SIZE_LIMITS` (`scripts/cloudflare-late-server.mjs`) | the same |
| Version and health | `/version.json` and `/api/health` name the commit of the build; the deep answer refuses every wrong key and opens for its own ([`health-and-version.md`](health-and-version.md)) | the same |

The publishing row knows the usual spellings; it is a search in the text, not a lock. The lock is the guard and the token.
Not seen by the proof: secrets, variables, routes and keys set in the Cloudflare panel. Read them there before first use.

"Refused" means that wrangler's own deploy command stopped at the guard and bundled nothing.
Names of both definitions: binding `ASSETS`, variables `BRAAVOLABS_DEMO_ENABLED`, `LIFEOS_DEMO_ENABLED`,
`OSTINATO_DEMO_ENABLED`, no secret. The server code is the same in both builds, so it looks secrets up by name in both; the
list is `SECRET_NAMES` in the script, and a test compares it with the code.

## Closed until "geç"

The Worker, its token, its secrets, DNS, and every deploy. No workflow, package script or Netlify file names this
profile (`tests/cloudflare-production-profile.test.ts`).

## Gaps that need an account or a live read

- **Token separation is not proven.** Cloudflare documents tokens for one Worker (read 2026-12-22:
  https://developers.cloudflare.com/workers/authorization/); forum posts report errors with them. To prove it once, with
  the preview token: a deploy to `yulalab-web` must answer 403. If one-Worker tokens fail, use a separate account for the
  preview. What Workers Builds' own token can reach is not documented there and was not read.
- The account id is given by hand because a one-Worker token may not be allowed to look it up (not verified).
- Whether the Editor role may set secrets is not documented; the founder enters them in the panel.
- `origin/main` is the local copy; the guard does not ask GitHub, and it does not read the CI result of the commit.
- With the 3D opening on, images use `/_next/image`. Without an Images binding OpenNext returns the original file; our
  wrapper answers with the small file of the build instead (YL-098, `docs/cloudflare-preview.md`, note 6). Read the real
  bytes in YL-039 before "geç".
- CPU time of the 3D build on Cloudflare: not measured (YL-039).
