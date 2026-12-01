from pathlib import Path, PurePosixPath
import hashlib
import json
import re
import subprocess
from urllib.parse import quote

root = Path(__file__).resolve().parents[2]
manifest = json.loads((root / ".github/ci/published-files.json").read_text())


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
    "tests/status-pill.test.tsx": "e871e675f4de4b024e05e67f07884f6983cf6939aebe70e8a9df4e38cc467d2a",
    "tests/support-feedback.test.tsx": "a5319babc9c69b7ff1b736602cb5ac8f576f934f1751b08be416b7540136738a",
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
    "public/projects/ostinato/preview-course-20261016.png": "eb0084ab724970d20101d0d82da2bc861ad161dcf6cfc64a0489262a1ede251a",
    "public/projects/ostinato/preview-native-20261016.png": "3c09f2db71e40128a659a028ded727c0a1c5c820fb572e3a00a1325ec22ce89f",
    "public/projects/ostinato/preview-written-lesson-20261016.png": "745e683b1b490258e99a1fb8a798e198e4b05c17e11386eb42743b259168e377",
    "src/components/experience/presentation-canvas.ts": "263df36aca5b6dc08d02e09208d6c37e53d58669301890c67ae6aa187ace4110",
    "src/components/experience/storyboard.ts": "aef2382eb988e7da026d78dee51a0b952cd3add0348deac58cbba39c93d36be3",
    "src/components/experience/useShowcaseTextures.ts": "b9cda4bfabda08c0a93fe5d201fe63a7e8ef917c3ef5f26046e58d3b3755303a",
    "src/components/projects/DevelopmentPreviewSection.tsx": "bcf341219391618be4da8cc01dd45a91c594424344a9ca6f3c1347c1be047dae",
    "src/data/product-presentations.ts": "3afc2bee62a05257c3b9eae622d090ebb9b9b1d430f46ff62cd895995041819c"
}
# END APPROVED VISUAL ADDITIONS
# 2026-10-20 user-approved A3 source/test/message candidate snapshot.
# Historical test/visual hashes above remain unchanged. This exact candidate set
# explicitly supersedes only two earlier visual-source hashes; it does not
# establish a publication, provider, device or security acceptance.
# Evidence: workspace/implementation-01-2026-10-19/ci-correctness-source-snapshot.json
# This helper has no self hash in the candidate set.
REVIEWED_A3_SOURCE_HASHES = {
    "messages/ar.json": "428afb5045b4280a6acd07d778cedbe6a6b80ce8ff3ee1729f9fef94ef7019fd",
    "messages/content-ar.json": "1a1d63d7725f60947c2b8cfe1d870ddb9113f3ba404d800994553be134703006",
    "messages/content-de.json": "3e1dab9ad70a393d62f214b0dd4d38e79a181bf6551012f4e6c6b446e6416f34",
    "messages/content-es-419.json": "5817220799866857089e115d6912b7cc46b032007c81390876980a5faa191e62",
    "messages/content-fr.json": "3b3e1ae30569293b85268b8f664d61710de15e725e41f461e5683c0754fe8de3",
    "messages/content-ja.json": "8ab00636c061a40c4de7eed6d23548c36fceca4acfeee21c11f96d73dd20d659",
    "messages/content-pt-BR.json": "3a1eaecc213dd209a983c7357e0e0596c12bad179907dde64eecce044871eb1b",
    "messages/de.json": "7d41b79a98f18e5614660ac94930905e58527a9b604d16d12c050f1abf80f6a9",
    "messages/es-419.json": "14770f81cc36db1a8da074d1c33f64a7b82ea34b3aa408a0b80bf4ae21bef15f",
    "messages/fr.json": "17416da9926208ae34e9696d117743a1805561a903de47b660b00c8f312924cd",
    "messages/ja.json": "964be104e62d780b959a5d56fa4cee8a00b57c65f69c05c23793ec3c12a71cc5",
    "messages/pt-BR.json": "c29bdb6301095661ad03b3d8b0bdc0133d0f5c07743f9d1e1a9459ea2df12aae",
    "scripts/verify-translations.ts": "f1e393000d88fa890b5658b60213c949d832cbccd680b8b193beb12ad0665f37",
    "src/data/privacy-copy.ts": "94c5753e6ae551d939a01b8e57f13ce1cb0abf6b0ea174fa98e1a886a3e409dd",
    "src/i18n/locales.ts": "397228713653ad4a844884d992387267a5a602e9fb6d30aabe36d0f7c7516ff5",
    "src/lib/forms/lead-submission.ts": "19fb481176f13ff446f758afdf36856f5924bcd7efcff1478146c9e642552356",
    "src/lib/localized.ts": "69a179dd2ffa5945f14842fd86924157f49efea2a147c734c3270cae14fb214d",
    "src/lib/site-origin.ts": "eb11a1a5a776609d82332d11868430552f9981775456dddaad96fb46f1c19657",
    "tests/client-forms.test.tsx": "5f59ef47c009d614afe31236b67187f9d912948f84c12d550abdd06e707f9d8e",
    "tests/content-locale-wiring.test.tsx": "c355a79af8bbd9685069156a814841e841b5024f7474637d999472d39e0f692d",
    "tests/experience-locale-content.test.tsx": "3e2cd10e52702c6fb48fa010d665f1098e619aab9158cf4f8e98be75f0935043",
    "tests/leads-contract.test.ts": "0a243539b35253a45091645573013e461beb0950e38e2a5bb5a1d1a06d0bcd93",
    "tests/locale-pages.test.tsx": "19e2e854be5bae33a799f2b4e6664c0b643ea1cc87b74d05c1a381b4ff52d87d",
    "tests/locale-routing.test.ts": "641ad8764ad75667bb481a5114c9e5f1272c01eebbbecaccfb45bacca54aba7e",
    "tests/locale-switcher.test.tsx": "7f02382ba1b685adc83508c026db3265ea7049c47c2bbbd83b8db5099d001b27",
    "tests/mail-budget.test.ts": "50a629ba387ed119aa77c9d673a803babe34bdbf1088afb176965293cef0730f",
    "tests/privacy-rights-copy.test.tsx": "0fc6bebd2cb228c441edbe79299dfd2e25e2614df0ef70188bbe3b7ba0745fa6",
    "src/components/projects/DevelopmentPreviewSection.tsx": "bcf341219391618be4da8cc01dd45a91c594424344a9ca6f3c1347c1be047dae",
    "src/data/product-presentations.ts": "3afc2bee62a05257c3b9eae622d090ebb9b9b1d430f46ff62cd895995041819c",
    "tests/structured-data-honesty.test.tsx": "61a277923bddb9504a3c481e6a19488107cb92726327bb71d1bdd53b06050840"
}
# BEGIN REVIEWED THEME14 SOURCE HASHES
# Exact candidate bytes; older A3/test/visual maps remain historical.
# Browser/provider/publication acceptance is explicitly open.
REVIEWED_THEME14_SOURCE_HASHES = {
    "BITIRME-PROGRAMI.md": "0598f2749b2603c5afe14cf2e702af418e56b5e8032e83feba9aa41e34eb921e",
    "DEFTER.md": "f4243948026cc152cec4619d4a78c9f80f9491a9b7eb68982d5f20f159d6f289",
    "README.md": "44bb0341f55a78a33a6f87aab1b6f80813610f9da3f70b6d23fd7a9292f29bdf",
    "messages/ar.json": "428afb5045b4280a6acd07d778cedbe6a6b80ce8ff3ee1729f9fef94ef7019fd",
    "messages/content-ar.json": "1a1d63d7725f60947c2b8cfe1d870ddb9113f3ba404d800994553be134703006",
    "messages/content-de.json": "3e1dab9ad70a393d62f214b0dd4d38e79a181bf6551012f4e6c6b446e6416f34",
    "messages/content-es-419.json": "5817220799866857089e115d6912b7cc46b032007c81390876980a5faa191e62",
    "messages/content-fr.json": "3b3e1ae30569293b85268b8f664d61710de15e725e41f461e5683c0754fe8de3",
    "messages/content-hi.json": "0e8f55e3c04f93716745a4059a5c63674e31db05b383c3553b29cf305203510f",
    "messages/content-id.json": "355b83719a2337acdfa1995be97ce9c33419c4c5fa508faf3c0918a8fd4fbb44",
    "messages/content-it.json": "1bccfb693fa6359c31495dc17b7fcecfdb26621c59db5ab12f11626adcc08473",
    "messages/content-ja.json": "8ab00636c061a40c4de7eed6d23548c36fceca4acfeee21c11f96d73dd20d659",
    "messages/content-ko.json": "75c547f9689d67052255d114efa61c3b08436c90fbc627f34ce55eaff2f65ef9",
    "messages/content-pl.json": "87dfac080002060b7dd549f54aa2ee52d562e5826b7b941d5c9d1ec18310122f",
    "messages/content-pt-BR.json": "3a1eaecc213dd209a983c7357e0e0596c12bad179907dde64eecce044871eb1b",
    "messages/content-zh-Hans.json": "0bf5fa35457752767d075f00ee46bb5827a12a0ed3b8639a90d893184cda30c3",
    "messages/de.json": "7d41b79a98f18e5614660ac94930905e58527a9b604d16d12c050f1abf80f6a9",
    "messages/en.json": "ed5ae5392e3c68f82c2828362960077b8554afe07bfe1af3b63d5443ca42e342",
    "messages/es-419.json": "14770f81cc36db1a8da074d1c33f64a7b82ea34b3aa408a0b80bf4ae21bef15f",
    "messages/fr.json": "17416da9926208ae34e9696d117743a1805561a903de47b660b00c8f312924cd",
    "messages/hi.json": "604823cccdf3bed81f437c6ed61c2478791d44f9f0b6721d74d158df2fcffd4c",
    "messages/id.json": "f71c4a7e8f4c239eb68c2b788efc00f11317d5c9adc7f4f1515f6a83d08193e3",
    "messages/it.json": "2f1a4aa80125c01909279d60a1929782ca7b76d6409c7d6311a92df2a7bc1a64",
    "messages/ja.json": "964be104e62d780b959a5d56fa4cee8a00b57c65f69c05c23793ec3c12a71cc5",
    "messages/ko.json": "0c137ce60d9d94bd4b5bd3bac68723ab139022dcb2bb9b0088a1c91f3c143b46",
    "messages/pl.json": "2e84b105bdeda8c2b35a8e8f19e0a25607ffa92129b3e23e450f7c66f6090a62",
    "messages/pt-BR.json": "c29bdb6301095661ad03b3d8b0bdc0133d0f5c07743f9d1e1a9459ea2df12aae",
    "messages/tr.json": "89822cd626e635dee8845c19404c87ccabf83b9014f8bb97d818e8afd4253d2e",
    "messages/zh-Hans.json": "2fb49da3802d8dd85088ad0040c6db5818b0a1dddb8b2a900130e4e5534e56d8",
    "next.config.mjs": "483cbe966d88b879b2ba8119ada9ce8de919049072b4ed1b8fad01ee66511f0d",
    "scripts/verify-translations.ts": "f1e393000d88fa890b5658b60213c949d832cbccd680b8b193beb12ad0665f37",
    "src/app/[locale]/data-request/verify/route.ts": "312835acbdd9ad77356785fefa3f6c7c652e3efafc1832a0de88d7a4958c9c2f",
    "src/app/[locale]/layout.tsx": "5c7df91ab67f87d3199986b3f2f6fe1b0bf63fe99d926e637bd1ea8af9d6abbd",
    "src/app/[locale]/operating-system/page.tsx": "35d8b05586d8c2854f041dccc85ce6720858ddd85f82d33149b713ee3051e6df",
    "src/app/[locale]/privacy/page.tsx": "4f0908c07bd18f0e2885441851b6a5fe918d7917dc6b094701b0d36e10126431",
    "src/app/global-not-found.tsx": "161cb35c214fec737e22adad0b3bc091d7af6f2bd7510a60c792cfd21441840f",
    "src/app/globals.css": "e0142ff115e9bd76aeef217967e965ed8884bf0c6a24883d747db3c1d620526c",
    "src/components/experience/Experience.module.css": "f0ee8eb1346036b14b9e2d5a90ca4dc28c7ae9e30955a0246878fda3a7f91811",
    "src/components/experience/ExperienceCanvas.tsx": "8c0374da0985ce9d8743cdc81bfb122d3a2fc868c78153e707243dc04c91bf11",
    "src/components/experience/ExperienceOverlay.tsx": "3b07024e5d5c64b15a4617475f41ff43b5eb93220591e03bf98fcf26eb0aa7b0",
    "src/components/experience/ExperienceWorld.tsx": "2e5e01b22344f01b002a34d4f088b18cf5fc59127c9c1d6b6f39b9f4a60cd403",
    "src/components/experience/YulaExperience.tsx": "0ce24edf3a98a5426a63ccfe8867a01d52631fd2c7794f4a53fca196ab914bc9",
    "src/components/experience/theme.ts": "b705f898b5bffada6b08850b55ae0f5bbd539d4b31030bdaefc6730120e8b8bc",
    "src/components/layout/Header.tsx": "9ff6f02fd2785ffcdfb1fe08bf2912625b535fc76b2b392e9e2a57244b11b8b9",
    "src/components/projects/StatCards.tsx": "1f0443477dc044e9dfce0bfe5406fbaf4b69550e4ea98e53f9ca4c226ff678cb",
    "src/components/theme/ThemeControl.tsx": "f587b1393b2484d5b36d0a8482dd3ce4a4e02b36d9bdb5c412144f20d8bcfc73",
    "src/components/theme/ThemeProvider.tsx": "474ae6ca7838c87ebc1d5693e02e55978aeb5348de31d7b30002755066decb09",
    "src/components/theme/theme-copy.ts": "d614e9655f272a2b0e0fe86f3cf0bd7b001762f3db9c3b1f6e4c8ae581fa7d7c",
    "src/data/privacy-copy.ts": "94c5753e6ae551d939a01b8e57f13ce1cb0abf6b0ea174fa98e1a886a3e409dd",
    "src/data/projects/burunfarki.ts": "805a4d355e6f4057cb62adf233cecf6bde7f17a3a0635a718ec12df9286b6e46",
    "src/data/verification-copy.ts": "70c16bdcabedf7033449c54d9986323312ead5fb3c46c971c11aec9f17dbe8bc",
    "src/i18n/locales.ts": "397228713653ad4a844884d992387267a5a602e9fb6d30aabe36d0f7c7516ff5",
    "src/i18n/request.ts": "98f4c0fd5758e1b6dd3f0d1516ddebaeaf41f72cfb25b0d868033dcf1c3c8db8",
    "src/lib/localized.ts": "69a179dd2ffa5945f14842fd86924157f49efea2a147c734c3270cae14fb214d",
    "src/lib/theme.ts": "1b938837b6942c39b918bce0d1c8a8e063f5439c8c4c773958e28f2c76378095",
    "src/lib/types.ts": "8f074bb0e051743a474aef8284c4c4960ad2ac93a2ae47370d7631b985e0a383",
    "src/middleware.ts": "65fb7acb6d1ae1f01eacbd45eaf2e2271145d7e56a28f7e6fae7a44c51872d74",
    "tailwind.config.ts": "786bf138ffbde52a6b3c184095716a0cb086cac7675529a6abbd15890f7d5eba",
    "tests/content-locale-wiring.test.tsx": "c355a79af8bbd9685069156a814841e841b5024f7474637d999472d39e0f692d",
    "tests/data-request-verification-page.test.tsx": "5bd26431e0d9d361e421161029c11df24cdafa9339620d66d37ad8d876d56bc3",
    "tests/experience-locale-content.test.tsx": "3e2cd10e52702c6fb48fa010d665f1098e619aab9158cf4f8e98be75f0935043",
    "tests/locale-contract.test.ts": "a0cc5fcd56bde86aac5eea302f7e7090c28cb999db35771e5c62028ebb98682f",
    "tests/locale-pages.test.tsx": "19e2e854be5bae33a799f2b4e6664c0b643ea1cc87b74d05c1a381b4ff52d87d",
    "tests/locale-request.test.ts": "85ab64df6c54bab649ec5de4a135c692bff165f04cafc6cd05e32f6097e7e80c",
    "tests/locale-routing.test.ts": "641ad8764ad75667bb481a5114c9e5f1272c01eebbbecaccfb45bacca54aba7e",
    "tests/locale-switcher.test.tsx": "7f02382ba1b685adc83508c026db3265ea7049c47c2bbbd83b8db5099d001b27",
    "tests/privacy-rights-copy.test.tsx": "0fc6bebd2cb228c441edbe79299dfd2e25e2614df0ef70188bbe3b7ba0745fa6",
    "tests/stat-cards.test.tsx": "21bb058cb60440a6f27fd452a522242c37ad3ad8d26acc15842f7f5ccbc3f228",
    "tests/stat-number-locales.test.tsx": "792c437e28291321bcfa7d53e0d14b4d1c96cace7d228ca22c3f0debc9f73248",
    "tests/theme-boot.test.ts": "bf9704733cc16e485742f5ea62975954beea3b8be4ad31160564000dc1a8e606",
    "tests/theme.test.tsx": "743bda43a4e8df30645dd235d0c4d9040bf6ac50214e00b4f2aedc0f34a13090"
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
PART_NAME = re.compile(r"p-[A-Za-z0-9._~%-]+\.json")


def part_file_name(relative):
    return "p-" + quote(relative, safe="") + ".json"


PART_KEY_ORDER = ("schemaVersion", "publicationBaselineManifestSha256", "path", "publishedSha256",
                  "candidateSha256", "evidenceClass", "reason")


def canonical_part_bytes(part):
    ordered = {key: part[key] for key in PART_KEY_ORDER}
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
changes = []
for part_name in sorted(tracked_parts):
    raw_part = (root / part_name).read_bytes()
    try:
        part = json.loads(raw_part.decode("utf-8"), object_pairs_hook=no_duplicate_keys)
    except ValueError:  # includes UnicodeDecodeError and json.JSONDecodeError (a BOM lands here too)
        raise SystemExit(f"reviewed part is not valid UTF-8 JSON: {part_name}")
    require(isinstance(part, dict) and set(part) == PART_KEYS, f"reviewed part must hold exactly {sorted(PART_KEYS)}: {part_name}")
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
    require(relative not in reviewed and relative not in reviewed_additions, f"duplicate reviewed path: {relative}")
    if relative in baseline:
        require(change.get("publishedSha256") == baseline[relative], f"published hash mismatch: {relative}")
    else:
        require(
            (relative.startswith("src/app/") and path.suffix in {".ts", ".tsx"}
             or relative in EXPECTED_REVIEWED_HASHES)
            and change.get("publishedSha256") is None,
            f"unreviewed source addition: {relative}",
        )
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
    f"missing reviewed test additions: {sorted(REVIEWED_TEST_ADDITIONS.keys() - reviewed_additions.keys())}",
)
require(
    REVIEWED_A3_SOURCE_HASHES.keys() <= reviewed.keys() | reviewed_additions.keys(),
    f"missing reviewed A3 candidate sources: {sorted(REVIEWED_A3_SOURCE_HASHES.keys() - reviewed.keys() - reviewed_additions.keys())}",
)

require(
    REVIEWED_THEME14_SOURCE_HASHES.keys() <= reviewed.keys() | reviewed_additions.keys(),
    "missing reviewed theme/14-language candidate sources",
)

for item in manifest["files"]:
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
    f"({len(baseline) - len(reviewed)} baseline files unchanged; {len(reviewed)} reviewed candidate changes, "
    f"{len(reviewed_additions)} reviewed source additions, "
    f"CANDIDATE_ONLY_NOT_PUBLICATION_EVIDENCE; explicit harness exceptions: {manifest['allowedHarnessChanges']})"
)
