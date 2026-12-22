# Components, licences and exceptions (YL-082, 2026-12-22)

Roadmap: WEB-051 (SBOM), WEB-092, YENI-32. The reviewed data is `docs/security/components.json`; this page explains it.
The check is `node scripts/verify-components.mjs` (test: `tests/components-allowlist.test.ts`). The check never writes the list:
adding a component means adding a reviewed entry in the same change.

## What exists (read 2026-12-22)

| Part | Where | Note |
|---|---|---|
| SBOM and licence report (production, installed packages) | `scripts/license-report.mjs`, CI step "Production SBOM and license report", artifact `sbom-license-report` | sees the packages installed on the machine it runs on; fails on no licence or a licence outside its allowed set |
| Dependency audit | `ci.yml` (`pnpm audit`, prod and full) with `.github/ci/audit_gate.py` | accepts one advisory (braces) |
| OSV-Scanner, gitleaks | `ci.yml` jobs, `.gitleaksignore` | no `osv-scanner.toml` exists |
| Third-party notices | `NOTICE` | sharp-libvips, caniuse-lite, Noto Sans (OG cards), Hanken Grotesk |
| Links repo | read only at `1bc5488` | no lockfile, no package.json, no script, stylesheet or font loaded from outside; no LICENSE file |

## What is new

1. **Component list from the real lockfile.** 904 package names of `pnpm-lock.yaml` (the lockfile has no licence text, so the licence comes from `pnpm licenses list --json` of the installed packages). The check fails when the lockfile brings a name that is not on the list, a licence that the policy does not know, a "dev-only" licence on a version that production reaches, or a component listed dev-only that production now reaches.
2. **Status words:** `allowed`, `needs-notice`, `needs-decision`, `unknown`. 742 allowed, 2 need a notice (sharp-libvips, caniuse-lite; both in NOTICE), **160 unknown**: platform variants that are not installed on the reviewing Mac (basis `sibling:<family>`, licence guessed from the installed sibling) and 12 with no installed sibling (`basis: none`). Unknown is never counted as allowed; the check refuses an `allowed` entry whose licence was not read from an installed package.
3. **Licence changes by a version bump.** `node scripts/verify-components.mjs --installed` compares the installed licences with the list. Sibling-based entries are compared too, so the first Linux run in CI also confirms or corrects the guesses.
4. **Exception list** (40 entries in `exceptions`): every ignored advisory, licence exception, history-scan ignore, pnpm override and patch, each with reason, owner, date, review date (2027-01-31) and source. The test also cross-reads the real sources: every `.gitleaksignore` fingerprint, the audit gate's advisory id, every `osv-scanner.toml` id, every licence exception of the report script and every `package.json` override must have an entry, so a new ignore cannot appear without a reason. An entry whose review date has passed fails the test.
5. **Assets** (fonts, images, audio, 3D): see `assets` in the JSON.
6. **Personal address check (WEB-085):** `node scripts/verify-components.mjs --authors origin/main..HEAD` fails when a commit of the range shows an address that is not a GitHub no-reply address. History is not rewritten.

## Findings

- **F1** IBM Plex Mono (`next/font/google`, `src/app/[locale]/layout.tsx`) is shipped but is not in NOTICE (only Hanken Grotesk and Noto Sans are). Status `needs-decision` until the upstream OFL copyright line is checked and a NOTICE item is added.
- **F2** The exceptions did not carry owner, date or review date anywhere; 28 `pnpm.overrides` entries do not record their advisory id (only three are explained in `.github/ci/README.md`, a few more in commit subjects). Dates and owners are now recorded; the advisory ids of the rest stay "not recorded".
- **F3** The links repo has no LICENSE file.
- **F4** Images with no recorded origin or licence (unknown, never allowed): `public/brand/yulalab-banner.png`, `public/experience/stella-bg.webp`, `public/experience/values-screen.webp`, braavolabs design boards and screenshots, product marks. Needs the founder's word or a provenance note.
- **F5** The two WEB-141 test constants in `.gitleaksignore` wait for the founder (YL-019: no real secret found, not yet confirmed by him).
- **F6** The braces advisory exception (`audit_gate.py`) had no expiry; now 2027-01-31, dev-only, patched locally.
- **F7** In the links repo the last 50 commits show a personal address (36 of 50); the site's last 50 on main show none. Not rewritten; the links session should run the `--authors` check before the release.

## No bot can start a deploy or publish (evidence)

- No Dependabot or Renovate configuration exists in the site (`.github/dependabot.yml|yaml`, `renovate.json*`, `package.json` "renovate"), nor in the links repo (read only; its `.github` holds `ci/`, `cloudflare/`, `netlify/` and `workflows/ci.yml` only). The test fails if one appears.
- Workflows use only `pull_request`, `push` (main), `schedule`, `workflow_dispatch`; none uses `pull_request_target`, `workflow_run` or `repository_dispatch`, none has a write permission, none calls `git push`, `gh`, Netlify or Wrangler deploy commands or a build hook. The two scheduled workflows (`job-heartbeat`, `mail-drain`) are read-only and only call the status API or the site's mail route when the founder-set variables are on.
- Netlify builds production only when the commit message has a `release:` line or a `release-*` tag (`netlify.toml`, `.github/netlify/ignore-build.sh`). A bot commit cannot carry that line by itself. Limit: deploy previews and branch deploys are not stopped by this script (WEB-057 measurement), so a bot PR branch could still cost preview credit; this is a Dependabot decision for later (roadmap: "Dependabot only after its Netlify credit effect is known").
- Not verified: GitHub repository settings (auto-merge, branch protection, installed GitHub apps) cannot be read offline.

## Updating

Add a package: add its entry (run `pnpm licenses list --json`, read the licence, pick the status from `licensePolicy`), and an exception entry for any new override, ignore or licence exception. Review all exceptions by 2027-01-31.
