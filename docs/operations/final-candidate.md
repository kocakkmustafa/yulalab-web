# The last commit (YL-084)

What is read, compared and signed on the commit that goes live. One command per step. Nothing here publishes anything, and
until the last commit is named every run is a rehearsal and says so. The day itself: [`cut-over.md`](cut-over.md), the build
and its deploy: [`production-profile.md`](production-profile.md).

## Before the last commit is named

- The founder's public key is in `scripts/ops/release-signers.txt` (section 3): done 2026-12-25.
- The acceptance table is read once more on the newest main and names that commit in its line "State of this table". The change that
  writes this down is the last commit: it holds the table, its review receipt and the tree pin, nothing else. It comes after both
  commits of step 1 of the day, has their switches, and is then the candidate that step speaks of.
- **YL-085 runs before the table is signed**, on the candidate itself: the tests tagged `@hardware-webgl` on a real graphics card, three raw
  speed runs with the 3D scene and the forms on, keyboard and languages. The order: both commits of step 1 of the day are on main,
  YL-085 runs on the second one, then the table is read and becomes the last commit. That one changes no file of the site, so the
  runs hold for it; if anything else has changed, they are taken again. The look on two phones needs an address: it is taken on the
  closed preview of the same site files, which has no forms; the forms on a phone follow on the live site.
- The **resting version** of that step is deployed too. For its commit, all steps are done in the same way, with a list and a
  signature of its own; so the key is named before it. Its reading list (step 3) runs without `--candidate`: open may be only the two
  form switches and the table that was read at another commit. Step 1 for it runs while it is the newest commit of main.

## The steps, in this order

`<commit>` is the full name of the last commit on main. All of it in a clean checkout of exactly that commit; files that
the steps write lie outside the checkout.

| # | Step | Who | Good when |
|---|---|---|---|
| 1 | **Two clean outputs.** Actions > "Two clean outputs of one commit" > Run workflow, on main while `<commit>` is its newest commit, or on a branch that points at it | Git manager | `SAME` in the job "The two outputs are the same" |
| 2 | **What GitHub knows.** `node scripts/ops/last-reading.mjs ask <commit>` prints the reading commands, for `<commit>` and the head it merged; they write `../github.json`. Run it where the local `origin/main` already holds `<commit>` | Git manager | the file exists |
| 3 | **The reading list.** `node scripts/ops/last-reading.mjs read <commit> --github ../github.json --items <task table> --candidate` | operator | `CANDIDATE · NOTHING OPEN`; what it counts "for later" is read by a person |
| 4 | **Build and list.** `node scripts/cloudflare-profile.mjs build-production`, then `node scripts/ops/release-list.mjs make ../release-<commit>.json` | operator | `LIST WRITTEN`, without the word rehearsal |
| 5 | **Signature** of that file, see below | founder | the same name with `.sig` exists |
| 6 | **Check, right before the deploy.** `node scripts/ops/release-list.mjs check ../release-<commit>.json --expect-sha <commit> --signature ../release-<commit>.json.sig` | operator | `SAME AND SIGNED` |
| 7 | **The deploy**, with the paths of both files in `YULA_RELEASE_LIST` and `YULA_RELEASE_SIGNATURE` ([`production-profile.md`](production-profile.md)). The guard asks the question of step 6 again and refuses the deploy without that answer | operator | the guard says `OK` |
| 8 | **The command of step 6 once more, right after the deploy**: what was handed over is still what was signed | operator | `SAME AND SIGNED` |

The signed output is the one that is deployed: after step 4 nothing is built again in that checkout, because each build draws
new names. If it was built again, steps 4 to 6 are done again. Any other answer is a stop. A new commit, however small, starts again at step 1. The list, the signature and the reading are
kept with the record of the day, outside this repository.

## 1. Two clean outputs (`scripts/ops/clean-builds.mjs`)

Two machines build the same commit from nothing, without a cache, exactly as `build-production` does. Then names, sizes and
SHA-256 of all files are compared, and the links. What may differ is a closed list in the script (`NAMED`):

| May differ | Cause | Why it stays |
|---|---|---|
| build id | Next draws one for each build | a fixed one is a change of `next.config.mjs`, and two builds of one commit with other switches would then share cached files |
| three preview keys, one key for server actions | Next draws them | they must be secret; made from the public commit, anyone could work them out |
| build time of the Worker (`.open-next/cloudflare/init.js`) | OpenNext writes it | it belongs to the tool |
| `builtAt` in `/version.json` | our own statement of the build time | it is meant to differ |

Each value is read at the one place where the build writes it, must have its known form, and is taken out before anything
leaves the machine. So no key lies in the files of the run, and the copy cannot be published. A value that is gone or looks
different makes the step red: then the list is out of date. Each run also puts three faults into one copy (one bit, one page
missing, one file more), and each must be found; this runs after a red comparison too, on files that are the same on both sides.

**One order (the first real pair, 2026-12-23).** The first two outputs differed in two files, by one swap: OpenNext asks for its list of
manifests with `await glob(...)`, which answers in the order in which its many reads happen to end, and then sorts by length only.
`patches/@opennextjs__cloudflare@1.21.1.patch` adds two lines that sort both lists where they are made; nothing is touched after
bundling, and the comparison accepts no other order. pnpm stops the install when the patch no longer fits or its version is no longer
the installed one; `tests/adapter-order.test.ts` runs the installed step with four orders of the listing. The steps beside it, read
one by one in `@opennextjs/cloudflare` 1.21.1 and `@opennextjs/aws` 4.3.1:

| Step | Lists files with | Reaches the output | Order |
|---|---|---|---|
| `load-manifest`, JSON manifests | `await glob` | yes | was free, **sorted by the patch** |
| `load-manifest`, client manifests | `await glob` | yes, twice (branches and shared variables) | was free, **sorted by the patch** |
| `turbopack`, packages outside the bundle | `readdirSync` | yes, one entry today | fixed: one read after the other |
| the copying of traced files, the list of routes and the page cache | `readdirSync` | yes: list of chunks, cache entries | fixed, same reason |
| `bundle-server`, trace files | `globSync` | only as a yes or no, while no page draws a picture with `@vercel/og` | fixed |
| `webpack-runtime` | `readdirSync` | not in this build (Turbopack) | sorted by itself |
| `populate-cache` | `globSync` | no: runs at the deploy, copies files | does not matter |
| `minimize-js`, in the shared package | `await fs.readdir` | not in this build: only with `minify` for the server function | was not looked at further |

A listing that waits for each read gives the names of a folder sorted; the test holds that too, and turns red when a new version of the
adapter lists files with parallel reads in any other step.

**What one green pair says.** That these two builds were the same, not that every pair will be. A difference that shows in half of all pairs is
missed by one pair in 1 of 2 cases, by five pairs in 1 of 32. A third machine per run costs a whole build and gives little, so a run
stays one pair; each run of the workflow is a new one, so its runs add up. What is deployed does not hang on this: it is the one signed output.

## 2. The file list (`scripts/ops/release-list.mjs`)

`make` writes every file of the output with size and SHA-256, every link, the commit, the build id, and the SHA-256 of
`wrangler.production.jsonc` and `pnpm-lock.yaml`. It refuses an output that `build-production` did not make here from this commit.
`check` shows every missing, additional or changed file by name. The deploy command copies the page cache to a second place inside the
output; that is accepted only as a complete and unchanged copy.

## 3. The signature

The list is what gets signed: one small text that fixes every file. Only the founder signs, on their own machine; the private
key is never in this repository, in GitHub or with an assistant. The public line is in `scripts/ops/release-signers.txt`
since 2026-12-25. **A named key opens nothing by itself: the guard refuses every production deploy until this key has signed the list of exactly
that output.** What the guard is not stands at the end of this page. That a signature of the founder's passes is seen for the first time on the day (step 6): no assistant can try it before.

Once, before the last commit is named (its line is a reviewed change of its own, in an earlier commit):

```bash
ssh-keygen -t ed25519 -f <key file> -C ""    # asks for a password: do not leave it empty; keep both in the password manager
cat <key file>.pub                         # only this line is given to the operator
```

In `release-signers.txt` it becomes `yula-lab-release namespaces="yulalab-release" ssh-ed25519 <key>`. A hardware key works too
(`-t ed25519-sk`); it then also needs a touch for each signature.

For each list, after comparing its SHA-256 with the one the operator read out (`shasum -a 256 release-<commit>.json`):

```bash
ssh-keygen -Y sign -f <key file> -n yulalab-release release-<commit>.json    # writes the .sig beside it
```

A lost or seen key: its line is replaced by a reviewed change, which is a new last commit. A key that somebody else may have had also means a
new deploy token at once: the guard reads the signers of the commit that is checked out, so older commits still name the old key, and a
signature has no end date.

**Why not GitHub's attestation?** It signs that a workflow of this repository built a file. Here the output that goes live
is built on the operator's machine, because the guard refuses every automatic job; the workflow would need write access, which no
workflow of the checks has; and it is the workflow's signature, not the founder's. `ssh-keygen` is part of macOS and Ubuntu, needs no
account, no network and no new package, and the act stays the founder's.

## 4. The reading list (`scripts/ops/last-reading.mjs`)

| Part | Read from | Open when |
|---|---|---|
| Gates | the file of step 2: every job of `ci.yml` and `clean-builds.yml`, and the checks GitHub requires | the newest run is not completed, its newest attempt is not `success`, or the job is not in that run; earlier attempts are shown. The check of the pull request title (`deploy-gate`, the only job that runs on one event alone) has no meaning on main and is skipped there: it must be green in the newest run of the head that was merged |
| Conditions | the task table (kept outside this repository) and [`acceptance-2.0.md`](acceptance-2.0.md) | a task has an open part; a row is anything but `met` or `met (evidence)`; the table was read at another commit, and more than the table has changed since; the table has more or fewer rows than the tool knows (`ROWS`) |
| Named on the last page | the task table: YL-095, YL-096, YL-097, YL-103 and YL-109 (`NAMED_OPEN`), whose events come weeks after the move | never while they are only open: each is printed by its name and counted "for later", and stands on the page the founder signs after the 72 hours. A closed one is said too. Missing, twice in the table or not given: open or `NOT READ` |
| Switches | `wrangler.production.jsonc`, the build, the switches in the code, the sheet of the panels, the signing key | the state differs from [`cut-over.md`](cut-over.md); no key is named |
| Exceptions | `docs/security/components.json` | no end date, or it has passed |
| Receipts | `.github/ci/reviewed` and its history | the file is newer than its receipt, or the hash was renewed after the last change of the reason |

What was not given is `NOT READ`, and `NOT READ` is never good. The panels are the one exception: their settings are entered on the
day itself, so without `--sheet` they are counted "for later" and read in step 5 of the day (`cut-over-check.mjs check`). With a
sheet they are read here. Rows that can only be read after the signature or the move are counted
apart and do not hold the candidate back. The state of a job and the words in the tables are taken as they stand: the command does not
judge whether a "met" is true. It shows every met row with its evidence, and those are read by a person before the signature.

**The first move** ([`cut-over.md`](cut-over.md)) is read with `--first-move` beside `--candidate`; good is `FIRST MOVE · NOTHING OPEN`. The commit that
writes the day of the move comes first; the table is read on it and follows as the last commit, both on that day. Gates, tasks, exceptions, receipts and the signature are asked as for the full version. The
switches are compared with the states of the first move. Of the table, the rows in `FIRST_MOVE_ROWS` are `not asked`, each with
its reason: what needs a form, the database or mail, and three rows that belong to 2.0 as a whole (the corrections of the
published texts, the sign-off on its last page, the monthly look at competitors). All others hold
the first move too. One row, 1,000 visitors at once, is `not asked` only while it says itself that nothing but the forms and the mail run
is left of it (`FIRST_MOVE_PARTS`); with other words it is open. A left out row that is met stays met, and a name the table does not have is open. A reading of
the first move says nothing about the full version: that one is read again, whole.

## Not proven here

- That nothing changes between the guard's answer and the upload a moment later: the guard refuses an unsigned output, but step 8 is done by
  a person. And the guard is a rule of this checkout, not a lock: who holds the token and works around the checkout is stopped by nothing here.
- That a Mac and GitHub's Linux machine make the same output. The comparison is Linux with Linux; what goes live is what the
  signed list says, built on the operator's machine.
- That wrangler's bundle, made while uploading, is the same twice. The list covers the built files;
  wrangler's small entry file and what it takes in (`scripts/cloudflare-worker.mjs`) are fixed by the commit and the clean
  checkout. What is live is read by [`health-and-version.md`](health-and-version.md) and step 7 of the day.
- That the tools themselves (Node, Next, OpenNext) are honest: both copies use the same pinned ones.
