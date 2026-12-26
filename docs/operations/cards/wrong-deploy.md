# Card: wrong deploy

For the site on Cloudflare (Worker `yulalab-web`). **From the first move until the forms open, for a page that is broken: [`plainer-version.md`](../plainer-version.md);** this card for a wrong
setting or an unplanned deploy. First of all in the shell: `H=https://yulalab.com`

## You see

The site opens, but since the last deploy or the last change in the panel something is wrong: an old or missing page, a wrong text, a form that
is open or closed against the plan, a missing header.

## First look

0. Changed less than three minutes ago? For about two minutes after a change single addresses may still answer from the old build.
   `node scripts/verify-switch.mjs $H --expect-sha <commit that should run> --settle` waits for that and then decides. Do not go back for one
   old page before it does; an error 5xx or another site it reports at once. Exit 3 is "not decided": this network still gets the old host
   after a move; ask from another one, do not go back.
1. `curl -sS $H/version.json` and `curl -sS $H/api/health`: both name the commit (`sha`) that is running. Write it down. The commit that
   should run is the one of the last deploy everybody was content with: ask, or read the messages in step 3.
2. `node scripts/verify-switch.mjs $H --expect-sha <commit that should run>` prints one row per address and marks what differs.
3. `pnpm exec wrangler deployments list --name yulalab-web`: time and version id of each change; the one with the latest `Created`, at
   the end of the list, is running.
4. For the newest versions: `pnpm exec wrangler versions view <id> --name yulalab-web`: message, source and settings.

| You find | Do |
|---|---|
| the `sha` is not the commit that should run | A |
| the `sha` is right, but a setting differs from `wrangler.production.jsonc` | B |
| both are wrong | A, then B |
| both right, the content is wrong | A, then repair the commit |

## Do

**A. Back to the last good version.**

1. Find its id. It is the newest version that carries the good commit **and** the settings that belong on the site today: those of the file
   `wrangler.production.jsonc`. Read each candidate with `versions view` before you take it. A change in the panel makes a version of its own, with
   the code of the row before it, so the row just before the bad one can be a wrong one too. The commit: a deploy writes it into
   the message of its version. No commit there: compare `Created` with the times in `git log`, and read `/version.json` after step 2.
   No version has both: take the good commit, then do B at once.
2. `pnpm exec wrangler rollback <id> --name yulalab-web --message "wrong deploy, back to <id>"`. Never without an id.
3. The version comes back with its own code and its own settings, not with today's: do step 1 of B now. A secret that was changed since
   does not show there: the founder enters today's value again in the panel; one that had leaked must be refused afterwards (card [Key leaked](key-leaked.md), T1).
   A link in a verification mail is sealed with the key of the site (`DATA_REQUEST_TOKEN_...`): with an older key it answers "could not verify" until today's is entered.
   A version older than YL-092 takes no such link at all: with the forms open, do not go back behind it, but take the newest version after it.
4. In the same hour take the bad change back in the repository: `git revert <bad sha>` on a branch of its own, then a pull request. The next
   deploy would bring it again. The site need not be deployed for it.

**B. Only a setting is wrong.**

1. Compare the settings of the running version (`versions view`) with the block `vars` in `wrangler.production.jsonc`. One that the site lacks
   is a difference too. One that only the site has was entered in the panel: leave it and ask.
2. Panel: Workers & Pages > `yulalab-web` > Settings > Variables and Secrets: enter the value of the file, all of
   them before you press Deploy once. It works without a build.
3. If the file is the one that is wrong, change it in the same hour: a deploy writes the values of the file.

## Stop when

- the bad version came with a change of the database (`git diff --stat <good sha> <bad sha> -- db/migrations` prints a file). Older code may not fit the changed database: the forms would fail. Close the forms in the panel
  (`LEADS_ENABLED`=`0`, `STUDIO_ENABLED`=`false`) and ask the founder.
- a form would open: a row in the list closed it (`LEADS_ENABLED`, `STUDIO_ENABLED`), and the file says open. Only the founder knows whether that was on
  purpose. Until the founder answers it stays closed: after the rollback enter the closed value in the panel.

## Done when

- `node scripts/verify-switch.mjs $H --expect-sha <good commit> --settle` ends with exit 0 (a good commit from before 2026-12-25: with `--turkish-root`).
- `/version.json` and `/api/health` name the same, good commit.
- The settings of the running version are those of the file.
- The bad change is taken back in `main`. In the note of the incident stand: the pull request, the bad version id and the id that runs now.

## Only the founder

The word to open a form, the deletion or a counter; the way back to the old host; the login for `wrangler`.
