# Speed comparison of two commits

`.github/workflows/speed-compare.yml` measures two states of the site one after the other on one machine. It is started by
hand, reads only, uses no secret and publishes nothing.

## Start
Actions, "Speed comparison of two commits (manual, read-only)", Run workflow, branch `main`.
- `new_commit`: full 40-character commit, or empty for the commit of the chosen branch. It must hold `scripts/speed-compare.mjs`.
- `old_commit`: full 40-character commit. The default `eca3c6bd` is the last main before #375, the first change to the first
  view that counts for YL-041.

Two jobs run: 3D opening on (as 2.0 ships) and off. Each builds both states and measures them in turns.

## What is measured
| Name in the table | Tool | Pages |
|---|---|---|
| modelled | `scripts/lighthouse.mjs` unchanged, three times per state with its three runs each, 9 values | its own list, phone and desktop |
| applied | the same Lighthouse version with the slow line and processor really applied, 3 values | `/` in Turkish, `/tr`, `/en`, `/en/lab`, phone |

`/tr` leads to `/`, so its time holds one more request; that is why `/` has its own row. Both tools come from the new commit
and measure both states; `tool.txt` shows whether the old state held the same `lighthouse.mjs`.

## Read the result
The job summary holds the table; the artifacts `speed-3d-on` and `speed-3d-off` hold every raw report, `machine.json`, the load
before and after (`runs.txt`) and `comparison.json`. They are kept for 90 days.
- Limits: performance at least 80, accessibility at least 95, LCP at most 2500 ms, CLS at most 0.1, HTML at most 40 KB. They are
  judged on the median of the new state. "NOT MET" does not turn the run red.
- Old against new has no threshold: "Ranges touch: yes" means that the difference is not larger than the spread.
- "NOT COMPARABLE" (different or unknown machine) and "INCOMPLETE" (a run is missing) turn the run red. Compare only rows
  of the same job.
- The machine has no graphics card, and the site does not start the 3D scene on a software renderer. "3D opening on" here is
  the page as it is built and loaded, without the drawing. `Scripts KB` shows whether the 3D file was fetched.
- Not measured: the delay after a tap (INP) and a real phone.
