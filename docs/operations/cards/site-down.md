# Card: site down

For the site on Cloudflare (Worker `yulalab-web`). `H` below is the address of the site, `https://yulalab.com`.

## You see

No page opens, or every page is an error, for more than two minutes and from two networks (for example a phone without wifi).

## First look

```
curl -sS -o /dev/null -w '%{http_code}\n' H/en
curl -sS -i H/api/health
curl -sS H/version.json
```

`/version.json` and most pages are ready files; `/api/health` is answered by the running code and touches no database.

| Answer | Meaning | Go to |
|---|---|---|
| no connection, name not found, certificate error | the way to the site is broken, not the site | card "Domain or certificate" |
| pages 200, `/api/health` 200, only forms fail | the database | card "Database away" |
| 5xx, or a page with `Error 1101` | the code throws an error | Do, A |
| `Error 1102` | the code used more processor time than allowed | Do, A |
| `Error 1027` | the free number of requests for today is used up | Do, B |
| 5xx everywhere, and nothing was changed for a day | maybe the provider | Do, C |

## Do

**A. The code fails.** Almost always the newest version is the reason.

1. Which version answers, and since when: `pnpm exec wrangler deployments list --name yulalab-web`. The newest row is the last one. Write down
   its version id and time.
2. The reason, for one minute while you open a page: `pnpm exec wrangler tail yulalab-web --format pretty --status error`. Write down the kind of error.
3. Did the trouble begin with that row? Then go back to the last version that was good **by its id**. Look at a candidate first:
   `pnpm exec wrangler versions view <id> --name yulalab-web` shows its message and its settings. Take the newest one that was serving while the
   site was well. Not simply "the previous one": each change in the panel makes a version of its own.
4. `pnpm exec wrangler rollback <id> --name yulalab-web --message "site down, back to <id>"`
5. Repeat the first look. Still broken with a version that was good before: the reason is not the code. Go to C.

**B. Requests used up.** The count starts again at 00:00 UTC. More requests cost money: ask the founder. Until then nothing else helps; do not deploy.

**C. The provider.** Open `https://www.cloudflarestatus.com`. If it names Workers or the network: wait, look every 15 minutes, change nothing.

## Stop when

- a rollback did not help: do not try a third version. Tell the founder with your notes.
- the version to go back to has other form switches than today (`LEADS_ENABLED`, `STUDIO_ENABLED` in `versions view`): a form that was closed
  on purpose would open again. Take an older or newer one, or ask the founder.
- somebody proposes the old host: only with the founder's word ([`cut-over.md`](../cut-over.md), "Stop and way back").

## Done when

- `H/en` and `H/api/health` answer 200 twice, five minutes apart.
- `node scripts/verify-switch.mjs H` ends with exit 0.
- The version that serves and the broken one are written down, and the broken change is taken back in `main` in the same hour. Otherwise the next deploy brings
  it back.

## Only the founder

More requests for money; the way back to the old host; the login for `wrangler` if this machine has none.
