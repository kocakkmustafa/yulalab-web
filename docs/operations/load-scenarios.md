# Load and failure scenarios

What the site must hold under load and when a part of it fails (roadmap 6.2), as scenarios a tool can run and judge.
Everything is in `scripts/ops/load/`; the scenarios themselves are data in `scenarios.ts`.

## The tool

Node's own `http` with a small driver, no new dependency. `ab` and `curl` were there already, but they cannot give every
visitor an own page, language, address and proof of work, nor compare the receipts with the rows in the database. A load
tool such as k6 or autocannon would be a new dependency and would still leave the second half to be written.

| File | Does |
|---|---|
| `scenarios.ts` | start, steps, rate, length, limits, what is counted, when to stop |
| `target.ts` | refuses every address but this computer, and for a trial on the host every Worker but the trial's own |
| `stand.ts`, `local-only.cjs` | throwaway PostgreSQL with all migrations and the real roles, the two pretended mail senders of the [opening rehearsal](opening-rehearsal.md), a wire to the database that can be slowed or cut, the built site in a process that cannot leave the computer |
| `driver.ts` | visitors, reads, submissions; one line per request |
| `evaluate.ts` | the verdict from a raw report: no clock, no file, no network |
| `run.ts` | one scenario from start to report |
| `compare.ts` | one scenario against two builds on one computer, in turns, and the rule for "slower" |
| `trial.ts`, `trial-database.ts`, `trial-worker.ts` | `mixed` against a Worker on the host; its database, only read; its folder, ready for a person to deploy (["On the host"](#on-the-host)) |

**It cannot reach a wrong target.** The command has no option for an address: it starts the site itself and speaks only to
a port that process says it holds. The driver takes `http` on this computer; another address would need its exact name in
`TEST_TARGETS` (empty), and our own site, its preview, the Links page and the providers are refused even there. The site's process cannot open a
connection to another computer, and the addresses of both mail senders are answered by the pretended ones. The sender is the one of the build (`src/data/mail-provider-switch.ts`); both are set up, and a run in which the other one is asked is red. An attempt to leave stops the
run. It takes no settings from the shell or from a file; next to an `.env` file it does not start.

**Everything it sends is made up:** addresses `load-<run>-<n>@example.invalid`, visitors from 198.18.0.0/15 (set aside for
load tests), a text that begins with `LOAD TEST`.

## The scenarios

| Scenario | Roadmap row | What happens | Red when |
|---|---|---|---|
| `showcase` | Vitrin | 50, 250, 1,000, then 1,100 visitors, 14 languages; 15 minutes constant, 5 minutes quiet | unwanted errors 0.5 % or more; one wrong legal or support page; the memory does not return |
| `mixed` | Karma | 1,100 people: 990 on ready pages, 88 on dynamic reads, 22 writers; 5 minutes constant. Five times 22 submissions leave at the same moment | p95 of pages or dynamic reads over 500 ms, of submissions over 1 s; not exactly one record per submission |
| `capacity` | İşlem kapasitesi | 1,000 reads at the same moment, three times; then one person with several products, many people with one, repeated clicks, more messages than the site takes in a day | another number than 122 accepted and 30 refused; a refused one stored; a click stored twice |
| `db-slow` | Arıza | every packet to the database waits 60 ms | see below |
| `db-away` | Arıza | the database refuses and cuts every connection | see below |
| `submit-timeout` | Arıza | the database keeps the row, the answer never comes | see below |
| `counter-away` | Arıza | the request counter cannot be read | see below; the forms must close |
| `mail-slow`, `mail-503` | Arıza | the provider answers after 3 seconds, or with 503 | see below |
| `mail-limit` | Arıza | the provider says that its limit of the day is reached: Google 403, SendGrid and Amazon 429 | a mail leaves during the fault, or a waiting one loses an attempt; then as below |
| `quota-day` | Arıza | our own quota of the day is on (YL-062, 20 mails) and 50 people write | somebody is refused; a mail over the quota; a place unused; no summary, or two; more single notes than their 40 %; a mail gone from the queue unsent; a red mail run |
| `quota-used-up` | Arıza | the month's mails are used up | a data request is accepted although its mail cannot leave; any mail leaves |
| `one-address` | Arıza | 40 messages from one address in 4 seconds | another number than 3 accepted |

In the `Arıza` rows 60 visitors read while 30 people submit during the fault. The fault ends, every person without a
receipt sends the same text again. Red: a receipt without a record or for another one, a submission stored twice, a person
without an answer at the end, a mail lost, sent twice or still waiting, one wrong legal or support page. Red as well when the
fault did not show: no receipt may be given while the database or the counter is away, `submit-timeout` must have lost
answers of both forms, a mail fault must not close the forms.

**A 503 is not the same from every sender.** SendGrid's says "not taken", so the mail waits. Google's and Amazon's leave it open: a proof
mail goes again by itself after a quarter of an hour, a note is held until a person has looked. In `mail-503` with Google or Amazon the
tool therefore lets the quarter of an hour pass and releases a held note, if there is one, with the statement of
[`mail-recovery.md`](mail-recovery.md) (proof mails go first, so here often none is held; the opening rehearsal always has one); then the same limits count, no mail lost, twice, waiting or open. It is red when no mail
was left open. A mail left open after the fault is red, and so is one in every other scenario.

**`quota-day` counts a day in UTC** and does not start in its last hour. It is one of the last: start `all` before 20:00 UTC.
In `capacity` one person sends two data requests; a mail of Google or Amazon names only the person, so the report of that scenario can
show one of the two as twice and the other as lost. Its verdict does not use the mails.

Every scenario stops when the free memory falls below 45 %, when the site's process ends, or when more than 5 % of the
answers in 30 seconds were unwanted errors (not while a fault is on).

### What is ours, not the roadmap's

- **Memory returns** has no number in 6.2. We read it as: in use after the quiet time at most 1.2 times what was in use
  after the warm-up, both after a clean-up by the runtime.
- **Shares** of pages, languages and devices are assumptions; there is no measurement of real visitors behind them.
- **Below 100 successful answers** a 95th percentile is not accepted.
- **"Successful reads"** are pages and dynamic reads, each judged by itself.
- **The 22 writers** press "send" together once a minute, not without pause: the site takes 120 messages a day.
- A 429 is never a success. It is an unwanted error everywhere but in the submissions of `capacity` and `one-address`.
- **"Right legal page"** means: in its language, naming itself as this very page, and word for word the same before and
  under load. Which words are right is held by the tests of the legal texts.
- **Dynamic calls apart:** a page that was not ready is red, one is enough; dynamic reads are a class of their own. Next's
  `x-nextjs-cache` decides: only `HIT` is ready. The warm-up counts too, because a page that was not built is kept after its
  first visit and looks ready from then on. The report names address and answer (`raw.pages.which`), the `.csv` every page.
  `x-nextjs-prerender` is no proof: it stays on a page rendered this moment, and a ready one carries it twice.
- Every class is judged alone, so that many good pages do not hide a broken form.
- Memory is JavaScript memory and buffers; what the system gives the whole process is reported beside it, not judged.

### What other tests prove

- The text a person typed stays in the form after an error, with a way to try again and an address to write to:
  `tests/client-forms.test.tsx`, `tests/lead-form.test.tsx`.
- **Backup too old:** pages and forms never read the backup, so there is nothing to put under load. Its age is watched by
  `scripts/ops/job-heartbeat.mjs` ([job-alarms.md](job-alarms.md)).

## The verdict

`passed`: every limit was measured and met. `failed`: a limit was missed, a part is missing, or the run was stopped.
`not judged`: the computer was busy (load 10 or more, free memory 60 % or less), the tool itself was late by more than
50 ms, or it was a rehearsal. A red time on such a computer is no finding; a wrong record is one everywhere.

The raw report (`.json`) holds p50, p95 and p99 per class of request, errors by kind, records expected and found, mails,
database times, waits for a connection, the mail queue, memory and the computer it ran on. The `.csv` beside it holds every
request. A report never goes into this repository.

## Two commits on one machine

The machines a job gets are not alike, so one run of the new commit against one of the old on another day decides nothing.
`compare.ts` runs one scenario against both on the same computer, in turns: old first, then new first, and so on, five
rounds. The new commit's tool measures both; the old
commit gets it after its build, whose type check would not know all it names. Before every run it takes a reference figure of the empty machine:
fixed work on one core, on all cores at once, and small writes that wait for the disk. The processor's name and these
figures stand in the result.

Compared are the median and the 95th percentile of pages, reads and submissions, new minus old of the same round. A
difference counts from 20 % of the old state's median on, and from a tenth of the limit (95th percentile) or a twentieth of
it (median) on.

| Says | When |
|---|---|
| `slower` | for one figure the median difference counts, and the new commit was behind in every round but at most one of five; three rounds are enough |
| `not slower` | for every figure, all of these: five rounds or more; the difference counts in no round; the rounds of one commit lie no further apart than what counts; the old commit keeps its limit on this machine; the new commit is not behind again and again by half of what counts or more |
| `not decided` | everything else, with the reason beside each figure. Also, whatever the times say: a run was stopped, shortened with `--scale` or left no time, or the tool itself was late; the old commit's 95th percentile is over twice its limit; the computer was not quiet (load 2 or more) before a run; or the empty machine was not the same before the two runs of a round (15 % on the cores; one and a half times, and half a millisecond, on the disk) |
| `wrong` | the new commit lost, doubled or left out something, whatever its times are |

**"Not slower" is a claim and needs its own proof.** The first rule gave it away: three rounds, half of the runs hidden behind
a median. A commit 19 % slower every time got it, one that took ten times as long in one round of three, and one whose
opponent ran on a slower disk. Three rounds in which nothing is seen say little: were the commit slower by just what counts,
all three would still stay below it in one case of eight; five in one of thirty-two. "Not decided" is no finding against a
commit. It says that these runs do not carry the sentence.

It also says how far the claim goes: up to what counts, no further. On a fast page of 10 ms that is 25 ms more. A computer
that is busy during a run and quiet before it is seen only through the spread of the rounds.

Only `not slower` is green. The limits above stay what they are and are shown for every run; a comparison does not replace them.

By hand: the job below with `old_commit`, one name in `scenarios` and `rounds`. On a computer with two built checkouts, the
new `scripts/ops/load/` copied into the old one after its build: `pnpm exec tsx scripts/ops/load/compare.ts mixed --old <dir> --new <dir> --out <dir> --worker`.
The runs of an earlier comparison by the rule of today: `pnpm exec tsx scripts/ops/load/compare.ts mixed --again <mixed-compared.json>`.

**A site that does not start** ends the run within 100 seconds. The tool then says what it waited for (the copy of the build,
wrangler, the inspector of the runtime, the port, a good answer) and shows the last words of the site.

## Running it

By hand on GitHub: **Actions > Load and failure scenarios of one commit** (`load-scenarios.yml`), with the full commit,
`all`, and the `sender`: `commit` (what that commit says), `google` or `sendgrid` (Amazon, `ses`, only on a computer, below). The job builds that commit and runs the scenarios in a network namespace that has nothing but loopback. It never
starts by itself. `runtime` says where the site runs: `node` (`next start`) or `worker` (the Worker build in the Workers runtime,
`--worker` of the command below; how: ["As the Worker"](opening-rehearsal.md#as-the-worker)).

On a computer with PostgreSQL's `initdb` and `pg_ctl` in the path, after `NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build`
(another sender: `pnpm exec tsx scripts/ops/rehearsal/run.ts sender google` before the build, `sender ses` for Amazon, `sender sendgrid` puts it back):

```bash
pnpm exec tsx scripts/ops/load/run.ts list
pnpm exec tsx scripts/ops/load/run.ts mixed --scale 0.05 --out <directory outside the repository>   # rehearsal
pnpm exec tsx scripts/ops/load/run.ts mixed --out <directory outside the repository>
```

One at a time, on a quiet computer. macOS holds only 128 waiting connections: many visitors who arrive in the same second
can get `connection` errors there that are the computer's, not the site's. `tests/load-dry-run.test.ts` runs a handful of requests through the same parts on every
change, and `tests/load-walk.test.ts` walks `mail-503` with every sender and `quota-day` with Google from start to verdict: faster,
with four visitors, on made-up pages. The other scenarios, `mail-limit` with any sender and `quota-day` with SendGrid
among them, run as a whole only by hand.

## What this cannot say

Site, tool and database share one computer. It shows what our code does: right records, right receipts, no lost or double
mail, what happens in a failure. It does not show the limits of the later host: processor time and memory per request,
parallel requests, connections to a database in another place, the network, the cache in front of the pages, the plan's
quotas. The visitors fetch pages, scripts and styles, not pictures, fonts or the pages a browser fetches ahead. **These stay open for YL-039.**

## On the host

`trial.ts` runs `mixed` against a Worker that a person has deployed for it, with an empty database of its own, and gives the verdict with the limits of
today: what was accepted is in the database, what was refused is not, nothing is there twice, the times hold. `tests/load-trial-db.test.ts` plays it on one
computer with the site's real form handlers, one test for each guard. **Never tried: the real host and a real Hyperdrive.**

**What it refuses, before the first form is sent:**

| Refused | How |
|---|---|
| any Worker but `yulalab-web-load.<account>.workers.dev`: the site, its preview, their single versions, the Links page | the one name in `TEST_TARGETS`, exactly one; it stands there only on a branch that never goes to main |
| a database that was not made for this | the mark `yulalab load trial: made-up people only, will be deleted`, written on it by a person; without it nothing else is asked |
| a database with a row of anybody, with a table of somebody else, or without our tables | every table is counted, at the start and again right before the first form. Only the ledgers of the migrations and the one row of the mail lease may be there |
| a database whose schema is not called `load_trial_...` | the site asks its database for the schema on every connection. A Worker bound to the real one by mistake therefore reaches nothing, and no form is sent |
| a Worker built from another commit than the one named with `--commit` | asked first of all; otherwise the version before would be judged when a deploy did not arrive |
| a login that may change anything | rights, ownership and memberships are read; the backup access is the right one |
| a login that does not see every row | an error, not "empty" |

Then one message and one data request go out. Both must be found, alone, in the database that is read: a Worker bound to another database gets these two
and nothing more. At the end every row that is not of this run, every other table with a row and every mail that was tried is red.

**It never changes the database.** Every question runs in a transaction the server holds to reading. It empties, drops and migrates nothing: a person does.

**The address of the database** comes from `LOAD_TRIAL_DATABASE_URL` at the run. There is no option for it. It is not printed, an error of the database is
given on as name and code only, and it is taken out of every report before the report is written. Behind the question mark only `sslmode=require`, `verify-ca` or
`verify-full` is taken; the certificate is checked in any case. An authority of the provider's own: `NODE_EXTRA_CA_CERTS=<its file>` in front of the command.
Type it so that it does not stay in the history of the shell, and take it away afterwards (`unset LOAD_TRIAL_DATABASE_URL`):

```bash
read -rs LOAD_TRIAL_DATABASE_URL && export LOAD_TRIAL_DATABASE_URL
```

### What is different from the day

- All visitors come from one computer, and the host says so. The limit of 30 a minute for one address stays on in the site, so all of them together open at
  most six unknown links a minute; the other reads are the health answer and the confirmation page. Nobody solves a proof of work, and the counter of
  requests in the database is off.
- These links are the only reads that ask the database, about 36 in a round where `mixed` asks some 700. The time of all reads would hide a slow one among
  them, so they have a check of their own: at least 20 answered, p95 at most 500 ms.
- The way from this computer to the host is inside every time.
- No mail leaves and no mail run comes: the Worker has no login for mails and no secret for the run. Memory and times of single statements are not seen.

### The steps

Every round needs an empty database: three rounds in one would be more than the 120 messages the site takes in a day.

1. **Database.** A new one, in the region of the Worker, its schema called `load_trial_<something>`, with these steps of [`empty-target-accesses.md`](empty-target-accesses.md): `roles`, `tables`,
   `plan-access`, `desk-access`, `password-plan`, `state`, `rights`, `password-form`, `role-paths`, `rights-with-paths`, `backup-access`, `password-backup`,
   `rights-with-paths-and-backup`. Not `completion-key` and not `first-row`: both leave a row. Then the mark, as the admin:

   ```sql
   COMMENT ON DATABASE <name> IS 'yulalab load trial: made-up people only, will be deleted';
   ```

2. **Hyperdrive.** One configuration for the form login, as in [`database-connections.md`](database-connections.md), "Through Hyperdrive": caching off,
   `verify-full`, limit 15.
3. **Build** of the commit to be judged, in a clean checkout without an `.env` file. The build has to know its commit, or no form is sent.

   ```bash
   export YULA_BUILD_SHA="$(git rev-parse HEAD)" NEXT_PUBLIC_W8_EXPERIENCE=1 NEXT_PUBLIC_JOURNEY_PAGES=1
   pnpm exec opennextjs-cloudflare build
   node scripts/cloudflare-static-config.mjs --out .open-next/assets --static-pages .next/server/app --root-pages
   node scripts/cloudflare-late-server.mjs split production
   pnpm exec tsx scripts/ops/load/trial-worker.ts <new folder> --hyperdrive <id> --database <name> --schema <name> --intake-role <name> --region aws:eu-central-1
   ```

   `--region` only while the production profile names no place; the command says so. The folder holds no secret.
   Look before the deploy: `pnpm exec wrangler deploy --dry-run --config <new folder>/wrangler.json`.
4. **Deploy**, by a person: the same command without `--dry-run`. The host name it prints goes into `TEST_TARGETS`.
5. **Is it empty?** `pnpm exec tsx scripts/ops/load/trial.ts empty` says `EMPTY: ...`.
6. **One round**, on a quiet computer: `pnpm exec tsx scripts/ops/load/trial.ts --commit <the 40 characters of step 3> --out <directory outside the repository>`. It says `passed`, `failed` or
   `not judged`, the way to the database, and the file. `not judged`: the computer was busy; repeat it with an empty database.
7. **Empty it for the next round**, as the admin, by hand. The first line refuses a database without the mark:

   ```sql
   BEGIN;
   DO $$ BEGIN IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database') IS DISTINCT FROM 'yulalab load trial: made-up people only, will be deleted' THEN RAISE EXCEPTION 'not the database of a trial, nothing changed'; END IF; END $$;
   GRANT <owner> TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
   SET LOCAL ROLE <owner>;
   TRUNCATE <s>.leads, <s>.lead_consents, <s>.event_outbox, <s>.data_requests;
   RESET ROLE;
   REVOKE <owner> FROM CURRENT_USER;
   COMMIT;
   ```

   Then step 5 again: it decides whether the database is empty, not this text.
8. **Take away** the Worker, then the Hyperdrive configuration, then the database, and look that each is gone.

The faults are not rebuilt there: the wire and the pretended provider of this tool work on one computer only. A yes to the cost comes first; a round asks
for about 36,000 pages and reads, plus the scripts and styles each visitor fetches once.
