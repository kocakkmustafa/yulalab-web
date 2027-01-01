# Published-source normal CI

The release snapshot commit `345bd36c42074e926c1c788baf43300c1f86e561`
contains all 257 files from the published web source manifest. The CI change
originally preserved 251 files verbatim. The six exceptions in `published-files.json`
are the workflow and Playwright harness: configurable local port, denial of
external browser DNS, and readiness synchronization before wheel input.
The publication baseline remains immutable. Intentional product changes are
listed separately, one file per path in `.github/ci/reviewed/p-<url-encoded
path>.json` (see "Reviewed receipt parts" below; it used to be the single
`reviewed-source-changes.json`), with the baseline and candidate SHA-256, a review reason, and the permanent evidence class
`CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE`. The verifier
requires each unique changed path to exist in the baseline, its old hash to
match, and its current bytes to match the reviewed candidate hash. Every other
baseline file remains byte-identical.
A baseline file may be deleted only through an explicit reviewed deletion part (WEB-091; see
"Reviewed deletions" below). A missing baseline file without one stays a hard failure.
`python3 -I -B .github/ci/test-reviewed-deletions.py` covers the negative cases. This candidate aligns the Burun Farki
project contact with `support@yulalab.com`, recorded the former local deploy commands
and deployment documentation; the current candidate removes that CLI and uses
the already connected Netlify Git build. The 2026-09-22 candidate also updates the Node build
target, pins the supported function runtime, patches Next/sharp/YAML/TOML
advisories, and fixes clock-dependent and Node 26 browser-storage test setup.
That toolchain-only change left translations, assets and database code unchanged. Passing this check is
not a deployment receipt.

The Links sibling is pinned by `LINKS_COMMIT` in `ci.yml` (2026-12-01:
`46d3852c0e0df6d735b7439cdfd68ed32ded29de`, links main after WEB-057; previously `066b9e1df96d4b5fc36ab1e877f060dd11787371`, the
released fourteen-language hub). Its own immutable publication manifest
and reviewed candidate deltas are verified separately by the web workflow.

The workflow runs all existing unit tests with disposable PostgreSQL 17,
lint, typecheck, content and URL-shape checks, Next build, provider artifact-contract fixtures, and every Playwright test except the `@hardware-webgl` set (see below). That job is the **production mode**: it builds with `NEXT_PUBLIC_W8_EXPERIENCE` unset (flag off, the build that ships) and runs the Playwright project `production` (every spec except the 3D experience set, including the `@flag-off` zero-3D-file network contract and axe). A separate job, **3D experience regression mode** (`w8-regression`), builds with `NEXT_PUBLIC_W8_EXPERIENCE=1` and runs the Playwright project `w8-regression` plus the four unit-test files that assert the flag-on homepage (`home-page-claim-gate`, `content-locale-wiring`, `experience-locale-content`, `page-revalidate`; 27 of their tests fail on a flag-off build, so the production-mode job excludes them); since WEB-242 the two jobs run in parallel (the production-mode work job has no `needs`) and a thin gate job with the required name (`build-and-test`, no checkout, no install) `needs` them (and, since WEB-246 step 2, the two security scans) and is red unless all ended `success`; it always runs, so a failed, cancelled or skipped job never turns the required check into a pass. The split lives in `playwright.config.ts` (two constants, `EXPERIENCE_SPEC_FILES` and `FLAG_ON_ONLY_TESTS`, are the single source: production's exclusions and w8-regression's file list are both derived from them, so a test cannot fall in neither; to exclude another test from production, add it to `FLAG_ON_ONLY_TESTS` only) and in `ci.yml`; no spec file is edited for the split (`e2e/experience.spec.ts` only changed its describe mode from serial to parallel, for sharding). `@hardware-webgl` stays outside both CI modes. Lighthouse and the open-mode e2e job (`LEADS_ENABLED=1`) build in production mode (flag off). The open-mode job runs the third Playwright project `leads-open` (production's filter minus the `consulting` entry, so the two `consulting flow at 1440px` tests run there too; w8-regression keeps its own copies). Local commands, production mode: `pnpm test --exclude tests/home-page-claim-gate.test.tsx --exclude tests/content-locale-wiring.test.tsx --exclude tests/experience-locale-content.test.tsx --exclude tests/page-revalidate.test.tsx`, `pnpm build` (flag unset), `pnpm exec playwright test --project=production --grep-invert @hardware-webgl`. Local commands, 3D mode: `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build`, `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm exec vitest run tests/home-page-claim-gate.test.tsx tests/content-locale-wiring.test.tsx tests/experience-locale-content.test.tsx tests/page-revalidate.test.tsx`, `pnpm exec playwright test --project=w8-regression --grep-invert @hardware-webgl`. Plain `pnpm test` on a flag-off tree fails those 27 tests, and `pnpm test:e2e` without `--project` runs both projects against one build. Speed split (every job under 10 minutes, nothing removed or loosened): the production Playwright run no
longer lives in `production-mode`. Job `production-e2e` runs the identical command in a matrix of four parallel
shards (`--shard=N/4`, own build, flag off, no Links sibling and no PostgreSQL needed) and uploads one JSON report per
shard; job `production-e2e-gate` downloads the four, and is red unless the shard jobs were `success`, exactly four
reports exist with shard identities 1, 2, 3, 4 of 4, the summed stats have `expected > 0` and zero unexpected/flaky/skipped, and the three
`tailwind-migration` CSS specs all passed. The W8 side is split the same way: job `w8-regression` is a matrix of ten
shards (flag-on build, identical command plus `--shard=N/10`, one JSON report per shard), job `w8-regression-gate` is red
unless the shards were `success`, exactly ten reports exist with shard identities 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 of 10, and the summed stats
have `expected > 0` and zero unexpected/flaky/skipped (no CSS check: W8 had none; `e2e/experience.spec.ts` is configured `parallel`, not one serial group, so `--shard` can split its tests while `--workers=1` still runs them one at a time), and the four W8 unit files with their
zero-skip check run once in their own job `w8-unit`. The required `build-and-test` check needs `production-mode`,
`unit` (YL-081: the unit tests with PostgreSQL, split out of `production-mode`; since YL-081e in shards `unit-shard`, three since 2026-12-27, each with its own PostgreSQL, and the job `unit` judges their reports together: exactly three, the coverage floor, zero skipped, and every test file of the tree in exactly one shard), `production-e2e-gate`, `w8-unit`, `w8-regression-gate`, the two security scans `osv-scanner` and `gitleaks`, and `measurement-e2e` (YL-079c: the visitor's choice with both switches on). Local E2E uses port 4189;
`YULA_E2E_PORT` may select another isolated local port. Public URL reachability
is intentionally not requested. Every assertion remains in the baseline
test suites; local/browser results do not establish canonical hostname or
provider behavior.
The proof-ledger wheel test waits for the existing experience-ready signal
before input; its five-second scroll assertion and zero internal-scroll check
remain unchanged. Renderer startup is not part of that interaction assertion.

The separate Netlify CLI package and lockfile are removed from the candidate.
The installed-graph absence check rejects `netlify-cli`, `@netlify/images`,
`ipx`, `listhen` and `node-forge` anywhere in the owned pnpm installation. This
replaces validation of the removed CLI and its blobs/IPX consumers; it does
not claim that provider-managed build dependencies are absent. Production and
full-root audits keep their normal failure behavior.

Local CI builds Next, checks actual ISR output, runs all existing localhost
E2E tests and exercises Next's installed Sharp consumer with an in-memory
24x16 PNG to 12x8 WebP fixture. It does not claim a local Netlify packaging
result. A small native plugin at `.github/netlify/artifact-proof` runs the
existing artifact and render-mode contracts during the connected Netlify
build's `onPostBuild`, after core Functions/edge bundling. The managed adapter
may run before local plugins, so the proof requires exactly one complete
before/after publish-swap layout. No local CLI or deployment command is used.
Provider execution, runtime behavior and publication are separate gates.

The provider plugin passes Netlify's absolute Functions and edge output roots.
The validator rejects relative/traversing roots and symlinks, and preserves
exact ZIP path equality, package/runtime/generator identities, archive
integrity, safe member names, build-ID and registry byte parity and edge
checksums. It uses Python 3.11+ `tomllib`; the provider build must prove that
version. Build Node remains 26.9.0 and Functions runtime must be explicitly
`nodejs24.x`. Verify `AWS_LAMBDA_JS_RUNTIME=nodejs24.x` in the provider UI/API:
it cannot be established through `netlify.toml`. A missing runtime fails the
same contract rather than being inferred from the host Node version.

The artifact contract accepts the pinned adapter's single `eszip2` bundle or
one `eszip2` plus one `tar` bundle, in either order. Both forms must retain the
same single middleware route and generator. Unknown or duplicate formats,
missing files, unsafe asset paths, filesystem symlinks, and asset SHA-256
mismatches fail explicitly even with Python optimization enabled. Standard
ZIP/gzip/tar integrity checks and a small ESZIP_V2 section-boundary check catch
truncated files; the ESZIP check is not a semantic parser or execution proof.
The server ZIP may contain the adapter's normal pnpm dependency links; the
checker does not extract or execute the archive.

The manifest must list exactly three functions: the adapter's
`___netlify-server-handler` and the two repo-owned scheduled functions
`mail-drain` (`0 * * * *`) and `purge-daily` (`0 1 * * *`). Scheduled
functions must carry no generator, `runtime: js`, explicit `nodejs24.x`, their
`netlify/functions/<name>.ts` source, and a valid ZIP at the manifest path. Any
other, missing or duplicate function fails.

Run `python3 -I -B -O .github/ci/test-netlify-contract.py` for the small temporary
regression fixtures; CI runs them automatically before the offline build.
Every Python call in CI runs isolated (`python3 -I`): without it the stdin form puts the
current directory and the script form the script's directory first on `sys.path`,
so a stray `hashlib.py` or `json.py` in the checkout could replace the standard library
inside the source verifier. `python3 -I -B .github/ci/test-python-isolation.py` (WEB-094)
lints every call (any interpreter spelling including PyPy and the `py` launcher, absolute paths, `shell:`
entries, argv-style spawns, `os.system`/`shell=True` strings and Python shebangs in `.py` and
extensionless files, in workflows, `.github/ci|netlify|actions/**`, `netlify/**`, `scripts/**`,
`netlify.toml` and `package.json`; `-XI`/`-WI` option clusters do not count as `-I`; comment
lines and docstrings are ignored), shows with the real verifier that a shadow `hashlib.py`
hides a tampered file without `-I` and cannot with it, and pins the single deliberate
`sys.path.append('.github/ci')` in the results step on the syntax tree (WEB-095): the checkout is
appended, never prepended, so the standard library always wins; only `from audit_gate import …`
may be imported after it; no `getattr`/`exec`/`eval`/`__import__`/`importlib` in any heredoc block.
After a provider build packages its Functions and edge bundles, the native
plugin invokes the validator using the lifecycle output roots. Its console
receipt contains the actual artifact hashes; retain that build's exact source
identity and logs. Fixture PASS is not provider packaging acceptance. A local
artifact checker change does not establish a published source revision.

The two existing package-manager dependency audit gates remain mandatory:
`pnpm audit --prod --audit-level high` and `pnpm audit --audit-level high`.
The removed CLI tree is
replaced by installed-graph absence checks before and after tests. Both audits
retain normal failure behavior; no advisory is suppressed. These dependency
advisory checks are separate from native security validation. Ordinary tests,
dependency audits, and artifact hashes do not replace that validation or close
its findings. The original full workflow is retained in the immutable source
snapshot commit.

Before a remote push/PR, inspect provider Git integrations, production
branches, automatic preview behavior, and available free Actions capacity.
There is no deploy or merge step in these workflows. A successful local run
is not a GitHub runner receipt. Review the actual run's checkout SHA, sibling
SHA, job/step results, and artifacts before recording useful CI acceptance.

Future intentional product changes require an exact reviewed delta and an
explicit review of the publication relationship. Keep historical manifests
intact; record actual publication acceptance in a separate deploy receipt.

The current source-only toolchain candidate upgrades Tailwind to4.3.3 and the
PostCSS plugin to4.3.3, removes the Tailwind3 watcher/glob chain, and retains the
current theme plus owned base/spacing/gradient compatibility CSS. All existing
TSX route and component bodies and all existing tests remain unchanged.
Three new localhost style tests cover the real generated CSS; their execution
is still pending, including native Oxide/LightningCSS compatibility and mobile
computed styles. Tailwind4 requires Safari16.4+,Chrome111+,Firefox128+.

This candidate does not claim complete HIGH closure: the retained Next lint
preset still requires fast-glob/micromatch/braces, and the pinned Netlify
adapter bundles another braces implementation not visible in its package
manifest. The existing installed patch check and full-root audit remain active.
A supported lint replacement must retain all71 effective legacy rules;
dropping react/no-deprecated or hiding ESLint peer requirements is not an
accepted migration. Provider execution and publication remain blocked.

The source candidate pins Next and `eslint-config-next` to15.5.27 and the
Netlify adapter to5.16.2, following the [September30 provider guidance](https://www.netlify.com/changelog/2026-09-30-nextjs-react-security-vulnerabilities/).
The artifact contract and its fixtures now require the exact5.16.2 generator.
No lint rule was removed or reduced. The matching Next lint plugin still
requires fast-glob3.3.1; adapter5.16.2 still embeds unbounded braces3.0.3
through fast-glob3.3.3/micromatch4.0.8. These are separate remaining paths.
The native Oxlint1.87 Next replacement loses existing diagnostics for Head
import order, nested `_document/index` paths, JSX expression hrefs, and URL
percent decoding. Equal rule IDs and severities do not establish equivalent
checks; that replacement is not applied. The source version refresh is not
native execution, build, provider, or security-finding closure evidence.


## 2026-10-16 identity and storyboard candidate

The current local visual candidate adopts five user-approved icon masters byte
for byte and eight dated development captures: seven in-app guest views across
the five Motion products and one explicitly labelled LifeOS first-start view.
These previews live in `src/data/product-presentations.ts`, separately
from the immutable publication registry. Research lifecycle, published claim
records and store-readiness status are unchanged. The legacy default Flutter
mark is not used as LifeOS product identity in the new presentations.

Each added source module and visual asset is individually pinned by SHA-256 in
`REVIEWED_VISUAL_ADDITIONS` and the reviewed delta receipt. This is an explicit
candidate addition, not an extension of the publication baseline or a directory
wildcard. The workflow tree pin changes only to identify the exact local
candidate; no workflow was dispatched or pushed by this work.

`storyboard.ts` maps document scroll to the existing camera timeline with a
continuous inverse for native anchors and history. Owned identity/development
compositions and four shared SERVICE source plates replace abstract stand-ins
where reliable imagery exists. Browser and build evidence is held in the task's
`approved-icon-storyboard-20261016` directory. Local visual acceptance does not
satisfy the separate Netlify packaging, security, cost or publication gates.


The later 16 October native handoff supplied five additional clean guest views.
Their index hashes, asset commits and executable/bundle-tree receipt consistency
were checked before adoption, alongside a direct pixel/privacy and EXIF audit.
The five source captures are copied unchanged; no native build, simulator run,
app-source edit or store/physical-quality acceptance is performed by the site
integration. New evidence is in `motion-media-integration-20261016`.


## Independent P2 visual correction after f8598965

The current local candidate replaces the repeated landscape development poster
with the real portrait source, moves its explanation/CTA into a separate DOM
caption, and provides a keyboard/touch image reader. Approved master and source
PNG bytes, lifecycle, publication registries and provider gates are unchanged.

The room now uses a dense luminous curved grid and moving illumination; the
owned Y is larger on desktop. A curved white screen surface replaces the gray
box face during crossing. SERVICE uses ten individually moving real source
frames shared with the portal and room projection, instead of four painted
collages. Each texture has a bounded longest dimension and one disposal owner.
The existing R3F frame owner animates only the visible hero/SERVICE, sleeping in
reading scenes and hidden tabs; reduced motion/fallback retains the static view.
New timing, pixel, input, accessibility and local-test evidence is held in the
`p2-visual-correction-20261016` task package. This is not exact-reference video,
physical-device performance, provider/security, CI/deploy or public acceptance.

## Separate hardware-WebGL gate (`@hardware-webgl`)

Native-journey E2E tests (the 3D document, development reader, history,
emblem and mobile menu) need a GPU renderer. GitHub-hosted runners only
expose SwiftShader, where the product deliberately serves its static
fallback, so these tests are tagged `@hardware-webgl` and CI runs
`playwright test --grep-invert @hardware-webgl` (in both CI modes). Every test CI does run must
pass with zero skips; the tag is not a skip list.

Before any production deploy the tagged set runs as a separate mandatory
local gate on the exact candidate SHA, on a machine with hardware WebGL:

The native 3D journey exists only in a build with the flag on, so this gate is part
of the 3D experience regression mode definition (it is not a CI job):

```bash
NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build
YULA_E2E_PORT=4189 pnpm exec playwright test --grep @hardware-webgl --workers=1 --retries=0
```

Use a Chrome/Chromium with GPU acceleration (for example a config override
with `channel: "chrome"`); the receipt must show 0 failed, 0 skipped and 0
flaky for the exact SHA. The 2026-10-22 release receipt is
`scratch/2026-10-21-yulalab-release/GPU-GATE-242e6792.json` in the workspace
(20/20). Adding a native-journey test means tagging it in the same change.

## Tree pin (`.github/ci/tree-pin.txt`, WEB-067 option B)

The exact candidate tree is pinned by one 40-hex git tree digest of every tracked
file (`{path, mode, blob}` from `git ls-tree -r HEAD`). Since WEB-067 the digest
lives in `.github/ci/tree-pin.txt` instead of a literal in `ci.yml`, so `ci.yml`
no longer changes on every pull request. The check itself is unchanged: the
"Verify exact candidate tree" step recomputes the digest and must match.

- Exempt from the digest (they cannot contain it): `.github/workflows/ci.yml`
  (replaced by a fixed placeholder blob, as before) and `tree-pin.txt`
  (placeholder blob `554793e3...`). `tree-pin.txt` is exempt ONLY as a tracked
  regular file (mode 100644, not a symlink) whose bytes are exactly 40 lowercase
  hex characters and one LF. Both the CI step and `verify-published-source.py`
  reject every other shape. No other file is exempt.
- Refresh after changing any tracked file: commit, then
  `python3 -I -B .github/ci/refresh-pins.py`, then commit `tree-pin.txt`
  (it is idempotent; `--check` verifies without writing; `--rev <ref>` pins another
  ref such as a remote branch).
- Merging `main`: every pull request still changes `tree-pin.txt`, so two merges
  still conflict on that one line (the serial-merge guarantee that the merged tree
  is the tree CI tested). Resolve it with any valid value, `git add`, run
  `python3 -I -B .github/ci/refresh-pins.py --staged`, `git add -- .github/ci/tree-pin.txt`
  and make the merge commit.
- `test-pins.py` (negative tests, a seeded 46-mutation old-versus-new differential
  and refresh/merge tests) runs the real CI step extracted from `ci.yml` in a
  throw-away repository.

## Reviewed receipt parts (`.github/ci/reviewed/`, WEB-067 step 1b)

The reviewed source delta receipt is one JSON file per path, named
`p-` + the URL-encoded path (`quote(path, safe="")`) + `.json`, so two pull
requests that change different files no longer collide on one receipt file
(they still collide on `tree-pin.txt`, by design). Each part holds exactly
`schemaVersion` (1), `publicationBaselineManifestSha256`, `path`,
`publishedSha256`, `candidateSha256`, `evidenceClass`, `reason`, in that order,
serialized as `json.dumps(indent=2, ensure_ascii=False)` plus one LF. The
verifier applies every old per-entry rule (D3-D8) to each part and also
rejects: a file name that is not derived from its own `path`, any entry in the
directory that is not a regular tracked `p-*.json` file (other extensions,
hidden or backup names, subdirectories, symlinks, untracked files, mode other
than 100644), non-canonical bytes, duplicate or extra keys, and the old
`reviewed-source-changes.json` reappearing.

`refresh-pins.py --receipts [--note "<reason>"]` derives the parts from the
committed tree: a baseline file that differs from the immutable baseline gets
a part, a file back at its baseline hash loses it, and every tracked
file outside the baseline and outside `NOT_SHIPPED` gets one (WEB-106; it used to be
`src/app/**.ts(x)` only). A new part, and an
existing part whose candidate hash changes, both need `--note` (the reason must
describe THIS change; a note already present in the reason is refused). The
verifier's EXPECTED hash maps (`REVIEWED_*`) are user-approved candidate bytes
and are NEVER written by the script: when a file pinned there changes, the
script stops with an error and a human updates the verifier by hand, with the
approval reason, before re-running. Order: commit the change, `--receipts`
(commit), then the pin. `--receipts --check` verifies without writing.

**Correcting a reason (WEB-209).** The modes above only ever append to a reason. To fix the wording of ONE
existing part without touching its digests, run
`python3 -I -B .github/ci/refresh-pins.py --receipts --fix-reason <path> --note "<new, complete reason>"`
(`<path>` is the part's `path` field, or its `p-...json` file name). The `reason` is replaced, not appended; every
other field and every other part stays byte for byte, so `--receipts --check` stays green. It refuses (exit 1,
nothing written): no part matches, more than one part matches, an empty or blank `--note`, a note identical to the
current reason, a part that is not in canonical form, and any combination with `--check`, `--staged`, `--rev`,
`--delete` or `--delete-reason`. It is a reviewed correction: say in the PR which part changed and why. The
append-only rule (a note already in the reason is refused) is unchanged in the other modes.

### Closed by default (WEB-106)

Next loads some files by location alone: a root `app/` (it shadows `src/app` completely), `pages/`, `src/pages/`,
`instrumentation(.|-client).ts`, `middleware.ts`, config files and dotfiles (`.npmrc`, `.babelrc`, `tsconfig*`,
`next.config.*`, `postcss`/`tailwind` config, `package.json`, lock files). The old verifier asked for a receipt only
under `src/app`, so a new file at any of those places was accepted without one (reproduced on `origin/main` 7ab14d9
with the real verifier; evidence in the WEB-106 report). The verifier now starts from "no":

- every tracked file must be a publication-baseline file, a receipt part (changed, added or deleted) or match one
  line of `NOT_SHIPPED`; otherwise `unreceipted tracked files: [...]` is RED;
- every tracked entry must be a plain 100644 blob (no symlink, no gitlink/submodule, no executable bit; the only
  executable is `.github/netlify/ignore-build.sh`, named in `EXECUTABLE_TRACKED`);
- an addition part is valid for any path (the part IS the review), never with a `publishedSha256`; its file must exist
  on disk with exactly the part's hash (as before).

`NOT_SHIPPED` (a literal tuple at the top of `verify-published-source.py`) lists only names no build step and no Next
convention ever loads: flat vitest files (`tests/<name>.test.ts(x)`, one level of `tests/fixtures|helpers`),
Playwright specs (`e2e/<name>.spec.ts`, `e2e/motion-consent-endpoint.ts`, `playwright.config.ts`), markdown under
`docs/` (at most two folders deep), `drafts/README.md`, `drafts/release-notes/.gitkeep`, `AGENTS.md`,
`.gitattributes`, and the gate files `.github/workflows/*.yml` and `.github/ci/<name>.<py|json|txt|md|ts|mjs|cjs>`
(12 lines in all, each with a written reason). Each line is a whole-path (fullmatch) pattern with
one fixed extension, no `**`, no directory prefix; look-alikes (`tests/x.ts`, `docs/x.md.ts`, `e2e/a/b.spec.ts`,
`tests/deep/x.test.ts`) are RED. `scripts/**`, `src/**`, `public/**`, `messages/**`, `netlify/**`, `db/**`,
`patches/**`, `styles/**` and every root file are NOT in the list (the build runs `scripts/verify-*` and
`scripts/lib`; `patches/` change what `pnpm install` produces), so they need a part.

**`.github/netlify` is NOT in the list (WEB-106 K1).** `netlify.toml` runs `ignore-build.sh` (`[build] ignore`) and the
local `artifact-proof` plugin (`[[plugins]]`) inside the production build, where they can change what is published, so
those three files carry receipt parts like any shipped file: changing one without refreshing its part is RED
(`added source hash mismatch`), a new file next to them is RED (`unreceipted tracked files`), and the reviewed way is
`refresh-pins.py --receipts --note "<reason>"`, which shows the part change in the PR diff.
`test_what_netlify_toml_runs_is_never_in_not_shipped` reads `netlify.toml` and fails if the ignore script or a local
plugin folder it names ever matches a `NOT_SHIPPED` line, so a future build hook cannot point into a trusted path.

**Gate files are outside the receipt.** `.github/ci` and `.github/workflows` run in CI, never in the Netlify build, and
are bound by the tree pin only (a change shows as a pin change, not as a reviewed hash). The compensation is
organisational: every change to them gets a separate reviewer. **Every PR that touches the verifier or the
`NOT_SHIPPED` list needs its own separate SECURITY review.** Any change to a `NOT_SHIPPED` line (new line, removed line,
wider pattern, reworded reason) breaks `test_not_shipped_is_a_pinned_snapshot_without_globs` until the snapshot
`EXPECTED_NOT_SHIPPED` (pattern and reason, line by line) is edited in the same PR, where it shows in the diff;
`ClosedByDefault` also rejects any wildcard and has negative tests for the exploit paths, the look-alike names and the
Netlify build files.

`refresh-pins.py --receipts --note "<reason>"` reads `NOT_SHIPPED` from the verifier as a literal (it never executes
it) and writes a part for every other tracked non-baseline file. The 145 parts added by WEB-106 itself describe the
files as they are, content unchanged, and were not reviewed one by one.

### Shadow modules (WEB-105)

(Written before WEB-106: since then an added file outside `NOT_SHIPPED` needs a receipt part, and the shadow rule below
stays as a second, independent line.) Outside `src/app` an added file needed no receipt part, so a new file could sit next to a reviewed module and
take over its extension-less imports (`@/x/X` resolves to `X.tsx`, `X.js`, `X.jsx`, ... or `X/index.<ext>`, whichever
the bundler prefers). The verifier therefore refuses a tracked tree in which one module name is spelled by two
files: same directory and stem with module extensions (`.ts .tsx .js .jsx .mjs .cjs .mts .cts .json`, e.g. `X.ts` +
`X.tsx`, `X.tsx` + `X.mjs`), or a tracked `X.<ext>` next to a tracked `X/index.<ext>`. Comparison is
case-insensitive; `X.test.ts`, `X.d.ts`, `X.module.css`, `X-other.ts`, `X/other.ts` are other names. A tracked
`package.json` below the repository root is refused too (it makes its folder a package: `@/x/Dir` resolves through
its `main`, ahead of `Dir/index.<ext>`, with or without a deleted index file). No tracked file may sit inside a
`node_modules` folder at any depth (bare imports resolve upward through every one, even without a `package.json`);
`.wasm` counts as a module extension. The tracked
set is what CI checks out (an untracked file never reaches the build). `origin/main` had no such pair when the rule
was added. Covered by `test-reviewed-deletions.py` (class `ShadowModules`, part of the contract fixtures).

### Reviewed deletions (WEB-091)

A baseline file may be absent only when a **deletion part** (same directory, same file name rule)
names that exact path. A deletion part holds exactly `schemaVersion` (1),
`publicationBaselineManifestSha256`, `path`, `publishedSha256`, `deleted` (JSON `true`),
`evidenceClass` and `reason`, in that order, canonical bytes like every part; it has no
`candidateSha256`. A part with a `deleted` key must have exactly this shape, a part without it exactly
the candidate shape; mixed shapes are refused. The verifier requires: `path` is a baseline file path
verbatim (no glob, directory or prefix; bracket characters in route names are literal), the hash
equals the baseline, the path is not in the verifier's `REVIEWED_*` hash maps, and not part of the
verification machinery (`.github/*`, `scripts/verify-*`, `scripts/forbidden-patterns.mjs`,
`tests/*security*`; lower-cased `fnmatch`); and then that nothing exists at the path (file, symlink
even when dangling, or directory) and that git no longer tracks it. A deletion also must not hide a
replacement (security review K1): while anything of the same module name exists next to the deleted
file, the deletion is refused: a tracked or on-disk sibling `X.<one-extension>` (`X.jsx`, `X.js`,
`X.mjs`, `X.ts`, ...; `X.test.ts` and `X-other.ts` are not siblings), a file or folder named exactly
`X`, any tracked file under `X/` (`X/index.tsx`), or a differently-cased spelling of the deleted name.
Case-insensitive; a file without an extension has no module name. The baseline manifest
(`published-files.json`) is read with duplicate-key rejection too (a parser keeps the last duplicate,
a reviewer reads the first); parts reject duplicate keys already.

`refresh-pins.py --receipts --delete <exact/baseline/path> [--delete <other>] --delete-reason "<why>"`
writes deletion parts; it never invents one (a baseline file that is missing without a part, or
without `--delete`, is an error). A deletion part stays while the file stays absent and `--check`
passes without the flags; if the file is back, the script errors (remove the part by hand, or delete
the file again). Same refusals as the verifier, reported before CI does.

## Security scan (jobs `osv-scanner` and `gitleaks` in `ci.yml`, WEB-246)

Two jobs in `ci.yml` (moved there from the former `security-scan.yml` in WEB-246 step 2), so they run on the same triggers as the rest of CI: `pull_request` and `push` to `main` (no schedule, no manual trigger any more; who receives alerts is WEB-219). Neither has `needs`, so both start at once; the required gate `build-and-test` needs both and is red unless both ended `success`. Both are red on any finding that is not on the reviewed ignore list; no secrets, no PR comments, no SARIF upload, token permission `contents: read` only.

- `osv-scanner`: OSV-Scanner 2.7.1 (official release binary, SHA-256 checked in the workflow) on `pnpm-lock.yaml`. It starts with no ignore entries: the eight medium advisories found on 2026-12-16 were fixed in `package.json` (`pnpm.overrides` entries for `semver` (removed again on 2026-12-16, see below), `minimatch`, `postcss-selector-parser`, `terser`, plus the vitest and `@vitest/coverage-v8` patch bump to 4.1.12).
- `gitleaks`: gitleaks 8.30.1 (official release archive, SHA-256 checked), `--redact`, with `.gitleaksignore`. Scope: the checkout uses `fetch-depth: 0` and the call is `gitleaks git . --log-opts=HEAD`, so it reads the history of the checked-out commit only: on a pull request the merge commit (all of `main` plus the pull request's commits), on push the new `main` tip. Other fetched refs (someone else's branch, tags not in that history) are not scanned, so a finding there cannot turn an unrelated pull request red; it is caught when that branch's own pull request runs. Ignore entries are bound to commit ids, so they only cover that exact commit.

Both jobs run on `ubuntu-24.04`, like every other workflow here.

Overrides added for six of the eight OSV advisories (the two `semver` entries, GHSA-rfgr-cjwv-66j6, were removed on 2026-12-16 once `eslint-plugin-import`, `eslint-plugin-react`, `node-exports-info`, `sharp` and the dev dependents resolved `semver` 6.3.2 and 7.8.6 by their own ranges: `pnpm why semver` shows only those two versions, `pnpm audit` and OSV-Scanner stay clean) (the other two, GHSA-qxg6-89mg-rqv8 and GHSA-xp26-3454-mjgp on `@vitest/mocker`, are closed by the vitest bump), and when each can go. pnpm applies `pkg@range: version` to every dependent whose declared range intersects the key and pins it to that exact version, so each entry also holds later patch releases back. Remove an entry when no dependent needs it any more: check with `pnpm why <pkg>` and a run of OSV-Scanner without the entry.

| Override | Advisory | Remove when |
|---|---|---|
| `minimatch@10.2.5` to `11.0.25` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 (no fix on the 10 line) | `@typescript-eslint/typescript-estree` declares a range that includes 11 (8.76.0 declares `^11.0.1`) |
| `minimatch@11.0.13` to `11.0.25` | GHSA-p9q2-3w37-w9wr | patch release on the 11 line; the lock file held 11.0.13 |
| `postcss-selector-parser@6.0.10` to `6.1.6` | GHSA-rj75-hqrm-r3gf, GHSA-67xj-gfww-g738 | `@tailwindcss/typography` declares a range that includes 6.1.6 |
| `terser@5.46.0` to `5.51.3` | GHSA-6jpm-p5cq-9q44 | `@node-minify/terser` declares a range that includes 5.51.3 |
| `glob@14.0.9` to `15.0.14` (added 2026-12-31) | GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3 (no fix on the 14 line); development tools only | `@opennextjs/cloudflare` declares a range that includes 15.0.14 or later (1.21.1 declares `^14.0.6`) |
| `js-yaml@4.1.1` to `4.3.3` (raised 2026-12-31) | GHSA-2xrw-5p2q-h55j; development tools only | `@eslint/eslintrc` declares `^4.1.1`, which includes the fix: when the lock file holds 4.3.3 or later without this entry |
| `ws@8.23.1` to `8.23.4` (added 2026-12-31) | GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-25qv-j4h4-x525, GHSA-8862-65x6-997w; development tools only | `miniflare` (through `wrangler`) declares 8.23.4 or later (5.20261208.1 declares exactly `8.23.1`) |

The older entry `minimatch@10.1.1` matched no dependent and was removed.

Ignore lists: an optional `osv-scanner.toml` in the repo root (not present today; the scanner reads it by itself; `[[IgnoredVulns]]` or a version-scoped `[[PackageOverrides]]`, each with `reason` and an `ignoreUntil`/`effectiveUntil` no later than 2027-01-31) and `.gitleaksignore` (one `commit:file:rule:line` fingerprint per finding, with a comment; today four: a sessionStorage key name and a `history.state` property name, and two WEB-141 test constants in old commits, one made up and still used, one replaced since). To add an entry: reproduce the finding locally with the same command as the job, judge it, add exactly that one entry with a reason, rerun. Never ignore a production-graph advisory that has a fixed version. `tests/security-scan-workflow.test.ts` pins, for the two jobs: that the old workflow file is gone, the triggers and the `contents: read` permission of `ci.yml`, the gate's `needs` on both, action pins, the runner image, no `needs`, no `continue-on-error`, no `if:` on the job or its steps (plain or quoted key; when an `if:` is really needed later, change the guard test in the same pull request, with the reason, and never put it on a scanner step or a checksum step), the `sha256sum -c` line in both jobs, `--redact`, `--exit-code 1` and `--log-opts=HEAD` on the gitleaks call, and the expiry dates. `tests/ci-required-gate.test.ts` pins the gate script with the two scan results.

## Report checks and job time limits (YL-081a)

`check-reports.py` (tests and mutations: `test-check-reports.py`, run in the fixtures step) turns a job red when the report it should have written is missing, empty, not JSON or holds no test, and lists skipped test files by name and count in the job summary (a skip alone never fails it; the existing gates own that rule). Used by: `unit` (unit JSON and `coverage/coverage-summary.json`, step `unit_reports`; since YL-081 a plain job step, red on failure), both Playwright shard jobs, `w8-unit`, `lighthouse` (`summary.md`, `results.json`) and `mobile-e2e` (now `--reporter=list,json`). `leads-open-e2e` writes no JSON report and stays as it was. `scripts/verify-components.mjs --installed` runs once, in `production-mode`, and is blocking since YL-081b: step `components` is in the `required` list of the collect step, so a failure turns the job red (the first Linux run passed in both jobs: 904 packages, 0 problems; source: `projects/yulalab/directions.md`, 2026-12-22 10:56). `mobile-e2e` no longer repeats it.

### Job time limits (YL-081b, YL-081, YL-081d)

Rule: `timeout-minutes` is at least twice the highest time, rounded up to 5 minutes, never below 5. A matrix job has one limit, from its slowest shard. No step has its own limit. The test `tests/ci-required-gate.test.ts` ("job time limits") reads this table and fails when a job has no limit, is missing here, differs from `ci.yml`, or is below twice its time. Goal of YL-081: every job under 10 minutes, the longest with at least 2 minutes of room. No limit was raised by it.

Numbers: minutes, from five finished green main runs read job by job (`projects/yulalab/web-checks-2026-12-22.md`, raw data in `scratch/2026-12-22-yl081c/`; runs 51018396336 to 51048835904), for jobs that were not changed. Rows marked "estimate" are jobs YL-081 split; their time is computed from the measured step times and replaced by the real numbers after five main runs on the new layout.

| Jobs | Highest time (min) | Limit (min) | Was | Basis |
|---|---|---|---|---|
| `production-mode` | 5.6 | 15 | 25 | estimate: slowest run 11.7 minus its unit step 6.1 (the unit step moved to `unit`) |
| `unit-shard` (3 shards, slowest) | 6.5 | 15 | 15 | three shards since 2026-12-27 (with two, one took 12.4 to 14.9 minutes); not measured yet, so the earlier figure stays. Earlier estimate (YL-081e): the undivided job took 7.7, 7.9 and 10.9 (runs 51186652946, 51197550236, 51199261797; same 9950 tests, the last on a runner that was 40 percent slower in every file); half of the slowest unit step (609 s) plus setup about 1.4 |
| `unit` | 1.5 | 5 | 15 | estimate (YL-081e): the gate over the shards; checkout, install and merging their reports |
| `production-e2e` (4 shards, slowest) | 5.5 | 15 | 15 | estimate (YL-081d): slowest shard by measured time 206 s of tests plus setup 2.1; in run 51112654187 shard 1/4 took 8.6 with count-balanced shards |
| `w8-regression` (10 shards, slowest) | 9.3 | 30 | 30 | estimate: the longest time with the cut before this one is kept (runs 51317993539 and 51329907050: 9.3 and 7.4). With the new cut the same two runs come to about 6.8 and 6.0 by calculation; not run yet |
| `lighthouse` | 6.1 | 15 | 15 | five runs |
| `leads-open-e2e` | 4.9 | 10 | 10 | three runs; the five-run maximum is 5.2, see the open point |
| `candidate-e2e` | 9.0 | 20 | new | estimate, never run before 2026-12-22; its first runs decide; reports, does not block |
| `worker-boundary` | 12.0 | 30 | new | estimate, never run before 2026-12-22; its first runs decide; reports, does not block |
| `worker-size` | 0.5 | 5 | new | estimate (YL-093): reads one result of `worker-boundary`, no checkout; red when the Worker grew, not part of the required check |
| `mobile-e2e` (2 shards, slowest) | 5.6 | 20 | 20 | estimate (YL-081d): 202 s of tests per shard plus setup 2.2 (shard 1/2 took 7.3 with count-balanced shards) |
| `measurement-e2e` | 5.0 | 10 | 10 | estimate: setup and build 2.3; tests measured in run 51317536311: 28 s for `measurement-on`, 15 s for `journey-on` (YL-104); room for about two minutes of YL-105 and YL-106 in `journey-on` |
| `engines-e2e` (WebKit phone, WebKit computer, Firefox, slowest) | 7.3 | 15 | 10 | estimate (YL-LANG2): the undivided WebKit job took 6.2, 6.9 and 9.3 (runs 51815765441, 51823319273, 51824799939; the slowest: 3.3 before the tests, 6.0 tests, 0.1 after), so it is cut into its two windows: 3.4 + half of 6.0 + 0.9 for the new cases of the wide window; reports, does not block |
| `w8-unit` | 0.5 | 5 | 5 | five runs |
| `osv-scanner`, `gitleaks` | 0.5 | 5 | 5 | five runs (gates, scans and W8 unit at most 0.5) |
| `production-e2e-gate`, `w8-regression-gate`, `build-and-test`, `deploy-gate` | 0.5 | 5 | 5 | five runs |

Open point: by the five-run data `leads-open-e2e` (5.2, twice is 10.4) is under the rule of twice the time; the limit was not raised because YL-081 forbids raising a limit. Decision for the manager: 15 would follow the rule. (`production-e2e` was in the same state with 8.1 before YL-081d; its estimate is now 5.5.)

### Shard balance (YL-081d)

The same test takes 1.5 to 5 times as long on a slow machine when it draws the 3D scene without a graphics card (run 51236831663 against 51234191975). The cut therefore has to hold on both kinds of machine, but the guard test sees only the usual one: `shard-durations.json` has the mean of two runs of all 412 W8 tests (2026-12-23; one green, one with one red test). The weights were calculated over four cases. Longest part before and after, tests only: the two runs 431 to 286 s and 336 to 253 s; every test 2.3 times as long 742 to 535 s; only the older 3D tests as slow as in run 51236831663, 322 to 356 s. On a machine that is slow in everything, several parts pass 10 minutes with either cut; the cure for that is more parts, not a higher limit.

Playwright's `--shard=N/M` cuts the ordered test list into M contiguous slices of equal test COUNT. Equal count is not equal time: in run 51112654187 one production shard held `a11y-all-routes` (3 tests, 177 s) and took 8.6 minutes, while another took 3.2; one W8 shard held the 55 slow tests of `experience.spec.ts` and took 10.3 (its Chromium install alone was 170 s against 43 s on the others).

The three sharded e2e jobs therefore set `PWTEST_SHARD_WEIGHTS` (a Playwright variable, colon separated, one number per shard). The slice sizes become `floor(weight * tests / sum of weights)`, the remainder goes round robin. The weights in `ci.yml` are the tests per shard, so they cut at measured time: production `3:242:199:589`, w8-regression `85:41:69:21:9:16:10:64:62:107`, mobile `26:242`. The gate scripts and `--shard=N/M` are unchanged, so each shard still reports its own identity. The variable is internal to Playwright 1.62.1 (pinned by the lockfile); the guard test fails if an upgrade changes what it does.

Guard: `tests/ci-shard-balance.test.ts` lists the real tests of each project with the job's own weights and checks (1) every test is in exactly one shard (new files included), (2) the slice sizes follow the weights (within 5 tests: a `serial` spec file is one group and moves whole), (3) the slowest shard is at most 25 percent above the mean, using the measured seconds of `shard-durations.json` (a file not in it counts at the project mean), (4) the weights in `ci.yml` match the shard count. When (2) fails after tests were added, the test prints suggested weights; put them into `ci.yml`. Refresh `shard-durations.json` from the job logs (`Slowest tests` / list reporter times) of a newer main run when the numbers drift.

Room: the 179 W8 browser tests of YL-043 are in the ten shards; its visits to the 3D scene stand in two files, because a desktop visit takes three times as long as a phone visit and the guard counts with the mean of a file. New tests are spread in proportion to the weights; if W8 shards pass about 8 minutes, add another shard (matrix, `--shard`, gate identity list and this table) instead of raising a limit.

## PostgreSQL of the unit tests (YL-081)

On 2026-12-23 the image store refused the download of PostgreSQL (`toomanyrequests`), and a main run was red without one unit test having run. `unit-shard` now starts the database with `.github/ci/start-postgres.sh`: two public mirrors of the official image, one after the other, up to three rounds, both with the same digest. When neither answers, or the server does not get ready, the job is red as before. A newer PostgreSQL 17 is a new digest in the script, after a look that both mirrors have it.

## Chromium and its Ubuntu packages (YL-081f)

On 2026-12-23 the Ubuntu package server delivered 65 kB/s and `playwright install --with-deps` took 467 s instead of 26 s. The six browser jobs now run `.github/ci/install-chromium.sh`:

1. It downloads the browser and, at the same time, gives the package download about 70 s (`apt-get update`, then `apt-get install --download-only` of the packages Playwright names). Only downloading is cut off, never a running `dpkg`.
2. If that is too slow or fails, it removes the azure mirror from `/etc/apt/apt-mirrors.txt`, so another server of the list serves.
3. It always ends with the unchanged `playwright install --with-deps chromium`, which alone decides the installed set and the result of the step.

The packages come from Ubuntu with apt's signature check; nothing is cached. The log line says `normal server` or `other server` and the seconds. The second try has no bound of its own. With `webkit` or `firefox` after its name the script does the same for that engine (YL-088).

## The other two engines (YL-088)

`engines-e2e` runs `.github/ci/engines.e2e.ts` in WebKit (telephone and desktop, a job part each) and in Firefox, with `.github/ci/engines.playwright.config.ts`. The set is small on purpose: every kind of page in four languages, menu, language (also a list touched before the scripts are there), theme, "Back", both forms, the send button of all three forms after a reload, the confirmation page, the choice about counting, and a link pressed while React takes the page over (a finger on the telephone, a mouse and Enter everywhere). Everything else stays with Chromium. The job makes a build of its own, with the studio form open too; no release build is touched. Which case runs in which project stands by name in `tests/ci-required-gate.test.ts`: a case that is missing there or here is red.

- WebKit follows `upgrade-insecure-requests` on 127.0.0.1 too, Chromium and Firefox do not. Over plain http its pages would come without scripts and styles, so `https-front.mjs` puts the build behind HTTPS with a certificate made for that run.
- Two cases are about a change of language: the section of the page stays, and the page settles, after "Back" and "Forward" too. The rule behind them stands in `src/i18n/navigation.ts`.
- WebKit of Playwright is not Safari on an iPhone. The bars of the browser, the keyboard on the screen, VoiceOver and the feel of scrolling need a real device.

On a Mac all projects share one folder of browsers (`~/Library/Caches/ms-playwright`). Two rules:

1. Always `pnpm exec playwright`, never `npx playwright`: outside this repository `npx` fetches another version, with other browsers.
2. Always `PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright install webkit firefox`: without it an installation deletes the browsers it believes nobody needs, also those of the other projects.
