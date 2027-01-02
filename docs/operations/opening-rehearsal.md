# The opening rehearsal (YL-080)

One walk through the opening day and its closing, with the 3D opening and every form on: visitors ask, we answer, the
forms close in the middle of traffic and open again. It is red when one accepted request is missing.
Everything is in `scripts/ops/rehearsal/`. The live walks (YL-086, YL-087) follow the same list by hand.

## Run it

On GitHub: **Actions > Opening rehearsal of one commit**, with the full commit. A change of the tool itself starts it too.
`sender` names who sends the mails: `commit` (what `src/data/mail-provider-switch.ts` of that commit says), `google` or
`sendgrid`; Amazon (`ses`) only on a computer (`run.ts sender ses` before the build). The first lines of the report say who sent, and what the commit says.
It walks twice, side by side: under Node (`next start`) and as the Worker in the Workers runtime (see below).
The last two jobs, `Opening rehearsal (node)` and `(worker)`, are the answer: each summary shows the whole report; the artifact
`opening-rehearsal-<runtime>` holds `rehearsal.md`, `paths.csv` and `rehearsal.json` for 90 days.

No job takes over ten minutes. Each of the four builds is made once and handed on; the acts are walked in parts side by side,
each part against the same builds. The last job joins them (`run.ts join`) and is green only when every act was walked
once, all on one commit and one build, and none is red. A part that is missing is red as "not walked". The commit has to hold
`scripts/ops/rehearsal/back-act.ts` (since 2026-12-26).

On a computer with PostgreSQL 17 or 18, Chromium for Playwright and no `.env` file next to the code:

```bash
export YULA_BUILD_SHA="$(git rev-parse HEAD)"
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build
# In a second checkout of the same commit:
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build resting) pnpm build
# In a third, with the other mail sender (this changes the switch file of that checkout; throw it away afterwards):
pnpm exec tsx scripts/ops/rehearsal/run.ts sender other
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build
# In a checkout of the oldest commit that may go back in place (`run.ts before` names it), after its own
# `pnpm install --frozen-lockfile` and with the sender of the first, written by its own tool
# (`run.ts sender <name>`); the switch file of the first is not copied over, its names may differ:
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) YULA_BUILD_SHA="$(git rev-parse HEAD)" pnpm build
# Back in the first:
pnpm exec tsx scripts/ops/rehearsal/run.ts walk --out <directory> --resting <second checkout> --other <third checkout> --before <fourth checkout>
```

`--act paths|forms|staff|closing|half-sets|mail-faults|other-sender|one-back` walks one act, to look at a fault; the whole is then never "passed". `--part paths,forms` walks some acts and judges only them,
for `join --out <directory> <directory of each part ...>`.

`--worker` walks the same acts against the Worker. Each of the four checkouts is then built with
`pnpm exec opennextjs-cloudflare build`,
`node scripts/cloudflare-static-config.mjs --out .open-next/assets --static-pages .next/server/app --root-pages` and
`node scripts/cloudflare-late-server.mjs split production` in the place of `pnpm build`.

There is no option for an address. The site is our own build in a process that cannot leave the computer (`stand.ts` of
[the load scenarios](load-scenarios.md)), the database is thrown away afterwards, both mail senders are pretended, every
person is made up (`example.com`). The browser asks for `https://yulalab.com/...` and every one of those requests is
answered by the local site, so the forms, the links in the mails and the address check are the real ones. A page that asks
for any other address is cut off and makes the act red, and so does an error in the site's log that the act did not cause.

**The 3D scene is not measured on GitHub.** The site shows it only to a computer with a graphics card, and the runner has
none. There the walk demands the page such a visitor gets, and the report says "3D scene: not measured here", in its first
line too. On a computer with a graphics card, after the first build above, `run.ts walk --act forms --scene --out <directory>`
demands the scene itself: the last lines must say `forms: 0 red`. (The whole stays red there, because one act was walked.)

**Nothing waits for ever.** Every act has a limit (`LIMITS` in `run.ts`, at most five minutes) and every wait inside it one of its own
(`steps.ts`). An act over its limit is red and says where it stood, for example
`not at its end after 300 s; in: a mail (7.1 s); ended last: GET /api/mail`, with what it had read until then; the next act is walked.
A walk that is stopped from outside (`SIGTERM`) does the same, closes its connections, then the database, and writes the report.

A page that goes wrong leaves its trace beside the report (`.zip`, `pnpm exec playwright show-trace <file>`).

## As the Worker

`scripts/ops/load/worker-site.mjs` takes the place of `next start`. It runs the committed entry and production profile in the real
Workers runtime of `wrangler dev`: no account, no login, no deploy. No check is loosened for it. The runtime closes what a request
opened when the request ends, so what holds only under Node is red here ([`database-connections.md`](database-connections.md)).
Before the site starts, `worker-stage.mjs` sends the addresses of both mail senders to the pretended ones and refuses every other
address outside this computer; one refused address makes the act red, as under Node.

`wrangler dev` makes up the address the Worker sees and writes it over `Origin` and `Referer`. `worker-arguments.mjs` says https, as
visitors come; otherwise the forms refuse every browser here, and only here.

It is the runtime, not the network of Cloudflare: its limits of processor time and memory, its places and its timer are not there.

## The switches, in the order they go on

`run.ts order` prints the list from `switches.ts`: what each one needs before it, and why it stands there. A test holds it
together with [the list of the day of the move](cut-over.md). What a form needs stands before the form; the mail timer
opens last of the mail steps.

Stay off here too: automatic deletion (only counted, nothing deleted), the monthly mail limits, the press page,
the scroll scene of the products list.

**The rehearsal has more on than the day of the move.** That list keeps the visit count, the speed measurement, our own mail
texts and the error reports off at first. Here they are on, because the question is whether everything together holds.

## Who sends the mails

The sender is a constant of the build ([`mail-google.md`](mail-google.md)), so the walk follows the build it is given. Each
kind walks every act. All three senders are set up at the site each time, and those that are not named must never be asked.
In `other-sender` Google hands over to Amazon ([`mail-ses.md`](mail-ses.md)), the other two to Google.

The pretended Google (`mailbox.ts`) has its token address and its send address, reached instead of the real ones. Its key
is made for the run and never printed. It checks the signed statement, the user, the permission and the access token, reads the
finished mail, and answers in the form of Google's documentation. Nothing in it was compared with the real service.

The pretended Amazon works the signature of every request out again by itself, refuses tracking that is not switched off, reads the finished
mail and answers in the form of Amazon's documentation. What the table says of Google holds for it as well.

| With SendGrid | With Google, what is checked in its place |
|---|---|
| the mail carries the number of its queue row | the mail is tied to its row by the person of a proof mail, and the number in a note |
| two parts, text and HTML; the HTML names its language | plain text only: the language is read from subject and words, and the link stands in it once |
| "own mail text off" sends the stored Turkish or English mail | there are no stored mails: the setting changes nothing, the page's language stays |
| the sender is away: it answers 503, which is "not taken" | the sender is away: no connection. Its 503 leaves open whether the mail was taken, and is a fault of its own in `mail-faults` |
| delivery reports: not part of the rehearsal | there are none |

## The eight acts

Each has a database and a day of its own, because the site has daily mail limits.

| Act | What happens | Red when, besides a lost record |
|---|---|---|
| `paths` | 3 products x 14 languages: page, form, proof mail, its link, confirmation, note to us, closing the request | see "The 42 paths" |
| `forms` | from the opening page to a sent form, once with "no" to counting and once with "yes"; then seven topics in Turkish, English and Arabic | no number, another number in the note, a visit counted after a "no", nothing counted after a "yes" |
| `staff` | the mail provider is away and comes back; a request is closed (as the Worker with Google, the note to us that was tried while the provider was away stays held: the act expects the alarm, releases it by hand as `mail-recovery.md` says and expects it to leave once); the mail timer stands still for 40 minutes | a note missing or sent twice, a request closed twice or under another product, no alarm or more than one |
| `closing` | 20 people send (16 have done the check against robots before, 4 do it on the spot) while the version with closed forms takes over, first by switch, then by the resting version; forms filled in before are sent after; the forms open again | an answer that is neither a number nor the honest closed text with a mail address, entries gone from the form, a request from before not finished, a mail repeated. The report names the request that got neither answer: what it got, and when before or after the change |
| `half-sets` | twelve starts (with Google or Amazon fourteen) with one switch or setting missing or misspelled, then everything on | the site takes something it cannot finish, or closes although it need not |
| `mail-faults` | the sender has every fault once while both forms are sent: key or token refused, silent, limit reached, account refused, one mail refused, slow, answer too late, connection cut after the mail was taken, 503 | a form that does not answer honestly, a green timer over a mail that did not leave, a mail sent again that must not be, a queue that does not go on. A fault a sender does not have is named in the report |
| `other-sender` | the sender reaches its limit with one note held, one proof mail open and two mails waiting; the other sender takes over in the middle of traffic, and later hands back | a mail lost or sent through both, the old sender asked after the change, a request from before that cannot be finished |
| `one-back` | 48 people send while an earlier commit takes over, serves alone and hands back; at each change both answer in turn. Then, in both directions: a mail one version left waiting is sent by the other, a link one mailed is opened in the other, both timers are called at once, a note and a proof mail with an open outcome change over, somebody sends the same again to the other version | a mail lost or sent twice, two runners at once, a link that does not confirm in the other version, a held note sent again, a second record for the same message, a build of another commit than the two asked for |

## Lost records: 0

Every person is written down with what the site told them. That list is compared with the database and with the pretended
mailbox before, during and after closing. Red with a difference of one:

- accepted, but no record; or a record under another number;
- an answer that is neither yes nor no;
- one person with two records, or a record without its consent, its audit line or its mail job;
- a mail handed over twice. The one exception is a proof mail whose first sending had an open outcome
  ([`mail-recovery.md`](mail-recovery.md)): it has to be there exactly twice, with the same link;
- once it is quiet: a record of somebody who was refused, a mail that never left, or a mail without a record.

## The 42 paths

The tool writes the table; no cell is filled in by hand. LifeOS and Ostinato have a deletion form here (Ostinato under the
address `/delete-account/motion`): 28 rows are walked to their end. Braavolabs deletes on its own site: its 14 rows show
the address the visitor is sent to and say **own site, no delivery here**. A link to another product is not a delivery.

- **Number.** The page of a deletion request shows no number; it stands in the note to us. Contact and business forms show
  theirs on the page.
- **Answer.** The site writes nobody when a request is closed ([process mails](process-mails.md)); our side answers by
  hand. The cell says so.

## Closing in an emergency

As in [Stop and way back](cut-over.md), both ways are walked:

1. **By switch, no build:** `LEADS_ENABLED=0`, `STUDIO_ENABLED=false`, start again. Pages that are already built still
   show the form; whoever sends gets the closed text with our mail address, and keeps what they typed.
2. **By the resting version,** built with the same two switches off: the pages show no form, only the address; the studio page leads
   to the contact page.

The mail timer stays on. What was accepted before is confirmed, noted and closed as usual. The report gives the time from
the change to the last accepted request; it is the time of that computer, not of the host.

## Changing the mail sender in the middle of the day

Walked in `other-sender`, in both directions. The way is a build with the other word in the switch file, never a setting.

- What waits leaves through the new sender. What was held stays held: look into the inbox, then settle it by hand
  ([`mail-recovery.md`](mail-recovery.md), step 5; the act runs the statements of that page).
- A proof mail with an open outcome goes again through the new sender after a quarter of an hour, with the same link. Until
  then the link of the first mail does not confirm, and the page says so.

## One version back with open forms

Walked in `one-back`. The rule for the day, and why it begins at that commit: [`cloudflare-rollback.md`](cloudflare-rollback.md), section 5.
The version before is a build of an earlier commit (`OLDEST_WAY_BACK` in `switches.ts`) with its own code, packages and build
settings. Two things are those of the commit walked: who sends the mails, and the settings the site is started with. So the act
does not show a version that was uploaded with other settings. The database has every migration of the commit walked. Links, waiting
mails and closing are walked twice: before and after the second step of `0023` (`db/operations/second-step-0023-request-rights.sql`).

## What it does not prove

- The real senders: whether Google, Amazon or SendGrid takes our key, how it words an answer, its real limits.
- The host: its own way of going one version back (here a front of ours changes over), how long a version change takes there, its limits, its timer. That is the walk on the preview and the live site.
- A real inbox: whether a mail arrives, and how it looks in a mail program.
- The deletion on the Braavolabs site, and deletion inside the apps.
- Load. That is [the load scenarios](load-scenarios.md).

It builds on, and does not repeat, the proofs of YL-052, 062, 063, 073, 074, 076, 077, 078, 079 and 103.
