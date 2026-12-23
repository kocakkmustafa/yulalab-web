# The opening rehearsal (YL-080)

One walk through the opening day and its closing, with the 3D opening and every form on: visitors ask, we answer, the
forms close in the middle of traffic and open again. It is red when one accepted request is missing.
Everything is in `scripts/ops/rehearsal/`. The live walks (YL-086, YL-087) follow the same list by hand.

## Run it

On GitHub: **Actions > Opening rehearsal of one commit**, with the full commit. A change of the tool itself starts it too.
The summary shows the whole report; the artifact holds `rehearsal.md`, `paths.csv` and `rehearsal.json` for 90 days.

On a computer with PostgreSQL 17 or 18, Chromium for Playwright and no `.env` file next to the code:

```bash
export YULA_BUILD_SHA="$(git rev-parse HEAD)"
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build) pnpm build
# In a second checkout of the same commit:
env $(pnpm exec tsx scripts/ops/rehearsal/run.ts build resting) pnpm build
# Back in the first:
pnpm exec tsx scripts/ops/rehearsal/run.ts walk --out <directory> --resting <second checkout>
```

`--act paths|forms|staff|closing|half-sets` walks one act, to look at a fault; the whole is then never "passed".

There is no option for an address. The site is our own build in a process that cannot leave the computer (`stand.ts` of
[the load scenarios](load-scenarios.md)), the database is thrown away afterwards, the mail provider is pretended, every
person is made up (`example.com`). The browser asks for `https://yulalab.com/...` and every one of those requests is
answered by the local site, so the forms, the links in the mails and the address check are the real ones. A page that asks
for any other address is cut off and makes the act red, and so does an error in the site's log that the act did not cause.

**The 3D scene is not measured on GitHub.** The site shows it only to a computer with a graphics card, and the runner has
none. There the walk demands the page such a visitor gets, and the report says "3D scene: not measured here", in its first
line too. On a computer with a graphics card, after the first build above, `run.ts walk --act forms --scene --out <directory>`
demands the scene itself: the last lines must say `forms: 0 red`. (The whole stays red there, because one act was walked.)

A page that goes wrong leaves its trace beside the report (`.zip`, `pnpm exec playwright show-trace <file>`).

## The switches, in the order they go on

`run.ts order` prints the list from `switches.ts`: what each one needs before it, and why it stands there. A test holds it
together with [the list of the day of the move](cut-over.md). What a form needs stands before the form; the mail timer
opens last of the mail steps.

Stay off here too: automatic deletion (only counted, nothing deleted), the monthly mail limits, the press page.

**The rehearsal has more on than the day of the move.** That list keeps the visit count, the speed measurement, our own mail
texts and the error reports off at first. Here they are on, because the question is whether everything together holds.

## The five acts

Each has a database and a day of its own, because the site has daily mail limits.

| Act | What happens | Red when, besides a lost record |
|---|---|---|
| `paths` | 3 products x 14 languages: page, form, proof mail, its link, confirmation, note to us, closing the request | see "The 42 paths" |
| `forms` | from the opening page to a sent form, once with "no" to counting and once with "yes"; then seven topics in Turkish, English and Arabic | no number, another number in the note, a visit counted after a "no", nothing counted after a "yes" |
| `staff` | the mail provider is away and comes back; a request is closed; the mail timer stands still for 40 minutes | a note missing or sent twice, a request closed twice or under another product, no alarm or more than one |
| `closing` | 20 people send while the version with closed forms takes over, first by switch, then by the resting version; forms filled in before are sent after; the forms open again | an answer that is neither a number nor the honest closed text with a mail address, entries gone from the form, a request from before not finished, a mail repeated |
| `half-sets` | twelve starts with one switch or setting missing or misspelled, then everything on | the site takes something it cannot finish, or closes although it need not |

## Lost records: 0

Every person is written down with what the site told them. That list is compared with the database and with the pretended
mailbox before, during and after closing. Red with a difference of one:

- accepted, but no record; or a record under another number;
- an answer that is neither yes nor no;
- one person with two records, or a record without its consent, its audit line or its mail job;
- a mail handed over twice;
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

## What it does not prove

- The host: how long a version change takes there, its limits, its timer. That is the walk on the preview and the live site.
- A real inbox: whether a mail arrives, and how it looks in a mail program.
- The deletion on the Braavolabs site, and deletion inside the apps.
- Load. That is [the load scenarios](load-scenarios.md).

It builds on, and does not repeat, the proofs of YL-052, 062, 063, 073, 074, 076, 077, 078, 079 and 103.
