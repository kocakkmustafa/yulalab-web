# Ostinato lesson and test counts (WEB-161)

The site never types Ostinato's lesson or test counts by hand. They come from one
versioned copy of the Ostinato repo's generated file:

- `src/data/ostinato-lesson-counts.v1.json`: byte-for-byte copy of `content/meta/lesson_counts.v1.json` on Ostinato `main`.
- `src/data/ostinato-lesson-counts.source.json`: provenance (repository, branch, commit SHA, copy date, SHA-256 of the copy).
- `src/data/ostinato-counts.ts`: reads the copy, sums totals (the source has no total field), and fills the placeholders
  `{gtrLessons}`, `{earLessons}`, `{totalLessons}`, `{gtrTests}`, `{earTests}`, `{totalTests}` in copy text
  (`text()`/`localized()` in `src/lib/localized.ts`, `ProductPage`, `JsonLd`).
- Copy text and all 14 catalogues write the placeholder, never the digits. Content catalogue keys (`messages/content-*.json`)
  are the English template, so they carry the placeholders too.
- Free-lesson counts (39 and 24) are not in the source file; they stay hand-written.

The CI never fetches from the Ostinato repo (no network or secret dependency).

## Refreshing the copy (when the Ostinato box reports new counts)

1. In the Ostinato clone, read only: `git fetch origin`, then `git show origin/main:content/meta/lesson_counts.v1.json`
   and `git rev-parse origin/main`.
2. Write that content over `src/data/ostinato-lesson-counts.v1.json` unchanged.
3. Update `ostinato-lesson-counts.source.json`: `commit`, `fileLastChangedInCommit`
   (`git log -1 --format=%H origin/main -- content/meta/lesson_counts.v1.json`), `copiedOn`, and `copySha256`
   (`shasum -a 256` of the copy).
4. Run `pnpm exec vitest run tests/ostinato-lesson-counts-guard.test.ts`. It checks the copy's shape and provenance hash,
   that every visible count equals the copy, and that no catalogue types a count by hand.
5. Normal source receipts and tree pin (`refresh-pins.py`) as for any change.

If new copy text needs a count, write the placeholder, not the digits.
