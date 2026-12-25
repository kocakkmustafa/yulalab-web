# The reading desk: open a message or a confirmed data request

The mails to ourselves hold a number, never a name, an address or a text (`process-mails.md`). The person who answers opens the number on their own
Mac: an icon on the Desktop, one window, Turkish. **It only reads.** It closes nothing, sends nothing and writes nothing down.

`node scripts/ops/desk.mjs <file of names> setup | open | remove`. The file of names is the one of `scripts/db/new-database.mjs`
([`empty-target-accesses.md`](empty-target-accesses.md)); it holds no password.

## What it shows

- First page: how many confirmed data requests and how many messages wait, and one line for each, without a name or an address.
- A place in the list, or the number out of the mail (`YL-` and eight signs, or the long number of a request), opens one: topic, product, date, page language, the
  address to answer to, the text. A request also shows the last day to answer (30 days from the day it came).
- From a request on to closing it ([`data-request-completion.md`](data-request-completion.md)): the person picks what was done, and the page gives one line for a second
  window. The line asks for the closing key unseen; the key stands in no command. This tool never gets that key.

Not shown, because the database does not give it out: messages that are closed or past their date, requests that are not confirmed, are closed, or are older than 90 days.
The periods of `data-recipients-and-periods.md` therefore hold here too. An answered message stays in the list until its date: nothing here writes that it was answered.

## The login behind it

A role of its own, made closed by `prepare-empty-target.sql` (`desk_role`) and opened by `db/operations/access-desk.sql`:

- `SELECT` on ten columns of `leads` and six of `data_requests`, and one row rule on each. No other table or view, and no change to any. (What PostgreSQL lets every login do stays: it can change its own password, for example.)
- Read-only by default, two connections, 30 seconds for a statement.
- It is not the backup login: that one reads every row of every table, also those past their date.

The price is one more role, one more password and one more line in the rights table. `read-effective-rights.sql` compares both row rules word for word.

**"No access" never looks like "nothing waits".** A login without a row rule sees 0 rows without an error. So every look holds both tables and proves in the same
transaction that this login reads exactly these columns of our schema and that exactly these two rules stand; otherwise it says so in a sentence and shows no number. It also refuses a copy of the database that
runs behind. **Which** database it asks stands on the first page: after a move to another one, change the file of names and lock the old login (below), or the window goes on showing the old one.

## Where data can stay

| Place | What is done |
| --- | --- |
| Files, logs, history of the shell | nothing is written; the icon starts the program without an argument that names a person |
| Scroll-back of the window | the pages stand on the second screen of the Terminal, which has none; every page fits the window, and a window under 60 x 20 is only asked to grow. At the end both screens and the scroll-back are wiped |
| The second window, for closing a request | the line stands in the history of that shell: number of the request and result, no address, no key |
| An open window | closes itself after ten minutes without a key |
| An error | one of our own sentences and a short code, never the text of the database; memory images are off |
| The password | the Mac's keychain; macOS asks for it itself and asks for the person's consent at each opening |
| A process ended by force (`kill -9`) or a crash of the Terminal | **cannot be wiped by us**: close that window |
| What the person copies, or a photo of the screen | theirs to clear |

It refuses to run when its output does not go to a window. Text of a stranger is cleaned of everything that could steer the Terminal or hide a sign, and always stands behind a bar.
A far database is always checked by its certificate; `localhost` only with `this_computer`.

## Setting it up, once

1. Steps `desk-access` and `password-desk` of [`empty-target-accesses.md`](empty-target-accesses.md). The password: letters and digits only, at least 20.
2. On the Mac of the person, in the folder of the repository after `pnpm install`: `node scripts/ops/desk.mjs <file> setup`. It asks for the password twice (macOS does), opens the database once and puts the icon on the Desktop.
3. A trial with a message of their own.

The folder of the repository (its own checkout, no worktree that is removed later), the file of names and Node must stay where they are: the icon holds their paths. When one has moved the icon says so; run `setup` again.

## Closing it

- Another Mac or another person: `node scripts/ops/desk.mjs <file> remove`, then a new password (`password-desk`).
- Password seen by somebody, Mac lost: card [Key leaked](cards/key-leaked.md), "Logins of the database". It reads names, addresses and messages of people.
- After a restore: the row rules come with the copy, the login does not. `desk-access`, then `password-desk`.

`tests/desk-read.test.ts` does all of this on a throwaway database. **Not tried by a test:** the window in which macOS asks for consent, the double-click, and what the Terminal
itself keeps when it saves its windows.
