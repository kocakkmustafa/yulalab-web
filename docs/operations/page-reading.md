# Page reading run

A small sender for one read-only try of the pages. It is not the [load tool](load-scenarios.md): it sends no form, and it
can be pointed at the public site, by a person only.

## The command

```bash
pnpm exec tsx scripts/ops/page-reading/run.ts --out <folder outside the repository>                      # this computer, port 3000 (--port)
pnpm exec tsx scripts/ops/page-reading/run.ts --out <folder outside the repository> --public --line <Mbit/s>   # the public site
```

The public run needs a terminal and a sentence typed at it, and is refused while a CI variable is set. Its address is
written in `target.ts`; no option or variable names another. Measure the line first and give it with `--line`, on a
computer that is not busy. Without `--line` no slow time is judged. `--scale 0.1` shortens a run; it never grows one, and
a shortened run proves nothing.

## What it does

GET only: the pages, languages and shares of `../load/scenarios.ts`, each visitor the scripts and styles of the first page
once, and `/api/health` every 15 seconds. No redirect is followed. Before the steps every support and legal page is read
once and kept as a digest of its words. A read that gets no good answer is tried three times in all; if a page still
cannot be read, the steps do not start and the report names it.

| Step | Visitors | Ends after | Between two pages |
|---|---|---|---|
| before | 1 | 100 pages | 1 to 2 s |
| middle | 50 | 2 min | 5 to 15 s |
| high | 150 | 5 min | 5 to 15 s |
| after | 1 | 100 pages | 1 to 2 s |

New visitors of a step arrive evenly over its first 30 seconds. About 13 minutes. Never more than 150 visitors, 25 page
requests a second or 7,500 pages. One run: nothing starts again.

## What good looks like

The first line says `PASSED`. Unwanted errors under 0.5 %, pages p95 at most 500 ms, support and legal pages word for word
as before, no page made on demand, and one alone afterwards not slower by the median (over 1.5 times and more than 50 ms).
`NOT PROVEN` means the sender or its line was the narrow place, the line was not measured, or the run was shortened.

## When it stops by itself

5 unwanted answers in 30 s (5xx, broken, no answer in 10 s, wrong page) · one 429, 1015, 1102 or 1103 · one wrong support
or legal page · health not `ok` twice in a row · p95 of the pages over 2 s for 30 s · 7,500 pages. Ctrl-C stops at once.
It does not start again by itself.

The report is a `.txt` and a `.json` in the folder given. It holds no network address of the sender.

## What it does not show

More than 150 readers, other places in the world, phones, the 3D scene, forms. "No page made on demand" reads only what
the answers say about a cache. The "line" is judged against the figure a person measured.
