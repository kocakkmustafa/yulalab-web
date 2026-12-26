# Card: site down

For the site on Cloudflare (Worker `yulalab-web`). **From the first move until the forms open: [`plainer-version.md`](../plainer-version.md) instead of this card.**

## You see

No page opens, or every page is an error, for more than two minutes and from two networks (for example a phone without wifi).

## First look

```
H=https://yulalab.com
curl -sS -o /dev/null -w '%{http_code}\n' $H/de
curl -sS -i $H/api/health
curl -sS $H/version.json
```

`/version.json` is a ready file, so it can answer while every page fails; `/api/health` is answered by the running code and touches no database.
**Write down the `sha` of `/version.json` now:** it is the commit that is running, and after a rollback it is another one. Is only a page
broken, open it with `curl -sS -i` to read the error number.

| Answer | Meaning | Go to |
|---|---|---|
| no connection, name not found, certificate error | the way to the site is broken, not the site | card [Domain or certificate](domain-or-certificate.md) |
| pages 200, `/api/health` 200, only forms fail | the database | card [Database away](database-away.md) |
| `1103` in the body, whatever the status is | almost always a spending limit, not the code: no rollback | card [Spending limit](spending-limit.md) |
| 5xx without `1103` in the body, or a page with `Error 1101` | the code throws an error | Do, A |
| `Error 1102` | the code used more processor time than allowed | Do, A |
| `Error 1027` | the free number of requests for today is used up | Do, B |
| 5xx without `1103`, but the list of A, step 1, shows no change since the site was last well | maybe the provider | Do, C |

## Do

**A. The code fails.** Almost always the newest version is the reason.

1. Which version answers, and since when: `pnpm exec wrangler deployments list --name yulalab-web`. The newest is the one with the
   latest `Created`, at the end of the list. Write down its version id and time.
2. The reason: `pnpm exec wrangler tail yulalab-web --format pretty --status error` in a second shell for one minute (end it with Ctrl-C), while you
   open a page in the first. Write down the kind of error.
3. When was the site last well? Ask who reported it, or look at the last good run of the alarm. The version to go back to is the one that was
   serving **at that time**: the last row of the list with an earlier `Created`. Not simply "the previous one": each change in the panel
   makes a version of its own, with the same broken code. Look at it first: `pnpm exec wrangler versions view <id> --name yulalab-web` shows
   its message (a deploy writes its commit there) and its settings.
4. `pnpm exec wrangler rollback <id> --name yulalab-web --message "site down, back to <id>"`
5. A rollback also takes back every change made in the panel after that version. Compare the settings of both versions; a changed secret
   does not show. Names `wrangler rollback` changed secrets, or was one changed since: the founder enters today's values again in the panel; a value that
   had leaked must be refused afterwards (card [Key leaked](key-leaked.md), T1). Ask who made each later row of the list what it was, and enter it again if it was wanted.
6. Repeat the first look. Still broken with a version that was good before: the reason is not the code. Go to C.

**B. Requests used up.** The count starts again at 00:00 UTC. More requests cost money: ask the founder. Until then nothing else helps; do not deploy.

**C. The provider.** Open `https://www.cloudflarestatus.com`. If it names Workers or the network: wait, look every 15 minutes, change nothing.

## Stop when

- a rollback did not help: do not try a third version. Tell the founder with your notes.
- the version to go back to has other form switches (`LEADS_ENABLED`, `STUDIO_ENABLED` in `versions view`) than the one that serves now: a form
  that was closed on purpose would open again. Ask the founder; is nobody there, go back and close the form in the panel at once.
- the broken version came with a change of the database (`git diff --stat <good sha> <bad sha> -- db/migrations` prints a file): older code may not fit it, and the forms would fail. Go back, close
  the forms in the panel at once and ask the founder.
- somebody proposes the old host: only with the founder's word ([`cut-over.md`](../cut-over.md), "Stop and way back").

## Done when

- `$H/de` and `$H/api/health` answer 200 twice, five minutes apart.
- `node scripts/verify-switch.mjs $H` ends with exit 0 (a version from before 2026-12-25: with `--turkish-root`).
- The version that serves and the broken one are written down in the note of the incident.
- The broken change is taken back in `main` in the same hour, or the next deploy brings it again: `git revert <sha you wrote down>` on a branch of
  its own (`git log` shows whether more than one commit came with it), then a pull request. You can do this during the five minutes.

## Only the founder

More requests for money; the way back to the old host; the login for `wrangler` if this machine has none.
