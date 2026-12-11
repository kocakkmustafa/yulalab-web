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
    "tests/status-pill.test.tsx": "8d5a6f225902a683a0dd42416cfda33747304c43ddadc144df54db3c8f511109",
    "tests/support-feedback.test.tsx": "a5319babc9c69b7ff1b736602cb5ac8f576f934f1751b08be416b7540136738a",
}
# 2026-10-16 approved identity / dated normal-app preview candidate additions.
REVIEWED_VISUAL_ADDITIONS = {
    "public/projects/choreia/icon.png": "51148ac9504aed95bb952d3b1c67d6234708960ae2d667a8a4864218135659b4",
    "public/projects/choreia/preview-native-20261016.png": "15b494d95a3cdd77ec7cc1a2b0d789c77d2a0e9b3035bec18fe2cf2eec1cf239",
    "public/projects/gravita/icon.png": "d46a534d11c1c45dd5fde8c85bd8c02ab5d5cc205e502669d66a37c9d6190229",
    "public/projects/gravita/preview-native-20261016.png": "417e77ab63ab6057857a92c8b345083d10f03d3cd869d57a05096f0020abb536",
    "public/projects/jablab/icon.png": "94e23e1069f0f5f78c6503b12fc2e8e6edab340cfecb3b301bf5976188f7d8c2",
    "public/projects/jablab/preview-native-20261016.png": "5f6e6ffe9d7da3756f5c811e5f1b1dcc396179e58fa4af699559d820ae1bef45",
    "public/projects/lifeos/preview-onboarding-20261016.png": "20fb36a1a27f80d097ef9bf1881040971cbe6819924014e13344f70664771b85",
    "public/projects/lissom/icon.png": "0d6f1fb86078b14edf3e3bcd65deef5a2c35d3c98fd5865c20932ca5d5c4a242",
    "public/projects/lissom/preview-native-20261016.png": "14ff246c1fd4d366a491e0ff50ef14ba5ca7743d1b8e79cd4be326a0e92f788f",
    "public/projects/ostinato/icon.png": "6db03e9cdc6da965fc88ed28e6fd7f78aedf02a5d3fe4927bacffdd6b6a57b73",
    "public/projects/ostinato/preview-course-20261016.png": "eb0084ab724970d20101d0d82da2bc861ad161dcf6cfc64a0489262a1ede251a",
    "public/projects/ostinato/preview-native-20261016.png": "3c09f2db71e40128a659a028ded727c0a1c5c820fb572e3a00a1325ec22ce89f",
    "public/projects/ostinato/preview-written-lesson-20261016.png": "745e683b1b490258e99a1fb8a798e198e4b05c17e11386eb42743b259168e377",
    "src/components/experience/presentation-canvas.ts": "263df36aca5b6dc08d02e09208d6c37e53d58669301890c67ae6aa187ace4110",
    "src/components/experience/storyboard.ts": "91865ba673e2dc3500792e3ce06fa58261bbf747e8c9b368308efb6eebf4c193",
    "src/components/experience/useShowcaseTextures.ts": "565148572a7b0fae3d9dedfbbad0353c508923a0c429ffde3909a65904654345",
    "src/components/projects/DevelopmentPreviewSection.tsx": "bcf341219391618be4da8cc01dd45a91c594424344a9ca6f3c1347c1be047dae",
    "src/data/product-presentations.ts": "e787eb3d025ea2a0f5c7ae6cf4e9e2231526408a47166e2f2915ebb2ce72f62c"
}
# END APPROVED VISUAL ADDITIONS
# 2026-10-20 user-approved A3 source/test/message candidate snapshot.
# Historical test/visual hashes above remain unchanged. This exact candidate set
# explicitly supersedes only two earlier visual-source hashes; it does not
# establish a publication, provider, device or security acceptance.
# Evidence: workspace/implementation-01-2026-10-19/ci-correctness-source-snapshot.json
# This helper has no self hash in the candidate set.
REVIEWED_A3_SOURCE_HASHES = {
    "messages/ar.json": "6369ab7770678b813c41cc82d6d746eeb962175d5242b1dc924071fc7b28dc45",
    "messages/content-ar.json": "73f8aad1026a03fe283b1fddefbf331e51ed996006b11d42213247e9ece3e6cf",
    "messages/content-de.json": "cff45f25493492732738f85816bfcdddd7b519c1d906ac933e4ec3e4cdd6d247",
    "messages/content-es-419.json": "e3e58d617af095ec099dc826c852dc57b07906308ffa52a0343f601e0162c6c3",
    "messages/content-fr.json": "7b58a5a927e0de8e603db09639e77e3801f39c43aae555858af0d520590bbff3",
    "messages/content-ja.json": "2cbc03ec3b00d945fe2e0c13d51719dc5ef8ace1540c048c0b7eb22c7f7a311f",
    "messages/content-pt-BR.json": "663fb5035a1fd301086bf3d6b5e7074a5b7447a75bc3faa9b7cc9d8e1d60b15f",
    "messages/de.json": "5bbf693f0959ab94d864604989ec5d6d39743423e250074ba0ff5d95f08d9f78",
    "messages/es-419.json": "f95d6b59a5dc6696c49260dffd219e22f0c6c48acdfda281b6f5bc79fd775394",
    "messages/fr.json": "6a7c64d0cb3e442661a675c7338fccaeaadd6893797f34993565a39d20218bd4",
    "messages/ja.json": "8db19b8eb4212ead5eee5e9839b152eeedf8d31d58ca6e4235ab61638450bc8c",
    "messages/pt-BR.json": "b7a48e950a8fa00b9b276d16ed0bfea6a6fd823aa63e319273c01e2ab1bfdbb7",
    "scripts/verify-translations.ts": "f1e393000d88fa890b5658b60213c949d832cbccd680b8b193beb12ad0665f37",
    "src/data/privacy-copy.ts": "94c5753e6ae551d939a01b8e57f13ce1cb0abf6b0ea174fa98e1a886a3e409dd",
    "src/i18n/locales.ts": "397228713653ad4a844884d992387267a5a602e9fb6d30aabe36d0f7c7516ff5",
    "src/lib/forms/lead-submission.ts": "19fb481176f13ff446f758afdf36856f5924bcd7efcff1478146c9e642552356",
    "src/lib/localized.ts": "69a179dd2ffa5945f14842fd86924157f49efea2a147c734c3270cae14fb214d",
    "src/lib/site-origin.ts": "eb11a1a5a776609d82332d11868430552f9981775456dddaad96fb46f1c19657",
    "tests/client-forms.test.tsx": "5f59ef47c009d614afe31236b67187f9d912948f84c12d550abdd06e707f9d8e",
    "tests/content-locale-wiring.test.tsx": "c355a79af8bbd9685069156a814841e841b5024f7474637d999472d39e0f692d",
    "tests/experience-locale-content.test.tsx": "211278f0f473ca3fc2451ce10e1c1fcc6386fb8987de44f738551b45fbec990a",
    "tests/leads-contract.test.ts": "0a243539b35253a45091645573013e461beb0950e38e2a5bb5a1d1a06d0bcd93",
    "tests/locale-pages.test.tsx": "19e2e854be5bae33a799f2b4e6664c0b643ea1cc87b74d05c1a381b4ff52d87d",
    "tests/locale-routing.test.ts": "d997b9857246ca67c14fde24a53f74fdfa372e1627b615e190d2b1a8507dcd20",
    "tests/locale-switcher.test.tsx": "7f02382ba1b685adc83508c026db3265ea7049c47c2bbbd83b8db5099d001b27",
    "tests/mail-budget.test.ts": "50a629ba387ed119aa77c9d673a803babe34bdbf1088afb176965293cef0730f",
    "tests/privacy-rights-copy.test.tsx": "0fc6bebd2cb228c441edbe79299dfd2e25e2614df0ef70188bbe3b7ba0745fa6",
    "src/components/projects/DevelopmentPreviewSection.tsx": "bcf341219391618be4da8cc01dd45a91c594424344a9ca6f3c1347c1be047dae",
    "src/data/product-presentations.ts": "e787eb3d025ea2a0f5c7ae6cf4e9e2231526408a47166e2f2915ebb2ce72f62c",
    "tests/structured-data-honesty.test.tsx": "61a277923bddb9504a3c481e6a19488107cb92726327bb71d1bdd53b06050840"
}
# BEGIN REVIEWED THEME14 SOURCE HASHES
# Exact candidate bytes; older A3/test/visual maps remain historical.
# Browser/provider/publication acceptance is explicitly open.
REVIEWED_THEME14_SOURCE_HASHES = {
    "BITIRME-PROGRAMI.md": "0598f2749b2603c5afe14cf2e702af418e56b5e8032e83feba9aa41e34eb921e",
    "DEFTER.md": "f4243948026cc152cec4619d4a78c9f80f9491a9b7eb68982d5f20f159d6f289",
    # WEB-115 (2026-12-02, Orchestration emri; OST-111 hukuk metni düzeltmeleri; yayın paketi B): messages/content-*.json (12 dil)
    # ve src/app/[locale]/privacy/page.tsx bayt özetleri bilerek güncellendi; #174'ün katalog hunk'ları release/2026-12 katalogu
    # üstüne dosya dosya Edit ile taşındı, özetler release baytlarından yeniden hesaplandı; gerekçe PR açıklamasında.
    # WEB-168 (2026-12-11, Yulalab Orchestration emri; main'deki WEB-117 Motion+ kapsam sözü release'e taşındı, metin main'den aynen):
    # 14 messages/*.json ve 12 messages/content-*.json özetleri bilerek güncellendi; özetler dosya baytlarından hesaplandı.
    # WEB-164 (2026-12-11, Yulalab Orchestration emri; main'deki WEB-160 + WEB-155 analitik cümlesi release'e taşındı): 14 messages/*.json,
    # 12 messages/content-*.json ve src/app/[locale]/privacy/page.tsx özetleri bilerek güncellendi; özetler dosya baytlarından hesaplandı.
    # (K3, Orchestration kararı 2026-12-02: 12 katalogda "onaylanmamış genç hesabı ... en geç 30 gün" cümlesi yeniden yazıldı.)
    "README.md": "21989e53150b598c65c8477d9c7a5906d20ee17022d7ec6d0d3a24cd052f17dd",
    "messages/ar.json": "0a2e23846e0833e2f03663d5916e9f05122c7f690218fb96358f2d3d2a633bc0",
    # (WEB-115 parça 2, OST-165 yanıtı, Orchestration kararı 2026-12-02: 12 katalogda Motion saklama cümleleri — destek yazışmaları,
    # sağlayıcı günlükleri, yedekler, silme talebi/Hesabı sil — yeniden yazıldı; gözden geçirme sonrası destek cümlesi
    # "sonuçlandırırız / complete the request" anlamında 12 dilde hizalandı. #180'in katalog hunk'ları bu dala dosya dosya Edit ile
    # taşındı; özetler bu daldaki bayt'lardan yeniden hesaplandı, #180'in main özetleri değil.)
    "messages/content-ar.json": "86a876771c4eaa9cb2e6d37d55721d6e024b1bc37cf187c3653ecb50dbecc722",
    "messages/content-de.json": "0d8e51f1ca449472a69199f719a2ec5d7ed8cde1b55ea4f809acacc70bc3a1c9",
    "messages/content-es-419.json": "b6ec95f911a549039e09ac8f0077693811a963b0f18683420b707a66734a7df9",
    "messages/content-fr.json": "3180d27e1fa282a7338ebf762a8ed7e96dc364beaadd504edde6e6fbfcc48c10",
    "messages/content-hi.json": "7fd1e3452f90b4e644f2902be5d3273ac215054894e693cdff13d16940fe7ae7",
    "messages/content-id.json": "1a826ce2d6ee1791defef0d978fc53cc3d6a99a9fe73c6d7e84800be3eb38d7e",
    "messages/content-it.json": "6bd9c3370af69a26243ca6aebd0bd67956435f53f3f8478701d267d774f7bc45",
    "messages/content-ja.json": "093e04cdcff3eea9cc6de30d4f98d1ba9c902fbd22cd8734d2152b6534e158a8",
    "messages/content-ko.json": "fb478410edd0b7f9e63e6f0d79c07d54ee3b4e5bc750c5c1919f4e029637f118",
    "messages/content-pl.json": "64f837dc68e4b87181a26354e7496e31b85385242efd1762720c0ceddbc19ed8",
    "messages/content-pt-BR.json": "5c6d91a21e7754d2b520b7021b59b6917652793926b34a90fed3eaca69dc6206",
    "messages/content-zh-Hans.json": "b89c1dca3654884d222907d093be724c6af04dc32449bc7f7a03f1f66574bccd",
    "messages/de.json": "578fd25f78e787c0b6fe7107bd1020f0760dea6fcc1fbbd1f431f7e0499deb23",
    "messages/en.json": "a3d71a340735f457a148a962301e32ed76c46d23f39243e7bcec05fcbe865c5f",
    "messages/es-419.json": "36f420f519f9e90ec396dd0b7f791de8e99b459bc6f2b67d94452c7af27932ae",
    "messages/fr.json": "c3bca00e0b8553ed7ba81774d19a309baad9d0f312cf62262c1908e2f127b2c1",
    "messages/hi.json": "c6d9b9f2416fe28deddfa13c9d8be08ee78e5dd5e3bf62d5962f138f37baa455",
    "messages/id.json": "9ddd39718ca7c1fcbcde77237ac000d62ac74356f9a779768d055179bb3dc430",
    "messages/it.json": "5e80e19a78e84c182fcd004794d595974a089994804ac197d3a92830ba81656f",
    "messages/ja.json": "d18cff3b82d337e9b7f69b2a07c499375ff50b17e4b82e4d318e20a4443028ba",
    "messages/ko.json": "a82d493a7b466fc1ff20ad46b1978ed0261b578a875b53fce3515ac0ef7007b1",
    "messages/pl.json": "ef68715d964ff992442487bf94b66d54d18fae71a17c6d8d85ef249cb48b5c0f",
    "messages/pt-BR.json": "bca56483eaa4a59e18e830911dfc98d959cc2abae3d83f6b2ac3d749636f49d5",
    "messages/tr.json": "19c28d8d535ff816ffff1bdcd0dd570651f65004a2660e4ba5731efbfbfc596b",
    "messages/zh-Hans.json": "625cd7d9cf5b1a4ddc706eded9070eda4524ee58e8f9b6365eff600e9650b9e4",
    "next.config.mjs": "618bac558adfaf91003508e23ef5ad38193a093457ff03b33cfa347c86bdc2b5",
    "scripts/verify-translations.ts": "f1e393000d88fa890b5658b60213c949d832cbccd680b8b193beb12ad0665f37",
    "src/app/[locale]/data-request/verify/route.ts": "7bac2c97d53e909d73cc1edd7ac6971ed61cd82b2ed08a0b491941f69fe5b324",
    "src/app/[locale]/layout.tsx": "d159532459458e7084556f1530592aa36702199bc4e9348e2fdd67c2193e0c84",
    "src/app/[locale]/operating-system/page.tsx": "35d8b05586d8c2854f041dccc85ce6720858ddd85f82d33149b713ee3051e6df",
    "src/app/[locale]/privacy/page.tsx": "bb9fc62731eac6b66e071e653b16df9ccd923d88e36a6903bd9966d8b3836266",
    "src/app/global-not-found.tsx": "161cb35c214fec737e22adad0b3bc091d7af6f2bd7510a60c792cfd21441840f",
    "src/app/globals.css": "7aacd65bc71555d0028a0260b94d4a44128a2b9b617c5b8ca3571eb176284f2d",
    "src/components/experience/Experience.module.css": "e923c3d398c223fe6d8192ae2c259377aad389805f232c28a80a8609ecdd3829",
    # WEB-132 tur 3 (2026-12-03, Yulalab Yönetim onayı): ExperienceCanvas.tsx bayt özeti bilerek güncellendi: guarded r3f pointer
    # events (orphan root on mobile back); <Canvas events={createGuardedPointerEvents}> null hedefte kökü söker; gerekçe PR açıklamasında.
    "src/components/experience/ExperienceCanvas.tsx": "fc1cd7838078923c9c718df363b3dd2006b0c633ab3e5450636c8fe1501ae2a3",
    "src/components/experience/ExperienceOverlay.tsx": "91913558b9837e61afb112dc17b93016896e7793c8e34970a5158b79aa227c68",
    "src/components/experience/ExperienceWorld.tsx": "f965f661ef6873561b6981ddd4ec90b4bd2f0de1049d6231495e57aed1230b5d",
    "src/components/experience/YulaExperience.tsx": "5d571bb68d67e13d8a6cafa5470c15b536fee32974c46b178da46bf9c6b1f134",
    "src/components/experience/theme.ts": "cee0ad410f3e8bbad90d51603529029b595996a610c12cc115bf602a524e83e9",
    "src/components/layout/Header.tsx": "7219167b2a8853c8a5ebf0722946a5d97e9d1bab445de2f5b0442feb33c6848a",
    "src/components/projects/StatCards.tsx": "1f0443477dc044e9dfce0bfe5406fbaf4b69550e4ea98e53f9ca4c226ff678cb",
    "src/components/theme/ThemeControl.tsx": "f587b1393b2484d5b36d0a8482dd3ce4a4e02b36d9bdb5c412144f20d8bcfc73",
    "src/components/theme/ThemeProvider.tsx": "60ff212e2d0140f5243a2060bcf63ff8f71f117afba88518d7f174215e4fd06e",
    "src/components/theme/theme-copy.ts": "d614e9655f272a2b0e0fe86f3cf0bd7b001762f3db9c3b1f6e4c8ae581fa7d7c",
    "src/data/privacy-copy.ts": "94c5753e6ae551d939a01b8e57f13ce1cb0abf6b0ea174fa98e1a886a3e409dd",
    "src/data/projects/burunfarki.ts": "805a4d355e6f4057cb62adf233cecf6bde7f17a3a0635a718ec12df9286b6e46",
    "src/data/verification-copy.ts": "70c16bdcabedf7033449c54d9986323312ead5fb3c46c971c11aec9f17dbe8bc",
    "src/i18n/locales.ts": "397228713653ad4a844884d992387267a5a602e9fb6d30aabe36d0f7c7516ff5",
    "src/i18n/request.ts": "98f4c0fd5758e1b6dd3f0d1516ddebaeaf41f72cfb25b0d868033dcf1c3c8db8",
    "src/lib/localized.ts": "69a179dd2ffa5945f14842fd86924157f49efea2a147c734c3270cae14fb214d",
    "src/lib/theme.ts": "15435ec4a63fe78ff0cd3c71fd247dd7daaea05c4e14bafce0dc24e2f68e3115",
    "src/lib/types.ts": "8f074bb0e051743a474aef8284c4c4960ad2ac93a2ae47370d7631b985e0a383",
    "src/middleware.ts": "65fb7acb6d1ae1f01eacbd45eaf2e2271145d7e56a28f7e6fae7a44c51872d74",
    "tailwind.config.ts": "82b7a360c9619f27de63b82d62fb7ab754824c5aadd13ebdb118c0ecc31575b3",
    "tests/content-locale-wiring.test.tsx": "c355a79af8bbd9685069156a814841e841b5024f7474637d999472d39e0f692d",
    "tests/data-request-verification-page.test.tsx": "9b9b55b79fee198e1f56c0d6cf6ed8d25f81b8122a3bbb460b800f42f0c14844",
    "tests/experience-locale-content.test.tsx": "211278f0f473ca3fc2451ce10e1c1fcc6386fb8987de44f738551b45fbec990a",
    "tests/locale-contract.test.ts": "a0cc5fcd56bde86aac5eea302f7e7090c28cb999db35771e5c62028ebb98682f",
    "tests/locale-pages.test.tsx": "19e2e854be5bae33a799f2b4e6664c0b643ea1cc87b74d05c1a381b4ff52d87d",
    "tests/locale-request.test.ts": "85ab64df6c54bab649ec5de4a135c692bff165f04cafc6cd05e32f6097e7e80c",
    "tests/locale-routing.test.ts": "d997b9857246ca67c14fde24a53f74fdfa372e1627b615e190d2b1a8507dcd20",
    "tests/locale-switcher.test.tsx": "7f02382ba1b685adc83508c026db3265ea7049c47c2bbbd83b8db5099d001b27",
    "tests/privacy-rights-copy.test.tsx": "0fc6bebd2cb228c441edbe79299dfd2e25e2614df0ef70188bbe3b7ba0745fa6",
    "tests/stat-cards.test.tsx": "e31224fe40a418b19cc76721bd7aef873505a9551abd55b27c8fef9a1c17abee",
    "tests/stat-number-locales.test.tsx": "67910406e9816a48a035dc6a069a135546607c9c13a0a38cda59341fbf748f94",
    "tests/theme-boot.test.ts": "170758f19a13b86ea9337d0eb2020febbf7a1b1c2af9fa2fa4c932848e5e16cc",
    "tests/theme.test.tsx": "12f859d49202e5c0c305b1ababc81431ad688b59902e2e475b9f29ca96e8efca"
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
