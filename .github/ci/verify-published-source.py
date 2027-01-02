from pathlib import Path, PurePosixPath
import fnmatch
import hashlib
import json
import os
import re
import subprocess
from urllib.parse import quote

root = Path(__file__).resolve().parents[2]


def reject_duplicate_keys(pairs):
    """WEB-091: json.loads keeps the LAST duplicate key, a reader sees the first. Refuse any duplicate."""
    seen = {}
    for key, value in pairs:
        if key in seen:
            raise SystemExit(f"duplicate JSON key: {key}")
        seen[key] = value
    return seen


def load_json(path):
    return json.loads(path.read_text(), object_pairs_hook=reject_duplicate_keys)


manifest = load_json(root / ".github/ci/published-files.json")


def require(condition, message):
    if not condition:
        raise SystemExit(message)


baseline = {item["path"]: item["sha256"] for item in manifest["files"]}
# Only these exact two candidate tests are added to the immutable baseline.
# Source/focus acceptance: db6579bd20899b4a76f1b3dacea2f4aaef8353d7;
# INDEPENDENT-CLOSEOUT.json SHA256 c1e223834e57c1380b54e83350083b18e17e492806c5d6fbc78947f4fdba3aa7,
# sealed focus RESULT SHA256 21014c14dcd9cc25710fb5713f8d5a12c38c47b85341e4d82a75eb420b6e016e (70 PASS).
# This is candidate source acceptance, not publication or provider acceptance.
REVIEWED_TEST_ADDITIONS = {
    "tests/status-pill.test.tsx": "1e03b7563409a5413e31c7257c1f4541a43740c1186330044767babc175a7616",
    # YL-029 (2026-12-23, Yulalab item brief): the expected sentences follow the corrected texts; no check removed or loosened (a5319bab… → 8b3a2309…, `shasum -a 256`).
    "tests/support-feedback.test.tsx": "8b3a230944b7a665112f90c7eba95bbe25bcc8f0c52e9605e7b395adf1ab418d",
}
# 2026-10-16 approved identity / dated normal-app preview candidate additions.
REVIEWED_VISUAL_ADDITIONS = {
    "public/projects/choreia/icon.png": "619dc97a0fe343dcc0ff9b3d6f3a9990fd6c1e4ef0325266d786cb47ec3c0659",
    "public/projects/choreia/preview-native-20261016.png": "15b494d95a3cdd77ec7cc1a2b0d789c77d2a0e9b3035bec18fe2cf2eec1cf239",
    "public/projects/gravita/icon.png": "b79e16fc548008c72959e48d1ea33a2161a5c5ec37cba1032ad00d50c16d356a",
    "public/projects/gravita/preview-native-20261016.png": "417e77ab63ab6057857a92c8b345083d10f03d3cd869d57a05096f0020abb536",
    "public/projects/jablab/icon.png": "399b21552dfaec9310ff7a9423bd397ed4e83a027a4f1783c111f02f22e1869a",
    "public/projects/jablab/preview-native-20261016.png": "5f6e6ffe9d7da3756f5c811e5f1b1dcc396179e58fa4af699559d820ae1bef45",
    "public/projects/lifeos/preview-onboarding-20261016.png": "20fb36a1a27f80d097ef9bf1881040971cbe6819924014e13344f70664771b85",
    "public/projects/lissom/icon.png": "d0d55a91f156e82af1abdb68252ab971e58f5f10e7b3e36eb3e067d19b8fe418",
    "public/projects/lissom/preview-native-20261016.png": "14ff246c1fd4d366a491e0ff50ef14ba5ca7743d1b8e79cd4be326a0e92f788f",
    "public/projects/ostinato/icon.png": "6db03e9cdc6da965fc88ed28e6fd7f78aedf02a5d3fe4927bacffdd6b6a57b73",
    "public/projects/ostinato/preview-native-20261016.png": "3c09f2db71e40128a659a028ded727c0a1c5c820fb572e3a00a1325ec22ce89f",
    "public/projects/ostinato/preview-written-lesson-20261016.png": "745e683b1b490258e99a1fb8a798e198e4b05c17e11386eb42743b259168e377",
    "src/components/experience/presentation-canvas.ts": "263df36aca5b6dc08d02e09208d6c37e53d58669301890c67ae6aa187ace4110",
    "src/components/experience/storyboard.ts": "aef2382eb988e7da026d78dee51a0b952cd3add0348deac58cbba39c93d36be3",
    # YL-098c (2026-12-23, founder's yes to question 27): the six frames of the works room are asked for as their committed WebP twins of the same size
    # (b9cda4bf… → 875e5c76…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes to question 33, point g): the old row of six faint product screens before the values and its loading are taken out; nothing else in the journey changes (875e5c76… → fd7e939b…, `shasum -a 256`).
    "src/components/experience/useShowcaseTextures.ts": "fd7e939b119083c056f80bb36c73d82e8794ffcb777292da7a0b632a83d1f24b",
    # WEB-016 (approved, Yulalab Yonetim 2026-12-04): <picture>/<source type=image/webp> added; the PNG originals are byte-identical.
    # YL-043 (2026-12-23, Yulalab item brief): one colour class, the caption in the dark box takes the stronger grey (contrast); no text changes; founder approval it is NOT (8e8f3b65… → bbcc0dbe…, `shasum -a 256`).
    "src/components/projects/DevelopmentPreviewSection.tsx": "bbcc0dbe8e4d17ec92b6ed478ef383e8379db556d3c1e8514bfc6457b7a449b7",
    # YL-082 (2026-12-22, Yulalab item brief): records (file, alt text, date, design direction) of the five Braavolabs boards drawn by our own script,
    # the name of their design direction and the sentence that their data is made up; no other text (`shasum -a 256`); not a founder approval. YL-029 (2026-12-23): Turkish and English wording only (e9c00c48… → 2381bb87…).
    "src/data/product-presentations.ts": "2381bb877fae2ea030326923233e1c851eef5f8d0b71e6fddce26458b956629f"
}
# END APPROVED VISUAL ADDITIONS
# 2026-10-20 user-approved A3 source/test/message candidate snapshot.
# Historical test/visual hashes above remain unchanged. This exact candidate set
# explicitly supersedes only two earlier visual-source hashes; it does not
# establish a publication, provider, device or security acceptance.
# Evidence: workspace/implementation-01-2026-10-19/ci-correctness-source-snapshot.json
# This helper has no self hash in the candidate set.
REVIEWED_A3_SOURCE_HASHES = {
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (125c2245… → 02ffc589…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (02ffc589… → 1a0a1b31…, `shasum -a 256`).
    # YL-029 (2026-12-23, second reader): two arrows point the other way in Arabic (1a0a1b31… → b8d48052…, `shasum -a 256`); not a founder approval, no native speaker.
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (b8d48052… → 89f3d915…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (89f3d915… → 058d47d6…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (058d47d6… → ab159c22…, `shasum -a 256`).
    "messages/ar.json": "ab159c22d91d86d94d5df8685573a34cc1ece7a78c1f2c0edd3df40a4720f53c",
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-082 (2026-12-22, Yulalab item brief): records (file, alt text, date, design direction) of the five Braavolabs boards drawn by our own script,
    # the name of their design direction and the sentence that their data is made up; no other text (`shasum -a 256`); not a founder approval.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (4a8952f7… → 1672eac3…, `shasum -a 256`).
    "messages/content-ar.json": "1672eac3e144d92e27751cb6dfc68fee2ba10660cfcc8772dd73b686f936bfbf",
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (ba858ea5… → b705c0fd…, `shasum -a 256`).
    "messages/content-de.json": "b705c0fd9e6c780f056fdfef8bacabbd24a4c6b81bf33b3023712d77356546f4",
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (c647fb38… → cb4f7d98…, `shasum -a 256`).
    "messages/content-es-419.json": "cb4f7d9886999700dcd2936122b66ac0c533774ead51132b7596b6f8a76186f0",
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (03ecaccd… → fbdab862…, `shasum -a 256`).
    "messages/content-fr.json": "fbdab8628e10e9758ff3580ca60b115f0b80ac18c436c385c02a3356648a2522",
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (316b2b56… → ce1844ed…, `shasum -a 256`).
    "messages/content-ja.json": "ce1844ed76705cd243d1e0ab1b1415891f9e268645003a5ffcc234fe73b42d11",
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (c4b5795e… → 898c5eb6…, `shasum -a 256`).
    "messages/content-pt-BR.json": "898c5eb6813bfa9ae379c349a312ab81bd54f7cf0d6ed8fbc8f12b0516b4d3a5",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (2bd39b8b… → c9da9549…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (c9da9549… → 6cc56ac4…, `shasum -a 256`).
    # YL-100 (2026-12-23, Yulalab item brief; form of address chosen by the founder 2026-12-22): German says "Sie" in the last seven texts that said "du", and the three sample tasks of the Braavolabs try-out are infinitives; no other text, no new claim (6cc56ac4… → a8d494f3…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (a8d494f3… → 6bc5191e…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (6bc5191e… → 5bfa58e3…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (5bfa58e3… → 5af049ac…, `shasum -a 256`).
    "messages/de.json": "5af049acaf955b8fedb2534486de4499a9371c548a6a7a52344b369751b3978c",
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (89550036… → 5d9f16a6…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (5d9f16a6… → 3230ccde…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (3230ccde… → 6982e6f9…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (6982e6f9… → f0b31a39…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (f0b31a39… → 3b84e376…, `shasum -a 256`).
    "messages/es-419.json": "3b84e376002cf86e86894f161fd2c4f94117c8e302accbcedd837667189b4a7a",
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (91caeb23… → 3ccf3ab8…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (3ccf3ab8… → 64d1eb92…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (64d1eb92… → 982e24e8…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (982e24e8… → 0568a1e7…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (0568a1e7… → 2e1a8df9…, `shasum -a 256`).
    "messages/fr.json": "2e1a8df9e57ac855ef86486bd73aaf606c0885ec2bb8814ba13b5f0e240f3d14",
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (09e3ed13… → da0f262e…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (da0f262e… → b331a0fa…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (b331a0fa… → 1348b001…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (1348b001… → e965c0dd…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (e965c0dd… → d26be873…, `shasum -a 256`).
    "messages/ja.json": "d26be873802032405a069d628281b65b0dff1df2abdc5bb5568f87fb2319985f",
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (f6c8f7e6… → 57047400…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (57047400… → 41c25785…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (41c25785… → e547a0ff…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (e547a0ff… → 62c41e13…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (62c41e13… → 12b8027f…, `shasum -a 256`).
    "messages/pt-BR.json": "12b8027f63dbb2a2eabb8708afd692b62846f89425a971642d11121cedac6c98",
    # YL-066 (2026-12-22, Yulalab item brief): the report names all 14 form languages; no check changed (`shasum -a 256`).
    # YL-073 (2026-12-22, Yulalab item brief): one check added, an open mark in a legal text stops the build; no check removed or loosened (`shasum -a 256`).
    # YL-110 (2026-12-23, Yulalab item brief): src/data/legal-places.ts (the address of the release) needs no second translation once
    # it is complete there in all 14 languages; one language empty still stops the build, and an open mark in it now does too. No other file changes (`shasum -a 256`).
    "scripts/verify-translations.ts": "0f11491c939038ec20fda5cd498d2bc48828835da7bc3f8667e80cf4797bed48",
    "src/data/privacy-copy.ts": "94c5753e6ae551d939a01b8e57f13ce1cb0abf6b0ea174fa98e1a886a3e409dd",
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): DEFAULT_LOCALE is English, localePath and localeAlternates follow it; the filter for Chinese browser languages went with its only caller (ac11fe3f… → df9ff99c…, `shasum -a 256`).
    # D14 (the former /en addresses answer 308): code and its tests only, no text a visitor reads; founder approved the status, not these bytes. Renewed as for a repair. (df9ff99c… → 37c66ee7…, `shasum -a 256`)
    "src/i18n/locales.ts": "37c66ee7814c461d8ab702c926da1552a9cb555f3a7dcc5a8b1b672c858c3c37",
    # YL-072 (two independent reviews 2026-12-22): `challenge_unavailable` joins the 503 answers that mean "nothing was stored".
    # YL-065a: supportsLeadIntake asks the language contract (src/i18n/process-locale.ts); same answer for every value.
    # YL-066 (2026-12-22, Yulalab item brief): the forms open in every page language; the process language and the page language are sent side by side; the success rule is unchanged (`shasum -a 256`).
    "src/lib/forms/lead-submission.ts": "c7d3e0b3ecb9b7aea7f94cfcba78df87176fd75f1948a0e33fb5fe1baa5ecfbf",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    "src/lib/localized.ts": "6470ab7b30604cfe7903dfb78692aff8fc76e83255f1dad0b80aa3e5f889c610",
    "src/lib/site-origin.ts": "eb11a1a5a776609d82332d11868430552f9981775456dddaad96fb46f1c19657",
    # YL-072: the closed text is now followed by the mail link; jsdom's 0 ms selectionchange (focus) runs before the timer count.
    # YL-065b (two independent reviews 2026-12-22): both forms also send the page language (`displayLocale`); assertions only added.
    # YL-066 (2026-12-22, Yulalab item brief): the Studio form is checked in the page language instead of closed; nothing is sent, as before (`shasum -a 256`).
    "tests/client-forms.test.tsx": "8344657c992fd786a200caf546c937bd1a748f322fa6cdd3960640ddd4c89dc4",
    "tests/content-locale-wiring.test.tsx": "c355a79af8bbd9685069156a814841e841b5024f7474637d999472d39e0f692d",
    # YL-041 (2026-12-23, night order): the hidden path is read from the register, because the page data no longer carries it; same checks
    # (b36dc467… → 20234a92…, `shasum -a 256`); not a founder approval.
    # YL-085 (2026-12-27, Yulalab item brief): the opening stands in a part of its own for React, and the test looks for it there; same expectations; no new look; founder approval it is NOT (20234a92… → e3e8bd2e…, `shasum -a 256`).
    "tests/experience-locale-content.test.tsx": "e3e8bd2ecb8b5d8b37bbe3b43de5c53fd82a9a00af5c3bbf7be358a8b94cec1a",
    # YL-092 (2026-12-25, Yulalab item brief): a message asks in three trips instead of one question after the other; the same
    # checks on the new statements, and one more for an answer that never comes (cedd7a69… → cd241a47…; then the opening words with the time limit for the database, exactly compared → 337ffd5a…; then the time after which the database ends a silent form → 0fb0c6b1…, `shasum -a 256`); not a founder approval.
    # YL-110 (2026-12-27): a database connection that comes late and unused is given back, not destroyed; the test expects that (0fb0c6b1… → 5a442fb5…, `shasum -a 256`); founder, 2026-12-27, to a session changing such a hash for a repair: "Evet, onarımlarda" (question 64); diff read by the Git manager.
    "tests/leads-contract.test.ts": "5a442fb5f152ff24346c97cc206e25da37526f5eddf150a6ff4445b6df017ab0",
    # YL-066 (2026-12-22, Yulalab item brief): form in 14 languages with the switch on, today's pages with it off (`shasum -a 256`).
    # YL-104 (2026-12-25): the first sentence and the description name the form only while the page shows it, 14 languages; nothing taken out (10589778… → 0e8098af…, `shasum -a 256`).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (0e8098af… → 87c9687d…, `shasum -a 256`).
    "tests/locale-pages.test.tsx": "87c9687df991d859afe158989d30d29a02aba811d4556248a3aea9da9ae5f605",
    "tests/locale-routing.test.ts": "da74729a065a1b47f79e426236458b471b25054585a8cd493a07e642f67af1cb",
    # YL-043 (2026-12-23): two new cases, the focus after a language change in the menu drawer; no old case changes (7f02382b… → 6397e2bd…, `shasum -a 256`).
    # YL-LANG2 (2026-12-25): one new case in two forms, the list takes no choice until the scripts are there; no old case changes (6397e2bd… → cf5d2d2b…, `shasum -a 256`); not a founder approval.
    # WEBSITE-M04 (2026-12-31): one new case, the list follows the page when it is shown again after Back; no old case changes (cf5d2d2b… → c8abc758…, `sha256sum`); founder approval it is NOT.
    "tests/locale-switcher.test.tsx": "c8abc7583f96e5ce7ced022d8c5416edc7c72bfc63532a96f439a3be441630e2",
    # WEB-178 (independent review 2026-12-13): authorisedForMail added to the budget test's mocked module.
    # WEB-235 (2026-12-16): template ids in the fixture are obviously fake (tests/helpers/fake-template-ids.ts); (1b79d384… → b63bbe13…, `shasum -a 256`).
    # YL-061b (2026-12-21, Orchestration brief YENİ-25 single trigger): the route drains through the consumer lease, so the three scripted route tests expect the lock/unlock step and one busy test is added (b63bbe13… → b03e3b2d…, `shasum -a 256`); not a founder approval.
    # YL-061c1 (2026-12-22, Orchestration brief YL-061 slice c): the drain takes and releases a lease row instead of a session advisory lock, so the scripted route tests expect those statements and every transaction carries its limits (b03e3b2d… → 17029224…, `shasum -a 256`); not a founder approval.
    # YL-061c2 (2026-12-22, Orchestration brief YL-061 slice c): the scripted drain tests expect the send marker commit before the send and the row lock after it; a held row answers 503; no send that a slow database would cut short (17029224… → 60101904…, `shasum -a 256`); not a founder approval.
    # YL-061c2 (2026-12-22): the marker statement returns its exact time (60101904… → e9aaba26…, `shasum -a 256`); not a founder approval.
    # YL-061c3 (2026-12-22, founder decision 6 of 10:31, automatic resend): the scripted drain tests expect the claim to read the marker and a verification mail to count its attempt with the marker (e9aaba26… → 02d2bf90…, `shasum -a 256`); the bytes themselves are not a founder approval.
    # YL-067 (2026-12-22, Yulalab item brief): the made-up settings name the approved sender Yula Lab; no other line (`shasum -a 256`).
    # YL-071 (2026-12-22, Orchestration brief YL-071): the scripted drain tests expect the lock on the data request before the time check (02d2bf90… → 89ab4423…, `shasum -a 256`); not a founder approval.
    # YL-062 (2026-12-22, Orchestration request on the two clocks): the scripted drain tests expect the delivery stamp never before the row's creation (89ab4423… → c2868936…, `shasum -a 256`); not a founder approval.
    # YL-062 (2026-12-22): both changes together, YL-067's sender name and the line above (6e3bf8e4… and c2868936… → 799be85b…, `shasum -a 256`); not a founder approval.
    # YL-063b (2026-12-22, Yulalab item brief): the link token of a data request is computed with the address of the request (799be85b… → 28e221a1…, `shasum -a 256`); founder approval it is NOT.
    # YL-110 (2026-12-23, Yulalab item brief): one import line, the test holds the sender it speaks to; no case changed (28e221a1… → 1337cae0…, `shasum -a 256`); not a founder approval.
    # YL-110 (2026-12-27): the mail run waits up to 5 s for its connection and says when none came; the late connection is given back unused (1337cae0… → 1bc830fd…, `shasum -a 256`); founder, 2026-12-27, to a session changing such a hash for a repair: "Evet, onarımlarda" (question 64); diff read by the Git manager.
    "tests/mail-budget.test.ts": "1bc830fd093029a8ac6be6272f548f9e5c21e967b220bb0c92309d77e6d55f42",
    "tests/privacy-rights-copy.test.tsx": "0fc6bebd2cb228c441edbe79299dfd2e25e2614df0ef70188bbe3b7ba0745fa6",
    # WEB-016 (approved, Yulalab Yonetim 2026-12-04): <picture>/<source type=image/webp> added; the PNG originals are byte-identical.
    # YL-043 (2026-12-23, Yulalab item brief): one colour class, the caption in the dark box takes the stronger grey (contrast); no text changes; founder approval it is NOT (8e8f3b65… → bbcc0dbe…, `shasum -a 256`).
    # YL-090 point 28 (2026-12-23, Yulalab item brief): the picture's alternative text repeated its caption, now empty; the caption is unchanged
    # (bbcc0dbe… → 4250fb88…, `shasum -a 256`); not a founder or legal approval.
    "src/components/projects/DevelopmentPreviewSection.tsx": "4250fb886c2aa54e3ab8ebda44ae63f6fd8c6e43c85cff1eb2b9afb98e6e7b5d",
    # YL-029 (2026-12-23, Yulalab item brief): Turkish and English wording only (one form of address, one spelling) (e9c00c48… → 2381bb87…, `shasum -a 256`).
    "src/data/product-presentations.ts": "2381bb877fae2ea030326923233e1c851eef5f8d0b71e6fddce26458b956629f",
    "tests/structured-data-honesty.test.tsx": "0e107fa8469f8e4b543bbfeb3d77529f2e726fef6caf63bb2fe3fdf41f4dcfe5"
}
# BEGIN REVIEWED THEME14 SOURCE HASHES
# Exact candidate bytes; older A3/test/visual maps remain historical.
# Browser/provider/publication acceptance is explicitly open.
# WEB-091 p2 (approved, Yulalab Yonetim 2026-12-02): BITIRME-PROGRAMI.md and DEFTER.md were archived byte for byte to
# docs/arsiv/ and removed from the repository root, so their two entries are removed here; the two root paths are
# reviewed deletions (refresh-pins.py --receipts --delete ... --delete-reason), not silent drops.
REVIEWED_THEME14_SOURCE_HASHES = {
    # WEB-115 (2026-12-02, Orchestration emri; OST-111 hukuk metni düzeltmeleri): messages/content-*.json (12 dil) ve
    # src/app/[locale]/privacy/page.tsx bayt özetleri bilerek güncellendi; gerekçe PR WEB-115 açıklamasında.
    # (K3, Orchestration kararı 2026-12-02: 12 katalogda "onaylanmamış genç hesabı ... en geç 30 gün" cümlesi yeniden yazıldı.)
    # WEB-118 (2026-12-03, Orchestration kararı; main'e #180 ve #183 sonrası alındı): src/app/[locale]/privacy/lifeos/page.tsx destek
    # saklama cümlesi ("90/120 gün") "gerektiği sürece saklarız; yasal saklama yükümlülüğü sona erdiğinde sileriz" olarak bilerek
    # değişti; 12 messages/content-<dil>.json kataloğuna yeni İngilizce anahtar (çeviriyle) EKLENDİ (+1 satır, main'e göre). Bu
    # 12 satırın özetleri birleşik (main + WEB-118) bayt içeriğinden yeniden hesaplandı; Motion cümleleri (#180) ve Motion+ sözü
    # (#183) satırları değişmedi, LifeOS cümlesi yalnız LifeOS sayfasında.
    # messages/<dil>.json özetleri main'inkiyle aynıdır (WEB-118 onlara dokunmaz). Avukat görüşü iddiası yok.
    # WEB-121 (2026-12-03, Yulalab Yönetim emri): eski İngilizce anahtar ("Support conversations: deleted 90 days after the last
    # message and permanently removed within 120 days at the latest.") artık kimse kullanmadığı için 12 messages/content-<dil>.json
    # kataloğundan ÇIKARILDI (dil başına tek satır silindi, başka satıra dokunulmadı); bu 12 özet silme sonrası baytlardan yeniden
    # hesaplandı. Kullanım araması src/, tests/, scripts/, e2e/ ve depo geneli (messages/ hariç) için boş çıktı.
    # (WEB-115 parça 2, OST-165 yanıtı, Orchestration kararı 2026-12-02: 12 katalogda Motion saklama cümleleri — destek yazışmaları,
    # sağlayıcı günlükleri, yedekler, silme talebi/Hesabı sil — yeniden yazıldı; gözden geçirme sonrası destek cümlesi
    # "sonuçlandırırız / complete the request" anlamında 12 dilde hizalandı.)
    # WEB-117 (2026-12-02, Orchestration kararı K2 (a); OST-165 yanıtı): messages/<dil>.json (14 dil) içinde dört proje için
    # pitch3Body/note "Motion+ beş uygulamayı kapsar" sözü "Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve
    # Ostinato'da sunulmaz" olarak bilerek değişti (şartlar/gizlilik/destek sayfalarındaki Ostinato cümlesiyle aynı aile).
    # Dört src/data/projects/*.ts "Abonelik" açıklamasının İngilizce metni değiştiği için 12 messages/content-<dil>.json
    # kataloğunda tek anahtar (eski İngilizce açıklama) yeni İngilizce açıklama ve çevirisiyle bilerek değiştirildi (K1,
    # verify:translations). Çeviri kalitesine yerli gözle bakılmadı.
    # WEB-127 (2026-12-03, Yönetim emri; ALTCHA istemcisi): messages/<dil>.json (14 dil) içine yeni `altcha` ad alanı
    # eklendi (refused, noscript: doğrulanamayan gönderimde e-posta yolu ve JavaScript'siz yedek). Başka anahtara dokunulmadı.
    # src/lib/forms/lead-submission.ts (A3 sözlüğünde): reddedilen yanıt gövdesindeki `contact` adresi (e-posta biçimi
    # doğrulanarak) sonuca taşınır. tests/client-forms.test.tsx (A3 sözlüğünde): yalnız kanıt kancasının bayrak-kapalı
    # sözleşmesine taklit edilmesi (3 test dosyasında aynı vi.mock); gönderim sözleşmesi iddiaları değişmedi.
    # main ca88bf98 alımında (2026-12-03) bu taklide yalnız `reset: () => {}` eklendi (kanca artık 403/503 sonrası reset() sunar,
    # formlar çağırır); tests/client-forms.test.tsx özeti bu tek satır için yeniden hesaplandı.
    # messages/<dil>.json'un A3 sözlüğündeki eski girişleri THEME14 tarafından ezilir; etkili olan bu sözlüktür.
    # Çeviri kalitesine yerli gözle bakılmadı.
    # WEB-034 (2026-12-03, Orchestration kararı b2 + 307): next.config.mjs bayt özeti bilerek değişti (yalnız iki yeni 307 satırı:
    # /case-studies/:path* ve /:locale/case-studies/:path* → /lab, permanent:false); src/app/[locale]/operating-system/page.tsx
    # bilerek değişti (vaka çalışması sayısı kutusu ve "vaka çalışmaları" bağlantısı kalktı, istatistik ızgarası 4→3 sütun;
    # genel "Vaka çalışması kapısı" cümlesi duruyor). Vaka rotaları ve bileşeni kaldırıldı (3 reviewed deletion).
    # WEB-070 (2026-12-03, Yulalab Yonetim emri; erisilebilirlik beyani sayfasi, main 261c4925 sonrasi): 12 messages/content-<dil>.json
    # katalogunun basina 16 yeni Ingilizce anahtar (ceviriyle) EKLENDI (+16 satir, baska satira dokunulmadi; sayfa metni
    # src/app/[locale]/accessibility/page.tsx). 14 messages/<dil>.json dosyasina tek anahtar eklendi (footer.navAccessibility,
    # +1 satir; Footer'daki "Erisilebilirlik" baglantisi). tests/locale-routing.test.ts:66 sitemap sayimi 29 -> 30 yol x 14 dil
    # (/accessibility STATIC_PATHS'e girdi); dosya bayt olarak /case-studies kalkmadan onceki 30 yollu surume doner (A3 haritasindaki
    # da74729a... ile ayni, beklenen). Ceviriler Yulalab Beyan tarafindan yazildi; ana dili konusan biri gozden gecirmedi.
    # Eski ozetler (WEB-034/WEB-102/WEB-115/WEB-118/WEB-121 sonrasi main) -> yeni ozetler yalnizca bu degisiklikle farkli.
    # WEB-076 (2026-12-04, Yonetim onayi): README.md "Verification" bolumune "Local database for the database-backed tests"
    # alt bolumu eklendi (+22 satir, -0; baska satira dokunulmadi): yerel test PostgreSQL'i ortak 5432 yerine port 3390'da, ayri
    # veri dizininde ve yalniz 127.0.0.1'de calistirma tarifi; tarifin yerelde kosturulmadigi (dogrulanmadi) README'de yazili.
    # Kod, test ve CI degismedi. Ozet degisiklik sonrasi baytlardan `shasum -a 256` ile hesaplandi; Yonetim gh ile dogruladi.
    # WEB-153 (Yulalab Orchestration onayi 2026-12-11): Vercel kalintisi temizligi (31ed44a7… → 5ad7d018…, `shasum -a 256`).
    # 2026-12-11 (Yulalab Orchestration emri): README.md belge-kod eşitlemesi (sürümler, dil listesi, iç bilet kodu ve depo dışı yol temizliği; 5ad7d018… → 01d7e8f4…, `shasum -a 256`). Yalnız belge metni; kod değişmedi.
    # 2026-12-11 (Yulalab Orchestration emri, iki kipli CI): README.md ana sayfa anlatımı (2B varsayılan, 3D deneyim sahnesi yalnız bayrakla) ve e2e iki kip komutları (01d7e8f4… → 7c267757…, `shasum -a 256`). Yalnız belge metni; kod değişmedi.
    # 2026-12-21 (YL-021): README.md states the static contract (no 900 s revalidation) and links docs/operations/registry-expiry.md (7c267757… → a1aaff7b…, `shasum -a 256`). Only document text; no code changed.
    # YL-024b6 (founder decision 5, 2026-12-22): Gravita/Lissom/JabLab/Choreia shown as In research in 14 locales; README rows and messages follow.
    # YL-022b (2026-12-22): README.md product table is now written by scripts/write-readme-rows.ts from the registry between two marks (cdfd5a0b... -> 92161f04..., `shasum -a 256`). Only document text.
    # YL-083 (2026-12-23): README.md statements that no longer matched the code are put right: Next.js version, mails per run,
    # answers of the forms, timers, list of addresses (90715d7b... -> 2f6f33b2..., `shasum -a 256`). Only document text.
    # YL-084b (2026-12-23): README.md says Next.js 16 in the badge, forms in 14 languages, what the build without the 3D scene is,
    # and that CI also runs on main (2f6f33b2... -> 752af913..., `shasum -a 256`). Only document text.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the line about languages and addresses (752af913… → a690c81f…, `shasum -a 256`).
    "README.md": "a690c81ffe8dfcf9e774c778efa2009893e193086ec02c64b041713fcc124beb",
    # WEB-070 birlesim (main a118b577 sonrasi alindi, 2026-12-03): messages/content-*.json (12) ozetleri bu dalin (WEB-070 katalog
    # eklemeleri + ar/hi/ko nuans duzeltmesi) baytlaridir; main bu dosyalara dokunmamisti. messages/<dil>.json (14) = main
    # (WEB-127 `altcha` ad alani + WEB-102 de.json Sie hitabi) + WEB-070 footer.navAccessibility (+1 satir/dil); ozetler
    # birlesik baytlardan `shasum -a 256` ile yeniden hesaplandi.
    # WEB-071 (2026-12-04, Yonetim emri; alt bilgi guvenlik iletisimi baglantisi): 14 messages/<dil>.json dosyasina tek anahtar
    # eklendi (footer.navSecurity, navAccessibility'nin hemen arkasina, +1 satir/dil; baska satira dokunulmadi). Baglanti
    # /.well-known/security.txt'e gider (Footer.tsx, nav-config.ts FOOTER_TRUST_NAV). Bu 14 ozet degisiklik sonrasi baytlardan
    # `shasum -a 256` ile yeniden hesaplandi. Ceviriler Yulalab Beyan tarafindan yazildi; ana dili konusan biri gozden gecirmedi.
    # WEB-072 (2026-12-04, Yonetim onayi): 14 messages/<dil>.json dosyasina tek anahtar eklendi (footer.navDeleteAccount,
    # navSupport'un hemen arkasina, +1 satir/dil; baska satira dokunulmadi) ve src/lib/types.ts'e ProductPublicRecord icin iki
    # istege bagli alan (deleteAccountUrl?, deleteAccountSource?; +8 satir, -0). Hukuk metni degismedi. Ozetler degisiklik sonrasi
    # baytlardan `shasum -a 256` ile yeniden hesaplandi. Ceviriler Yulalab Beyan tarafindan yazildi; ana dili konusan biri
    # gozden gecirmedi.
    # WEB-069 dilim 3 (2026-12-04, Yonetim onayi): kullanilmayan 5 landing.banner* ceviri anahtari (bannerCardTopLabel,
    # bannerCardBottomLabel, bannerWord, bannerCaption, bannerSpec) 14 messages/<dil>.json dosyasindan silindi (-5 satir/dil, baska
    # satira dokunulmadi; tek kullanici dilim 1'de silinen YulaBanner.tsx idi; scripts/translation-same-as-en.json'daki 43 bayat girdi
    # ayni commit'te cikti, yoksa verify-translations "stale allowlist entry" verir). src/app/globals.css: .mesh-default ve
    # .placeholder-stripes kurallari ile reduced-motion listesindeki .mesh-default::before/::after satirlari silindi (+1/-31;
    # .drift-*, keyframes ve .scroll-marquee* KALDI). src/lib/types.ts: CompanyConfig.brand tipi silindi (-4; src/data/company.ts'teki
    # brand nesnesi ile birlikte, tek tuketici YulaBanner idi). Ozetler degisiklik sonrasi baytlardan `shasum -a 256` ile yeniden
    # hesaplandi; Yonetim 16/16'yi salt-okur dogruladi (raporlar/WEB-069/sha-dogrulama-d3-d0381f0b.md).
    # WEB-160 (Yulalab Orchestration görevi 2026-12-11, OST-111 B satırları): 14 messages/*.json ve 12 messages/content-*.json — Motion "beş uygulama"
    # anlatımı sayısız anlatıma, Ostinato ses beyanı (isteğe bağlı kayıt, geçici WAV), "MIDI, reference audio" kartı çıkarıldı. Özetler `shasum -a 256` ile hesaplandı.
    # WEB-160 düzeltme turu (2026-12-11, Yulalab Yönetim incelemesi; PR #226): ayar adı uygulama kataloğuyla eşitlendi (de/id/pl/zh-Hans), Motion gizlilik ve
    # hesap silme sayfalarına "yalnız Ostinato yayımlı" cümlesi, sürüm özetine mikrofon maddesi ve Lehçe dil bilgisi düzeltmesi (12 katalog); origin/main (9c283e3b) alındı, özetler birleşik baytlardan `shasum -a 256` ile yeniden hesaplandı.
    # WEB-160 ek (2026-12-11, Yulalab Yonetim incelemesi; PR #226): src/data/legal-versions.ts delete-motion surum ozetine "yalniz Ostinato yayimli" maddesi eklendi (EN/TR metni privacy-motion maddesiyle ayni, 12 katalog anahtari zaten var); bu dosyanin ozeti makbuzdan gelir, bu haritalardaki ozetler degismedi.
    # WEB-155 ek (2026-12-11,Yulalab Yönetim incelemesi; PR #226): gizlilik analitik cümlesi "iki siteyi" kapsar; privacy/page.tsx ve 12 content kataloğunda tek cümle değişti (yeni anahtar eklenmedi), özetler `shasum -a 256` ile yeniden hesaplandı.
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (cdbe841e… → 974acbe6…, `shasum -a 256`). WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (e7e6d97c… → 927f9526…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (927f9526… → 40fb702c…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (40fb702c… → 87cfc46d…, `shasum -a 256`).
    # YL-024b3 (2026-12-22): product.braavolabs.lede names the iOS app (the only phone app today), pitch3Body ("Next up: Company") is worded as planned; same change in all 14 messages/<locale>.json below (ar: 87cfc46d… → 076181d9…, `shasum -a 256`); no new claim.
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (076181d9… → 4acdbdde…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (125c2245… → 02ffc589…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (02ffc589… → 1a0a1b31…, `shasum -a 256`).
    # YL-029 (2026-12-23, second reader): two arrows point the other way in Arabic (1a0a1b31… → b8d48052…, `shasum -a 256`); not a founder approval, no native speaker.
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (b8d48052… → 89f3d915…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (89f3d915… → 058d47d6…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (058d47d6… → ab159c22…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (ab159c22… → bcd8392d…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (bcd8392d… → 5ea201cd…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (5ea201cd… → 436ecddb…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (436ecddb… → bcd8392d…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (436ecddb… → b105f622…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (bcd8392d… → df462c7b…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (df462c7b… → 8fea0059…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (8fea0059… → a0a9c9ad…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (a0a9c9ad… → 2788fbb7…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (a0a9c9ad… → f4c6e1ec…, `shasum -a 256`).
    "messages/ar.json": "e368a1b1d330aea6be58ba5766dce483024340ea08325c8420a1607d706fb55e",
    # WEB-070 gozden gecirme (c): ar/hi/ko katalogunda tek ceviri ("ekran okuyucu turu henuz yapilmadi") "tam tur" cagrisimindan
    # "tur yapilmadi" anlamina cekildi (3 dosya, 1 satir her biri); baska satira dokunulmadi.
    # WEB-010 (2026-12-04, Yulalab Yonetim emri; Braavolabs hesap silme yonlendirmesi, main 7faf3003 sonrasi): next.config.mjs
    # bayt ozeti bilerek degisti (yalniz iki yeni 308 girisi: /delete-account/braavolabs ve /:locale/delete-account/braavolabs ->
    # https://braavolabs.com/legal/account-deletion, permanent:true). 12 messages/content-<dil>.json katalogunun 37. satirina
    # (LifeOS silme baglantisinin altina) tek yeni Ingilizce anahtar ("Delete your Braavolabs account", cevirisiyle) EKLENDI
    # (+1 satir, baska satira dokunulmadi); anahtar privacy/braavolabs ve support SSS baglantisinda kullanilir. Ceviriler Yulalab
    # Beyan tarafindan yazildi; ana dili konusan biri gozden gecirmedi. Ozetler `shasum -a 256` ile hesaplandi.
    # WEB-073 (2026-12-04, Yulalab Yonetim emri ve onayi; yasal sayfalarda "bu surumde ne degisti" kutusu ve surum arsivi, main
    # WEB-150 (2026-12-11, Yulalab Orchestration emri; Braavolabs yaniti 2026-12-05: asil adres www'li, www'siz adres 308 ile ona gider):
    # next.config.mjs bayt ozeti bilerek degisti (iki 308 girisinin hedefi https://www.braavolabs.com/legal/account-deletion oldu; kod 308
    # ayni, yorum satirinda 'www.' eklendi; +3/-3 satir). Baska bu haritadaki dosyaya dokunulmadi. Ozet `shasum -a 256` ile hesaplandi.
    # 061345a7 sonrasi): 12 messages/content-<dil>.json katalogunun basina 17 yeni Ingilizce anahtar (ceviriyle) EKLENDI (+17 satir,
    # -0; baska satira dokunulmadi): 4 arayuz anahtari ("What changed in this version", "This summary does not replace the text
    # itself.", "Previous versions", "English") ve src/data/legal-versions.ts'teki 13 guncel surum maddesi. Ceviriler Yulalab Beyan
    # tarafindan yazildi; ana dili konusan biri gozden gecirmedi (WEB-010 emsali). Hukuk metni degismedi, yalniz ozet kutusu
    # anahtarlari eklendi. Ozetler `shasum -a 256` ile hesaplandi.
    # WEB-073 gozden gecirme duzeltmesi (2026-12-04, Yonetim onayi; PR #211): ayni 12 katalogda Motion gizlilik ozetinin saklama
    # maddesi yeniden yazildi (destek yazismasi, onaylanmamis genc hesabi, veli e-postasi kopyasi taahhudunun kaldirilmasi) ve 1 yeni
    # anahtar eklendi (esasli degisiklik bildirim yolu); her dosya +2 -1 satir (toplam +24 -12), baska satira dokunulmadi; hi
    # katalogunda "unapproved" cevirisi "reddedilmis" yerine "onaylanmamis" anlamina cekildi. ceviriler Yulalab Beyan tarafindan
    # yazildi; ana dili konusan biri gozden gecirmedi. Hukuk metni degismedi, yalniz ozet kutusu anahtarlari. `shasum -a 256`.
    # WEB-073 fark gozden gecirmesi K-b (2026-12-04, Yonetim onayi; PR #211): Motion gizlilik ve silme ozetlerinde "yedekten geri
    # donuste yeniden silme" kesin sozden hedefe yumusatildigi acikca yazildi (2 anahtar yeniden yazildi; her dosya +2 -2, toplam
    # +24 -24, yeni anahtar yok); ceviriler Yulalab Beyan tarafindan yazildi; ana dili konusan biri gozden gecirmedi; hukuk metni
    # degismedi. `shasum -a 256`.
    # WEB-038 (2026-12-04, Yulalab Yonetim onayi; /support ilk yanit hedefi ve urun SSS'i, main 98c51cc9 sonrasi): 12
    # messages/content-<dil>.json katalogunun bayt ozeti bilerek degisti; her birine 3 yeni Ingilizce anahtar EKLENDI (+3 satir,
    # silinen/degisen satir yok): "Our target for a first reply is 3 business days. ...", "For personal data requests, the
    # applicable time limits are set out in the privacy policy." ve "Product questions", cevirileriyle. Ceviriler Yulalab Beyan
    # tarafindan yazildi; ana dili konusan biri gozden gecirmedi (content-pl "Staramy sie udzielic ..." gozden gecirme sonrasi
    # duzeltildi). Ozetler `shasum -a 256` ile hesaplandi ve Yonetim tarafindan gh ile dogrulandi.
    # WEB-237 (2026-12-15, duzeltme turu): 12 messages/content-<dil>.json katalogunda terms surum satiri icin yeni Ingilizce anahtar eklendi, destek sorusu anahtari yeniden adlandirildi; content-hi Hintce silme cumlesi duzeltildi. Ozetler `shasum -a 256` ile hesaplandi.
    # WEB-240 (2026-12-15): 12 messages/content-<dil>.json katalogunda Ostinato "Hesap acmam gerekir mi?" yaniti urune uyduruldu; eski ortak cumlenin anahtari ve cevirisi yerine yeni Ingilizce anahtar (cevirisiyle) kondu (satir sayisi ayni). Ozetler `shasum -a 256` ile hesaplandi.
    # WEB-243 (2026-12-15): ceviri ince ayari, metin dosyalari: content-ja/ko/zh-Hans gizlilik cevirilerinde gecici kayit dosyasi icin "asla yuklenmez" (urun notuyla ayni guc); zh-Hans hesap yaniti "sadece" kaldirildi; zh-Hans/pt-BR/fr urun notunda ve gizlilik cevirisinde bir sey icin tek sozcuk (ders/aula/gonderildi); fr, pt-BR, zh-Hans messages/<dil>.json ve content-fr/pt-BR ayni nedenle
    # WEB-231 (2026-12-16): 14 messages/<dil>.json: accountDeletion.sentBody son cumlesi gecerli baglanti icin kosullandi, yeni accountDeletion.sentExpiry anahtari eklendi (suresi dolmus baglanti: sayfa sonucu teyit edemedigini soyler, formu yeniden gonder); src/data/verification-copy.ts: 14 dilde failed metnine ayni yonlendirme eklendi. Yalniz bu 15 dosyanin ozeti degisti; ozetler sha256 ile hesaplandi, davranis tests/data-request-flow.test.ts ile baglandi.
    # WEB-245 (2026-12-16): ceviri ince ayari 2: content-zh-Hans gizlilik cevirisinde 'ders acilirken' 课程 -> 课时 ve cift 时 giderildi (课时的时候); ayni degisiklik messages/zh-Hans.json urun notunda ve messages/fr.json ana sayfa satirinda (envoye); yalniz bu uc dosyanin ozeti degisti.
    # WEB-241 (2026-12-16): simdiki zaman: yayimlanmamis seyler icin 'sunuldugu yerde' kaydi; Motion+ cumlesi 4 yayimlanmamis uygulamanin urun notu/ozeti (messages/<dil>.json) ve destek yaniti, Google Play ve ucretsiz dersler destek yaniti (content-<dil>.json, ingilizce anahtar degisti); bu surumde yalniz bu dosyalarin ozetleri degisti: messages/<14 dil>.json ve 12 messages/content-<dil>.json (terms/privacy yasal sayfalar degismedi).
    # WEB-241 (2026-12-16, duzeltme turu): 12 messages/content-<dil>.json: projects/*.ts, product-showcase.ts ve destek yaniti Ingilizce anahtarlari yeniden adlandirildi (yayimlandiginda / Google Play kosulu), cevirileriyle; zh-Hans ve hi Google Play kosulu 'eger' bicimine cevrildi.
    # Ostinato metin sinirlari (2026-12-17, Yulalab Orchestration gorevi; Ostinato istegi, kaynak ostinato docs/support/FAQ.md): 12 messages/content-<dil>.json:
    # Motion gizlilik paragrafinin anahtarindan ve cevirisinden "kamera videosu kaydedilmez/yuklenmez" cumlesi cikarildi; Ostinato "Is my audio sent anywhere?"
    # ve "Does it replace a teacher?" yanitlarinin Ingilizce anahtarlari yeniden adlandirildi (duz "Hayir" yok, "yuklenmez" uygulamanin kendi metni olarak,
    # cokme artigi temizligi; ders icerigi uzman incelemesi bekliyor), cevirileriyle; privacy-motion 2026-12-17 surum maddesi icin 1 yeni anahtar. Her dosya
    # +4 -3 satir. Ceviriler bu oturumda yazildi; ana dili konusan biri gozden gecirmedi. Ozetler `shasum -a 256` ile hesaplandi.
    # Ayni PR, inceleme duzeltmesi: content-id (ders "lagi"), content-pl (ozette "uprawnien do kamery"), content-pt-BR ("travamento do app") birer ceviri; bu uc ozet duzeltmeye aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; #379 inceleme bulgusu 1; kaynak ostinato docs/support/FAQ.md cevap 8):
    # 12 messages/content-<dil>.json: Ostinato proje aciklamasi ve "Camera off, microphone optional" karti (projects/ostinato.ts), urun karti basligi ve
    # govdesi ile "Is my audio sent anywhere?" yaniti (product-showcase.ts) icin Ingilizce anahtarlar yeniden adlandirildi: "cihazda islenir ve yuklenmez"
    # ve gecici dosya icin "hic yuklenmez" artik uygulamanin kendi metni olarak ("yuklenmez", "hic" yok); cevirileriyle. Her dosya +5 -5 satir, yeni anahtar
    # yok. Ceviriler bu oturumda yazildi; ana dili konusan biri gozden gecirmedi. Ozetler `shasum -a 256` ile hesaplandi.
    # Ayni PR, inceleme dusuk notu 3: content-hi vurgu cevirisinde ozne eklendi ("यह फ़ाइल"); content-hi ozeti bu duzeltmeye aittir (cd2e1ec3… → c1eb7886…).
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (fc4728b4… → dd7e1d06…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (dd7e1d06… → 2bcec715…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-022a repair (2026-12-22): LifeOS note names the 2026-12-22 Apple read (TR, US, DE, 1.6.1; window to 2027-02-20) instead of the 2026-11-18 lookup; one sentence in {notes.ts, 12 content files}, new hash from `shasum -a 256`.
    # YL-022a repair (2026-12-22): LifeOS note names the 2026-12-22 Apple read (TR, US, DE, 1.6.1; window to 2027-02-20) instead of the 2026-11-18 lookup; one sentence in {notes.ts, 12 content files}, new hash from `shasum -a 256`.
    # YL-022a repair (2026-12-22): LifeOS note names the 2026-12-22 Apple read (TR, US, DE, 1.6.1; window to 2027-02-20) instead of the 2026-11-18 lookup; one sentence in {notes.ts, 12 content files}, new hash from `shasum -a 256`.
    # YL-022a repair (2026-12-22): LifeOS note names the 2026-12-22 Apple read (TR, US, DE, 1.6.1; window to 2027-02-20) instead of the 2026-11-18 lookup; one sentence in {notes.ts, 12 content files}, new hash from `shasum -a 256`.
    # YL-022a repair (2026-12-22): LifeOS note names the 2026-12-22 Apple read (TR, US, DE, 1.6.1; window to 2027-02-20) instead of the 2026-11-18 lookup; one sentence in {notes.ts, 12 content files}, new hash from `shasum -a 256`.
    # YL-028 (2026-12-22, Yulalab item brief): 12 messages/content-<dil>.json: help on /support; new English keys with their translation right after "Product questions" (product questions and answers, link and copy labels), nothing else changed. Written in this session, two independent reviews by a model; not read by a native speaker. New hash of each of the 12 from `shasum -a 256`.
    # YL-082 (2026-12-22, Yulalab item brief): records (file, alt text, date, design direction) of the five Braavolabs boards drawn by our own script,
    # the name of their design direction and the sentence that their data is made up; no other text (`shasum -a 256`); not a founder approval.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (4a8952f7… → 1672eac3…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (1672eac3… → 53787713…, `shasum -a 256`); not a founder or legal approval.
    # YL-104 (2026-12-25, Yulalab item brief): Latin words in brackets in three texts (support, transparency, a note) stand between U+2066 and U+2069; no word changed, legal texts untouched
    # (53787713… → ba992ab8…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (ba992ab8… → b5fb0306…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (2ba2768c… → 417e1092…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (417e1092… → b37ab52c…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (b37ab52c… → 4cc85900…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (4cc85900… → 23f523b7…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (4cc85900… → 69e00c80…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (23f523b7… → 31343824…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (31343824… → 34c0455a…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (34c0455a… → 0d65d034…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (0d65d034… → 8e2f5e64…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (8e2f5e64… → 7daa38a5…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (8e2f5e64… → ac1c1dc8…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (8e2f5e64… → afeccb62…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (b342d458… → 62b80748…, `shasum -a 256`).
    "messages/content-ar.json": "62b8074831718d0b6043d1f26978c8840f34cb4ca40d1945e7ff71d2fe63d979",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (e9ec702c… → 9706e2be…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (9706e2be… → 1202b64c…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (ba858ea5… → b705c0fd…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (b705c0fd… → 754d1396…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (754d1396… → 6bdcbbff…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (1790d92b… → 69db9b41…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (69db9b41… → ba9440db…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (ba9440db… → 4ee75266…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (4ee75266… → eb1a3333…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (4ee75266… → 62ba255a…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (eb1a3333… → 6b5fd754…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (6b5fd754… → a75d6577…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (a75d6577… → d9f39ed4…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (d9f39ed4… → a1123baa…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (d9f39ed4… → cc5ce9b4…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (d9f39ed4… → 457ed447…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (6e4429a4… → ecde9796…, `shasum -a 256`).
    "messages/content-de.json": "ecde979646a0ff3de7e9cf42dd9ceb4c0ef715a668a30d754c0708f3bdde2982",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (174ea21a… → 4cd43677…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (4cd43677… → cca259f7…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (c647fb38… → cb4f7d98…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (cb4f7d98… → 444ba5ae…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (444ba5ae… → 76fd637f…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (ee397e4a… → f6d6770a…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (f6d6770a… → d6976aae…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (d6976aae… → 1e4ad8a7…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (1e4ad8a7… → ea4cab93…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (1e4ad8a7… → 259915ff…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (ea4cab93… → 74c0693d…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (74c0693d… → 7880a8da…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (7880a8da… → 5a9fb29a…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (5a9fb29a… → 75f69259…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (5a9fb29a… → 1afe0f7a…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (5a9fb29a… → a1668a3b…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (e88765b7… → 5a0c985f…, `shasum -a 256`).
    "messages/content-es-419.json": "5a0c985f7c44659729bd7b92d20634fd99ca268735efc7347bfb650458ee2d2b",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (de59c24d… → 6a116e51…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (6a116e51… → 9f64fdcf…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (03ecaccd… → fbdab862…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (fbdab862… → 27e721f1…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (27e721f1… → 8b5b78fe…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (f3d3d339… → 63391369…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (63391369… → a95c445e…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (a95c445e… → d5eae48e…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (d5eae48e… → 7f395eb5…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (d5eae48e… → 8a211fcd…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (7f395eb5… → e2b9490e…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (e2b9490e… → ccac5f8a…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (ccac5f8a… → 9fa3a75b…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (9fa3a75b… → f6d8920f…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (9fa3a75b… → 7f8aab20…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (9fa3a75b… → 357fc741…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (25f3965c… → 2e696a73…, `shasum -a 256`).
    "messages/content-fr.json": "2e696a73c03fb2c8dd827c0201264bfc709a582268f14f11cbc1deeae0e01137",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (c1eb7886… → 83c5d1a5…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (83c5d1a5… → 874cd34e…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (f665d6ed… → 6e42bd3d…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (6e42bd3d… → c3184a22…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (c3184a22… → d58d894c…, `shasum -a 256`); not a founder or legal approval.
    # YL-MOVE1 (2026-12-26, ordered by the Yulalab Orchestration): on the two Motion pages "some time" reads "a short time" as in the Turkish and English text; read by no native speaker; founder approval it is NOT (d58d894c… → 1db2f0d6…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (ba2a176b… → 7805a342…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (7805a342… → 732ca3fc…, `shasum -a 256`).
    # 2026-12-31: one Indonesian phrase and one Hindi phrase of the microphone wording corrected; no Turkish or English word changes; no native speaker has read them (732ca3fc… → 996473dd…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (996473dd… → ba69cb6d…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (ba69cb6d… → 2c369ea6…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (ba69cb6d… → 4556cd76…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (2c369ea6… → 1ee50e93…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (1ee50e93… → 03b4dbd8…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (03b4dbd8… → 9cf52d16…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (9cf52d16… → 34515271…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (34515271… → 6f287401…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (34515271… → 295b727b…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (34515271… → a82bc45a…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (1b90a147… → 5c896097…, `shasum -a 256`).
    "messages/content-hi.json": "5c896097881cc6294315243a82da18836a7dfecbd5cf9446fca73a469b3116c7",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (d8ac25f5… → e8c94e33…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (e8c94e33… → 735faf01…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (7e5facf4… → ef4498ec…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (ef4498ec… → 4769b4c7…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (4769b4c7… → fe117794…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (b6640cdf… → 240aaa6e…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (240aaa6e… → a1b6c5f6…, `shasum -a 256`).
    # 2026-12-31: one Indonesian phrase and one Hindi phrase of the microphone wording corrected; no Turkish or English word changes; no native speaker has read them (a1b6c5f6… → 0bd97d1f…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (0bd97d1f… → 83d60eae…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (83d60eae… → 4eb4e285…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (83d60eae… → 2b898321…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (4eb4e285… → 2c8af8ea…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (2c8af8ea… → 9fe8d39b…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (9fe8d39b… → 8dbf04cd…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (8dbf04cd… → 7656d5cf…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (7656d5cf… → 0f6033c5…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (7656d5cf… → 69aa0e35…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-103): one Indonesian phrase of the recording paragraph on the Motion privacy page, the lesson opened again and not the next one; approved 2027-01-02 (website-2.0 notes, order 103); no other text; not read by a native speaker; no release approved (ac709ce5… → a873141f…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (7656d5cf… → 4fe2f4fd…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (a873141f… → 6cd568db…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02, second round (website-2.0 order text); other languages not read by a fluent reader; no release approved (69aa0e35… → 3be82d15…, `shasum -a 256`).
    # 2027-01-02 (pre-release join): the second round of ORD-WEBSITE-104 made the same one-phrase change; the file is byte for byte the one of the common branch; no release approved (69aa0e35… → 3be82d15… on the other side, 6cd568db… kept, `shasum -a 256`).
    "messages/content-id.json": "6cd568dbce7913b2b321b79862f529b636c2d61426fd004fec5e9dde4e00f570",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (3500d61b… → 8e9190f4…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (8e9190f4… → f42dd868…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (fbf0f594… → b3bf9858…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (b3bf9858… → 6e97689b…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (6e97689b… → ad3da00e…, `shasum -a 256`); not a founder or legal approval.
    # YL-MOVE1 (2026-12-26, ordered by the Yulalab Orchestration): on the two Motion pages "we commit to" reads "we aim to" as in the Turkish and English text; read by no native speaker; founder approval it is NOT (ad3da00e… → 5e0e4f20…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (e0b7aa0a… → 8b738a7a…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (8b738a7a… → 60da2b53…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (60da2b53… → d800ce3e…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (d800ce3e… → f4c7f8cc…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (d800ce3e… → 6875d490…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (f4c7f8cc… → 3655c6a5…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (3655c6a5… → 78276c8f…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (78276c8f… → 0c28061b…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (0c28061b… → a56867bc…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (0c28061b… → c68396a1…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (0c28061b… → ac26ad22…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (42923c9f… → 30cbe8ed…, `shasum -a 256`).
    "messages/content-it.json": "30cbe8ed1d5788b425f02391a53cda63454437779906e9a748057041c2040cda",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (d7656821… → bcad5a30…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (bcad5a30… → 01b7a180…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (316b2b56… → ce1844ed…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (ce1844ed… → 00856525…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (00856525… → fc7d5ee4…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (1d3d367a… → 0ef561de…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (0ef561de… → c25e5642…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (c25e5642… → cd3ff45a…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (cd3ff45a… → ca8d7061…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (cd3ff45a… → 78891fec…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (ca8d7061… → 4e2bcdcd…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (4e2bcdcd… → ace775e2…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (ace775e2… → e26dd816…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (e26dd816… → 8aa96ce6…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (e26dd816… → c636ef62…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (e26dd816… → 740af996…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (a7365811… → 69602608…, `shasum -a 256`).
    "messages/content-ja.json": "696026085e4f75b7832475af7bf7cdfc6998788072c36e716940875dbe8a587e",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (b7d23c61… → c388ff44…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (c388ff44… → 1d78fe20…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (1a745a26… → e2d12b90…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (e2d12b90… → dd104c65…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (dd104c65… → fdcb7e92…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (cf81ac0f… → 953461f4…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (953461f4… → ecefd09b…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (ecefd09b… → 964dce41…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (964dce41… → d23fe8b5…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (964dce41… → 778ceb4b…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (d23fe8b5… → 25334033…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (25334033… → e2d58175…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (e2d58175… → 2062bcf1…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (2062bcf1… → 679333f0…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (2062bcf1… → 8eca365b…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (2062bcf1… → 7ed58cd7…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (1a86f7e4… → 6fa968b1…, `shasum -a 256`).
    "messages/content-ko.json": "6fa968b183fb56910715450c08139cb3cc73abf597fcc6b4626c3a9484e7f6c1",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (5ed7948f… → 9cf00741…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (9cf00741… → 848221dd…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (1391e2ea… → c306e953…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (c306e953… → fc66683c…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (fc66683c… → 3b45124f…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (1bdd79b5… → e1f9826d…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (e1f9826d… → b99c7a36…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (b99c7a36… → 8196f1de…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (8196f1de… → 60cd9773…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (8196f1de… → 8bd0d622…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (60cd9773… → 81d44a09…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (81d44a09… → 53a1a5db…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (53a1a5db… → 30889ed0…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (30889ed0… → 7f5c00ab…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (30889ed0… → 9e5173e5…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (30889ed0… → 365fb8a7…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (03d39bf6… → ba6f0e0f…, `shasum -a 256`).
    "messages/content-pl.json": "ba6f0e0f3e5d2483f51c6b04f6a64dd2b95225ead458efc9f892e5ec47e94d9e",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (1e01c96a… → 33a08f4a…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (33a08f4a… → 504d09bd…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (c4b5795e… → 898c5eb6…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (898c5eb6… → 0017c8ac…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (0017c8ac… → 8ff2b3f3…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (56a662e6… → 3c36b1cc…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (3c36b1cc… → 5b567092…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (5b567092… → 45464938…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (45464938… → 12dc83b0…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (45464938… → cd6961e4…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (12dc83b0… → a65f24b4…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (a65f24b4… → 343adf83…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (343adf83… → 2aa4a36d…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (2aa4a36d… → 20163d9b…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (2aa4a36d… → 2da78601…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (2aa4a36d… → 3de9114d…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (e55f577e… → a8f2e946…, `shasum -a 256`).
    "messages/content-pt-BR.json": "a8f2e9464a3fea54f618c97c5b54229a1c856517bc1a407b53c497f35ea43ce9",
    # YL-024b part 2 (2026-12-22): Braavolabs card text in the content twin (tagline and short keys); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (daf3c18f… → 6f1e35dd…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): content twin: English key "Visible costs, managed from your phone." renamed to "Visible costs, managed from the web and the iOS app." with its translation; no other text (6f1e35dd… → 8befaef8…, `shasum -a 256`).
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected, changed English phrases renamed as keys; legal texts untouched (4d3ea4ce… → e9da1561…, `shasum -a 256`).
    # YL-090 point 22 (2026-12-23, Yulalab item brief): two answers on the Braavolabs page not proven in the published 1.2.0 left out, three keys each; no other text changed
    # (e9da1561… → 01386cce…, `shasum -a 256`); not a founder or legal approval.
    # YL-092 (2026-12-25, Yulalab item brief): the subject lines of the four claim cards on the transparency page, new keys only; written by an AI session, not checked by a native speaker
    # (01386cce… → cb73479c…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (a66e5c70… → f420bc58…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (f420bc58… → 2fb959a4…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (2fb959a4… → 275ec530…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (275ec530… → 2cf21cf8…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (275ec530… → c451cb66…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (2cf21cf8… → 36e8edae…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (36e8edae… → 97b64e9d…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (97b64e9d… → 8528047c…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the limit claim record carries its own date, as the provider record does, so that it differs from the decided note sentence; the note keeps the founder's words; the dated record is not a founder approval; no release approved (8528047c… → a98a8330…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (a98a8330… → a9797e1a…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (a98a8330… → c1e3176e…, `shasum -a 256`).
    # ORD-WEBSITE-105 (2027-01-02): the founder approved cancel-and-refund text B and model-cost text B (decision card of 2027-01-02 14:10); the keys of those texts only, switched off; the other languages follow their meaning and were not read by a native speaker; no release approved (a98a8330… → 5823b6e4…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (afcf58e4… → 43a2bc98…, `shasum -a 256`).
    "messages/content-zh-Hans.json": "43a2bc9841afb55753245468146deb4cb94d74a8179e11b8f36dcf67b72d4427",
    # WEB-102 (Almanca Sie hitabı; main bf80b4b4 sonrası alındı, 2026-12-03): yalnız messages/de.json bayt özeti bilerek
    # güncellendi (main'e göre +3/−3 satır); 12 content katalogu ve diğer dil dosyaları main'inkiyle aynı baytlar, özetleri değişmedi.
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (808a9da3… → ec18db07…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (03c5ea9c… → b85be0b3…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (b85be0b3… → faeb2060…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (faeb2060… → 9269c011…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (67ae05bb… → 99c1e7e9…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (2bd39b8b… → c9da9549…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (c9da9549… → 6cc56ac4…, `shasum -a 256`).
    # YL-100 (2026-12-23, Yulalab item brief; form of address chosen by the founder 2026-12-22): German says "Sie" in the last seven texts that said "du", and the three sample tasks of the Braavolabs try-out are infinitives; no other text, no new claim (6cc56ac4… → a8d494f3…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (a8d494f3… → 6bc5191e…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (6bc5191e… → 5bfa58e3…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (5bfa58e3… → 5af049ac…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (5af049ac… → 9fd1cc58…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (9fd1cc58… → 084000f6…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (084000f6… → 845cfdb9…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (845cfdb9… → 9fd1cc58…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (845cfdb9… → e58b03c7…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (9fd1cc58… → e5ad8d01…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (e5ad8d01… → 7a085b89…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (7a085b89… → 4eda54ee…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (7a085b89… → 3e552ac5…, `shasum -a 256`).
    "messages/de.json": "612b97ae05edabede06790805dddf688e98eb6a01a7d7366ae6295047e911710",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (0a544dc7… → 07dea3ce…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("lesson progress"), pitch1Body ve note "the app's own text says" duzeyine indirildi (1b67ffaa… → 1de06311…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (1de06311… → 68a78c90…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (68a78c90… → ed585899…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (3eb02356… → 9357235c…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (d802c1fa… → f03d2e72…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (f03d2e72… → b50353e6…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (b50353e6… → a97ee3ac…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (a97ee3ac… → 4f186a3d…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (4f186a3d… → e4f811b8…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (e4f811b8… → b52967cd…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (b52967cd… → 08e02ed7…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (08e02ed7… → 97ab09b0…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (97ab09b0… → b52967cd…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (97ab09b0… → 0d00b6df…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (b52967cd… → cc256900…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (cc256900… → 60392c0b…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (60392c0b… → da2f619e…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (60392c0b… → 3c0ef992…, `shasum -a 256`).
    "messages/en.json": "b24645cb34adf2eed5f6dd493e8c9c9bbcad1c3ce2ec380f752a0b3026aca31d",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (fc1604c0… → 88a154fc…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (2446e2f5… → 098a57e6…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (098a57e6… → d786ae74…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (d786ae74… → 2a04618b…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (3558f791… → 179873fd…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (89550036… → 5d9f16a6…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (5d9f16a6… → 3230ccde…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (3230ccde… → 6982e6f9…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (6982e6f9… → f0b31a39…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (f0b31a39… → 3b84e376…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (3b84e376… → fd5e6406…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (fd5e6406… → 52c7d96c…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (52c7d96c… → a0ef018c…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (a0ef018c… → fd5e6406…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (a0ef018c… → fdefc22f…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (fd5e6406… → 3498566d…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (3498566d… → 586821ca…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (586821ca… → 45df082e…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (586821ca… → c05ae543…, `shasum -a 256`).
    "messages/es-419.json": "7bea10047cd8bbec12ed6bb10c8ad70f64aba3ee90c6d92c2223a8237ac69f8b",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (81995d8b… → 71a939e9…, `shasum -a 256`). WEB-237 (2026-12-15, duzeltme turu): Ostinato urun notu duzeltildi; bu ozet duzeltilmis nota aittir. WEB-243 (2026-12-15): urun notunda 'envoyé'; WEB-245 (2026-12-16): ana sayfa satirinda iki 'téléversé' -> 'envoyé'; bu ozet WEB-245 turuna aittir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (06b7cef8… → ef89184c…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (ef89184c… → f560a278…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (f560a278… → 2b6200dd…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (e4450cb5… → b2f12466…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (91caeb23… → 3ccf3ab8…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (3ccf3ab8… → 64d1eb92…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (64d1eb92… → 982e24e8…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (982e24e8… → 0568a1e7…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (0568a1e7… → 2e1a8df9…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (2e1a8df9… → 13474c4d…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (13474c4d… → b613c4e9…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (b613c4e9… → 80b087d1…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (80b087d1… → 13474c4d…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (80b087d1… → c5168a54…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (13474c4d… → 6e3c44e1…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (6e3c44e1… → af9cc213…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (af9cc213… → 21d5a0e1…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (af9cc213… → d9d5b585…, `shasum -a 256`).
    "messages/fr.json": "0ca5dc5d7394ff3c2e1605974df1e96056a949318f0d2302eeead0d44e1d7ae2",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (b7b4c6d4… → 82086737…, `shasum -a 256`). WEB-237 (2026-12-15, duzeltme turu): Ostinato urun notu duzeltildi; bu ozet duzeltilmis nota aittir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (1e1d38fa… → 5f9a852f…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (5f9a852f… → 3d518bad…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (3d518bad… → dc00f354…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (839ad4a7… → 207a6c04…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (8cc63232… → 9e6282b1…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (9e6282b1… → 118b1c8d…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (118b1c8d… → f3ca9d12…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (f3ca9d12… → 7557b620…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (7557b620… → ec9a06c4…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (ec9a06c4… → 058e4367…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (058e4367… → c210b15b…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (c210b15b… → 71ba82e9…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (71ba82e9… → 058e4367…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (71ba82e9… → 4cb71649…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (058e4367… → d76f3121…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (d76f3121… → 91db48a3…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (91db48a3… → bdb9ac11…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (bdb9ac11… → 0ca7ee38…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (bdb9ac11… → 0b973b96…, `shasum -a 256`).
    "messages/hi.json": "4e76276e19ba6dd4f1e25c8132dddc9a7bc6a2e840d87c887b510e965c3b2cd6",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (2ec336c0… → 4d4f5879…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (dfc8b7af… → 5a00ad7f…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (5a00ad7f… → e8c0ef7d…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (e8c0ef7d… → a74c1fed…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (54178c57… → 1255132b…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (f317d644… → c6c3ea2b…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (c6c3ea2b… → 6303ae26…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (6303ae26… → 0a1c5358…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (0a1c5358… → f52ce143…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (f52ce143… → f8784507…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (f8784507… → c9b6da92…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (c9b6da92… → 6232ab92…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (6232ab92… → 62a64ac2…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (62a64ac2… → c9b6da92…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (62a64ac2… → 8c29c5cf…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (c9b6da92… → 158585cb…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (158585cb… → e20335f6…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (e20335f6… → b624a5d3…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (b624a5d3… → ecef8638…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (b624a5d3… → f79f9928…, `shasum -a 256`).
    "messages/id.json": "dfdbcaaf2df18fb5c1bb5ddf4982211d2564bc1aa6497054576cbb07cc0c1302",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (24932db7… → 2443f0c8…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (cc2e3ba9… → d5a9e5ad…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (d5a9e5ad… → 01755814…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (01755814… → 920dc2c6…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (7e3526ef… → c13c5509…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (bad4b9d2… → 01129bbb…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (01129bbb… → af7ae8b0…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (af7ae8b0… → 3eae0477…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (3eae0477… → 9400d368…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (9400d368… → 8850be4a…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (8850be4a… → b156fba9…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (b156fba9… → 1943226e…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (1943226e… → b32f5c57…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (b32f5c57… → b156fba9…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (b32f5c57… → ed33b232…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (b156fba9… → 32146483…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (32146483… → 8616fa84…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (8616fa84… → 5519672f…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (8616fa84… → 6ee822f6…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-100): one corrected sentence of a closed form page, words approved on 2027-01-02, website-2.0 HANDOFF; no other text; no native reading; no release approved (8616fa84… → e0bff4c0…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (5327dd71… → 183cf07c…, `shasum -a 256`).
    "messages/it.json": "183cf07cd4702009d3eb5cd20f40656d4770c4fae2fd8c186ce7e66d1b9d243e",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (176e323f… → a3427feb…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (ab447e00… → 61b0b263…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (61b0b263… → 78fa4657…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (78fa4657… → c5e32fe7…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (4fcfd811… → 26108a2b…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (09e3ed13… → da0f262e…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (da0f262e… → b331a0fa…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (b331a0fa… → 1348b001…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (1348b001… → e965c0dd…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (e965c0dd… → d26be873…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (d26be873… → 4223e292…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (4223e292… → ea8f815b…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (ea8f815b… → 4c64e067…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (4c64e067… → 4223e292…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (4c64e067… → 401b94ef…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (4223e292… → fdf3a6a3…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (fdf3a6a3… → 191b4481…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (191b4481… → 2f2b6d74…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (191b4481… → 49e323b6…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-100): one corrected sentence of a closed form page, words approved on 2027-01-02, website-2.0 HANDOFF; no other text; no native reading; no release approved (191b4481… → 0a02cf00…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (016bace5… → 41aa099b…, `shasum -a 256`).
    "messages/ja.json": "41aa099b16ca7b66028682cdb301d98345941b38ef0f17faa058319ed832e963",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (15b8e957… → 9f45ce87…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (69e06a8c… → e3128039…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (e3128039… → e26d4638…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (e26d4638… → 5254a237…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (1b876397… → c8b78b42…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (5d05fd93… → e78f2cfa…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (e78f2cfa… → 6cee9564…, `shasum -a 256`).
    # YL-029 (2026-12-23, second reader): six sentence endings in the formal form of their pages (6cee9564… → f655ce46…, `shasum -a 256`); not a founder approval, no native speaker.
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (f655ce46… → c06ee114…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (c06ee114… → 1dfbe882…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (1dfbe882… → b32db78e…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (b32db78e… → 3e182595…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (3e182595… → 655c1743…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (655c1743… → 13ff6ac5…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (13ff6ac5… → 3e182595…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (13ff6ac5… → c1d6424d…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (3e182595… → 6ee108f5…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (6ee108f5… → 6be9dc95…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (6be9dc95… → c0cdbcbf…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (6be9dc95… → 99e272ea…, `shasum -a 256`).
    "messages/ko.json": "d4d764ba818efc4a33aa059780d4b0506dbd7cc3b15099a91b3ea0e0d727fe9a",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (b7ff7bef… → ff79f929…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (69b8a4f9… → 45c28a81…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (45c28a81… → 9644481e…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (9644481e… → 9991f2ac…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (b3ae9253… → b3bc13e4…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (60c45047… → 7bb525b8…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (7bb525b8… → d9b347b9…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (d9b347b9… → b67a84ea…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (b67a84ea… → 9d8d7c17…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (9d8d7c17… → 51ba2af2…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (51ba2af2… → 04e3a0dd…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (04e3a0dd… → ea3dc7f0…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (ea3dc7f0… → b7b9544a…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (b7b9544a… → 04e3a0dd…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (b7b9544a… → 0abb3364…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (04e3a0dd… → 766b1514…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (766b1514… → 16aa564b…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (16aa564b… → d1078d0e…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (16aa564b… → 384593be…, `shasum -a 256`).
    "messages/pl.json": "52a3e1a3e7b82d36ae5b26d74fd1b1fec94950e07d9d9b22f0580142f00af2c0",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (8adddb60… → e21a5a80…, `shasum -a 256`). WEB-237 (2026-12-15, duzeltme turu): Ostinato urun notu duzeltildi; bu ozet duzeltilmis nota aittir. WEB-243 (2026-12-15): ceviri ince ayari, urun notunda 'lição' -> 'aula'; bu ozet o turun notudur. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (91fe5732… → b9b91dc0…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (b9b91dc0… → 88d25ef0…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (88d25ef0… → e3da5315…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (377a2eef… → 10c928d0…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (f6c8f7e6… → 57047400…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (57047400… → 41c25785…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (41c25785… → e547a0ff…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (e547a0ff… → 62c41e13…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (62c41e13… → 12b8027f…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (12b8027f… → da976493…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (da976493… → 8d349fa4…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (8d349fa4… → 2745e0aa…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (2745e0aa… → da976493…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (2745e0aa… → 899ebfc7…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (da976493… → 488fbe92…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (488fbe92… → 38572fd3…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (38572fd3… → 37d74ee4…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (38572fd3… → 3be91350…, `shasum -a 256`).
    "messages/pt-BR.json": "0f60eeea183f8fdef2525d9cd2f5754a2683fea71b1769bcf02490814d8ebbb7",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (232a4a82… → 10b7b43e…, `shasum -a 256`). WEB-237 (2026-12-15): Ostinato urun notu eklendi; bu ozet WEB-237 notunu icerir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("Ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi (e86b7ab4… → 1a820283…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (1a820283… → d264cc51…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (d264cc51… → e8098b4f…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (87ba46cf… → 7600e8ae…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (bada4bb1… → 72f7b376…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (72f7b376… → 45b3da7b…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (45b3da7b… → bb18afb0…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (bb18afb0… → 1212f81c…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (1212f81c… → ed81df6d…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (ed81df6d… → 12041f63…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (12041f63… → c596d80e…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (c596d80e… → 37eecaff…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (37eecaff… → 12041f63…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (37eecaff… → eba453fb…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (12041f63… → a0e95ee3…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (a0e95ee3… → a8151bf8…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (a8151bf8… → cbbbc4ea…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (a8151bf8… → 0bb3c982…, `shasum -a 256`).
    "messages/tr.json": "9d00e38e8e5253c7958b935b41832a3afc93d6e08109a7ca6ef458461ab8c3a2",
    # WEB-061 (b)(c) (2026-12-15, Yulalab Orchestration kararı): hesap silme formu metni accountDeletion ad alanı olarak eklendi (45a8d530… → f55a37ce…, `shasum -a 256`). WEB-237 (2026-12-15, duzeltme turu): Ostinato urun notu duzeltildi; bu ozet duzeltilmis nota aittir. WEB-243 (2026-12-15): urun notunda 课时; WEB-245 (2026-12-16): '课时时' -> '课时的时候' (cift 时 giderildi); bu ozet WEB-245 turuna aittir. WEB-241 (2026-12-16, duzeltme turu): yayimlanmamis uygulama icin 'yayimlandiginda' cumlesi (urun sayfalari, 14 dil), Motion+ 'sunuldugu yerde' kaydi geri alindi; bu ozet WEB-241 duzeltme turuna aittir.
    # Ostinato metin sinirlari 2 (2026-12-17, Yulalab Orchestration gorevi C5; kaynak ostinato docs/support/FAQ.md cevap 8): product.ostinato lede ("ders ilerlemen"), pitch1Body ve note "uygulamanin kendi metni" duzeyine indirildi; ceviri bu oturumda (bcd945c9… → 0a1cb42b…, `shasum -a 256`).
    # YL-024b (2026-12-22): product.braavolabs.lede names the coding agent and the Company as on the roadmap (the page's own showcase labels); no other text (0a1cb42b… → fb42af2b…, `shasum -a 256`).
    # YL-024b part 2 (2026-12-22): Braavolabs card text (home scene 1 result line); the coding agent and the Company are on the roadmap, not present tense (same rule as the hero line); no other text (fb42af2b… → 6041d637…, `shasum -a 256`).
    # YL-024b4 (2026-12-22): product.braavolabs.pitch2Body says the web and the iOS app instead of your phone; no other text (f4b6432e… → 95b66272…, `shasum -a 256`).
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): new sentence replyLanguageNote in leadForm and studio.form (14 languages); limit text in ar and pl, topic label in ja and ko; no other text, no new claim (`shasum -a 256`).
    # YL-024 (2026-12-22, Yulalab item brief): productScreens alt texts and caption, address-followed error texts end in a colon, all 14 messages/<locale>.json; earlier in YL-024b5: form error texts (YL-072 TEXT REQUEST 3), ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-063b (2026-12-22, Yulalab item brief): the contact form and the Studio form say that the privacy notice was read, all 14 messages/<locale>.json (box, link and error text) (b4bb3fdc… → ff360dbe…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): the texts of this language read by an AI session against English and Turkish; mistakes, left-over words and names corrected; leadForm.sentBodyMailed removed (nothing used it) (ff360dbe… → 08ca1ca7…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): one new text, experience.plainPage, the name of the way out of the moving opening; read by an AI session, no native speaker (08ca1ca7… → e28ec01a…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): one new text, header.languageHint; read by an AI session, no native speaker (e28ec01a… → 1fa5dd22…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes to question 51): one new text, contact.introWithForm, the first sentence of the contact page while the form is open; no other text (1fa5dd22… → e644429a…, `shasum -a 256`).
    # 2026-12-31: the founder's approved words of 2026-12-31 (LifeOS, microphone wording, cookie sentence) and their faithful versions; no native speaker has read them (e644429a… → 14597f8e…, `shasum -a 256`).
    # 2026-12-31: the shorter roles line on the home page and the Braavolabs page; nothing else in these bytes changes (14597f8e… → fdea0b53…, `shasum -a 256`).
    # 2026-12-31: approved words of 2027-01-02, website-2.0 HANDOFF answers of 2026-12-31; other languages not read by a fluent reader; no release approved (fdea0b53… → 70037dcd…, `shasum -a 256`).
    # 2027-01-01 (ORD-WEBSITE-045): the Braavolabs home line and roles line are held; both are again as on main, whatever an older line above says (70037dcd… → 14597f8e…, `shasum -a 256`); not a founder or legal approval.
    # 2026-12-31: the founder's approved Braavolabs introduction, website-2.0 HANDOFF; only that sentence; no release approved (70037dcd… → 5cc8951d…, `shasum -a 256`).
    # 2027-01-01: both of the notes above together (the held home line and the approved introduction); no other text (14597f8e… → fc7bc626…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (fc7bc626… → 799c187f…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): fuller translation of the founder's decided Braavolabs introduction, so that the search description is long enough; same meaning, no new claim; the translation is not a founder approval; no release approved (799c187f… → d8a31ef6…, `shasum -a 256`).
    # ORD-WEBSITE-096 (2027-01-02): the reply-time sentence and the language notice without its last clause, both switched off; the founder decided the Turkish sentence on 2027-01-01 and approved the shorter notice on 2027-01-02, the other languages follow the words. (d8a31ef6… → 8213579f…, `shasum -a 256`)
    # 2027-01-02 (ORD-WEBSITE-104): founder-approved wording, cards of 2027-01-02 (website-2.0 HANDOFF); other languages not read by a fluent reader; no release approved (d8a31ef6… → df24fd37…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-100): one corrected sentence of a closed form page, words approved on 2027-01-02, website-2.0 HANDOFF; no other text; no native reading; no release approved (d8a31ef6… → 37a44f61…, `shasum -a 256`).
    # ORD-WEBSITE-103 (2027-01-02): both changes above in one file, joined; no other text; no release approved (ba706386… → 98f45133…, `shasum -a 256`).
    "messages/zh-Hans.json": "98f45133eca4a77e4a28b714701261f0cdc9b7de188e13988acf034b8a448358",
    # WEB-153 (Yulalab Orchestration onayi 2026-12-11): Vercel kalintisi temizligi (29204f95… → a640bfd7…, `shasum -a 256`).
    # main eslemesi (2026-12-11, Yulalab Yonetim): WEB-150 (#220, a8bd968d…) + WEB-153 CSP yorumu birlikte → 9ae3f334… (`shasum -a 256`).
    # WEB-152 (2026-12-11, Orchestration bileti YENİ-12): W8 derleme bayragi. next.config.mjs `env` blogunda tek yeni satir
    # (NEXT_PUBLIC_W8_EXPERIENCE, "1" degilse "0"; bundler olu dali atsin diye her zaman tanimli); layout.tsx SceneHost'u bayrak
    # aciksa dinamik import eder, kapaliysa Fragment kullanir. Ozetler `shasum -a 256` ile hesaplandi.
    # main eslemesi sonrasi (WEB-152 uzerine WEB-150 + WEB-153): 9ae3f334… → 0a6b6c56… (`shasum -a 256`).
    # WEB-180-D (2026-12-13, Orchestration bileti YENİ-16 D): OG kartlari derleme aninda uretilir; redirects() icine yalniz sekiz 308 girisi eklendi
    # (/opengraph-image ve yedi /projects/<slug>/opengraph-image → public altindaki statik PNG) (0a6b6c56… → b5f33510…, `shasum -a 256`).
    # WEB-180-E (2026-12-15, Orchestration bileti WEB-180-E): gorseller derleme aninda uretilen WebP turevlerinden verilir; images blogu
    # (loader "custom", loaderFile src/lib/image-loader.ts, deviceSizes/imageSizes), env.YULA_IMG_VARIANTS (public/_img/manifest.json, yoksa "{}")
    # ve CSP yorumu degisti; `formats` kaldirildi, remotePatterns ayni. Inceleme #278 duzeltmesi: loader/loaderFile/deviceSizes/imageSizes YALNIZ
    # W8 bayragi kapaliyken verilir (bayrak "1" iken Next varsayilani: W8 /_next/image adreslerini sabit yazar) (b5f33510… → 78e45751…, `shasum -a 256`).
    # YENİ-32-B (Yulalab Orchestration kararı, 2026-12-15): COOP same-origin tüm yollarda; CORP same-origin yalnız `/`, `/projects`, `/api/*`, `/<dil>/*`;
    # remotePatterns jokerleri tam alan adına; kurucu ya da hukuk onayı DEĞİLDİR (78e45751… → ad51b250…, `shasum -a 256`).
    # YENİ-17 (Yulalab Orchestration emri, 2026-12-16): Cloudflare onizleme. next.config.mjs headers() basina, yalniz
    # YULA_PREVIEW_NOINDEX=1 iken (yalniz `pnpm cf:build` verir; Netlify ve `pnpm build` bayraksiz) tek `X-Robots-Tag: noindex, nofollow`
    # girisi eklenir; bayraksiz cikti degismez; kurucu ya da hukuk onayi DEGILDIR (ad51b250… → 621f4c29…, `shasum -a 256`).
    # YENİ-17 duzeltme turu (2026-12-16, inceleme S1): ayni giris NETLIFY ortam degiskeni doluyken (Netlify derlemesi) atlanir; Netlify
    # panelinde yanlislikla verilen YULA_PREVIEW_NOINDEX canli siteyi indeksten dusuremez; yeni yol yok, baska satir degismedi;
    # kurucu ya da hukuk onayi DEGILDIR (621f4c29… → 5c947a2b…, `shasum -a 256`).
    # WEB-236 + YENİ-32 kalani (Yulalab Orchestration emri, 2026-12-16): CORP same-origin artik statik dosyalar (`_next`, `_img`, `og`,
    # `opengraph-image`, `brand`, `experience`, `.well-known`, kok dosyalari, `public/projects/<slug>/<dosya>`) DISINDAKI her yolda; tek
    # negatif ileri bakisli kaynak, onceki dort kaynagin yerine; oneksiz Turkce sayfalar da CORP alir; baska baslik degismedi;
    # kurucu ya da hukuk onayi DEGILDIR (5c947a2b… → 7854bd52…, `shasum -a 256`).
    # WEB-236 inceleme (PR #374, dusuk 1): `/rss/<dil>` akislari da `/rss.xml` gibi CORP disinda (`rss` oneki istisnalara eklendi);
    # baska satir degismedi; kurucu ya da hukuk onayi DEGILDIR (7854bd52… → 13bc9afd…, `shasum -a 256`).
    # WEB-182 (Yulalab Orchestration, 2026-12-17): `env` blogunda tek yeni anahtar YULA_BUILD_SHA (buildShaAtBuild(): YULA_BUILD_SHA,
    # COMMIT_REF, VERCEL_GIT_COMMIT_SHA, WORKERS_CI_COMMIT_SHA sirasiyla, yalniz tam 40 hex, yoksa ""); /api/health ve /version.json
    # derleme SHA'sini Workers calisma aninda da okusun diye; baslik, yonlendirme ve baska satir degismedi;
    # kurucu ya da hukuk onayi DEGILDIR (13bc9afd… → d78361c9…, `shasum -a 256`).
    # WEB-123 (2026-12-18, Orchestration bileti WEB-123): Next 16. Tek kod degisikligi: `skipMiddlewareUrlNormalize` -> `skipProxyUrlNormalize`
    # (Next 16 yeniden adlandirmasi, ayni deger true) ve onun yorumu; baska satir degismedi (d78361c9… → bac77de3…, `shasum -a 256`).
    # YL-102 (2026-12-22, item brief YL-102): the content security rule moved into contentSecurityPolicy() and got narrower (no data: fonts,
    # blob: pictures, <base>, script attributes, media or workers; <style> elements by fingerprint while the 3D opening is off). No other
    # header, redirect or option changed; not a founder or legal approval (bac77de3… → 35e4b448…, `shasum -a 256`).
    # YL-079 (2026-12-22, Yulalab item brief): two keys in `env`, the switches of the visit count and the speed measurement, "1" or "0" fixed at build
    # so that the code of the question about them is left out; no header, redirect or other option changed (35e4b448… → bddedbcd…, `shasum -a 256`).
    # YL-041b (2026-12-22, item brief YL-041): one new headers() entry, a year of immutable caching for /brand/fonts/* (the site
    # typeface files, content hash in the name). Nothing else changed; not a founder or legal approval
    # (35e4b448… → 8e093678…, `shasum -a 256`).
    # YL-041 (2026-12-23): both changes joined on main (bddedbcd… → a954944d…, `shasum -a 256`); not a founder or legal approval.
    # YL-041 (2026-12-23, night order): turbopack.resolveAlias, in the browser files only: the small formatter of our own in place of the full message parser; no header, redirect or other option changed
    # (a954944d… → 316eac7e…, `shasum -a 256`); not a founder or legal approval.
    # YL-098 + YL-102 (2026-12-23, Yulalab item brief): the wordmark file of the 3D opening goes out as text/plain so that it is packed on the way; with the
    # opening on, its two <style> elements are allowed by fingerprint instead of every <style>. With the opening off the content security rule is the
    # same as before; not a founder or legal approval (bddedbcd… → 8eb3b76d…, `shasum -a 256`).
    # YL-041 (2026-12-23): the changes of YL-041 and of YL-098 + YL-102 joined on main, both kept whole (316eac7e… and 8eb3b76d… → 50b4f0e5…, `shasum -a 256`); not a founder or legal approval.
    # YL-041h (2026-12-23, order of 06:55): experimental.turbopackChunking.minChunkSize 50000: small script files are joined, fewer requests before the first view; no header, redirect or other option changed
    # (50b4f0e5… → 26e68e21…, `shasum -a 256`); not a founder or legal approval.
    # YL-098c (2026-12-23, founder's yes to question 27): the wordmark and the values band of the 3D opening have names that carry their content and may stay
    # in the browser for a year; no other header, redirect or option changed (26e68e21… → 9cff7da5…, `shasum -a 256`); not a legal approval.
    # YL-041i (2026-12-23, order of 11:40): framer-motion left experimental.optimizePackageImports, because the package left the repository; no header,
    # redirect or other option changed (9cff7da5… → 9f06b13c…, `shasum -a 256`); not a founder or legal approval.
    # YL-104 (2026-12-23, Yulalab item brief): one key in `env`, NEXT_PUBLIC_JOURNEY_PAGES, "1" only when set to exactly 1, else "0"; no header, redirect or other option changed
    # (9f06b13c… → 2d7df834…, `shasum -a 256`); not a founder or legal approval.
    # YL-043 (2026-12-23): only the fingerprint of the opening's own style (OPENING_STYLE_HASHES), because that style changed; the rule itself is the same (9cff7da5… → a0c358b2…, `shasum -a 256`).
    # Batch 90 joined into YL-043: both changes above in one file (`shasum -a 256`); founder approval it is NOT.
    # Batch 96: both changes above in one tree (`shasum -a 256`); founder approval it is NOT.
    # YL-106 (2026-12-23, Yulalab item brief): one key in `env`, NEXT_PUBLIC_JOURNEY_SCENE, "1" only when set to exactly 1, else "0"; no header, redirect or other option changed
    # (e34de5e8… → ae3be1dd…, `shasum -a 256`); not a founder or legal approval.
    # YL-090 (2026-12-25, night order, item brief YL-090): one name in corpFreeFiles, favicon.ico, the new icon file; no other header, redirect or option changed
    # (ae3be1dd… → 5d743875…, `shasum -a 256`); not a founder or legal approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the former English addresses lead to the plain ones; the languages come from the one list (5d743875… → bc6b33c8…, `shasum -a 256`).
    # D14: the redirects of the former /en addresses are permanent (one line and its comment); no text a visitor reads changes.
    # The founder approved the change of status, not these bytes: hash renewed as for a repair (bc6b33c8… → 41b5c985…, `shasum -a 256`).
    # The former /en addresses of the case-study pages stay temporary (one rule and its comment); no text a visitor reads changes.
    # The founder approved the change of status, not these bytes: hash renewed as for a repair (41b5c985… → 09e195c6…, `shasum -a 256`).
    "next.config.mjs": "09e195c6dbed9ecc66bfe4310af4bd613f689659e576f60df33e90fe88894caa",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    # YL-066 (2026-12-22, Yulalab item brief): the report names all 14 form languages; no check changed (`shasum -a 256`).
    # YL-073 (2026-12-22, Yulalab item brief): one check added, an open mark in a legal text stops the build; no check removed or loosened (`shasum -a 256`).
    # YL-110 (2026-12-23, Yulalab item brief): src/data/legal-places.ts (the address of the release) needs no second translation once
    # it is complete there in all 14 languages; one language empty still stops the build, and an open mark in it now does too. No other file changes (`shasum -a 256`).
    "scripts/verify-translations.ts": "0f11491c939038ec20fda5cd498d2bc48828835da7bc3f8667e80cf4797bed48",
    # YL-092 (2026-12-24): text, script and style of the page moved unchanged to src/lib/private-pages, so that the build can write the
    # same page as a ready file; the route answers as before (fbadc6d9… → 4482f579…, `shasum -a 256`); not a founder approval.
    "src/app/[locale]/data-request/verify/route.ts": "4482f579ff439c9db3d8cd679c6de9c425b32a29cf80d56443a00eb6f7a6dfff",
    # WEB-008 P4-a (2026-12-04): the MotionConfig wrapper moved into the client MotionProvider (MotionConfig + LazyMotion domAnimation strict);
    # Yönetim approved this single EXPECTED update (layout.tsx only).
    # WEB-153 (Yulalab Orchestration onayi 2026-12-11): Vercel kalintisi temizligi (6aa7db0d… → 8d715c5d…, `shasum -a 256`).
    # WEB-152 (2026-12-11, Orchestration bileti YENİ-12): SceneHost bayrak aciksa dinamik import, kapaliysa Fragment (8d715c5d… → fd52f52d…, `shasum -a 256`).
    # WEB-180-C (2026-12-13, Orchestration bileti YENİ-16 C): NextIntlClientProvider yalniz istemci mesaj alt kumesini alir (fd52f52d… → 63d57f5e…, `shasum -a 256`).
    # WEB-008 (2026-12-16, Yulalab Orchestration emri lcp-v2): IBM Plex Mono preload kapali + olcu-eslesen yerel yedek yuzu (63d57f5e… → 6a93fc92…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # WEB-008 (2026-12-16, Yulalab Orchestration emri lcp-v3, inceleme H1): ikinci Arial yedek yuzu (Arapca) yigina eklendi (6a93fc92… → f5dd48fc…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # WEB-008 (2026-12-16, Yulalab Orchestration emri lcp-v4): Hanken Grotesk Vietnamca alt kumesi artik onyuklenmiyor (yuz hala uretiliyor) (f5dd48fc… → a53e7561…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # YL-031 (2026-12-22, Yulalab Orchestration emri): metadata.robots = previewRobots(); yalniz YULA_PREVIEW_NOINDEX=1 olan Cloudflare onizleme
    # derlemesinde noindex etiketi, baska her derlemede undefined (cikti degismez) (a53e7561… → 8babf16e…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # YL-103a (2026-12-22, Yulalab item brief): the inline head script is followed by fieldSpeedScript(), the anonymous speed measurement;
    # an empty string unless NEXT_PUBLIC_FIELD_SPEED_ENABLED is "1", so the output is unchanged (8babf16e… → 72d74935…, `shasum -a 256`); founder approval it is NOT.
    # YL-079 (2026-12-22, Yulalab item brief): MeasurementChoice after the skip link, imported and rendered only while one of the two switches is on;
    # with both off the page is the same (72d74935… → 8b9ed3ad…, `shasum -a 256`).
    # YL-041b (2026-12-22, item brief YL-041): Hanken_Grotesk of next/font gives way to the class font-hanken and <FontPreload>, which preloads the files of the page's language
    # (72d74935… → 5a2f0d8b…, `shasum -a 256`); founder approval it is NOT.
    # YL-041 (2026-12-22, item brief YL-041): the root layout hands the browser only SHELL_MESSAGE_PATHS; sections add their own texts
    # (5a2f0d8b… → 0e070aac…, `shasum -a 256`); founder approval it is NOT.
    # YL-041 (2026-12-23): both changes joined on main (8b9ed3ad… → e7f8ada3…, `shasum -a 256`); not a founder or legal approval.
    # YL-041 (2026-12-23, night order): <StructuredData> in place of <JsonLd>: the same script in the HTML, no second copy in the page data
    # (e7f8ada3… → e546a43b…, `shasum -a 256`); not a founder or legal approval.
    # YL-041h (2026-12-23, order of 06:55): the animation provider is gone (no page uses its library any more) and a short inline script lets the mono font start after the first paint; texts, metadata and other scripts unchanged
    # (e546a43b… → eb509cf6…, `shasum -a 256`); not a founder or legal approval.
    # YL-041l (2026-12-23, order of 19:05): the footer is a part of its own for React (<Activity>), so a tap during loading does not wait for it; the inline script for the mono font is written by <InlineScript>: the same HTML, no second copy in the page data
    # (eb509cf6… → 3dd9212b…, `shasum -a 256`); not a founder or legal approval.
    # YL-090 (2026-12-25, night order, item brief YL-090): the icon for the home screen of an iPhone is a PNG (metadata.icons.apple), iOS does not use an SVG there; nothing else changed
    # (3dd9212b… → e15eeaa2…, `shasum -a 256`); not a founder or legal approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the saved choice, the line in the visitor's language and the links for a browser without script (e15eeaa2… → ddfbaeee…, `shasum -a 256`).
    # YL-DAY6 (2026-12-27, repair, question 64): one inline script more in the head: a page whose own files are gone loads itself again once. The theme script is written by <InlineScript>
    # as well: the same text at the same place, no second copy in the page data; the speed measurement, if switched on, stands right after it in a script of its own. No text, no metadata changed
    # (ddfbaeee… → c111ddc6…, `shasum -a 256`); not a founder or legal approval.
    # ORD-WEBSITE-079 (2027-01-01): the speed script is no longer written into the page a second time; no visitor text changed (c111ddc6… → 2afd0053…, `shasum -a 256`); not a founder or legal approval.
    "src/app/[locale]/layout.tsx": "2afd0053eaeeb1ff0eb6e8465e82276c5d743cfd782ba4a764c188b637464919",
    # WEB-180-F (2026-12-13, Orchestration bileti YENİ-16 F): ISR kaldirildi; `revalidate` export'u ve {lapsed} maddesi silindi (3ddace18… → c720713e…, `shasum -a 256`).
    # YL-029b (2026-12-22, Yulalab item brief): the two count formats now call formatNumber() from src/lib/locale-format.ts instead of new Intl.NumberFormat(locale) (same output) (c720713e… → 49cb197e…, `shasum -a 256`); founder approval it is NOT.
    # YL-038b (2026-12-23, Yulalab item brief): generateMetadata hands its title and description to withShareCard() (src/lib/share-card.ts), so a shared link shows them; text on the page unchanged (49cb197e… → 60cbaf6f…, `shasum -a 256`); founder approval it is NOT.
    # YL-029 (2026-12-23, Yulalab item brief): Turkish and English wording only (one form of address, one spelling) (60cbaf6f… → 167331b4…, `shasum -a 256`).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): its addresses come from localeAlternates (167331b4… → d9f7af53…, `shasum -a 256`).
    # ORD-WEBSITE-099 (2027-01-02): narrow phone and large text, wrapping only; no visitor text changed (d9f7af53… → e24dec6e…, `shasum -a 256`); founder approval it is NOT.
    # ORD-WEBSITE-099 (2027-01-02): narrow phone and large text, layout only; no visitor text changed (e24dec6e… → 3f5ba6d1…, `shasum -a 256`); founder approval it is NOT.
    "src/app/[locale]/operating-system/page.tsx": "3f5ba6d12210b1bd32540ec8fd2bc5e7e9b7b68fd3c1e12c71aa7a8e1632cf43",
    # YL-073 (2026-12-22, Yulalab item brief): the page can show an approved next notice; the switch (src/data/privacy-notice-switch.ts) is off and the
    # rendered page is unchanged in all 14 languages, form open and closed (356476b4… → 8f5a3b3d…, `shasum -a 256`); founder approval it is NOT.
    # YL-038b (2026-12-23, Yulalab item brief): generateMetadata hands its title and description to withShareCard() (src/lib/share-card.ts), so a shared link shows them; text on the page unchanged (8f5a3b3d… → 85cb4972…, `shasum -a 256`); founder approval it is NOT.
    # YL-073 (2026-12-23, Yulalab item brief): the switched-off notice also gets the state of the home page's opening (openingEnabled()); rendered page unchanged in all 14 languages (85cb4972… → 37a59751…, `shasum -a 256`); founder approval it is NOT.
    # YL-073 (2026-12-23, Yulalab item brief): text() comes from legalPage(), which changes wording only with the notice switch; rendered page unchanged in all 14 languages (37a59751… → 03155f5b…, `shasum -a 256`); founder approval it is NOT.
    # YL-043 (2026-12-23, Yulalab item brief): one colour class, the small product label on the cards takes the stronger grey (contrast); no text changes; founder approval it is NOT (8f5a3b3d… → 6f09ded3…, `shasum -a 256`).
    # Both of the above joined (merge of main into YL-043, 2026-12-23): 6f09ded3… and 85cb4972… → 9c605fbd…, `shasum -a 256`; founder approval it is NOT.
    # YL-043 joined with main (2026-12-23): both changes above in one file (37a59751… → 535ddadb…, `shasum -a 256`); founder approval it is NOT.
    # Batch 80: both changes above in one tree (`shasum -a 256`); founder approval it is NOT.
    # YL-105 (2026-12-23, Yulalab item brief): four label lines go through LinkedHeading and the page through contentPage; with NEXT_PUBLIC_JOURNEY_PAGES off the markup is the same, with it on not one word differs
    # (ed213d7b… → a148f16b…, `shasum -a 256`); not a founder or legal approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): its addresses come from localeAlternates; no text changed (a148f16b… → d436d7d0…, `shasum -a 256`).
    # YL-MOVE1 (2026-12-26, Yulalab item brief): from the day of the move on, one sentence says which company hosts the site; without that day the page is the same; the founder decided the move, he did not read the sentence (d436d7d0… → cd26beda…, `shasum -a 256`).
    # YL-085 (2026-12-27, repair): the version date stood turned round on the Arabic page; it now lies in a <time> with its own left-to-right direction; words and version of the notice unchanged
    # (cd26beda… → 678a637b…, `shasum -a 256`); not a legal approval.
    # YL-090 (2026-12-27, repair, joined with the line above): the two product labels of the cards are marked as English, so Turkish small capitals leave their letters; no word changed
    # (678a637b… → d6b01ae3…, `shasum -a 256`); not a legal approval.
    # WEBSITE-M50 (2027-01-02): the page has a place for the "in brief" block under its date; the block has no day (src/data/privacy-brief-switch.ts) and the
    # rendered page is unchanged in all 14 languages (d6b01ae3… → 628ca902…, `shasum -a 256`); founder approval it is NOT.
    "src/app/[locale]/privacy/page.tsx": "628ca9028be2c929530fec2ff51bbca719d02d579b26c07685a963839f741ea8",
    # WEB-200 (2026-12-15): 404 OG/twitter adresi 308 yerine dogrudan statik PNG (a9d32171… → 0f75bf2a…, `shasum -a 256`). Yulalab Orchestration karari (WEB-200); bagimsiz inceleme bekliyor; kurucu ya da hukuk onayi DEGILDIR.
    # WEB-226 (2026-12-16): 404 OG karti bilerek Turkce kalir; yalniz gerekce yorum satiri eklendi (0f75bf2a… → c5c91bd2…, `shasum -a 256`). Yulalab Orchestration karari (WEB-226).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): falls back to the default language and has the line (c5c91bd2… → ea76eb40…, `shasum -a 256`).
    "src/app/global-not-found.tsx": "ea76eb40a03cd19e4d74357652ce56fbee077c40ec05c5e6342043c6425f7f38",
    # WEB-008 (variant A, 2026-12-03): globals.css gains the first-paint `.word:not(.is-ready)` entrance (+ `wordIn` keyframes),
    # the `[data-route-entry="initial"] .page-enter` first-load skip and the matching reduced-motion rule; Yönetim approved the EXPECTED update.
    # WEB-008 (2026-12-16, Yulalab Orchestration emri lcp-v2): "Yula Mono Fallback" @font-face (size-adjust 100%) eklendi (413c6f2f… → 67add465…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # WEB-008 (2026-12-16, Yulalab Orchestration emri lcp-v3, inceleme H1/L1): yedek yuz unicode-range + size-adjust 99.98% ve Arial "Glyph Fallback" yuzu (67add465… → 1ebc8731…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # WEB-008 (2026-12-16, Yulalab Orchestration fix round lcp-v4, inceleme L-A): yedek yuzun unicode-range'i Plex Mono woff2 cmap'lerinin gercek 836 kod noktasina daraltildi (1ebc8731… → 4e5b190a…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # WEB-253 (2026-12-16, Yulalab Orchestration emri WEB-253 d): yalniz yorum, 43 kod noktasinin yigin sonundaki `monospace`a dusmesi bilincli fark diye yazildi; kural degismedi (4e5b190a… → 05c32ef0…, `shasum -a 256`); kurucu onayi DEGILDIR.
    # YL-041b (2026-12-22, item brief YL-041): the same Hanken Grotesk faces next/font emitted, now with files from public/brand/fonts, and the class font-hanken; no other rule changed
    # (05c32ef0… → c43a8350…, `shasum -a 256`); founder approval it is NOT.
    # YL-041 (2026-12-23, night order): names (@utility home-...) for lists of utilities the home scenes repeat; same declarations, no other rule changed
    # (c43a8350… → dfcb2a9a…, `shasum -a 256`); not a founder or legal approval.
    # YL-041h (2026-12-23, order of 06:55): one rule added: while html carries data-mono-later, --font-mono names the fallback faces; no other rule changed
    # (dfcb2a9a… → 1573d846…, `shasum -a 256`); not a founder or legal approval.
    # YL-043 (2026-12-23, Yulalab item brief): focus rings only: filled buttons take the ink, controls without a ring of their own get one; founder approval it is NOT (05c32ef0… → 44af02a6…, `shasum -a 256`).
    # YL-043 joined with main (2026-12-23): both changes above in one file (dfcb2a9a… → 4c2aaf33…, `shasum -a 256`); founder approval it is NOT.
    # YL-043 (2026-12-23, order of 09:05): joined with main, and the dimmest grey one step stronger, the plus marks of the ground fainter (text over a mark reads 4.5:1); founder approval it is NOT (1573d846… → 2c2cb020…, `shasum -a 256`).
    # YL-041 (question 26, waits for his answer): two rules at the end for a visitor without usable 3D (opening card and sound button hidden)
    # (1573d846… → 678ceb05…, `shasum -a 256`); not a founder or legal approval.
    # Batch 82: both changes above in one tree (`shasum -a 256`); founder approval it is NOT.
    # YL-041i (2026-12-23, order of 11:40): one more @font-face, the 21 letters of Turkish and Polish in a file of 5 KB, taken out of the range of the
    # extended file; same outlines and widths, no other rule changed (7897302d… → 37b8dfbc…, `shasum -a 256`); not a founder or legal approval.
    # YL-043 (2026-12-23, order of 11:33): links under the mouse fade to 0.98 instead of 0.7, so their text keeps 4.5:1; a second rule that never applied is removed; founder approval it is NOT (7897302d… → a90848bd…, `shasum -a 256`).
    # Batch 90 joined into YL-043: both changes above in one file (`shasum -a 256`); founder approval it is NOT.
    # YL-106 (2026-12-23, Yulalab item brief): the footer's entrance moves its content inside a box that stays, so the page is never longer than its content; same distance and time
    # (913907cc… → d8f08c60…, `shasum -a 256`); not a founder or legal approval.
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the pulsing dot comes to rest (d8f08c60… → e4c774a3…, `shasum -a 256`).
    # YL-043h (2026-12-23): on a tablet the labels of the first home cards go below the name where they do not fit, so the page is not wider than
    # the window; no other rule changed (d8f08c60… → 639fe1c8…, `shasum -a 256`); not a founder or legal approval.
    # YL-043k (2026-12-24): the same below 360 px, where German was 16 px wider than the window (639fe1c8… → c64644fb…, `shasum -a 256`); not a founder or legal approval.
    # YL-043j (2026-12-24): both lines above joined in one file (e4c774a3… and c64644fb… → b4f1282e…, `shasum -a 256`).
    # YL-041 (2026-12-24): "Hanken Grotesk" no longer stands after the font list of the page's language; .font-hanken alone names it; no other rule changed
    # (639fe1c8… → ca79bae5…, `shasum -a 256`); not a founder approval.
    # Batch 112: both changes above in one tree (`shasum -a 256`); founder approval it is NOT.
    # YL-104 (2026-12-25, Yulalab item brief): a light value for the fixed white borders, titles on phones sized by their longest word; the founder said yes to question 51 on 2026-12-25 (567aa83f… → cb2a2f55…, `shasum -a 256`).
    # YL-088: line height 1.3 for the large titles in Arabic and Hindi; home cards hold on a phone with letters twice as large.
    # YL-088: the footer's own rules moved in from Footer.tsx under two short names (`footer-links`, `break-any`); founder approval it is NOT.
    # YL-088: no blur on the panels and the phone menu, which only Safari drew; the ground behind the menu is blurred alike in every browser
    # (a2755bd4… → 841d0ca7…, `shasum -a 256`); founder approval it is NOT.
    # YL-REST (2026-12-26, Yulalab item brief): home cards and the footer hold in German with letters twice as large; with normal letters nothing moves (841d0ca7… → 4b307f3f…, `shasum -a 256`); founder approval it is NOT.
    # Site repair (2026-12-27, founder's answer to question 64): no letter spacing on Arabic and Devanagari text outside the 3D opening; one rule and its comment (4b307f3f… → 51debb56…, `shasum -a 256`).
    # Large letters on phones (2026-12-30): a repair that changes no visitor text (51debb56… → 4db51992…, `shasum -a 256`); founder approval it is NOT.
    # ORD-WEBSITE-079 (2027-01-01): long class lists of the home page, header and footer have short names (computed styles unchanged); no visitor text changed (51debb56… → 025cb955…, `shasum -a 256`); not a founder or legal approval.
    # ORD-WEBSITE-092 (2027-01-02): the joined repairs of both lines above in one file; no visitor text changed (025cb955… and 4db51992… → 1ead2b13…); founder approval it is NOT.
    # ORD-WEBSITE-099 (2027-01-02): narrow phone and large text, wrapping only; no visitor text changed (1ead2b13… → 8adf4088…, `shasum -a 256`); founder approval it is NOT.
    # ORD-WEBSITE-099 (2027-01-02): narrow phone and large text, layout only; no visitor text changed (8adf4088… → 662c0492…, `shasum -a 256`); founder approval it is NOT.
    "src/app/globals.css": "662c04928fa27cdb345cdcb8fd833dc8aed9f0f0bd4ed7039d6fff86e25928a8",
    # YL-043 (2026-12-23, Yulalab item brief): text and edges over the scene take the colours of the ground they stand on; the header has a ground of its own; founder approval it is NOT (f0ee8eb1… → 33ef6aa3…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): scroll cue on the other side in Arabic, a low window gets the plain page, "Skip intro" brighter, focus ring by the ground, a way out seen only with the focus (33ef6aa3… → 2435ab30…, `shasum -a 256`).
    # YL-043 (2026-12-23, repair after the first run on GitHub): the emblem hint and the phone's product card take the theme's own text and ground, the Arabic copy ends before the scroll cue on a phone; the look waits for the founder (2435ab30… → c18be5e7…, `shasum -a 256`).
    # YL-043 (2026-12-23, commit of its own): the product wall stays dark down to its lower edge in the light theme too; the look waits for the founder (c18be5e7… → b949ee29…, `shasum -a 256`).
    # YL-043 (2026-12-23, repair of the last red case): the focus ring of the product link stands outside the pill, with room for it in the panel; seen only with the keyboard (b949ee29… → 67d30f4e…, `shasum -a 256`).
    # YL-043 (2026-12-23, commit of its own): on a phone the answers of the sound question go below it when less than 112 px are left for it, so it is no column of single words; the look waits for the founder (67d30f4e… → f993dfa6…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the Arabic scroll cue clear of the sound question, 24 px for the fold button, links fade to 0.98, header shown when it has the focus (f993dfa6… → 722046c9…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the Arabic scroll cue clear of the sound question, 24 px for the fold button, links fade to 0.98, header shown when it has the focus; on phones and tablets the cue clear of the question too (722046c9… → 3514a2a4…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the Arabic scroll cue clear of the sound question, 24 px for the fold button, links fade to 0.98, header shown when it has the focus; on phones the cue clear of the question too, up to 1399 px the question is the band on the lower edge (3514a2a4… → 61cce308…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the Arabic scroll cue clear of the sound question, 24 px for the fold button, links fade to 0.98, header shown when it has the focus; on phones the cue clear of the question too, up to 1399 px the question is the band on the lower edge; on a tablet the round sound button (61cce308… → 85358dc2…, `shasum -a 256`).
    # YL-104 (2026-12-25, founder's yes of 01:34 ("Üçüne de evet", question 43), this one entry only): the big product name no longer names "Hanken Grotesk" after the font list of the page's language, so Arabic, Hindi, Japanese, Korean and Chinese ask for no Latin file (85358dc2… → dd411112…, `shasum -a 256`).
    # YL-085 (question 53, the founder's yes: "Hepsi önerdiğin gibi", 2026-12-26): a soft veil behind the small line over the hero's title, from 768 px on (dd411112… → f9bfc831…, `shasum -a 256`).
    # YL-085 (question 54, the founder's yes: "Hepsi önerdiğin gibi", 2026-12-26): the blur behind the boxes, nine places, which only Safari drew, is gone; nothing else changed (f9bfc831… → 0346d24d…, `shasum -a 256`).
    # YL-085 (question 59, the founder's yes of 2026-12-26, 23:37): from 768 px on, from right to left, the small number of the product wall stands on the same plate as the category beside it; one selector and its comment, nothing else (0346d24d… → 342914cf…, `shasum -a 256`).
    # Row 8 (2026-12-27, the founder's yes of about 23:46 to the repairs of this file and the emblem label): no letter spacing for Arabic and Hindi in the opening, the rule of globals.css; on a phone the label column of a proof card is as wide as its longest word (342914cf… → dec1d1c8…, `shasum -a 256`).
    # Contrast of the small wall label (2026-12-30): a repair that changes no visitor text (dec1d1c8… → 65b6a63f…, `shasum -a 256`); founder approval it is NOT.
    # Contrast of the small wall label, dark theme (2026-12-30): a repair that changes no visitor text (65b6a63f… → 5cbb0a4c…, `shasum -a 256`); founder approval it is NOT.
    "src/components/experience/Experience.module.css": "5cbb0a4c452c045f2509809522e352960fd69054f759d0f2a5ee4ab29b447ffa",
    # WEB-133 (2026-12-13, Yulalab.com Design W8 alan sahibi izni 15:43): WEB-132 guarded r3f pointer events düzeltmesi main'e tasindi (8c0374da… → 5d38244d…, `shasum -a 256`).
    # YL-085 (2026-12-25, Yulalab item brief; the founder said yes to question 48 on 2026-12-25; taken back if a quiet Mac shows no gain): behind the opening card the scene is put up in four steps, one drawn frame each, instead of in one long piece; an opened scene stands whole at once; no new look; the look itself was not put to the founder (5d38244d… → 6bce3bd3…, `shasum -a 256`).
    "src/components/experience/ExperienceCanvas.tsx": "6bce3bd36d41a3ec9931e985a403c96e9ef6339b56f7284f8f8736212c938565",
    # YL-016 (2026-12-21, kurucu izni 20:44, yalniz bu dosya): Next 16 hash hedefine odak vermiyor; menudeki ayni-sayfa baglantisi hedefe odak verir, Escape/kapatma menu dugmesine doner (3b07024e… → f1bc5325…, `shasum -a 256`); degistirici tuslu tiklama hedefe odak vermez.
    # YL-043 (2026-12-22, founder decision of 21:25, question 17 a): the menu line and the main link of the opening take the keyboard focus to their section; no visible change (f1bc5325… → e73e7d87…, `shasum -a 256`).
    # YL-043 (2026-12-23, Yulalab item brief): the overlay asks what ground its text stands on; founder approval it is NOT (e73e7d87… → 425603ea…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): header and menus say what they are, the skip link leads past the header, the 2D button is named as the way to stop the movement, year in Istanbul (425603ea… → 75143ba6…, `shasum -a 256`).
    # YL-043 (2026-12-23, repair after the first run on GitHub): the header inside the main content is no banner any more (75143ba6… → ee2bb77c…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): the emblem stands before the scroll cue; the place behind the header has a name (ee2bb77c… → acc2c32c…, `shasum -a 256`).
    # YL-085 (2026-12-24, Yulalab item brief): the section links of the opening are SectionLink: chosen a second time they work, and the next page begins at its top; no new look; founder approval it is NOT (acc2c32c… → 6f80214d…, `shasum -a 256`).
    "src/components/experience/ExperienceOverlay.tsx": "6f80214d79d6810f61edf2281fca37e5c54496f90007ef4ee0ef2941ce4b59df",
    # YL-098 (2026-12-23, Yulalab item brief, question 17 b): the mouse effect fades out with the opening and stops computing after it (2e5e01b2… → 970fd8dc…, `shasum -a 256`).
    # YL-043 (2026-12-23, founder's yes to question 33, point g): the old row of six faint product screens before the values and its loading are taken out; nothing else in the journey changes (970fd8dc… → f28e0d72…, `shasum -a 256`).
    # YL-085 (2026-12-25, Yulalab item brief; the founder said yes to question 48 on 2026-12-25; taken back if a quiet Mac shows no gain): its parts come in the four steps of scene-steps.ts; without a step it is whole, as before; no new look; the look itself was not put to the founder (f28e0d72… → 8a92287f…, `shasum -a 256`).
    "src/components/experience/ExperienceWorld.tsx": "8a92287fae80cb3a130b82896f62c512a98f5076e02dc9af55e178aa48d860da",
    # YL-018d (2026-12-22, founder decision 1 of 10:31, only the menu focus of the 3D journey): the three section anchors of the menu take focus (tabIndex -1) and carry the section's existing menu name; no visible change (0ce24edf… → 4df085d2…, `shasum -a 256`).
    # YL-041d (2026-12-22, founder decision of 12:34, questions 14 and 15, only this file of the experience): title and main link stand on
    # the opening card from the first paint, focus and the followed link survive the hand-over, the linear document is never hidden once chosen
    # (4df085d2… → a43b2c49…, `shasum -a 256`).
    # YL-043 (2026-12-22, founder decision of 21:25, question 17 a): from a chosen section the next Tab goes into the stage that is shown; no visible change (a43b2c49… → e4363ee7…, `shasum -a 256`).
    # YL-041 (question 26, waits for the founder's answer): the script's answer about 3D is kept, the card is not shown again, no jump to the top
    # (a43b2c49… → 64f5c31a…, `shasum -a 256`); not a founder or legal approval.
    # Batch 82: both changes above in one tree (`shasum -a 256`); founder approval it is NOT.
    # YL-043 (2026-12-23, founder's yes of 11:15 ("3d evet", questions 22 and 24)): a low window gets the plain page, the keyboard comes back from below, the stage is said, the focus after the emblem reset, cue side in Arabic (41956d14… → 4d6523c7…, `shasum -a 256`).
    # YL-043 (2026-12-23, repair after the first run on GitHub): the Arabic copy ends before the scroll cue on a phone (4d6523c7… → d731ceb4…, `shasum -a 256`).
    # YL-043 (2026-12-23, small things of the opening, one commit each; waits for the founder's answer): keyboard order and places, one card after turning the phone, the emblem turns both ways by click (d731ceb4… → 6273304e…, `shasum -a 256`).
    # Row 8 (question 61, the founder's yes of 2026-12-27 about 23:46): on a phone the emblem's small label rises above the hero copy, or is not shown where there is no free place; its name for a screen reader and turning the emblem are unchanged (6273304e… → 757baacb…; a browser without ResizeObserver places it once and on resize, `shasum -a 256`).
    "src/components/experience/YulaExperience.tsx": "757baacb79266dab208c9173bc8fea4ab2389129f1ae6df0dc593982fa4c6e10",
    # YL-043 (2026-12-23, Yulalab item brief): resolveOverlaySurface: light or dark ground by stage and moment; founder approval it is NOT (b705f898… → 13b90d58…, `shasum -a 256`).
    "src/components/experience/theme.ts": "13b90d5835833067feb09e9a66c9457d484788364118b6a9b0504d3b2dacdb6a",
    # YL-043 (2026-12-22, Yulalab item brief): the doors panel stands on its button's side in Arabic, the navigation has a name, the scrolled header is 60 % instead of 50 % opaque (its text over a light picture); founder approval it is NOT (9ff6f02f… → 888afafa…, `shasum -a 256`).
    # YL-085 (2026-12-24, Yulalab item brief): a door to a section of the page that is open works a second time; no new look; founder approval it is NOT (888afafa… → aa266355…, `shasum -a 256`).
    # YL-088: the menu button takes the focus when it is pressed, so that the closed menu gives it back in WebKit too.
    # YL-085 (2026-12-27, Yulalab item brief): the first look at the scroll place comes after the next frame, so that the browser does not lay the page out for it alone; no new look; founder approval it is NOT (3ca177d9… → b59d870e…, `shasum -a 256`).
    # ORD-WEBSITE-007 (2026-12-31, Yulalab item brief): a press on the menu button while the page loads is answered; no visitor text changes (b59d870e… → b745a58b…, `shasum -a 256`); founder approval it is NOT.
    # ORD-WEBSITE-079 (2027-01-01): long class lists are named in globals.css (computed styles unchanged); no visitor text changed (b59d870e… → 0288703c…, `shasum -a 256`); not a founder or legal approval.
    # ORD-WEBSITE-092 (2027-01-02): the joined repairs of both lines above in one file; no visitor text changed (0288703c… and b745a58b… → 53d14017…); founder approval it is NOT.
    "src/components/layout/Header.tsx": "53d14017e7c3a8a6b70cbed25e3e2d990919d4443b9b76779eadd5b81d6a5bec",
    # YL-029b (2026-12-22, Yulalab item brief): the stat value is formatted by formatNumber() from src/lib/locale-format.ts instead of new Intl.NumberFormat (same options, same output) (1f044347… → d387b216…, `shasum -a 256`); founder approval it is NOT.
    # YL-REST (2026-12-26, Yulalab item brief): in Arabic the date below a figure keeps its order; the other languages get the same bytes (d387b216… → 59e99037…, `shasum -a 256`); founder approval it is NOT.
    "src/components/projects/StatCards.tsx": "59e99037c3dae2e196914e94bae132035b50478f4cc95aa0394191a5c4b35f26",
    # YL-LANG2 (2026-12-25): one attribute, autocomplete="off": the list waits for the scripts again when Firefox loads the page again (f587b139… → 02cf051d…, `shasum -a 256`); not a founder approval.
    "src/components/theme/ThemeControl.tsx": "02cf051d36b3b02ebebf399d63e8d60e2ff9c798777480850aca91b4cdde2928",
    # YL-085 (2026-12-27, Yulalab item brief): while the 3D opening waits for React the stored theme is told in small steps, and one frame after the takeover at the latest; every other page as before; no new look; founder approval it is NOT (474ae6ca… → e57da67a…, `shasum -a 256`).
    # YL-085 (2026-12-27): repair, while the 3D opening waits for React the stored theme is told only after the takeover and not as a transition, so that a link pressed early does not wait for the scene; no text, price or legal statement (founder's decision 64, 2026-12-27: sessions renew the hash of a pure repair; e57da67a… → 7af6a1b0…, `shasum -a 256`).
    "src/components/theme/ThemeProvider.tsx": "7af6a1b03fa5470c3744e304f6a57f455754ac4fdb4a85d65a19a9d06bf38642",
    "src/components/theme/theme-copy.ts": "d614e9655f272a2b0e0fe86f3cf0bd7b001762f3db9c3b1f6e4c8ae581fa7d7c",
    # YENİ-32 dar (Yulalab Orchestration kararı, 2026-12-15): yalnız NEXT_LOCALE oturum çerezi cümlesi 14 dilde eklendi; kurucu ya da hukuk onayı DEĞİLDİR; 14 dilin anadil gözden geçirmesi yapılmadı (94c5753e… → 38cb9e0b…, `shasum -a 256`).
    # WEB-216 (Yulalab Orchestration, 2026-12-18): Arapça cümlede "ملف جلسة" → "ملف تعريف ارتباط للجلسة" (oturum çerezi); anlam aynı, tek terim (38cb9e0b… → 93e6518b…, `shasum -a 256`).
    # 2026-12-30 01:33, founder's approval of the text ("Bu metni onayla"): the NEXT_LOCALE sentence states at most 12 months, as the code does, in 14 languages; other 13 not read by a fluent reader; no release approved (93e6518b… → 7075c6bd…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the founder's decided words of the text release, website-2.0 HANDOFF; no other text; no release approved (7075c6bd… → 5b9cfad6…, `shasum -a 256`).
    "src/data/privacy-copy.ts": "5b9cfad680120924702e31b96e93cabdc228756458e4df008fc80290c4fc42c2",
    # YL-029 (2026-12-23, Yulalab item brief): the words of the page that checks an address follow the mail (docs/operations/process-mails.md) (c99d8956… → 13e9097f…, `shasum -a 256`).
    "src/data/verification-copy.ts": "13e9097f3424e19765b3da76c193ee76f0bb994616069a0b114289ca1d385a6c",
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): DEFAULT_LOCALE is English, localePath and localeAlternates follow it; the filter for Chinese browser languages went with its only caller (ac11fe3f… → df9ff99c…, `shasum -a 256`).
    # D14 (the former /en addresses answer 308): code and its tests only, no text a visitor reads; founder approved the status, not these bytes. Renewed as for a repair. (df9ff99c… → 37c66ee7…, `shasum -a 256`)
    "src/i18n/locales.ts": "37c66ee7814c461d8ab702c926da1552a9cb555f3a7dcc5a8b1b672c858c3c37",
    "src/i18n/request.ts": "98f4c0fd5758e1b6dd3f0d1516ddebaeaf41f72cfb25b0d868033dcf1c3c8db8",
    # YL-024b5 (2026-12-22, Yulalab item brief): form error texts (YL-072 TEXT REQUEST 3) in 14 messages/<locale>.json, ICU plural blocks for Ostinato lesson counts and three counts in ar (messages/ar.json, pl.json, content-ar.json, content-pl.json), translation check reads a plural block as one argument; no other text, no new claim (`shasum -a 256`).
    "src/lib/localized.ts": "6470ab7b30604cfe7903dfb78692aff8fc76e83255f1dad0b80aa3e5f889c610",
    "src/lib/theme.ts": "1b938837b6942c39b918bce0d1c8a8e063f5439c8c4c773958e28f2c76378095",
    # WEB-072 review (Medium, 2026-12-04, Yonetim onayi): an outside deleteAccountUrl carries verifiedAt/expiresAt
    # (deleteAccountVerifiedAt?, deleteAccountExpiresAt?); types.ts +3 satir, -0 (toplam +11 satir, -0).
    # YL-024b6 (founder decision 5, 2026-12-22): ProjectStatus gains "research"; presentations/tests follow (no 0-of-60 lessons claim, research label).
    # YL-092 (2026-12-25, Yulalab item brief): two optional fields for the subject of a claim card, subjectTr and subjectEn
    # (5c4edd7c… → 08c8ce1b…, `shasum -a 256`); not a founder or legal approval.
    "src/lib/types.ts": "08c8ce1bdcc3d4558829fa32762b6febb5538a78d8b62e217795dbe25d2d0828",
    # WEB-135 (Yulalab Yönetim onayı 2026-12-04): öneksiz tek parça yerelleştirilmiş 404, altında yol olan desteklenmeyen önek gövdesiz 404 kalır
    # (middleware.ts +hasPathUnderPrefix koşulu ve yorum, +6 satır; 65fb7acb…2d74 → 81cbd7ff…7ac5, `shasum -a 256` ile hesaplandı).
    # YL-SEC-01 (2026-12-22, item brief): redirects built from the address stay on our own origin, else 400
    # (src/lib/own-origin-redirect.ts; canonicalRedirect and next-intl's own redirects use it; 81cbd7ff…7ac5 -> d27c1020…df33).
    # YL-033 (2026-12-22, item brief "cookies: attributes are right"): the NEXT_LOCALE cookie of an address redirect is
    # Secure in a production build (LOCALE_COOKIE_SECURE from src/i18n/routing.ts; 2 lines changed; on top of YL-SEC-01: d27c1020…df33 -> 96364014…0a94).
    # YL-027 (2026-12-22): English as last choice on linked pages (96364014… -> c359961f…, `shasum -a 256`); not a founder approval.
    # YL-041l (2026-12-23, order of 19:30): the language list in the `link` response header is gone; every page for search engines has the same list in its HTML (c359961f… -> 6b0dd629…, `shasum -a 256`); not a founder approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the language comes from the address alone (6b0dd629… → 05ec3bd2…, `shasum -a 256`).
    # D14 (the former /en addresses answer 308): code and its tests only, no text a visitor reads; founder approved the status, not these bytes. Renewed as for a repair. (05ec3bd2… → ad66c3a0…, `shasum -a 256`)
    "src/middleware.ts": "ad66c3a042b7f5c6fb76c3fb48fe4c87e3bf49a3ae82ce990bdc8af9ea84b2ae",
    # YL-041 (2026-12-24): "Hanken Grotesk" no longer stands after the font list of the page's language; .font-hanken alone names it; no other rule changed
    # (786bf138… → d8ecf2d5…, `shasum -a 256`); not a founder approval.
    "tailwind.config.ts": "d8ecf2d54d7d3a6d28a3ba8f06e7ebd2ff5572d7c04838ce7f007cc56aabe929",
    # YL-041 (2026-12-23): the source of a claim is expected in the page data only when it is a public address, else empty; every other check as before
    # (a69253a8… → cafdea67…, `shasum -a 256`); not a founder approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (cafdea67… → 140ccb50…, `shasum -a 256`).
    # YL-REST (2026-12-26, Yulalab item brief): in Arabic the claims are expected with the signs that keep a date in its order; nothing else is expected differently (140ccb50… → 8b79bc53…, `shasum -a 256`); founder approval it is NOT.
    # YL-085 (2026-12-27, Yulalab item brief): the opening stands in a part of its own for React, and the test looks for it there; same expectations; no new look; founder approval it is NOT (8b79bc53… → 40eb4b4a…, `shasum -a 256`).
    "tests/content-locale-wiring.test.tsx": "40eb4b4a881a2013bd6130b2d6c917504e830e69a7c306c57eef77017ac1fa7d",
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (5bd26431… → 7b35c241…, `shasum -a 256`).
    # YL-092 (2026-12-25, Yulalab item brief): the link in the test has the length of today's links, 104 characters; every check as before
    # (5bd26431… → ecae71c7…, `shasum -a 256`); not a founder approval.
    # Both together, nothing else changed (7b35c241… and ecae71c7… → e429e9f5…).
    "tests/data-request-verification-page.test.tsx": "e429e9f5f0d03df8ecb519a9d26b2e9d4995eb524df79621c0f347b50cabac44",
    # YL-041 (2026-12-23, night order): the hidden path is read from the register, because the page data no longer carries it; same checks
    # (b36dc467… → 20234a92…, `shasum -a 256`); not a founder approval.
    # YL-085 (2026-12-27, Yulalab item brief): the opening stands in a part of its own for React, and the test looks for it there; same expectations; no new look; founder approval it is NOT (20234a92… → e3e8bd2e…, `shasum -a 256`).
    "tests/experience-locale-content.test.tsx": "e3e8bd2ecb8b5d8b37bbe3b43de5c53fd82a9a00af5c3bbf7be358a8b94cec1a",
    # YL-066 (2026-12-22, Yulalab item brief): the forms open in all 14 page languages (`shasum -a 256`).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (47a8224a… → 6869aaf5…, `shasum -a 256`).
    "tests/locale-contract.test.ts": "6869aaf59bc84e53f7a73d79a9aa126a0c33b5745889f2d79382abd838ae7020",
    # YL-066 (2026-12-22, Yulalab item brief): form in 14 languages with the switch on, today's pages with it off (`shasum -a 256`).
    # YL-104 (2026-12-25): the first sentence and the description name the form only while the page shows it, 14 languages; nothing taken out (10589778… → 0e8098af…, `shasum -a 256`).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (0e8098af… → 87c9687d…, `shasum -a 256`).
    "tests/locale-pages.test.tsx": "87c9687df991d859afe158989d30d29a02aba811d4556248a3aea9da9ae5f605",
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (85ab64df… → 77fcfb1a…, `shasum -a 256`).
    "tests/locale-request.test.ts": "77fcfb1ad6aed63cb8b16dafd1a34658bb6e431fea085daa6ea9918ca3115cfe",
    # WEB-034 b2 (CI #190 fix, Yulalab Yonetim emri 2026-12-03): tests/locale-routing.test.ts:66 sitemap count 30 -> 29 pages x 14
    # locales, because /case-studies left STATIC_PATHS on purpose (the page now 307s to /lab). Only that one number changed.
    # WEB-070 (2026-12-03): sayim 29 -> 30 yol x 14 dil (/accessibility eklendi); bayt olarak A3 haritasindaki surumle ayni.
    # WEB-135 (Yönetim onayı 2026-12-04): öneksiz tek parça intl'e düşer (209), altında yol olan desteklenmeyen önek gövdesiz 404 kalır
    # testleri (+14 satır, yalnız ekleme: 2 it.each; mevcut satırlar aynı; da74729a…f1cb → 849ac90e…7b13, `shasum -a 256` ile hesaplandı).
    # Bu giriş A3 haritasındakini (satır 97) geçersiz kılar; A3 satırı bilerek değiştirilmedi (WEB-070 emsali).
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (849ac90e… → 2944baae…, `shasum -a 256`).
    # D14 (the former /en addresses answer 308): code and its tests only, no text a visitor reads; founder approved the status, not these bytes. Renewed as for a repair. (2944baae… → 04ef2113…, `shasum -a 256`)
    "tests/locale-routing.test.ts": "04ef2113d5e08236fa527652ea9d6883484c3691437963c6291ec64a40390e7f",
    # YL-043 (2026-12-23): two new cases, the focus after a language change in the menu drawer; no old case changes (7f02382b… → 6397e2bd…, `shasum -a 256`).
    # YL-LANG2 (2026-12-25): one new case in two forms, the list takes no choice until the scripts are there; no old case changes (6397e2bd… → cf5d2d2b…, `shasum -a 256`); not a founder approval.
    # WEBSITE-M04 (2026-12-31): one new case, the list follows the page when it is shown again after Back; no old case changes (cf5d2d2b… → c8abc758…, `sha256sum`); founder approval it is NOT.
    "tests/locale-switcher.test.tsx": "c8abc7583f96e5ce7ced022d8c5416edc7c72bfc63532a96f439a3be441630e2",
    # YENİ-32 dar (Yulalab Orchestration kararı, 2026-12-15): yalnız NEXT_LOCALE oturum çerezi cümlesinin testi eklendi; kurucu ya da hukuk onayı DEĞİLDİR (0fc6bebd… → 3a95131c…, `shasum -a 256`).
    # WEB-216 (2026-12-18): Arapça oturum çerezi terimini sabitleyen bir test eklendi (3a95131c… → b6a0208e…, `shasum -a 256`).
    # YL-033 (2026-12-22, item brief "cookies: attributes are right"): the source check follows the Secure attribute of the
    # NEXT_LOCALE cookie; "no maxAge or expires" stays (b6a0208e… -> 82bfe4ff…, `shasum -a 256`); not a founder approval.
    # YL-LANG (2026-12-25): an address without a language is English until the visitor chooses (founder's order of 2026-12-25 12:18): the same points with English at the plain address and Turkish at /tr (82bfe4ff… → f79d7a0d…, `shasum -a 256`).
    # 2026-12-30: follows the text the founder approved at 01:33: the published NEXT_LOCALE sentence states the year and ends as the next notice does (f79d7a0d… → 7d15547e…, `shasum -a 256`).
    # 2027-01-02 (ORD-WEBSITE-086): the test follows the agreed words; no check removed or loosened (7d15547e… → 6e8ed47f…, `shasum -a 256`).
    "tests/privacy-rights-copy.test.tsx": "6e8ed47fddc472aa1e9fcdc049a6109a7a8694c407037b8012fecc922eea1473",
    "tests/stat-cards.test.tsx": "21bb058cb60440a6f27fd452a522242c37ad3ad8d26acc15842f7f5ccbc3f228",
    # WEB-153 (Yulalab Orchestration onayi 2026-12-11): burunfarki.ts silindi; test slug'i sabit dizeden alir, config.stats beklentisi projects aramasina cevrildi (792c437e… → dbc78a5a…, `shasum -a 256`).
    "tests/stat-number-locales.test.tsx": "dbc78a5a96ed26e02ad850c59f132e0b05457be2757c0cbe7a29a3d702de855a",
    # YL-DAY6 (2026-12-27, repair, question 64): follows the layout: the theme script is written there by <InlineScript name="theme" />, and the test asks for that line between <head> and <body>; nothing else changed
    # (bf970473… → 396df421…, `shasum -a 256`); not a founder or legal approval.
    "tests/theme-boot.test.ts": "396df42158836e3af7e4efc8faff49995333512a2bf57b482766daa28308bc30",
    "tests/theme.test.tsx": "743bda43a4e8df30645dd235d0c4d9040bf6ac50214e00b4f2aedc0f34a13090"
    # 2026-12-30 (founder's yes in the project, decision card): registry claims renewed on 2026-12-29; only dates and source commit ids change in all 12 content-<locale>.json; no other text (`shasum -a 256`).
}
# END REVIEWED THEME14 SOURCE HASHES
EXPECTED_REVIEWED_HASHES = {
    **REVIEWED_TEST_ADDITIONS,
    **REVIEWED_VISUAL_ADDITIONS,
    **REVIEWED_A3_SOURCE_HASHES,
    **REVIEWED_THEME14_SOURCE_HASHES,
}
require(len(baseline) == len(manifest["files"]), "duplicate publication baseline path")
# WEB-067 (option B, step 1b): the reviewed source delta receipt is one file per path under
# .github/ci/reviewed/ (it used to be the single reviewed-source-changes.json). Two pull requests that
# change different files therefore touch different receipt files and merge without a receipt conflict.
# Every part is checked exactly as the old single-file entries were (D3-D8), plus: the file name is
# derived from the entry's own path (so two parts can never describe one path), the directory holds
# nothing but regular tracked `p-*.json` files, and each part is byte-identical to its canonical form.
RECEIPT_PARTS_DIR = ".github/ci/reviewed"
LEGACY_RECEIPT = ".github/ci/reviewed-source-changes.json"
PART_KEYS = {"schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
             "candidateSha256", "evidenceClass", "reason"}
# WEB-091: a reviewed DELETION part. A baseline file may be absent only when a part with exactly these
# fields (`deleted: true`, no candidateSha256) names that exact baseline file path (no glob, directory or
# prefix: the path must be a baseline file path verbatim). Every other missing baseline file stays a hard failure.
DELETION_PART_KEYS = {"schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                      "deleted", "evidenceClass", "reason"}
# Verification machinery a receipt can never delete (lower-case fnmatch; `*` also crosses `/`).
UNDELETABLE_PATTERNS = (
    ".github/*",
    "scripts/verify-*",
    "scripts/forbidden-patterns.mjs",
    "tests/*security*",
)
PART_NAME = re.compile(r"p-[A-Za-z0-9._~%-]+\.json")

# WEB-106 (closed by default): EVERY tracked file must be a publication-baseline file, a receipt part (changed,
# added or deleted) or match one line of NOT_SHIPPED. Nothing else is trusted to stay out of the deploy: Next loads
# `app/` (which shadows `src/app`), `pages/`, `instrumentation*`, `middleware.ts`, config files and dotfiles by
# location alone, so "it is not under src/app" proves nothing. NOT_SHIPPED lists only files that no build step or
# Next convention ever loads; each line is a whole-path (fullmatch) pattern with a reason, no `**`, no directory
# prefix, one fixed extension. Any change to a line (pattern OR reason) is a reviewed change of THIS file AND of the
# snapshot in test-pins.py (the two must agree line by line, test_not_shipped_is_a_pinned_snapshot_without_globs), and
# every PR that touches this file or NOT_SHIPPED needs its own security review (.github/ci/README.md). Gate files
# (`.github/ci`, `.github/workflows`) run in CI, never in the Netlify build, and are NOT receipted: the compensation
# is a separate reviewer on every change to them. `.github/netlify` is NOT listed: netlify.toml runs
# `ignore-build.sh` and the `artifact-proof` plugin inside the production build, where they can change what is
# published, so those three files carry receipt parts like any shipped file (WEB-106 K1).
# Literal tuple only: refresh-pins.py reads it with ast.literal_eval.
NOT_SHIPPED = (
    (r"tests/[A-Za-z0-9][A-Za-z0-9._-]*\.test\.tsx?", "vitest test file; Next never loads tests/"),
    (r"tests/(fixtures|helpers)/[A-Za-z0-9][A-Za-z0-9._-]*\.ts", "vitest helper, one level; only tests import it"),
    (r"e2e/[A-Za-z0-9][A-Za-z0-9._-]*\.spec\.ts", "Playwright spec; not part of the app"),
    (r"e2e/motion-consent-endpoint\.ts", "Playwright helper for motion-consent.spec.ts"),
    (r"playwright\.config\.ts", "Playwright configuration; Next does not read it"),
    (r"docs/([A-Za-z0-9][A-Za-z0-9._-]*/){0,2}[A-Za-z0-9][A-Za-z0-9._-]*\.md", "documentation, markdown only, at most two folders deep"),
    (r"drafts/README\.md", "documentation"),
    (r"drafts/release-notes/\.gitkeep", "empty-folder keeper"),
    (r"AGENTS\.md", "agent instructions (documentation)"),
    (r"\.gitattributes", "git attributes; not a build input"),
    (r"\.github/workflows/[A-Za-z0-9][A-Za-z0-9._-]*\.yml", "CI workflow; gate file, separate reviewer"),
    (r"\.github/ci/[A-Za-z0-9][A-Za-z0-9._-]*\.(py|json|txt|md|ts|mjs|cjs)", "CI gate file; separate reviewer"),
)
# Tracked files that may carry the executable bit (everything else must be a plain 100644 blob).
EXECUTABLE_TRACKED = (".github/netlify/ignore-build.sh",)
NOT_SHIPPED_COMPILED = tuple((re.compile(pattern), reason) for pattern, reason in NOT_SHIPPED)


def not_shipped(relative):
    return any(pattern.fullmatch(relative) for pattern, _reason in NOT_SHIPPED_COMPILED)


def part_file_name(relative):
    return "p-" + quote(relative, safe="") + ".json"


PART_KEY_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                  "candidateSha256", "evidenceClass", "reason")
DELETION_PART_KEY_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                           "deleted", "evidenceClass", "reason")


def canonical_part_bytes(part):
    ordered = {key: part[key] for key in (DELETION_PART_KEY_ORDER if "deleted" in part else PART_KEY_ORDER)}
    return (json.dumps(ordered, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def no_duplicate_keys(pairs):
    keys = [key for key, _value in pairs]
    require(len(keys) == len(set(keys)), "duplicate key in a reviewed part")
    return dict(pairs)


legacy_receipt = root / LEGACY_RECEIPT
require(
    not legacy_receipt.exists() and not legacy_receipt.is_symlink(),
    f"{LEGACY_RECEIPT} was replaced by {RECEIPT_PARTS_DIR}/ parts and must not return",
)
parts_dir = root / RECEIPT_PARTS_DIR
require(parts_dir.is_dir() and not parts_dir.is_symlink(), f"{RECEIPT_PARTS_DIR} must be a directory")
tracked_parts = set()
for row in subprocess.check_output(["git", "ls-files", "-s", "-z", "--", RECEIPT_PARTS_DIR], cwd=root).split(b"\0"):
    if not row:
        continue
    part_meta, part_name = row.split(b"\t")
    part_mode, _part_blob, part_stage = part_meta.decode().split()
    part_name = part_name.decode()
    require(part_mode == "100644" and part_stage == "0", f"reviewed part must be a regular 100644 file: {part_name}")
    require(
        part_name.startswith(RECEIPT_PARTS_DIR + "/") and PART_NAME.fullmatch(part_name[len(RECEIPT_PARTS_DIR) + 1:]),
        f"unexpected tracked file in {RECEIPT_PARTS_DIR}: {part_name}",
    )
    tracked_parts.add(part_name)
disk_parts = set()
for entry in parts_dir.iterdir():
    entry_name = f"{RECEIPT_PARTS_DIR}/{entry.name}"
    require(entry.is_file() and not entry.is_symlink(), f"unexpected non-regular entry in {RECEIPT_PARTS_DIR}: {entry_name}")
    disk_parts.add(entry_name)
require(disk_parts == tracked_parts, f"{RECEIPT_PARTS_DIR} differs from the tracked parts: {sorted(disk_parts ^ tracked_parts)}")
reviewed = {}
reviewed_additions = {}
deleted_paths = {}
changes = []
for part_name in sorted(tracked_parts):
    raw_part = (root / part_name).read_bytes()
    try:
        part = json.loads(raw_part.decode("utf-8"), object_pairs_hook=no_duplicate_keys)
    except ValueError:  # includes UnicodeDecodeError and json.JSONDecodeError (a BOM lands here too)
        raise SystemExit(f"reviewed part is not valid UTF-8 JSON: {part_name}")
    require(
        isinstance(part, dict),
        f"reviewed part must hold exactly {sorted(PART_KEYS)} (or the deletion shape {sorted(DELETION_PART_KEYS)}): {part_name}",
    )
    # A part is either a candidate/addition part or a deletion part (the `deleted` key selects the shape).
    expected_keys = DELETION_PART_KEYS if "deleted" in part else PART_KEYS
    require(set(part) == expected_keys, f"reviewed part must hold exactly {sorted(expected_keys)}: {part_name}")
    require(type(part["schemaVersion"]) is int and part["schemaVersion"] == 1, f"unsupported reviewed part schema: {part_name}")
    require(
        part["publicationBaselineManifestSha256"] == manifest["publishedSourceManifestSha256"],
        f"reviewed part refers to a different publication baseline: {part_name}",
    )
    require(isinstance(part["path"], str), f"reviewed path must be a string: {part_name}")
    require(part_name == f"{RECEIPT_PARTS_DIR}/{part_file_name(part['path'])}", f"reviewed part name does not match its path: {part_name}")
    require(raw_part == canonical_part_bytes(part), f"reviewed part is not in canonical form: {part_name}")
    changes.append(part)
for change in changes:
    relative = change["path"]
    path = PurePosixPath(relative)
    require(
        not path.is_absolute() and ".." not in path.parts and str(path) == relative,
        f"unsafe reviewed path: {relative}",
    )
    require(
        relative not in reviewed and relative not in reviewed_additions and relative not in deleted_paths,
        f"duplicate reviewed path: {relative}",
    )
    if "deleted" in change:
        # Reviewed deletion (WEB-091). The field set was checked above; every other rule is a hard failure.
        require(change["deleted"] is True, f"deleted must be exactly true when present: {relative}")
        require(relative in baseline, f"reviewed deletion outside the publication baseline (exact baseline file paths only): {relative}")
        require(change.get("publishedSha256") == baseline[relative], f"published hash mismatch: {relative}")
        require(
            not any(fnmatch.fnmatchcase(relative.lower(), pattern) for pattern in UNDELETABLE_PATTERNS),
            f"the verification machinery cannot be deleted by receipt: {relative}",
        )
        require(relative not in EXPECTED_REVIEWED_HASHES, f"a reviewed candidate path cannot be deleted: {relative}")
        require(change.get("evidenceClass") == "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE", f"candidate is not publication evidence: {relative}")
        require(isinstance(change.get("reason"), str) and change["reason"].strip(), f"missing review reason: {relative}")
        deleted_paths[relative] = change["reason"]
        continue
    if relative in baseline:
        require(change.get("publishedSha256") == baseline[relative], f"published hash mismatch: {relative}")
    else:
        # WEB-106: an addition part is valid for ANY path (it is the review), not only `src/app/**.ts(x)` and the
        # EXPECTED maps. What stays closed is the opposite direction: a tracked file with no part is refused below.
        require(change.get("publishedSha256") is None, f"unreviewed source addition: {relative}")
    candidate_hash = change.get("candidateSha256")
    if relative in EXPECTED_REVIEWED_HASHES:
        require(
            candidate_hash == EXPECTED_REVIEWED_HASHES[relative],
            f"reviewed candidate addition hash mismatch: {relative}",
        )
    require(
        isinstance(candidate_hash, str) and re.fullmatch(r"[0-9a-f]{64}", candidate_hash),
        f"invalid candidate SHA-256: {relative}",
    )
    if relative in baseline:
        require(candidate_hash != baseline[relative], f"reviewed path has no candidate delta: {relative}")
    require(change.get("evidenceClass") == "CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE", f"candidate is not publication evidence: {relative}")
    require(isinstance(change.get("reason"), str) and change["reason"].strip(), f"missing review reason: {relative}")
    if relative in baseline:
        reviewed[relative] = candidate_hash
    else:
        reviewed_additions[relative] = candidate_hash

require(
    REVIEWED_TEST_ADDITIONS.keys() | REVIEWED_VISUAL_ADDITIONS.keys() <= reviewed_additions.keys(),
    "missing reviewed test additions: "
    f"{sorted((REVIEWED_TEST_ADDITIONS.keys() | REVIEWED_VISUAL_ADDITIONS.keys()) - reviewed_additions.keys())}",
)
require(
    REVIEWED_A3_SOURCE_HASHES.keys() <= reviewed.keys() | reviewed_additions.keys(),
    f"missing reviewed A3 candidate sources: {sorted(REVIEWED_A3_SOURCE_HASHES.keys() - reviewed.keys() - reviewed_additions.keys())}",
)

require(
    REVIEWED_THEME14_SOURCE_HASHES.keys() <= reviewed.keys() | reviewed_additions.keys(),
    "missing reviewed theme/14-language candidate sources: "
    f"{sorted(REVIEWED_THEME14_SOURCE_HASHES.keys() - reviewed.keys() - reviewed_additions.keys())}",
)

# A reviewed deletion must be a real deletion: nothing of any kind at the path (a regular file,
# a symlink even when dangling, or a directory all count as present) and nothing tracked by git.
# --literal-pathspecs: `src/app/[locale]/…` brackets are file names here, not globs.
for relative in deleted_paths:
    require(not os.path.lexists(root / relative), f"reviewed deletion still present: {relative}")
if deleted_paths:
    still_tracked = [
        name for name in subprocess.check_output(
            ["git", "--literal-pathspecs", "ls-files", "-z", "--", *sorted(deleted_paths)], cwd=root,
        ).split(b"\0") if name
    ]
    require(not still_tracked, f"reviewed deletion still tracked by git: {[name.decode() for name in still_tracked]}")

# A deletion must not hide a replacement (WEB-091 security review K1/O1). An extension-less import such as
# `@/components/common/X` resolves to `X.<ext>` or to `X/index.<ext>` once `X.tsx` is gone, so a deleted file is
# refused while ANYTHING of the same module name exists next to it: a tracked or on-disk sibling `X.<one-ext>`
# (`X.jsx`, `X.js`, `X.ts`, ...; `X.test.ts` is not a module sibling), a file or folder named exactly `X`, any
# tracked file under `X/`, or a differently-cased spelling of the deleted name (Linux keeps both). Comparison is
# case-insensitive. Only a file with an extension has a module name; the deleted path itself is excluded.
if deleted_paths:
    tracked_all = [
        name.decode() for name in subprocess.check_output(["git", "ls-files", "-z"], cwd=root).split(b"\0") if name
    ]
    for relative in sorted(deleted_paths):
        parent, _, name = relative.rpartition("/")
        stem = os.path.splitext(name)[0]
        if stem == name or not stem:
            continue
        stem_l, name_l = stem.lower(), name.lower()
        folder_l = (parent + "/" if parent else "") + stem_l + "/"

        def same_module(candidate_l, candidate):
            if candidate == name:
                return False
            if candidate_l == name_l or candidate_l == stem_l:
                return True
            return candidate_l.startswith(stem_l + ".") and "." not in candidate_l[len(stem_l) + 1:]

        clashes = []
        for tracked_name in tracked_all:
            tracked_l = tracked_name.lower()
            if tracked_l.startswith(folder_l):
                clashes.append(tracked_name)
            elif tracked_name.rpartition("/")[0] == parent and same_module(tracked_l.rpartition("/")[2], tracked_name.rpartition("/")[2]):
                clashes.append(tracked_name)
        parent_dir = root / parent if parent else root
        if parent_dir.is_dir():
            for entry in os.scandir(parent_dir):
                if same_module(entry.name.lower(), entry.name):
                    clashes.append((parent + "/" if parent else "") + entry.name)
        require(not clashes, f"reviewed deletion has a same-name replacement: {relative} ~ {sorted(set(clashes))}")

for item in manifest["files"]:
    if item["path"] in deleted_paths:
        continue
    path = root / item["path"]
    require(path.is_file() and not path.is_symlink(), f"missing or symlink source: {item['path']}")
    expected = reviewed.get(item["path"], item["sha256"])
    require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, f"source hash mismatch: {item['path']}")
for relative, expected in reviewed_additions.items():
    path = root / relative
    require(path.is_file() and not path.is_symlink(), f"missing or symlink added source: {relative}")
    require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, f"added source hash mismatch: {relative}")

# Every tracked app route must be covered by the immutable baseline or by an
# explicitly reviewed addition. An unlisted route would otherwise enter the
# deploy artifact without this source receipt knowing it exists.
tracked_routes = set(subprocess.check_output(
    ["git", "ls-files", "--", "src/app"], cwd=root, text=True,
).splitlines())
require(
    tracked_routes <= baseline.keys() | reviewed_additions.keys(),
    f"unreviewed tracked app routes: {sorted(tracked_routes - baseline.keys() - reviewed_additions.keys())}",
)
# WEB-105 (shadow modules): outside `src/app` an addition needs no receipt part, so a new file may sit next to a
# reviewed module and take over its extension-less imports (`@/x/X` resolves to `X.tsx`, `X.js`, `X.jsx`, ... or to
# `X/index.<ext>`; which one wins is the bundler's business, not the reviewer's). No tracked module name may be
# spelled by two files: no two tracked files with the same directory and stem and module extensions (`X.ts` + `X.tsx`,
# `X.tsx` + `X.js`, `X.mjs`, `X.cjs`, `X.mts`, `X.cts`, `X.jsx`, `X.json`), and no tracked `X.<ext>` next to a tracked
# `X/index.<ext>`. Case-insensitive (Linux keeps both spellings). `X.test.ts`, `X.d.ts`, `X.module.css` are other
# names (a different stem), not shadows. The tracked set is what CI checks out; origin/main has no such pair.
SHADOW_MODULE_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json", ".wasm"}
shadow_modules = {}
shadow_indexes = []
shadow_manifests = []
shadow_node_modules = []
for tracked_name in subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode("utf-8", "surrogateescape").split("\0"):
    if not tracked_name:
        continue
    shadow_dir, _, shadow_base = tracked_name.rpartition("/")
    if "node_modules" in [component.lower() for component in tracked_name.split("/")]:
        # Bare imports resolve upward through every `node_modules` folder, so a tracked `src/node_modules/<pkg>/…`
        # (even without a package.json) can stand in for a dependency. Nothing tracked may live inside one.
        shadow_node_modules.append(tracked_name)
    if shadow_dir and shadow_base.lower() == "package.json":
        # A package manifest below the repository root turns its folder into a package: `@/x/X` then resolves
        # through its `main`/`exports`, ahead of `X/index.<ext>` (also when no file was deleted).
        shadow_manifests.append(tracked_name)
    shadow_stem, shadow_ext = os.path.splitext(shadow_base)
    if shadow_ext.lower() not in SHADOW_MODULE_EXTENSIONS or not shadow_stem:
        continue
    shadow_modules.setdefault((shadow_dir + "/" + shadow_stem).lower(), []).append(tracked_name)
    if shadow_stem.lower() == "index" and shadow_dir:
        shadow_indexes.append((shadow_dir.lower(), tracked_name))
shadow_clashes = [sorted(names) for names in shadow_modules.values() if len(names) > 1]
shadow_clashes += [sorted([index_name, *shadow_modules[folder]]) for folder, index_name in shadow_indexes if folder in shadow_modules]
require(not shadow_clashes, f"shadow module files (one module name, several files): {sorted(shadow_clashes)}")
require(not shadow_node_modules, f"shadow module files (a tracked file inside a node_modules folder): {sorted(shadow_node_modules)}")
require(not shadow_manifests,f"shadow module files (a package.json below the repository root makes its folder a package): {sorted(shadow_manifests)}")
# WEB-106 (closed by default): every tracked entry is a plain regular file (no symlink, no gitlink/submodule, no
# stray executable bit) and is covered by the baseline, a receipt part or NOT_SHIPPED (see the comment at NOT_SHIPPED).
covered_paths = baseline.keys() | reviewed_additions.keys() | tracked_parts
unreceipted = []
not_shipped_count = 0
weird_entries = []
for row in subprocess.check_output(["git", "ls-files", "-s", "-z"], cwd=root).split(b"\0"):
    if not row:
        continue
    entry_meta, entry_name = row.split(b"\t", 1)
    entry_mode, _entry_blob, entry_stage = entry_meta.decode().split()
    entry_path = entry_name.decode("utf-8", "surrogateescape")
    if entry_path == ".github/ci/tree-pin.txt":
        continue  # its own, stricter check below (regular 100644, exactly 40 hex + LF)
    expected_mode = "100755" if entry_path in EXECUTABLE_TRACKED else "100644"
    if entry_mode != expected_mode or entry_stage != "0":
        weird_entries.append(f"{entry_path} (mode {entry_mode}, stage {entry_stage}; expected {expected_mode})")
    if entry_path in covered_paths:
        continue
    if not_shipped(entry_path):
        not_shipped_count += 1
    else:
        unreceipted.append(entry_path)
require(not weird_entries, f"tracked entry is not a plain regular file (symlink, gitlink or executable bit): {sorted(weird_entries)}")
require(
    not unreceipted,
    f"unreceipted tracked files (neither in the publication baseline, nor a reviewed part, nor NOT_SHIPPED): {sorted(unreceipted)}",
)
# WEB-067 (option B): the tree pin lives in .github/ci/tree-pin.txt. It cannot contain its own tree
# digest, so it is the only file (besides ci.yml) the tree pin does not bind; this exemption is valid
# only as a tracked, regular (100644, not a symlink) blob holding exactly 40 lowercase hex + LF.
TREE_PIN = ".github/ci/tree-pin.txt"
# The index is read (not HEAD) so the check also runs in a fresh, uncommitted copy; in CI the index equals HEAD
# and the post-build `git diff --cached --exit-code` step keeps it so.
pin_rows = [row for row in subprocess.check_output(["git", "ls-files", "-s", "-z", "--", TREE_PIN], cwd=root).split(b"\0") if row]
require(len(pin_rows) == 1, f"{TREE_PIN} must be tracked exactly once (found {len(pin_rows)} index entries)")
pin_meta, pin_name = pin_rows[0].split(b"\t")
pin_mode, pin_blob, pin_stage = pin_meta.decode().split()
require(pin_name.decode() == TREE_PIN and pin_mode == "100644" and pin_stage == "0", f"{TREE_PIN} must be a regular 100644 file")
pin_bytes = subprocess.check_output(["git", "cat-file", "blob", pin_blob], cwd=root)
require(re.fullmatch(rb"[0-9a-f]{40}\n", pin_bytes), f"{TREE_PIN} must be exactly 40 lowercase hex characters and one LF")
pin_disk = root / TREE_PIN
require(pin_disk.is_file() and not pin_disk.is_symlink() and pin_disk.read_bytes() == pin_bytes, f"{TREE_PIN} working copy differs from the committed blob")
print(
    f"publication baseline + reviewed candidate delta: PASS "
    f"({len(baseline) - len(reviewed) - len(deleted_paths)} baseline files unchanged; {len(reviewed)} reviewed candidate changes, "
    f"{len(reviewed_additions)} reviewed source additions, {len(deleted_paths)} reviewed deletions, "
    f"{not_shipped_count} NOT_SHIPPED, "
    f"CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE; explicit harness exceptions: {manifest['allowedHarnessChanges']})"
)
