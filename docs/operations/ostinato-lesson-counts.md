# Ostinato lesson and test counts (WEB-161)

The site never types Ostinato's lesson or test counts by hand. They come from one
versioned copy of the Ostinato repo's generated file:

- `src/data/ostinato-lesson-counts.v1.json`: byte-for-byte copy of `content/meta/lesson_counts.v1.json` from an Ostinato `main` commit.
- `src/data/ostinato-lesson-counts.source.json`: provenance (repository, branch, commit SHA, copy date, SHA-256 of the copy,
  and `storeVersionBasis`: one sentence saying why this commit).
- `src/data/ostinato-counts.ts`: reads the copy, sums totals (the source has no total field), and fills the placeholders
  `{gtrLessons}`, `{earLessons}`, `{totalLessons}`, `{gtrTests}`, `{earTests}`, `{totalTests}` in copy text
  (`text()`/`localized()` in `src/lib/localized.ts`, `ProductPage`, `JsonLd`).
- Copy text and all 14 catalogues write the placeholder, never the digits. Content catalogue keys (`messages/content-*.json`)
  are the English template, so they carry the placeholders too.
- Free-lesson counts are not in the source file. Their one source is `freeLessons` in the provenance record; the texts
  write them as digits, and the guard test goes red when a text in any language states another number.

The CI never fetches from the Ostinato repo (no network or secret dependency).

## The rule (WEB-239)

The site shows the counts of the version published in the store, not of Ostinato `main`: lessons added on `main` reach
users only with 2.0. The copy is still a byte copy of the generated file, taken from the `main` commit whose numbers
equal the published content.

How it was established on 2026-12-15: the generated file does not exist on `release/1.0.2` or `release/1.0.3`, so the
lesson files there were counted (235 guitar, 48 ear; 5 and 2 test files; same on both branches). The `main` commit
`d0831aa4` (which moved the file to this path, `content/v1/` to `content/meta/`) has the same numbers, so the copy comes from it.

## Refreshing the copy (when the Ostinato inbox reports a public store release with new counts)

1. In the Ostinato clone, read only: `git fetch origin`. Count the release branch of the version that is public in the
   store (today `origin/release/1.0.2`; `1.0.3` is queued, not in the store): lesson files in `content/v1/gtr` and
   `content/v1/ear`, without the `-test`, `-test-a` and `-test-b` files, for each course with
   `git ls-tree --name-only "origin/release/<x.y.z>:content/v1/gtr/" | grep '\.json$' | grep -vcE -- '-test(-a|-b)?\.json$'`
   (and the same with `ear`; in zsh keep the ref in quotes). Find the `main` commit whose file has the same
   numbers: `git log --format=%H origin/main -- content/meta/lesson_counts.v1.json`, then
   `git show <commit>:content/meta/lesson_counts.v1.json`. If no commit matches, STOP and ask the Ostinato session; never
   type numbers by hand.
2. Write that content over `src/data/ostinato-lesson-counts.v1.json` unchanged (via a temp file and `cp`).
3. Update `ostinato-lesson-counts.source.json`: `commit`, `fileLastChangedInCommit`
   (`git log -1 --format=%H <commit> -- content/meta/lesson_counts.v1.json`), `copiedOn`, `copySha256`
   (`shasum -a 256` of the copy), `storeVersionBasis` (release branches, their tips, the four numbers, the date), and
   `freeLessons` with its basis: the free levels in `lib/app/course_access.dart` of the release, and their lesson files
   counted as in step 1. If they changed, change the texts the guard test names.
4. Run `pnpm exec vitest run tests/ostinato-lesson-counts-guard.test.ts`. It checks the copy's shape and provenance hash,
   that every visible count equals the copy, and that no catalogue types a count by hand.
5. Normal source receipts and tree pin (`refresh-pins.py`) as for any change.

If new copy text needs a count, write the placeholder, not the digits.
