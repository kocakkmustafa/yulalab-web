# Social-card fonts and cards

Fonts here are **Modified Versions** of Noto Sans, distributed under the SIL Open Font License 1.1 (full text and copyright lines: [OFL.txt](./OFL.txt)). They are used only to draw the Open Graph cards (`src/app/opengraph-image/`); they are not offered as a download product and are not sold.

| File | Source family | Upstream file (Google Fonts, OFL; same files as the notofonts / Adobe releases) | Upstream version |
|---|---|---|---|
| `og-latin.ttf` | Noto Sans | `ofl/notosans/NotoSans[wdth,wght].ttf` | 2.015 |
| `og-ja.ttf` | Noto Sans JP | `ofl/notosansjp/NotoSansJP[wght].ttf` | 2.004 |
| `og-ko.ttf` | Noto Sans KR | `ofl/notosanskr/NotoSansKR[wght].ttf` | 2.004 |
| `og-zh-hans.ttf` | Noto Sans SC | `ofl/notosanssc/NotoSansSC[wght].ttf` | 2.004 |

Source: the Google Fonts font repository (`github.com/google/fonts`, directory `ofl/`), downloaded 2026-12-01. Upstream projects: `github.com/notofonts` (Latin) and Adobe/Google Source Han Sans (CJK).

**Modifications** (fontTools 4.69.1): the variable font is pinned to weight 800 (`fontTools.varLib.instancer`, `wdth=100` where present) and reduced to the characters of the 14 interface languages' card text plus Basic Latin, Latin-1 and Latin Extended-A (`fontTools.subset`, hinting dropped, name records and the copyright notice kept). No Reserved Font Name ("Source") is used for the result.

`og-ar.png` and `og-hi.png` are pre-rendered cards (Arabic and Hindi need text shaping that the card renderer lacks), set in Noto Sans Arabic and Noto Sans Devanagari (OFL-1.1, Copyright 2022 The Noto Project Authors); the fonts themselves are not shipped. `og-static.json` records the exact text those two cards show; a test fails when the landing copy changes, and both PNGs must then be regenerated.

Regenerate: `build_og_fonts.py` and `render_static_cards.mjs` (kept in the Yula Lab scratch area, `2026-12-01-yulalab-yonetim/raporlar/WEB-025c/`).
