# Card: wrong deploy

For the site on Cloudflare (Worker `yulalab-web`). `H` below is the address of the site, `https://yulalab.com`.

## You see

The site opens, but since the last deploy or the last change in the panel something is wrong: an old or missing page, a wrong text, a form that
is open or closed against the plan, a missing header.

## First look

1. `curl -sS H/version.json` and `curl -sS H/api/health`: both name the commit (`sha`) that is running.
2. `node scripts/verify-switch.mjs H --expect-sha <commit that should run>` prints one row per address and marks what differs.
3. `pnpm exec wrangler deployments list --name yulalab-web`: time and version id of each change; the last row is the newest.
4. For the newest versions: `pnpm exec wrangler versions view <id> --name yulalab-web`: message, source and settings.

| You find | Do |
|---|---|
| the `sha` is not the commit that should run | A |
| the `sha` is right, but a setting differs from `wrangler.production.jsonc` | B |
| both right, the content is wrong | A, then repair the commit |

## Do

**A. Back to the last good version.**

1. Find its id. It is the newest version that carries the good commit **and** the settings that belong on the site today. A change in the panel makes a version of its own,
   so the row just before the bad one can be a wrong one too. Read each candidate with `versions view` before you take it.
2. `pnpm exec wrangler rollback <id> --name yulalab-web --message "wrong deploy, back to <id>"`. Never without an id.
3. The version comes back with its own code and its own settings, not with today's.
4. In the same hour take the bad change back in the repository (`git revert`, pull request). The next deploy would bring it again.

**B. Only a setting is wrong.**

1. Compare the settings of the running version with the block `vars` in `wrangler.production.jsonc`.
2. Panel: Workers & Pages > `yulalab-web` > Settings > Variables and Secrets: enter the value of the file. It works without a build.
3. If the file is the one that is wrong, change it in the same hour: a deploy writes the values of the file.

## Stop when

- the bad version came with a change of the database. Older code may not fit the changed database: the forms would fail. Close the forms in the panel
  (`LEADS_ENABLED`=`0`, `STUDIO_ENABLED`=`false`) and ask the founder.
- no version has both the good commit and the right settings: go back to the good commit, then do B at once.
- a form would open that was closed on purpose: do not take that version.

## Done when

- `node scripts/verify-switch.mjs H --expect-sha <good commit>` ends with exit 0.
- `/version.json` and `/api/health` name the same, good commit.
- The settings of the running version are those of the file.
- The bad change is taken back in `main`, and its number and the two version ids are written down.

## Only the founder

The word to open a form, the deletion or a counter; the way back to the old host; the login for `wrangler`.
