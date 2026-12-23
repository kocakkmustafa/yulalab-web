# The 3D build for everyone

How the build with the 3D opening (`NEXT_PUBLIC_W8_EXPERIENCE=1`) is checked for keyboard, screen reader, Arabic, the
three themes, reduced motion and zoom (YL-043). The checks are the eight files `e2e/experience-everyone-*.spec.ts` with
`e2e/helpers/everyone.ts` and `e2e/helpers/everyone-scene*.ts`; every `experience*` spec runs in the CI job "W8 regression e2e shard".

Pages: home, one product page, one legal page, contact. Widths: phone (390 px) and desktop (1280 px). The theme "system"
ends in one of the two drawn themes; home shows that it does, the pages are measured in the dark and the light theme.
Contrast over the 3D scene and on home at the phone width has its own file.

## What the checks read

| File | Reads | Passes when |
|---|---|---|
| `…-keyboard` | presses Tab from the top until the focus leaves the page | every shown control is reached and seen, header, content and footer are in reading order (from the right in Arabic), and nothing holds the focus |
| `…-keyboard` | a picture of each focused control with and without focus, in each theme | the mark is as large as a line of one pixel around the control and stands on each side that is in the window, 3:1 against the same place without focus. Also in the opened menus |
| `…-keyboard` | skip link, phone drawer, doors panel, menus of the opening page, language list | Enter opens, Escape closes, the focus comes back to the button; the drawer stands at the right edge in every language; a section chosen in a menu takes the focus; the skip link leads past the header, on the opening page too |
| `…-tree` | the browser's accessibility tree in Turkish, English and Arabic | every control has a name, header, main and footer are there once, navigations are named, headings leave out no level and are the ones on the screen, the picture is decoration |
| `…-contrast` | a picture of the window without its text, then the text colour over each pixel behind each line | 95 % of those pixels reach 4.5:1, or 3:1 for large text. Text of controls and fields included; other text marked as decoration, text for screen readers only, disabled controls and closed menus not |
| `…-scene`, `…-scene-phone` | the scene at each of its moments: accessibility tree and the walk with Tab in one visit | the same rules as above; the tree has every heading on the screen and no other |
| `…-scene-contrast`, `…-scene-contrast-phone` | each moment of the scene in both drawn themes and widths, home at the phone width, focus marks over the product wall and in the white rooms | the same rules as `…-contrast` and `…-keyboard` |
| `…-reflow-motion` | 320 px and 200 % zoom | nothing scrolls sideways, no text is cut off |
| `…-reflow-motion` | reduced motion | no CSS animation or transition runs, the same headings and links as with motion, no text waits for an entrance |

## Two ways to the home page

The CI machine draws 3D in software, and the site gives such a machine the linear page. So "home" in the tests is the
linear page, and the scene is opened with `/?capture=1&progress=<0..1>&tier=low`: a real canvas, held at one moment.
`openScene` then holds the page's own frames: some stages redraw without end, and in software every step would wait for
the next picture. One moment is opened once and asked everything, in three rows:

| Language | Theme | Width | Tree | Keyboard |
|---|---|---|---|---|
| English | dark | desktop | yes | yes |
| Arabic | light | desktop | yes | yes |
| Turkish | dark | phone | yes | no |

`SCENE_MOMENTS` lists one moment of each stage that has text, and the check fails when another stage is shown. In this mode the page does not scroll and has no loader and no sound
question; those are covered by the other `experience*` specs.

## What the opening does for everyone

Built for YL-043, tested in `tests/yl043b-opening-for-everyone.test.tsx`; the browser specs above see the same places.

- The opening's header stands inside `<main>` (the scene is part of the page), so it is no banner (axe: a banner may
  not stand inside `<main>`); its navigations have their names, and `AfterHeader`
  takes the skip link's focus on to the place behind it.
- Only the stage that is shown can be reached with Tab and is in the accessibility tree. Two things make up for it: the
  first stop behind the header, seen only while it has the focus, leads to the plain page, which has everything; and a polite
  message says the name of a stage 0.7 s after the visitor has come to rest in it.
- The movement of the opening does not stop by itself. The 2D button is the way to stop it, and its name and tooltip say so.
- The colour of the focus ring follows the room (`overlayStyle`), like the text. The opened phone menu and the picture
  dialog have a ground of the theme and keep the theme's ring.
- A window lower than 560 px gets the plain page at any width (a phone held sideways; also a small laptop window at 200 %
  zoom). Below that the scene cuts its own texts. The limit stands in `COMPACT_QUERY`, `FIRST_VIEW_CSS` and twice in
  `Experience.module.css`; the unit test holds them together.
- Shift+Tab from the page below the opening shows the opening to its end, because that page covers it.
- In Arabic the scroll cue stands beside the copy on the right (on a phone, at the left edge), with its arrow mirrored.
  From 768 to 900 px the copy fills the right half: there only the arrow turns.
- A control that disappears when it is pressed hands its focus on: sound question to the sound button, reset to the emblem.
- While the opening card covers the window, the rest of the page is `inert` except its skip link, so Tab cannot go behind the card.
- A language chosen by keyboard opens the new page with the focus on the language list again, once the card has left.
- A phone turned sideways and back does not get the opening card a second time.

## What the measurement itself had wrong

The first run on the CI machine (2026-12-22) was partly red because of the checks. What was corrected, and why the rule
is not weaker for it:

- Contrast: all text is hidden for the picture, and links with a colour transition came back from that over 300 ms, so the
  next screen was read with half transparent text. Transitions with an end are now taken to their end before reading.
- Reading order: the product row scrolls sideways while Tab goes through it. Its scroll distance is added, so cards are
  compared as they stand next to each other.
- "Can be seen": a link broken over two lines was looked for in the middle of the box around both. Each line is looked at.
- Tree over the scene: words of a stage that is not shown also stand in the content below the scene. The whole list of
  headings is compared instead, in order.
- Contrast: a line of text that is half under the sticky header was read with the header's lower edge behind it. Only the
  part of the line that shows is read now (second run, 2026-12-23).
- Contrast and "cut off": text for screen readers stands in a box of one pixel. The checks knew it by the class name
  `sr-only` or not at all; now they know the box itself, under every name.
- Moments: "proof" was opened in the change between its two panels, "vision" while its room was turning dark. Both are
  opened where the stage stands still. What a reader sees between two moments is not judged.
- Contrast: a weak line now says where it stands and on what ground. The plus marks of the page ground are fixed to the
  window, so a short word can stand on one at one scroll position and beside it at the next. That is ground the text
  really stands on, so the marks and the dimmest grey were changed and not the measurement;
  `tests/ground-marks-contrast.test.ts` calculates it for every grey, on the ground and on each single card, in both
  themes, wherever the page is scrolled. A raised box inside a card is not part of it: there the dimmest grey would read
  about 4.4 on a mark on the glow. No text stands so today; such a text takes the next grey but one (`ink-200`).
  A value that passes by less than 0.1 is written into the log ("close to the limit").
- Drawer: the check asked for the left edge in Arabic, `e2e/mobile-drawer.spec.ts` for the right. The older one holds.

## The contact form

The form is in the page only when the build has `LEADS_ENABLED=1`. With that value also set for the test run, the form
cases (keyboard and accessibility tree) are registered; without it they do not exist, so nothing is skipped. With the 3D
opening on they run in the full candidate (`scripts/ops/candidate.playwright.config.ts`, project `opening-form`), and
`scripts/ops/candidate.e2e.ts` goes from the home page to the sent form by keyboard alone. A runner without a graphics card gets the linear page there;
with one, the same test meets the card and the scene.

## Running it

```bash
NEXT_PUBLIC_W8_EXPERIENCE=1 pnpm build
pnpm exec playwright test --project=w8-regression e2e/experience-everyone
```

A new page kind goes into `PAGES`, a new stage of the scene into `SCENE_MOMENTS`. A control that is not visible on
purpose must also be out of the tab order; the walk reports it otherwise.

## What no test here says

- How it sounds: VoiceOver and TalkBack are listened to by a person.
- The moving scene on a phone's own graphics chip, and the browser's own zoom gesture.
- Movement made by script: the checks see CSS animations and transitions only. That reduced motion gives the linear page
  instead of the scene is in `e2e/a11y-keyboard-320.spec.ts`.
- Contrast is read at the listed moments of the scene, not at every scroll position between them.
