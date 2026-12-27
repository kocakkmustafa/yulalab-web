# Speed comparison of two commits

`.github/workflows/speed-compare.yml` measures two states of the site one after the other on one machine. It is started by
hand, reads only, uses no secret and deploys nothing. Its table and files are public, like every run of this repository.

## Start
Actions, "Speed comparison of two commits (manual, read-only)", Run workflow, branch `main`, or a branch
whose version of the workflow is wanted.
- `new_commit`: full 40-character commit, or empty for the commit of the chosen branch. It must hold `scripts/speed-compare.mjs`, whose rows are the ones that are measured (the two presses on `/` since YL-085, 2026-12-27), and for `page_set` = `products` the state of YL-085 or later.
- `old_commit`: full 40-character commit. The default `eca3c6bd` is the last main before #375, the first change to the first
  view that counts for YL-041.

- `rounds`: 1 to 11, default 11. Fewer are for looking for a cause; a judgement needs 11.
- `journey_pages`: `0` (default) or `1`. With `1` the product list is measured instead of the usual pages, and the look is the
  only difference: both sides are `new_commit`, "old" built with `NEXT_PUBLIC_JOURNEY_PAGES` 0, "new" with 1. The scroll scene
  and the 3D opening stay off, `old_commit` is not used. Pages: `/projects` (English), `/tr/projects`, `/hi/projects`, phone.
  Taps: one while the page loads, menu, language, and the name of the first product. The table names the switches found in
  both builds, and the run is red when a build did not take its switch. Its artifact is `speed-product-list`. It is
  judged like every other run.

- `page_set`: `site` (default) or `products`. With `products` the pages of all seven products and `/contact` are measured
  instead of the usual pages, each in Turkish and English, on the phone, `old_commit` against `new_commit`. The contact form is
  in the page, because both states are built with it. `journey_pages` stays 0; both together are refused. The pages do not
  fit into one job, so four jobs take four each (artifacts `speed-products-1` to `speed-products-4`):

  | Part | Pages, each also under `/tr` |
  |---|---|
  | 1 | `/projects/lifeos`, `/projects/ostinato` |
  | 2 | `/projects/braavolabs`, `/projects/gravita` |
  | 3 | `/projects/lissom`, `/projects/jablab` |
  | 4 | `/projects/choreia`, `/contact` |

  Taps on a product page: one while the page loads, menu open and closed, and a folded section opened; on `/contact` the name
  field, as in the usual set. Not covered: the other twelve languages, the desktop, and the build with the 3D opening off. The
  pages are judged like every other page. All four jobs have to be green; compare only rows of the same part.

Two jobs run: built with the 3D opening on and off (with `journey_pages` 1 only one, with it off; with `page_set` `products` the
four parts, with it on). Each builds both states and measures them in turns.

**The job "on" does not measure the 3D scene.** The machine has no graphics card; the site then shows its plain page and never
asks for the 3D file. The scene needs a run on a machine with a graphics card.

## Which measurement counts
Rule since 2026-12-24, for the largest paint on the phone (LCP) of every page measured, limit 2500 ms as before:

| Row | What it does | Counts |
|---|---|---|
| applied | the line and the processor are really slowed down, the time is measured | yes, has to be met |
| http2 | the time is calculated from a fast run, over HTTP/2 | yes, has to be met |
| modelled | the same calculation over HTTP/1.1 | no; shown with its figure and the old limit, marked "for comparison" |

Why: the calculation adds a cost for every connection and round trip of the protocol it sees. `next start` speaks HTTP/1.1, the hosts and
networks in front of the site speak HTTP/2 or HTTP/3. So "http2" is closer to a visitor's connection than "modelled", and "applied"
is a measured time and no calculation. The limit was not moved, and the old row is kept, so that every
run can still be read the old way.

- Both have to be met. The first table of the result says for each page "met", "met, not sure" (a median within the limit that
  is not sure, or too few runs), "NOT MET" or "not decided".
- A page without a value over HTTP/2, or without an applied one, is **not decided** and the run is red. The modelled figure never stands in for it.
- Only this one figure changed. Performance (also the modelled one), accessibility, layout shift, HTML and taps keep their limits in every row,
  and so does the largest paint on the desktop, which is only modelled.
- The job `lighthouse` of CI has limits for performance and accessibility only. It reports the largest paint and never judged it, so nothing changes there.
- In the usual set `/contact` is only tapped. Its first view, and that of the product pages, is measured with `page_set` `products`.
- Runs before this rule were red only for a missing run or a different machine; their tables call the modelled row "NOT MET".

## What is measured
The usual pages; with `journey_pages` 1 or `page_set` `products` the same tools and numbers of runs take the pages named above, on the phone only.

| Name in the table | Tool | Pages |
|---|---|---|
| modelled | `scripts/lighthouse.mjs` unchanged, up to eleven times per state with its three runs each, 33 values | its own list, phone and desktop: `/`, `/tr`, `/lab` |
| http2 | the modelled phone once more per round, through `scripts/speed-http2.mjs`, which speaks HTTP/2 to the browser | `/`, `/tr`, `/lab`, phone |
| applied | the same Lighthouse version with the slow line and processor really applied, one value per round, 11 values | `/`, `/tr`, `/lab`, phone |
| taps | `scripts/speed-taps.mjs`: real touches and keys in Chrome, processor four times slower, one visit per row and round | `/` (a tap on the title while the page loads, menu open and closed); `/` twice more, each a visit and a row of its own: a press while the page loads on the first link (of the opening's text; without the opening the first link to another page, scrolled to when it stands below the window; the next document is not loaded) and on the menu button. Such a press counts only when the finger came down on its control before React had the opening (heard after it is fine: that wait is part of the number); a visit whose finger came later is void and made again, at most twice; the raw file says what it met and which visits were void. The number is the time to the next frame, not to the end of the work: the click of a link pressed that early is held until after that frame, and `press.clicked` in the raw file says how many ms after the finger the page was through with the click (nothing there: the browser answered alone, as for the menu). Whoever reports the row reports both. Where the browser can run the 3D opening, its card lies over the menu while the page loads: the menu row is void there and the run incomplete; the machine of the workflow has no graphics card, so there the row is measured, `/lab` (menu), `/contact` (tap and type in the name field), `/projects` (menu, language) |

After 195 minutes no new round starts, and the comparison counts the rounds that ended. The first round also keeps the
browser's recordings of one phone run per page (`traced-1`), to look into a surprise; they are not part of the numbers.

Until YL-LANG (2026-12-25) `/` was the Turkish page, `/tr` led to it and English lay under `/en`. A run between a commit from before and one from after compares other pages under the same address: do not judge `/`, `/tr` or `/lab` by it. Both tools come from the new commit
and measure both states; `tool.txt` shows whether the old state held the same `lighthouse.mjs`.

## Read the result
The job summary holds the table; the artifacts `speed-3d-on` and `speed-3d-off` hold every raw report, `machine.json`, the load
after each turn (`runs.txt`) and `comparison.json`. They are kept for 90 days.
- Limits: performance at least 80, accessibility at least 95, LCP at most 2500 ms, CLS at most 0.1, HTML at most 40 KB. They are
  judged on the median of the new state. "NOT MET" turns the run red; the modelled largest paint on the phone is never "NOT MET", it is "for comparison".
- The HTML row is what this server sent: Gzip, with its headers, in KB of 1024 bytes. It keeps its limit of 40, but the limit
  of CI (below) counts other packings; with the opening on, this row can be "NOT MET", and the run red, while CI is met.
- Old against new has no threshold. "Ranges touch: yes" does not mean "no difference": one slow run is enough for it, so look
  at the medians too. "no" on the applied rows is weak (few values each; with so many rows some fall apart by chance).
- "NOT COMPARABLE" (different or unknown machine) and "INCOMPLETE" (a run is missing) turn the run red; the table is
  still written, and its complete rows can be used. Compare only rows of the same job.
- "Kept" is the number of new runs within the limit. "Sure" means that the median lies on the same side of the limit with 95 %
  certainty, whatever the values look like (sign test). "Not sure" is an answer too: the page stands on the border.
- Both states are built with `LEADS_ENABLED=1`, because the contact form is in the page only then. The tool types one name
  and sends nothing.
- What a tap is made of stands in the raw file of the visit under `parts`: waiting until the page takes the event, its own work, drawing until
  the next frame, and the frames of 50 ms or more it met, with their scripts (`null`: they could not be read). The first three rounds also keep a recording of the
  home page (of `/projects`, or of the first page of the part) with its taps (folders `recording-1` to `recording-3`, opens in the browser's performance panel); that visit is not counted.
- Every step of a visit must be counted by the browser, otherwise the visit is missing. Changing the language sometimes loads a
  whole new document; the counts of both are added (or, where the last count of the old one was lost, its reports), and the step carries `newDocument`. Its number is then the answer to the
  keys as far as the old document could still report it, not the time the new one takes to load.
- The taps are laboratory values: from the touch to the next frame, the figure INP is made of, but without visitors, without a
  real phone and only for the actions listed. A visit counts as its slowest action. INP of real visitors comes from the field
  measurement (`field-speed.md`) once it is switched on.
- Not measured, and not measurable in any run of this workflow: the 3D scene on a real graphics card, and a real phone.

## Why the modelled largest paint has two levels
Lighthouse calculates the slow line from a fast run. It counts every request that ended before the paint, and a script also
with its computing time if the script STARTED before the paint. The task that starts React begins within a few milliseconds
of the paint: before it, the calculation adds that script and its work, some 500 to 750 ms; after it, not. In the run of
2026-12-23 this separated all 36 phone runs with the opening off without exception. `/en/lab` was on the upper level in 8 of 9
runs, `/tr` in 3 of 9. With the line really slowed down no script arrives before the paint, and there is one level only.
With three or nine values the median can jump from one level to the other by chance; with 33 it does not, unless about a third
to two thirds of the runs are on either side, and then the table says "not sure".

Two more rules of the calculation (Lighthouse 12.8.2), found when a step to run the scripts after the paint was tried:
- A script is left out only if its task started after the paint and took at least 10 ms. Shorter tasks are thrown away before
  the calculation, and their scripts stay counted.
- The result moves in steps of about one round trip (150 ms), not evenly with every KB.

The step itself was taken out again. With the line really slowed down the first paint stayed where it was and the page could
be used 0 to 29 ms later, or 69 to 196 ms later when the scripts were also fetched after the paint. It would have pleased the
calculation only.

## HTTP/1.1 and HTTP/2
`next start` speaks HTTP/1.1, so the calculation opens several connections and pays for each. Hosts and networks in front of a site
speak HTTP/2 or HTTP/3, with one connection for all files. The "http2" rows measure the same build with the same tool and the
same line, over HTTP/2. The proxy runs as a process of its own, with a certificate for `localhost` made for the run and thrown
away. A first local look gave values some hundred milliseconds lower; only a run of the workflow gives figures that count.

## Size of the HTML: which compression
The limit of the roadmap is 40 KB compressed; it is taken as 40,000 bytes. A visitor gets what the browser and the network in
front of the site agree on. Cloudflare names Zstandard as the default of its free plan, Brotli for Pro and Business and Gzip for
Enterprise, and falls back to Brotli or Gzip for browsers without Zstandard
([compression](https://developers.cloudflare.com/speed/optimization/content/compression/),
[levels](https://blog.cloudflare.com/new-standards/); read 2026-12-23). Current browsers take Zstandard or Brotli, so both are
judged, at the low levels used for pages made on the way (3 and 4), and Gzip level 9 is reported. Not verified: whether the same
rule holds for files served directly by a Worker. `scripts/quality/home-html.mjs` holds the limit.

| Home page, all 14 languages, 2026-12-23 | Zstandard 3 | Brotli 4 | Gzip 9 (reported) |
|---|---|---|---|
| opening off | 24.7 to 28.1 KB | 23.0 to 26.6 KB | 27.6 to 31.4 KB |
| opening on | 34.2 to 39.5 KB | 32.2 to 37.8 KB | 38.9 to 44.5 KB, over 40 in 13 languages |

(KB = 1000 bytes; measured on a build that still held about 0.7 KB of the step taken out again.) CI checks the build with the opening off in
`js-budget.mjs` and the build with it on in `e2e/experience-first-view.spec.ts`. Gzip could come under 40 KB if the page data
pointed at the texts in the page instead of repeating them; a text put there by a browser extension could then end up in
the wrong place, so this was not done.

## `/tr`
Until YL-LANG `/tr` only led on to `/`: the browser asked twice, which cost about 150 to 180 ms modelled and 530 to 550 ms applied.
Now it is the Turkish home page itself, a file like the others, and the second request is gone. Not measured yet.
