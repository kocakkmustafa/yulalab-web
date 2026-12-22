# The 3D build for everyone

How the build with the 3D opening (`NEXT_PUBLIC_W8_EXPERIENCE=1`) is checked for keyboard, screen reader, Arabic, the
three themes, reduced motion and zoom (YL-043). The checks are the four files `e2e/experience-everyone-*.spec.ts` with
`e2e/helpers/everyone.ts`; every `experience*` spec runs in the CI job "W8 regression e2e shard".

Pages: home, one product page, one legal page, contact. Widths: phone (390 px) and desktop (1280 px).

## What the checks read

| File | Reads | Passes when |
|---|---|---|
| `…-keyboard` | presses Tab from the top until the focus leaves the page | every shown control is reached, seen, in reading order (from the right in Arabic), and nothing holds the focus |
| `…-keyboard` | a picture of each focused control with and without focus, in each theme | the mark is at least one pixel all around, 3:1 against the same place without focus |
| `…-keyboard` | skip link, phone drawer, doors panel, menu of the opening page, language list, contact form | Enter opens, Escape closes, the focus comes back to the button; the drawer stands on the side of its button |
| `…-tree` | the browser's accessibility tree in Turkish, English and Arabic | every control has a name, landmarks are there once and named, headings leave out no level and are the ones on the screen, the picture is decoration |
| `…-contrast` | a picture of the window without its text, then the text colour over each pixel behind each line | 95 % of those pixels reach 4.5:1, or 3:1 for large text |
| `…-reflow-motion` | 320 px and 200 % zoom | nothing scrolls sideways, no text is cut off |
| `…-reflow-motion` | reduced motion | no animation runs, the same headings and links as with motion, no text waits for an entrance |

## Two ways to the home page

The CI machine draws 3D in software, and the site gives such a machine the linear page. So "home" in the tests is the
linear page, and the scene is opened with `/?capture=1&progress=<0..1>&tier=low`: a real canvas, held at one moment.
`SCENE_MOMENTS` lists one moment of each stage. In this mode the page does not scroll and has no loader and no sound
question; those are covered by the other `experience*` specs.

## The contact form

The form is in the page only when the build has `LEADS_ENABLED=1`. With that value also set for the test run, the form
cases are registered; without it they do not exist, so nothing is skipped.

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
- Contrast is read at the listed moments of the scene, not at every scroll position between them.
