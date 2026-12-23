# Speed comparison of two commits

`.github/workflows/speed-compare.yml` measures two states of the site one after the other on one machine. It is started by
hand, reads only, uses no secret and deploys nothing. Its table and files are public, like every run of this repository.

## Start
Actions, "Speed comparison of two commits (manual, read-only)", Run workflow, branch `main`.
- `new_commit`: full 40-character commit, or empty for the commit of the chosen branch. It must hold `scripts/speed-compare.mjs`.
- `old_commit`: full 40-character commit. The default `eca3c6bd` is the last main before #375, the first change to the first
  view that counts for YL-041.

Two jobs run: built with the 3D opening on and off. Each builds both states and measures them in turns.

**The job "on" does not measure the 3D scene.** The machine has no graphics card; the site then shows its plain page and never
asks for the 3D file. The scene needs a run on a machine with a graphics card.

## What is measured
| Name in the table | Tool | Pages |
|---|---|---|
| modelled | `scripts/lighthouse.mjs` unchanged, up to eleven times per state with its three runs each, 33 values | its own list, phone and desktop; `/` in Turkish on the phone comes from `scripts/speed-compare.mjs`, same settings |
| applied | the same Lighthouse version with the slow line and processor really applied, one value per round, 11 values | `/` in Turkish, `/tr`, `/en`, `/en/lab`, phone |
| taps | `scripts/speed-taps.mjs`: real touches and keys in Chrome, processor four times slower, one visit per page and round | `/` (a tap while the page loads, menu open and closed), `/en/lab` (menu), `/contact` (tap and type in the name field), `/projects` (menu, language) |

After 195 minutes no new round starts, and the comparison counts the rounds that ended. The first round also keeps the
browser's recordings of one phone run per page (`traced-1`), to look into a surprise; they are not part of the numbers.

`/tr` leads to `/`, so its time holds one more request; that is why `/` has its own rows. In the run of 2026-12-22 that request cost about 180 ms modelled and 530 ms applied. Both tools come from the new commit
and measure both states; `tool.txt` shows whether the old state held the same `lighthouse.mjs`.

## Read the result
The job summary holds the table; the artifacts `speed-3d-on` and `speed-3d-off` hold every raw report, `machine.json`, the load
after each turn (`runs.txt`) and `comparison.json`. They are kept for 90 days.
- Limits: performance at least 80, accessibility at least 95, LCP at most 2500 ms, CLS at most 0.1, HTML at most 40 KB. They are
  judged on the median of the new state. "NOT MET" does not turn the run red.
- Old against new has no threshold. "Ranges touch: yes" does not mean "no difference": one slow run is enough for it, so look
  at the medians too. "no" on the applied rows is weak (three values each; with so many rows some fall apart by chance).
- "NOT COMPARABLE" (different or unknown machine) and "INCOMPLETE" (a run is missing) turn the run red; the table is
  still written, and its complete rows can be used. Compare only rows of the same job.
- "Kept" is the number of new runs within the limit. "Sure" means that the median lies on the same side of the limit with 95 %
  certainty, whatever the values look like (sign test). "Not sure" is an answer too: the page stands on the border.
- Both states are built with `LEADS_ENABLED=1`, because the contact form is in the page only then. The tool types one name
  and sends nothing.
- The taps are laboratory values: from the touch to the next frame, the figure INP is made of, but without visitors, without a
  real phone and only for the actions listed. A visit counts as its slowest action. INP of real visitors comes from the field
  measurement (`field-speed.md`) once it is switched on.
- Not measured: a real phone.

## Why the modelled largest paint has two levels
Lighthouse calculates the slow line from a fast run. It counts every request that ended before the paint, and a script also
with its computing time if the script STARTED before the paint. The task that starts React begins within a few milliseconds
of the paint: before it, the calculation adds that script and its work, some 500 to 750 ms; after it, not. In the run of
2026-12-23 this separated all 36 phone runs with the opening off without exception. `/en/lab` was on the upper level in 8 of 9
runs, `/tr` in 3 of 9. With the line really slowed down no script arrives before the paint, and there is one level only.
With three or nine values the median can jump from one level to the other by chance; with 33 it does not, unless about a third
to two thirds of the runs are on either side, and then the table says "not sure".

## `/tr`
`/tr` only leads on to `/`. The visitor's browser asks twice, which cost about 150 to 180 ms modelled and 530 to 550 ms applied
in the runs so far. The goal can be held for it, but only with that much to spare on `/`. It stays in the measurement.
