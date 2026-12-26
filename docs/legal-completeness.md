# Legal pages: 14 languages x product completeness (WEB-026)

State on branch `web/sira3-kalite` (2026-12-17). This table only describes what the pages say today; it changes no
legal text. Where a row says "waits for the founder", the wording depends on a decision that is not ours to make.

## How completeness is enforced

Every legal page writes its text as `text(locale, tr, en)` pairs. Turkish and English are the source; the other 12
languages (es-419, pt-BR, de, fr, ja, ar, it, ko, id, pl, hi, zh-Hans) come from `messages/content-<locale>.json`.
`scripts/verify-translations.ts` runs inside `pnpm build` and fails the build when, for any of the 12 catalogues, a
pair has no entry, an empty entry, different `{placeholders}`, or an entry identical to the English source that is not
in `scripts/translation-same-as-en.json`. The data-rights paragraph (`src/data/privacy-copy.ts`) is written out per
locale for all 14. So a green build means every literal `text()` / `{tr, en}` pair on the pages below is translated in
all 14 languages; the build on this branch is green. Two deliberate exceptions: the archived "what changed" summaries in
`src/data/legal-versions.ts` are kept as `[tr, en]` and shown in English in the other 12 languages (file comment, lines
9-12), and strings built at run time from non-literal values are not collected by the check.

## Table

| Page | Product | Version date (`legal-versions.ts`) | 14 languages | Processors the page names |
|---|---|---|---|---|
| `privacy` | site (yulalab.com, links.yulalab.com) | notice version 2026-10-20 (`src/lib/consent.ts`) | 14/14 | none by name (funnel record and contact data described field by field; "calls no external service") |
| `privacy/lifeos` | LifeOS | 2026-12-02 | 14/14 | Supabase, Anthropic, Sentry (the page also names optional external sources that the device calls directly, e.g. CoinGecko, Hugging Face, Apple/Google speech recognition, that are not processors on our behalf) |
| `privacy/braavolabs` | Braavolabs | 2026-12-04 | 14/14 | Anthropic, Groq, Sentry, Expo / EAS Push |
| `privacy/motion` | Motion apps (Choreia, Lissom, Gravita, JabLab, Ostinato) | 2026-12-17 | 14/14 | Supabase, Resend (account mail), Netlify (hosts the site and the parental-consent page), Google Workspace (parental-consent mail; shown while `MOTION_PARENTAL_CONSENT_LIVE` is true, today true) |
| `privacy/burunfarki` | Burun Farkı | no entry in `legal-versions.ts` | 14/14 | Supabase, Sentry |
| `terms` | all | 2026-10-30 (published words, see `docs/operations/data-recipients-and-periods.md`) | 14/14 | App Store, Google Play (stores, not processors) |
| `delete-account/lifeos` | LifeOS | 2026-09-23 | 14/14 | - |
| `delete-account/motion` | Motion apps | 2026-12-11 | 14/14 | - |

## What is still open (not changed here)

1. **Hosting change.** `privacy/motion` says Netlify hosts the site and the parental-consent page. The next sentences are
   written in every language and wait for one day, `HOST_MOVE_DAY` in `src/data/host-move.ts`: from that day `privacy/motion`
   names the next host, `privacy` says who hosts the site, and `privacy/motion`, `delete-account/motion` and `privacy/lifeos`
   get a version of that day. Not before, or the page would describe a host that is not live. The rows above are brought forward the same day.
2. **Site mail and database.** The site privacy page names no processor for the contact form, the data-request flow
   or their mail. Before forms open (WEB-019 / WEB-061) the page needs the real mail provider (WEB-045, sender
   verification waits for the founder) and the real database host (WEB-048 reading waits for the founder). Writing a
   provider name before those are fixed would be an invented legal statement.
3. **Ostinato legal corrections notice** (WEB-115, OST-111): tracked in its own queue row.
4. **WEB-241 legal sentences** (`terms` renewal/trial/Motion+ sentences, `privacy/motion` purchase and trial
   sentences): present tense for features that are not published yet; changing them touches the renewal and trial
   rules, so it needs the founder's decision and a new legal version (WEB-237 procedure).
