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
| modelled | `scripts/lighthouse.mjs` unchanged, three times per state with its three runs each, 9 values | its own list, phone and desktop; `/` in Turkish on the phone comes from `scripts/speed-compare.mjs`, same settings |
| applied | the same Lighthouse version with the slow line and processor really applied, 3 values | `/` in Turkish, `/tr`, `/en`, `/en/lab`, phone |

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
- Not measured: the delay after a tap (INP) and a real phone.
