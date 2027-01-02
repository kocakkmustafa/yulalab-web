# Cloudflare rollback rehearsal (YENI-26)

The site is broken after the first move, forms closed: not here, but [`plainer-version.md`](plainer-version.md). There sections 2 and 3 below do not apply either: the old
host is no way back (founder's decision).

Status 2026-12-23: rehearsed once on the preview Worker `yulalab-web-preview`, back and forward again. The older version
answered steadily after about 15 to 20 s, the newer one after about 10 s; in between both answer in turn (times approximate, the moment of
the click was not noted). After each change 47 checks on 14 addresses (status, language, redirects) were all right. Left out: the texts of the legal pages
were not compared (step 0 below), and `verify-switch.mjs` ran on the newer version only. It is rehearsed again whenever the procedure changes, and tried on the site Worker in step 4 of [`cut-over.md`](cut-over.md). DNS is not
touched by the rehearsal. No secret value appears here; only names.

Roles: **operator** (runs the steps, reads the dashboard), **founder** (Cloudflare and registrar
accounts, DNS, the "go"). Related: [`runbook.md`](runbook.md) section 6b (post-switch checks),
[`health-and-version.md`](health-and-version.md), [`../cloudflare-preview.md`](../cloudflare-preview.md),
[`../purge-kill-switch.md`](../purge-kill-switch.md).

## 0. What identifies a version

| Where | What it shows | How to read |
|---|---|---|
| `GET /version.json` | `{"sha": <commit or null>, "builtAt": <ISO>}`, fixed at build time | `curl -s https://<host>/version.json` |
| `GET /api/health` | `{"ok":true,"sha":<commit or null>}`, from the running Worker | `curl -s https://<host>/api/health` |
| Wrangler | Worker version ids (UUID) and which one serves 100 % | `pnpm exec wrangler deployments list --name yulalab-web-preview`, `pnpm exec wrangler deployments status --name yulalab-web-preview`, `pnpm exec wrangler versions list --name yulalab-web-preview` |
| Dashboard | the same list, with the commit of each Workers Builds build | Workers & Pages > `yulalab-web-preview` > Deployments |

Response headers do NOT carry the Worker version id (`wrangler.jsonc` has no version-metadata
binding, and none is added for this). The commit is the bridge: `sha` in `/version.json` and
`/api/health` equals the commit the Workers Builds row names (`buildSha()` reads
`YULA_BUILD_SHA`, which `next.config.mjs` fills from `WORKERS_CI_COMMIT_SHA` at build time, WEB-182). If both answers say `sha: null`, record `builtAt` instead and compare it
with the build time in the dashboard. Wrangler needs the founder's Cloudflare login on the
operator's machine (`wrangler login`); the dashboard path needs none of the CLI.

## 1. Workers rollback to the previous version (rehearsal on the preview)

Precondition: at least two successful deployments of `yulalab-web-preview` exist (the current
one, A, and the one before, B). If there is only one, the rehearsal waits for the next build.

0. **Only for the live site: look at the legal texts first.** Does the older version carry older legal texts (privacy, terms,
   deletion pages)? Is it from before YL-LANG, addresses without a language turn Turkish again and `/en/…` holds the English pages; every address of both
   versions keeps working (`tests/former-addresses.test.ts`). Compare the texts between B's commit and today's before you roll back; a rollback puts B's wording online again.
1. **Before.** Record: `/version.json` (sha, builtAt), `/api/health` (sha), and the version id
   serving 100 % (`wrangler deployments status`, or the top row in the dashboard). Call it A.
   Find B's version id in `wrangler deployments list` (the previous row) or in the dashboard.
2. **Baseline check.** `node scripts/verify-switch.mjs https://yulalab-web-preview.kocakmkaan.workers.dev`
   and keep the table (is the version asked from before YL-LANG, 2026-12-25: with `--turkish-root`, here and in every later step; exit 0 expected; a known mismatch is written down, not fixed during the rehearsal).
3. **Roll back.** Either
   - CLI: `pnpm exec wrangler rollback <B-version-id> --name yulalab-web-preview --message "YENI-26 rehearsal"`
     (answer the confirmation prompt; without an id wrangler picks the previous version), or
   - Dashboard: Workers & Pages > `yulalab-web-preview` > Deployments > row B > "..." > Rollback, enter
     the message, confirm.
   A rollback changes which uploaded version serves traffic: version B as it was uploaded, with B's
   own code, `vars` and bindings (B's configuration, not the current one; whether a secret changed
   since B keeps its new value is per Cloudflare's rollback documentation and NOT verified here). It
   does not build and does not touch DNS; Cloudflare documents it as immediate (not verified here).
   So before rolling back, compare B's `wrangler.jsonc` (the commit B was built from) with today's:
   a binding or variable added after B is absent while B serves.
4. **After.** Read `wrangler deployments status` (B at 100 %), then `/version.json` and
   `/api/health`: both show B's commit (or B's `builtAt`). Re-run step 2 against B. Note the time
   from step 3 until the answers changed.
5. **Roll forward.** Same command or dashboard action with A's version id; read the three values
   again: back to A. Re-run step 2.
6. **Record** (operator, outside the repo): `rollback rehearsal · A <id/sha> -> B <id/sha> -> A ·
   seconds to switch · verify-switch rows ok before/after · who/date`.

Caveats: a later Workers Builds build deploys over a rollback (move the `cloudflare-preview` branch
only after the rehearsal). The static-assets cache belongs to each version, so a rollback also
serves B's prerendered pages.

## 2. Netlify warm standby

Until the switch PR removes it, the Netlify site keeps building `main`'s production branch only
on a `release:` trigger (runbook section 3). Do NOT measure the bare `<site>.netlify.app`
address: Netlify answers it with a 301 to the primary custom domain, so after the switch that
check would land on Cloudflare and prove nothing about Netlify. Measure the permalink of the last
published production deploy instead, `https://<deploy-id>--<site>.netlify.app`, which Netlify serves
without that redirect (Netlify documentation on deploy permalinks; not verified on this site).
How to find it (founder or operator with access): Netlify > the site > Deploys > the top deploy
marked "Published" (production) > open it; the deploy page shows its permalink (the address with
`<deploy-id>--` in front). Neither value is written here and none was read for this document.

1. Up: `node scripts/verify-switch.mjs https://<deploy-id>--<site>.netlify.app --expect-sha <its commit>`, with `--turkish-root` while it is from before YL-LANG
   (all rows, or note which differ; HSTS and CSP come from `next.config.mjs` there as well).
2. Current: `/version.json` sha on the standby equals the sha of the last `release:` deploy in
   Netlify > Deploys, and the operator records whether that sha equals the Cloudflare one. A
   standby older than the Cloudflare version is a decision for Yulalab Orchestration (rebuild with
   `release:` costs about 15 credits, runbook section 2), not something to fix in an incident.
3. Credits: Netlify > billing/usage, remaining credits > 15 (a standby without credits answers
   `503 usage_exceeded`, runbook section 2).

## 3. Real DNS return (incident only, founder's manual step)

Only when the Cloudflare site is broken and a Workers rollback (section 1) did not help. Decided and
done by the founder, under the conditions of [`cut-over.md`](cut-over.md), "Stop and way back" (the old target must carry the current legal texts). Before step 1 the operator has shown section 2 green.

1. Write down the time and the reason in one line (who decided, what is broken).
2. Open the DNS provider that holds the `yulalab.com` zone after the switch (Cloudflare dashboard >
   the zone > DNS > Records).
3. Before changing anything, screenshot or copy the current records for `yulalab.com` and `www`
   (names, types, targets, proxy status). This is the way back.
4. Remove the Worker custom domain or route for `yulalab.com` and `www` (Workers & Pages >
   the production Worker (its name is set in the switch PR) > Settings > Domains & Routes), so the Worker stops answering
   the live host.
5. Put back the records the site had on Netlify before the switch, exactly as recorded in the
   switch PR (the pre-switch DNS snapshot; Netlify's own values are in Netlify > Domain management).
   Set them to "DNS only" (grey cloud) so Netlify serves them directly.
6. In Netlify > Domain management, check that `yulalab.com` is still the primary domain and that the
   certificate is valid (Netlify renews it; this may take minutes after DNS moves; not verified).
7. Wait for the record TTL (the TTL in the snapshot), then from two networks (mobile data and the
   office line): `curl -sI https://yulalab.com/` shows `server: Netlify`, and
   `node scripts/verify-switch.mjs https://yulalab.com --turkish-root` passes (without the option once the old host has a version with YL-LANG).
8. Mail timers: the forms of the old host stay closed, so none is needed there. `yulalab-mail-trigger` has `LEADS_ENABLED`=`0`
   and the GitHub variable `YULA_LEADS_ENABLED` is deleted before step 4; both would otherwise call the old host.
   Opening forms on the old host again is a step of its own: one mail timer per host, with a secret both sides share.
9. Tell Yulalab Orchestration: time back on Netlify, verify-switch result, what stays broken.

## 4. Nothing on Cloudflare can delete live data on its own

Pinned by tests, so a rehearsal or rollback cannot start a purge:

- `/api/purge` is off unless `YULA_PURGE_ENABLED` is exactly `1` (`tests/purge-switch.test.ts`); it
  refuses a missing or wrong bearer (`tests/purge-route.test.ts`), the health secret
  (`tests/health-routes.test.ts`) and the mail secret (`tests/db-role-split-mail-secret.test.ts`).
- `wrangler.jsonc` has no cron trigger, names no purge switch, purge/count role or cron secret, binds
  no database, and its Worker is the generated OpenNext worker; the route, run with exactly the
  Worker's variables plus every secret, answers 503 `purge_disabled` and opens no pool
  (`tests/cloudflare-purge-negative.test.ts`, `tests/cloudflare-preview-guards.test.ts`).
- The GitHub mail scheduler sends only `MAIL_CRON_SECRET` and never calls the purge route
  (`tests/mail-drain-workflow.test.ts`). `purge-daily` is a Netlify function and does not exist on
  Cloudflare.

## 5. With open forms: how far back a version may go (YL-092)

**While a form is open, no version older than `916e66ce238124044a43d89d4cd810de51a68d23` (main, 2026-12-25) goes back in place.**
The same commit stands as `OLDEST_WAY_BACK` in `scripts/ops/rehearsal/switches.ts`; a test holds the two together.

The version just before it (`6a2b835f`) still stores what is sent, but:

- **links:** since this commit the link of a proof mail carries its end and a seal. An older version does not confirm such a link,
  and today's version does not confirm an older one. The request is stored, and the link in the mail does not finish it.
- **counting:** since this commit the count has a login of its own, and migration `0027` takes that right from the login of
  the forms. An older version would count with the login that no longer may.

Before the way back, read of the version that is to serve:

1. its commit is the one above or later: `git merge-base --is-ancestor 916e66ce238124044a43d89d4cd810de51a68d23 <commit>` ends with 0;
2. it was uploaded with the forms open. A version with closed forms loses nothing, but it takes nothing either;
3. it sends through the same mail sender: `git show <commit>:src/data/mail-provider-switch.ts`. With the other one, follow
   [`opening-rehearsal.md`](opening-rehearsal.md), "Changing the mail sender in the middle of the day". The commit above sends through SendGrid as committed: once
   the site sends through Google, the oldest version that may go back is the first one uploaded with Google (with Amazon likewise);
4. nothing it needs was changed since its upload: secrets (above all the key of the links), variables, bindings, legal texts. Section 1,
   steps 0 and 3, but with `wrangler.production.jsonc`.

If 1 or 4 does not hold, close the forms ("Stop and way back" in [`cut-over.md`](cut-over.md)) or go forward with a new
version. The database never goes back: every migration up to `0027` stays applied, and this commit runs on all of them,
before and after the second step of `0023`.

The act `one-back` of [the opening rehearsal](opening-rehearsal.md) walks this with a build of this commit each time that tool
changes. A new migration or a new form of a link can move the limit: walk the act for it, and if it is red, write
the later commit here and in `switches.ts`, with the reason. The act counts no visits: for a migration that touches the counting,
read by hand what the older version does. While this commit serves, `/api/health/jobs` does not name the notes that are held.
