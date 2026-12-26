# The way back after the first move: the plainer version (YL-MOVE1)

For the site on Cloudflare (Worker `yulalab-web`) while its forms are closed. The old host is no way back (founder's decision).
**Broken right now? Read only the next two parts.**

## Which sign, which way

First, in a shell, and write down time and answers:

```bash
H=https://yulalab.com
curl -sS -i $H/api/health        # the running code; names the commit
curl -sS $H/version.json         # a ready file; names the commit too
curl -sS -o /dev/null -w '%{http_code}\n' $H/de
```

Then open `$H/` in a private window, on a computer and on a phone. The commands do not see a white page or a scene that hangs.

| You see | Way | Minutes | Who |
|---|---|---|---|
| a deploy, a change of version or a change in the panel was less than three minutes ago | wait, reload once, look again. Single old answers and "This page couldn't load" belong to a change | 3 | nobody presses |
| the headers of `$H/` say `server: Netlify`, or `verify-switch.mjs` ends with exit 3 | this network still gets the old host: no fault. Ask from another network | the old record time plus 15 | nobody presses |
| `1103` in the body of `/api/health` | spending limit, **no change of version**: card [Spending limit](cards/spending-limit.md) | a few, in the panel | founder |
| name not found, warning about the certificate | **no change of version**: card [Domain or certificate](cards/domain-or-certificate.md) | not measured | founder |
| `https://www.cloudflarestatus.com` names Workers or the network | wait, look every 15 minutes, change nothing | theirs | nobody presses |
| pages open and only a text is wrong, or a legal page | **no change of version**: both carry the same texts. Repair | no quick way | founder says yes, then a new deploy |
| anything else is broken, and **something was deployed or changed in the panel after the full version** | back to the **full version**, by its id | about 5 | founder |
| anything else is broken (white or hanging home page, products list, 5xx, `Error 1101`, `Error 1102`), and nothing was changed since the full version | to the **plainer version**, by its id | about 5 | founder |
| still broken on the plainer version, from the third minute on | the fault is in both, see below. No third version | no quick way | founder and the session that repairs |

"About 5" is one minute of clicks, under half a minute until the other version answers (measured on the preview, see below), and three
minutes until the check may count. The founder has to be reached first; that time is not in it. **No session has a key for this Worker**, so a
session reads, says which row it is, gives the id and checks afterwards. Nobody there to press: it writes down what it sees and calls the
founder; it tries no other way.

## Do

1. **The two ids** stand in the record of the day (outside this repository). Not at hand: in the list of step 2 each deploy carries its commit as message;
   `git log --format='%H %cI %s' -5 -- wrangler.production.jsonc` names the commits, and the plainer one is the one for which
   `git show <commit>:wrangler.production.jsonc` holds `"NEXT_PUBLIC_W8_EXPERIENCE": "0"`.
2. **In the panel:** Workers & Pages > `yulalab-web` > Deployments > the row with that id > three dots > Rollback, write one line why, confirm.
   **Or in a shell** with the deploy key of this Worker:
   `CLOUDFLARE_API_TOKEN="$CLOUDFLARE_PRODUCTION_API_TOKEN" pnpm exec wrangler rollback <id> --name yulalab-web --message "<why>"`.
   Never without an id: each change in the panel is a version of its own, so "the previous one" can be the broken one.
   It asks for a yes. Names it a secret that was changed since: say yes, and the founder enters today's value again afterwards.
3. **Check:** `node scripts/verify-switch.mjs $H --expect-sha <commit of that version> --settle` waits by itself and ends with exit 0. Then look at the
   home page on a computer and on a phone, private window. A page that was open during the change may say "This page couldn't load": reload it once.
4. **Write down** time, sign, both ids. Change nothing else that night. The way forward is the same step with the other id, on the founder's word
   and after the cause is known.

## What it is

The same site from the commit right before the full version, with two lines in `wrangler.production.jsonc`:
`"NEXT_PUBLIC_W8_EXPERIENCE": "0"` (no 3D opening) and `"NEXT_PUBLIC_JOURNEY_PAGES": "0"` (products list and text pages in the former look). The next commit takes
both back and is the full version. No code of its own; it is built, compared, listed, signed and proven like the full one ([`final-candidate.md`](final-candidate.md)),
deployed first, and then waits without visitors. It takes the place of the resting version of [`cut-over.md`](cut-over.md), step 1.

- **Told apart from outside:** `/version.json` and `/api/health` name the commit. By eye: its home page has no scene and is shorter.
- **The guard** lets only the word `"0"` through, only from the reviewed file, and refuses a build that does not agree with the file, either way
  (`scripts/cloudflare-profile.mjs`).
- **How long it stays usable:** Cloudflare keeps a version for 30 days, the 100 newest for longer, and lets only the 100 newest be put back
  ([versions](https://developers.cloudflare.com/workers/versions-and-deployments/), [limits](https://developers.cloudflare.com/workers/platform/limits/), read 2026-12-26). Each change of a setting or secret
  counts as one.
- **What comes back with it:** its own code, files, settings and bindings, as uploaded. A setting changed in the panel since is gone. Whether a
  secret changed since keeps today's value is not on [their page](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) (read 2026-12-26); the command asks before it goes on.
- **It ends as a way back** with the first deploy that changes a legal text or opens a form. From then on it would show old texts.

## What is in both, so that it does not help

| Fault | What is left |
|---|---|
| a wrong text, a legal text, a wrong picture or link | a repair |
| the code of the Worker: `/api/health`, redirects, languages, headers, the closed forms, every page except the home pages and the products list | a repair. If only the Worker fails, pages that are ready files may still open |
| the account, the spending limit, the daily number of requests | the founder in the panel; card [Spending limit](cards/spending-limit.md) |
| name, name servers, certificate, a redirect rule of the zone | the founder in the panel; card [Domain or certificate](cards/domain-or-certificate.md) |
| Cloudflare itself | waiting. There is no second host |
| a file or package that both builds took from the same place | a repair |

A repair is a new commit with all steps of [`final-candidate.md`](final-candidate.md), the founder's signature included. How long that takes from
beginning to end was never measured; it is not a matter of minutes.

## Measured on 2026-12-26

Both versions built from one commit on one computer, run side by side on the Worker's own runtime, one front deciding which of them answers.

| What | Result |
|---|---|
| the two outputs | the same 482 addresses; 453 of them the same text and the same head. Other: the home page and the products list in 14 languages, and `/version.json`. In English the plainer home page holds no sentence that the full one lacks |
| `verify-switch.mjs` with the commit | full 39 of 39, plainer 39 of 39; asked for the wrong commit, both rows that name it fail |
| a page is open, the version changes, a link is pressed | 84 of 84 good, full to plainer and plainer to full, desktop and phone width. Each link was a whole load, so it took the new version |
| the same while both versions answer in turn | 35 of 42 good, 7 say "This page couldn't load" |
| the page itself from one version, all its files from the other | 14 of 14 say "This page couldn't load"; after one reload 14 of 14 good |

So whoever opens a page in the seconds of the change can see that sentence once; this is so at every deploy, not only on the way back.
On the preview the older version answered steadily after 15 to 20 s, the newer one after about 10 s ([`cloudflare-rollback.md`](cloudflare-rollback.md)).

**Not proven:** the change on `yulalab-web` itself. It is tried there with `www`, once to the plainer version and once forward, before the root moves,
with step 3 after each. Also not proven: whether the one-Worker key may do the rollback (their page names deploying, not this), and the ways through
the panel at night by somebody who has never done it.
