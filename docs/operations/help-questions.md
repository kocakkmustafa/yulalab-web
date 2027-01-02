# Help questions and their proofs

The questions on `/support` about LifeOS, Braavolabs and Ostinato, where each question comes from and what proves its answer in the **published** version. The answers themselves stand once, in `src/data/support-faq.ts` (Turkish and English) and in `messages/content-<language>.json` (the other twelve); this file does not repeat them.

Read on 2026-12-22 between 19:17 and 19:55 (Turkish time).

## Rules

- A question enters the page only with a proof in this file, and only when a real source asks it. A question without a proof is kept in the team's notes with what is missing.
- The proof is the published version, not the current main branch of the product.
- A question's anchor is a public address: `/support#<product>-<id>`, in another language `/<language>/support#<product>-<id>`. It is never renamed. The product's own section is `/support#<product>`; the product page links there.
- No amount, trial length, number of days or refund promise in an answer.
- The products in research have no questions here.

## Published versions

| Product | Version | Source read | App Store record |
|---|---|---|---|
| LifeOS | 1.6.1 (iOS 16.0 or later) | tag `v1.6.1-30`, `pubspec.yaml:19` | public lookup, 2026-12-22 19:22 |
| Braavolabs (iPhone) | 1.2.0 (iOS 17.0 or later) | `cbfc764`, `app.json:5` and `:202` | public lookup, 2026-12-22 19:22 |
| Ostinato | 1.0.2 (iOS 15.0 or later) | `4f399e7f`, `pubspec.yaml:19`; shared account code `5b15308e` (below `core:`, inside `packages/motion_account/lib/src/`) | public lookup, 2026-12-22 19:22 |

The version numbers of the source and of the store record are the same; that a store build was made from exactly this commit is not something the public record shows.

Where questions come from: **P** the product page's own FAQ (`src/data/product-showcase.ts`), **G** the general questions on `/support`, **S** the product's own support page or store text, **O** the FAQ source of Ostinato (`docs/support/FAQ.md` in its repository). The public review feed of the App Store (first page, Türkiye and United States, 2026-12-22 19:22) held no entry for the three products, so no question comes from a review.

## LifeOS

| Anchor | Question from | Proof |
|---|---|---|
| `lifeos-account` | P | Store text: "email account is optional"; the purchase carries the signed-in account, `lib/core/services/subscription_service.dart:400-415` |
| `lifeos-devices` | P | Store record above |
| `lifeos-health-data` | P | Apple Health is only read, `ios/Runner/Info.plist:89-99`; sending records to the cloud is off, `lib/core/config/runtime_flags.dart:10`; store text: "Your records are stored on your device; LifeOS does not send them to the cloud" |
| `lifeos-new-phone` | O 15, asked for LifeOS | `lib/core/config/runtime_flags.dart:10`; what the file holds and that it stays inside the app: `lib/l10n/app_en.arb:3883,3887`, `app_tr.arb:3619,3623`; Backup row: `lib/features/settings/settings_screen.dart:320`; the tab "Me" opens the settings: `lib/l10n/app_en.arb:2607`, `app_tr.arb:2444` |
| `lifeos-cancel` | G | Store text (manage and cancel in the App Store settings); deleting the account does not cancel: `lib/l10n/app_en.arb:2251` |
| `lifeos-restore` | G, S | Way: `lib/features/settings/settings_screen.dart:209-211`, `lib/features/paywall/paywall_screen.dart:128,528-539`; labels: `lib/l10n/app_en.arb:123,2203`, `app_tr.arb:122,2144`; verification and accounts: `app_en.arb:124,5862`, `app_tr.arb:123,5591` |
| `lifeos-delete-account` | P, G | `lib/features/settings/settings_screen.dart:377`; page `/delete-account/lifeos`; the subscription goes on: `lib/l10n/app_en.arb:2251` |

## Braavolabs

| Anchor | Question from | Proof |
|---|---|---|
| `braavolabs-platforms` | P | Store record above; store text (web application with an iPhone companion) |
| `braavolabs-models` | P, S | Own key or local provider, usage not included: `lib/i18n.ts:297-298`; store text (provider costs are yours) |
| `braavolabs-paused` | S | Approvals: `lib/i18n.ts:76,431,436,440` ("The pipeline will halt"); paused workspace: `lib/i18n.ts:57` |
| `braavolabs-failed-step` | P | `app/runs/[id].tsx:506-521,767-790`, `lib/i18n.ts:380`; store text: "Failed runs: ask AI to explain a failure and suggest a fix. The answer is AI-generated; check it before acting." |
| `braavolabs-data` | P | The answer points to `/privacy/braavolabs` and says nothing else |
| `braavolabs-cancel` | G | `app/settings/plans.tsx:521-537`, `lib/i18n.ts:315-316`; store text: "Deleting your Braavolabs account does not cancel a store subscription" |
| `braavolabs-restore` | G | `app/settings/plans.tsx:201,627`, `lib/i18n.ts:305` |
| `braavolabs-delete-account` | G, S | `app/settings/delete-account.tsx`, `lib/i18n.ts:159,624-630`; by email: `https://www.braavolabs.com/legal/account-deletion`, read 2026-12-22 19:22:12 |

## Ostinato

The Ostinato answers now follow the FAQ source of version 2.0.0 (commit `10c462a`), sentence by sentence; they are published only when 2.0 is in the stores. The proof column below was read for 1.0.2 and has to be read again for 2.0 on that day. Left out of the source answers: the written address of the deletion section (the page links to it), "You can try these" (section 9), the "never saves, never sends" clause (section 10) and "We have not tested moving progress with a phone backup" (section 15), the last three because the word rule of `tests/support-faq.test.tsx` reads them as price or service promises.

The number is the section of the FAQ source. `tests/support-faq-source.test.ts` compares every sentence with an extract of it.

| Anchor | Source | Proof in the published version |
|---|---|---|
| `ostinato-courses` | O 1 | `lib/app/ostinato_release_policy.dart:29,36`; microphone: `lib/app/screens/v1_home_copy.dart:47-49`; tuner: `lib/app/screens/library_screen.dart:216-223`; store text (voice and piano coming soon) |
| `ostinato-download` | O 2, P | Store record above |
| `ostinato-teaches` | O 3 (the source still holds the former question) | Courses and topics: `content/v1/gtr`, `content/v1/ear`; the app listens in measured lessons only: `lib/app/practice/loop/v1_course_catalog.dart`; singing lines follow an age question: `lib/app/voice/ear_singing.dart` |
| `ostinato-membership` | O 4 | `lib/app/course_access.dart:82-85`; tied to the account: `lib/app/membership_copy.dart:7-8`; free tuner: `lib/app/screens/library_screen.dart:216`; store text (level 1 free, no account) |
| `ostinato-restore` | O 5, G | `lib/app/ostinato_membership_page.dart:372-374,512-513`; label `core:motion_account_localizations.dart:1426-1428`; way: `lib/app/screens/settings_screen.dart:118-131` |
| `ostinato-cancel` | O 6, G | `lib/app/ostinato_membership_page.dart:523-528`; label `core:motion_account_localizations.dart:1458-1460`; deletion does not cancel: `:1557-1559` |
| `ostinato-audio` | O 8, P | `lib/app/screens/settings_copy.dart:9-11`, `ios/Runner/Info.plist:49-50`; own recording off by default: `lib/app/practice/own_recording/own_recording_preference.dart:24-33`; when the file is deleted: `own_recording.dart:8-16,45-52` |
| `ostinato-not-heard` | O 9 | Access: `lib/app/tuner/tuner_copy.dart:142`; Voice Isolation, headset, Bluetooth, closer, quieter place: `lib/app/practice/setup/setup_wizard_screen.dart:345-363,418-431,459` |
| `ostinato-camera` | O 10 | `lib/app/screens/settings_screen.dart:164-180` (both sentences); `lib/app/ostinato_release_policy.dart:46` |
| `ostinato-tuner` | O 16 | `lib/app/screens/library_screen.dart:216-223`, `lib/app/tuner/tuner_copy.dart:8-10,28-41` |
| `ostinato-languages` | O 11 | 14 tags: `lib/app/app_translation_catalog.dart:11-24`; choice in Settings: `lib/app/screens/settings_screen.dart:253-300` |
| `ostinato-progress` | O 15 | `lib/app/screens/v1_home_copy.dart:71`; no sync: `lib/app/ostinato_release_policy.dart:60`; membership: `lib/app/membership_copy.dart:7-8` |
| `ostinato-sign-in` | O 12 | `core:motion_account_client.dart:185,197,208,230`; account button: `lib/app/screens/settings_screen.dart:108-116` |
| `ostinato-delete-account` | O 13, G | `core:motion_account_localizations.dart:925-927,1557-1559`; page section `/privacy/motion#motion-account-deletion` |
| `ostinato-crash-reports` | O 18 | No crash or analytics package in `pubspec.yaml`, `pubspec.lock` or the shared code (searched: sentry, firebase, crashlytics, amplitude, posthog, mixpanel) |

O 17 (how to reach support) is the page itself. O 14 (who can use the app) belongs to the privacy page.

## Renewing

1. **A product publishes a version.** Read the published tag, check every line of its table, correct the answer, the twelve translations and the proof together, and look whether a question kept in the notes can be answered.
2. **Ostinato's FAQ source changes.** `node scripts/renew-ostinato-faq.mjs <path to a clone of the Ostinato app> <commit>` compares the extract `tests/fixtures/ostinato-faq.source.md` with the source. It names each section whose text changed (read it again), each new section, and each kept statement that is gone; in the last two cases it writes nothing until answer and extract are corrected. Then `pnpm exec vitest run tests/support-faq-source.test.ts`. The published version decides what the page says.
3. **A new question.** Add it with a new `id` in `src/data/support-faq.ts`, its row here, its anchor in `tests/support-faq.test.tsx` and the translations (`pnpm verify:translations` names the missing ones). `tests/support-faq.test.tsx` fails when a question has no row here. An Ostinato question also needs its statements in the extract.
