# Reading record of the 14 languages

What this is: one line per language for each time the texts of the site were read against their
English and Turkish source.

**Who read:** an AI session (YL-029). No native speaker and no person outside the lab has read these
texts. Nothing here may be quoted as a review by a person.

**What was compared:** the same meaning, no promise the source does not make, no left-over foreign
word, numbers, dates and units, names of products and buttons, one form of address, a length that
fits a button, and the direction in Arabic. Matters of taste were left as they are.

**Left on purpose:** `landing.heroEyebrow` says "Türkiye" in Latin letters in ja, zh-Hans and hi. It stands only on
the social card, whose font files hold just the characters the card had.

**What was read in each language:**

- `messages/<language>.json` (1023 texts at the start, 1022 after one unused text was removed),
  among them the texts the start page scene takes from there; texts written inside the files of
  `src/components/experience` were read and not changed;
- the texts of `messages/content-<language>.json` that are not purely legal (464 texts);
  in Turkish and English the same sentences stand in the source files;
- `src/data/press-texts.ts` (30), `src/data/verification-copy.ts`, `src/data/measurement-choice-texts.ts`, `src/i18n/language-line.ts` (13; until YL-LANG in `scripts/cloudflare-root-address.mjs`),
  `src/components/theme/theme-copy.ts` and the mails in `src/server/process-mails.ts`.

**Not read here:** the legal pages (privacy, terms, and the page texts about deletion of an account),
which have their own record and their own rows. The request form that stands on the deletion pages is
read like every other form.

The German form of address was not part of that reading; it was done afterwards (YL-100, last line of the table).
German says "Sie" everywhere; `tests/german-form-of-address.test.ts` turns red when a common "du" form comes back in the texts of this repository.

| Language | Date | Texts changed | What was changed and why |
|---|---|---|---|
| all (second look) | 2026-12-23 | 34 | A second AI session, which had not made the changes, read the changed texts in three groups of languages. Corrected after it: de 5, es-419 1, pt-BR 6, it 1, pl 2, ja 1, zh-Hans 7, ar 1, hi 1, id 1, tr 8. Mostly one more place where an old word still stood; in Arabic, Turkish and Indonesian one sentence each whose meaning was not quite that of the source. French, Korean and English: nothing found. |
| all (mails, one record) | 2026-12-23 | 34 | The mail that checks an address, in all 14 languages: it says "the link in this email", because the plain-text form has no button; Turkish subject and heading use the same form of address as the body; English and Turkish say "the email address on the request"; the Arabic subject now asks instead of sounding done; the Japanese one can no longer be read as ordering data; the Hindi sentence about the address is rewritten with the same meaning. The page the link opens has the same words. "Key generation" instead of "key derivation" in 11 languages (English, Turkish and Hindi are counted in their own rows). |
| en | 2026-12-23 | 15 | One spelling, the British one that most texts already had (enquiry, prioritised, colour, cancelling, centre); "life areas" everywhere, no longer "domains"; "Türkiye" everywhere; the buttons for the sound name the action, as in the other languages; the LifeOS record says "key generation", which is what was checked, no longer "key derivation"; one broken sentence about what a run costs. The help answers of Ostinato keep the words of the app's own help text. |
| tr | 2026-12-23 | 82 | "Sen" and "siz" were mixed inside one page or one form. Rule now: "siz" for the lab as a business (studio, consulting, contact and its form, transparency, press, accessibility, the request mails and their page); "sen" for the start page, the product pages, the try-outs, support and its answers, the choice about counting and the deletion of a product account. One page keeps one form. The privacy notice is "gizlilik metni" everywhere. English words translated (pipeline, run, tool call, audit trail, mockup, hover, footer, metadata); one spelling for "yapay zekâ" and "yayımlamak". Two sentences said something else than the source: "onlarca dakika" (tens of minutes) is "dakikalar", "spor salonu jargonu" (gym jargon) is "pazarlama jargonu"; "what we do not add is not maintenance debt" was unclear and is rewritten; LifeOS is "çevrimdışı öncelikli" everywhere, as in English. 53 of the texts are in the catalogue, 29 in source files. |
| id | 2026-12-23 | 49 | Eight sentences said "kamu" and now say "Anda" like the rest; the buttons for the sound name the action; one word each for research, ear training, the tuner, the practice streak, the areas of life, the browser, the cloud and the request form; made-up examples are "rekaan"; two left-over English status words translated. "Eksekusi" and "proses" both stand for a run; both are right and were left. |
| hi | 2026-12-23 | 77 | Three broken words in the picture descriptions repaired; "Türkiye" is now written in Hindi; the buttons for the sound name the action; one word each for research, "available", the workflow, the audit trail, measured practice, the building blocks, the membership, the workspace and the mission; one spelling for "date", "last" and "portfolio"; "artificial" for made-up examples, which read like "artificial intelligence", is now "imaginary"; the menu path for ending a subscription and two status words were left in English and are translated; the brand is masculine. |
| ar | 2026-12-23 | 54 | A broken word ("metronome") and one wrong gender repaired; one spelling each for "guitar" and "code"; one name each for the audit trail, the workflow, the tuner, the building blocks, measured practice and the mission; "wallet" for the portfolio is now "product collection"; "artificial" for made-up examples, which read like "artificial intelligence", is now "made up"; the brand is masculine everywhere; the press page speaks to one person like the rest; two left-over English status words translated. |
| zh-Hans | 2026-12-23 | 65 | "Türkiye" is now written in Chinese; "您" everywhere; one word each for the portfolio, the audit trail, measured practice, ear training, the building blocks, the camera, the account, the provider, the lesson and the registry; "合成" (synthetic) for made-up examples is now "虚构" or "模拟"; "available" on the press page is "已发布" like the rest; two left-over English status words translated; half-width punctuation in Chinese sentences is full-width. "主张" and "说法" both stand for "claim"; both are right and were left. |
| ko | 2026-12-23 | 25 | One word each for the flow, measured practice, the audit trail, the building blocks, the request form (also in the text about counting) and the phone; "합성" (synthetic) for made-up examples is now "가상"; the receipt after an approval is a "확인 기록", no longer a shop receipt; two left-over English status words translated; the press page names the research state as its badge does. |
| ja | 2026-12-23 | 35 | "Türkiye" is now written in Japanese; one word each for the flow, the studio form ("申し込みフォーム", also in the text about counting), measured practice, ear training, the audit trail, the registry, the phone and the case study; "合成" (synthetic) for made-up examples is now "架空"; two left-over English status words translated. Half-width and full-width punctuation was left where it is consistent. |
| pl | 2026-12-23 | 27 | "Practice with a plan" is now "measured practice", as in the source; one name each for the audit trail, ear training, the workspace, the building blocks, the camera and the tuner; sentences that spoke only to men are neutral; two left-over English status words translated. "Deklaracja" and "twierdzenie" both stand for "claim"; both are right and were left. |
| it | 2026-12-23 | 38 | The buttons for the sound name the action, no longer the state. The press page said "voi" and now says "tu" like the rest; one name each for the privacy notice ("informativa sulla privacy"), the audit trail ("registro di audit"), the approval step, the camera and "AI"; two left-over English status words translated. |
| pt-BR | 2026-12-23 | 14 | "guitarra" (electric guitar) is now "violão" everywhere, "percepção musical" is "treino auditivo"; one word for the request form ("solicitação"); "do Braavolabs"; "pipeline" is now "fluxo"; "Configurações" for the settings of Braavolabs. |
| es-419 | 2026-12-23 | 21 | The press page and one sentence of the accessibility page said "usted" and now say "tú" like the rest; "pipeline" is now "flujo"; "registro de auditoría", "informes de fallas" and "el App Store" have one form each; the settings of the phone are "Configuración", as iOS calls them in Latin America. |
| fr | 2026-12-23 | 13 | Four texts of the product try-outs said "tu" and now say "vous" like the rest; the privacy notice is "avis de confidentialité" everywhere; the studio form is a "candidature" everywhere; "Apple Health", "token", "formation de l'oreille" and "flux de travail" have one name each. |
| de | 2026-12-23 | 11 | Two left-over English status words on the page about how we work. The status word is "Veröffentlicht" everywhere (it was "verfügbar" on three pages); "Stimmer" is now "Stimmgerät"; "Gehörtraining" is now "Gehörbildung" as in the course name; the result names of a note are the same on every page; the studio form is an "Anfrageformular", not a job application. |
| de (form of address) | 2026-12-23 | 10 | "Sie" everywhere (YL-100). All German texts were read again by an AI session, the legal files only searched for "du" forms. Seven still said "du" (the sentence above the product list, the four research products, the mission scene twice). The three sample tasks in the Braavolabs try-out spoke to the agent in the "du" form; they are now plain infinitives, as in the example on the product page. Mails, forms, closed pages and legal files already said "Sie". |
