# The way back after the first move: the plainer version (YL-MOVE1)

For the site on Cloudflare (Worker `yulalab-web`) from the first move until a form opens. After that this page is void: **go back to neither of
its versions**, they would close the forms and show old texts; then the [event cards](cards/README.md) count. The old host is no way back (founder's decision).
**Broken right now? Read the next two parts, nothing else.**

Two versions lie ready at Cloudflare. The **full version** is the one that serves: the finished site with its 3D opening. The **plainer version** is the same site without the
opening. A repair that was put out later and was good takes the place of the full version; one that changes a legal text on purpose needs a new pair, plainer first: from its deploy on only the two ids of the new pair count, the old pair is never used again. The record of the day (kept with the team's notes, outside this repository) holds
the id and the commit of each, how the founder is reached at night, the minute the root moved, the second person who may press in the first 72 hours and how they are reached, and for each later deploy or setting its id, commit and purpose.

## Which sign, which way

**1. Look.** Write down the time and the answers. The commands do not see a white page or a scene that hangs, so also open the home page in a private
window, on a computer and on a phone.

```bash
H=https://yulalab.com
curl -sS -i $H/api/health        # the running code; names the commit
curl -sS $H/version.json         # a ready file; names the commit too
curl -sSI $H/de                  # one page, only its headers
```

**2. Ask the founder to read out the top row of the list** in the panel, Workers & Pages > `yulalab-web` > Deployments: id, time, text. No session has a key for
this Worker; besides the founder only the second person of the record can open that list: they read it when the site is broken and the founder does not answer; reading changes nothing. Pressing has its own rule, below the table. Two versions can carry the same commit (a change in the panel makes a version of its own), so the commit alone does not decide.

**3. Take the first row that fits.** "Runs" means: its id stands in the top row.

| | You see | Way | Minutes | Who |
|---|---|---|---|---|
| 1 | the last change was less than three minutes ago | wait, reload once, look again. Single old answers, also a 5xx, a page that loads itself once more, "This page couldn't load", and a bar with one button ("Try again" in the language of the page) at the lower edge belong to a change | 3 | nobody presses |
| 2 | `1103` in the body of `/api/health` | spending limit. **No change of version**: card [Spending limit](cards/spending-limit.md) | a few, not measured | founder |
| 3 | `Error 1027` | the requests of the day are used up. **No change of version**: it ends at 00:00 UTC, more requests cost money | until then | founder decides |
| 4 | name not found or a warning about the certificate, from a second network too | **no change of version**: card [Domain or certificate](cards/domain-or-certificate.md) | not measured | founder |
| 5 | `server: Netlify` in the headers, or `verify-switch.mjs` ends with exit 3 | the old host answers. On the day of the move no fault until the old record time plus 15 minutes is over; ask from another network. Later: row 4 | that time | nobody presses |
| 6 | **neither of the two** runs: something was deployed or set after the full version, and since then something is wrong, a text too | back to the **full version**. One thing before: what was the change for? The record says it, else the message of the commit; not to be found out counts as a legal text. It comes undone. Was it meant to change a legal text: no change of version, a repair | about 5 | founder |
| 7 | **the full version** runs, and only a sentence or a link is wrong | **no change of version**: both carry it. A repair | no quick way | founder says yes |
| 8 | **the full version** runs, also after row 6, and the home page is white or hangs, the products list, a picture or the look of a page is broken, or pages answer 5xx, `Error 1101`, `Error 1102` | to the **plainer version**. If `https://www.cloudflarestatus.com` shows an open incident of Workers or the network (not maintenance planned in single cities): first wait 15 minutes | about 5 | founder; no answer: the rule below the table |
| 9 | **the plainer version** runs, and it is still broken | the fault is in both, or at Cloudflare (`https://www.cloudflarestatus.com`). **Stay where you are**, no third version. A repair | no quick way | session prepares, founder signs |

"About 5" is an estimate: one minute of clicks, under half a minute until the other version answers (measured on the preview), three minutes until the
check may begin; the check needs about three more until it is green. It begins when the founder sits at the panel. For the home page, the products list and pictures row 8 is likely to help; for a 5xx on all pages it is only a try.

**The founder does not answer:** leave the message, call again every 15 minutes, write down the time of the first call. In the first 72 hours call the
second person right after it: they read the top row and stay reachable. In the first 72 hours after the root moved (counted once: a repair or a change of version does not start them again) the second person named in the record of the day may press, when both are true:

- the site is broken: the signs of row 8, while any other version than the plainer one runs, but not for a single picture or the look of one page;
- the founder has not answered for 30 minutes since the first call.

They may press this one button and nothing else in the panel: Rollback of `yulalab-web` **to the plainer version**, by its id, with the steps below. In row 6 too it is the
plainer version, not the full one, and not at all when the change was meant to change a legal text and the record names no new pair for it. The same button back to the full version, by its id, only when the
cause is known and gone and the founder still does not answer; else the plainer version stays. The window names a changed secret: confirm. Any other warning: do not
confirm. Rows 2 to 4, 7 and 9 wait for the founder. The founder is told at once: time, sign, both ids, and a secret that was named. After the 72 hours nobody
else presses: call again, change nothing.

## Do

1. **The id** of the version to go to, from the record of the day. Not at hand: each deploy carries its commit as text in the list, and the plainer commit is the one for which
   `git show <commit>:wrangler.production.jsonc` holds `"NEXT_PUBLIC_W8_EXPERIENCE": "0"`.
2. **On the phone to the founder, word for word** (the second person presses the same by themselves)**:** "Site bozuk, bir düğmeye basman gerekiyor. Cloudflare'i aç: Workers & Pages, yulalab-web, Deployments. Numarası `<first characters of the id>` ile başlayan
   satırı bul. Sağdaki üç noktaya bas, Rollback'i seç. Açıklamaya 'geri dönüş' yaz. Uyarı çıkarsa onaylamadan bana oku. Onayla ve 'bastım' de. Başka hiçbir şeye basma."
   Never "the previous one", always the id. Does the warning name a secret: confirm all the same, the founder enters today's value again afterwards. That makes a new id with the same commit: write it down as the version that runs.
3. **Check, three minutes after "bastım", or after the press of the second person, and not before** (until then the broken version may still give single answers, and the tool calls a 5xx red at once):
   `node scripts/verify-switch.mjs $H --expect-sha <all 40 characters of the commit of that version> --settle`. Exit 0 is good; exit 3 is row 5; exit 64 is a typing mistake; exit 1: run it
   once more, and if it stays, begin again at "Look" with the version that runs now. Then the home page on a computer and on a phone. "This page couldn't load", the bar with one button, or a menu that does not react: reload once. Still so after that: begin again at "Look".
   Same commit before and after: whoever pressed also reads out the id of the top row.
4. **Write down** time, sign, both ids. No other change until the cause is known. The way forward is the same step with the id of the full version, or of a new, proven repair; never the id that was broken.

With the deploy key of this Worker and `CLOUDFLARE_ACCOUNT_ID` in a shell of the founder the same is
`CLOUDFLARE_API_TOKEN="$CLOUDFLARE_PRODUCTION_API_TOKEN" pnpm exec wrangler rollback <id> --name yulalab-web --message "<why>"`; not tried yet, so at night the panel.

## What it is

The same site from the commit right before the full version, with two lines in `wrangler.production.jsonc`:
`"NEXT_PUBLIC_W8_EXPERIENCE": "0"` (no 3D opening) and `"NEXT_PUBLIC_JOURNEY_PAGES": "0"` (products list and text pages in the former look). The next commit takes
both back and is the full version. No code of its own; it is built, compared, listed, signed and proven like the full one ([`final-candidate.md`](final-candidate.md)),
deployed first, and then waits without visitors. It takes the place of the resting version of [`cut-over.md`](cut-over.md), step 1.

- **Told apart from outside:** `/version.json` and `/api/health` name the commit. By eye: its home page has no scene and is shorter.
- **The guard** lets only the word `"0"` through, only from the reviewed file, and refuses a build that does not agree with the file, either way
  (`scripts/cloudflare-profile.mjs`). On that commit `build-production` and the guard end with the words `PLAINER VERSION`: seen after the build of the full version, it is a stop.
  Seen only at the deploy, it is too late to stop it: go to the right version by id.
- **How long it stays usable:** Cloudflare keeps a version for 30 days, the 100 newest for longer, and lets only the 100 newest be put back
  ([versions](https://developers.cloudflare.com/workers/versions-and-deployments/), [limits](https://developers.cloudflare.com/workers/platform/limits/), read 2026-12-26). Each change of a setting or secret
  counts as one.
- **What comes back with it:** its own code, files, settings and bindings, as uploaded. A setting changed in the panel since is gone. Whether a
  secret changed since keeps today's value is not on [their page](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) (read 2026-12-26); the command asks before it goes on.

## What is in both, so that it does not help

| Fault | What is left |
|---|---|
| a wrong sentence, a legal text, a wrong link | a repair |
| the code of the Worker: `/api/health`, redirects, languages, headers, the closed forms | a repair. If only the Worker fails, pages that are ready files may still open |
| a page whose fault lies neither in the opening, nor in the new look of the products list and the text pages, nor in the way pictures are served (with the opening the Worker hands them out, without it they are ready files) | a repair |
| the account, the spending limit, the daily number of requests | rows 2 and 3 |
| name, name servers, certificate, a redirect rule of the zone | the founder in the panel; card [Domain or certificate](cards/domain-or-certificate.md) |
| Cloudflare itself | waiting. There is no second host |
| a file or package that both builds took from the same place | a repair |

A repair is a new commit with all steps of [`final-candidate.md`](final-candidate.md), the founder's signature included. How long that takes from
beginning to end was never measured; it is not a matter of minutes.

## Measured on 2026-12-26

Both versions built from one commit on one computer, run side by side on the Worker's own runtime, one front deciding which of them answers.

| What | Result |
|---|---|
| the two outputs | the same 482 addresses; 453 of them the same text and the same head (look and pictures were not compared). Other: the home page and the products list in 14 languages, and `/version.json`. The plainer home page shows less, and only one line that the full one does not show: the site's own title |
| build, guard and proof of the plainer commit as on the day, in a throwaway checkout | the guard misses only the signature; proof 17 rows, 0 failed |
| `verify-switch.mjs` with the commit | full 39 of 39, plainer 39 of 39; asked for the wrong commit, both rows that name it fail |
| a page is open, the version changes, a link is pressed | 84 of 84 good, full to plainer and plainer to full, desktop and phone width. Each link was a whole load, so it took the new version |
| the same while both versions answer in turn | 35 of 42 good, 7 say "This page couldn't load" |
| the page itself from one version, all its files from the other | 14 of 14 say "This page couldn't load"; after one reload 14 of 14 good |
| the same on 2026-12-27 with the page that loads itself again (`src/lib/page-files.ts`); two servers on one computer, not the Worker; Chromium, WebKit and Firefox, five pages, both directions | the other version answers alone from the second opening on: 30 of 30 loaded themselves again once and were whole. It stays mixed: 30 of 30 loaded themselves again once and then showed the bar with one button, never a third time. All files there: 30 of 30 stayed as they were |

So whoever opens a page in the seconds of the change sees it load once more, or that sentence, or the bar; this is so at every deploy, not only on the way back.
On the preview the older version answered steadily after 15 to 20 s, the newer one after about 10 s ([`cloudflare-rollback.md`](cloudflare-rollback.md)).

**Not proven:** the change on `yulalab-web` itself. It has to be tried there with `www`, once to the plainer version and once forward, before the root moves,
with step 3 after each and `H=https://www.yulalab.com`, because the root still answers from the old host then; date and seconds go into the record of the day. Without that trial the root does not move. The comparison above
was made before the texts of the move were in: it is made again on the real two commits (`/privacy` shows one paragraph only with the opening on, once the new notice is live).
`cut-over-check.mjs` says red to the plainer version, and that stays so ([`cut-over.md`](cut-over.md)): its checks
are the guard, the proof and `verify-switch.mjs`. Also not proven: whether the one-Worker key may do the
rollback (their page names deploying, not this), and the minutes of the clicks.
