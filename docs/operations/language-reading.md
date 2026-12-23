# Reading record of the 14 languages

What this is: one line per language for each time the texts of the site were read against their
English and Turkish source.

**Who read:** an AI session (YL-029). No native speaker and no person outside the lab has read these
texts. Nothing here may be quoted as a review by a person.

**What was compared:** the same meaning, no promise the source does not make, no left-over foreign
word, numbers, dates and units, names of products and buttons, one form of address, a length that
fits a button, and the direction in Arabic. Matters of taste were left as they are.

**What was read in each language:**

- `messages/<language>.json` (1023 texts at the start, 1022 after one unused text was removed),
  among them the texts of `components/experience`, which are read only;
- the texts of `messages/content-<language>.json` that are not purely legal (464 texts);
  in Turkish and English the same sentences stand in the source files;
- `src/data/press-texts.ts` (30), `src/data/verification-copy.ts`, `src/data/measurement-choice-texts.ts`,
  `src/components/theme/theme-copy.ts` and the mails in `src/server/process-mails.ts`.

**Not read here:** the legal pages (privacy, terms, deletion of an account), which have their own
record and their own rows.

A German form of address ("du" in a few places) is left for its own row (YL-100).

| Language | Date | Texts changed | What was changed and why |
|---|---|---|---|
| de | 2026-12-23 | 9 | The status word is "Veröffentlicht" everywhere (it was "verfügbar" on three pages); "Stimmer" is now "Stimmgerät"; "Gehörtraining" is now "Gehörbildung" as in the course name; the result names of a note are the same on every page; the studio form is an "Anfrageformular", not a job application. |
