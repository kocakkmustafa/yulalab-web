# Where a product's name, state, version, store link and category are shown (YL-022b, 2026-12-22)

The one record: `src/data/public-registry.ts` (`publicRegistry`: name, lifecycle, surfaces; `storeAddressReads`: live version). Category has no field in the record; its one place is `ProjectConfig.category`.

| Place | Value | Before | Now |
|---|---|---|---|
| `src/data/projects/<slug>.ts` | name, state | typed by hand (line 5 and 8 of each file) | `nameFromRecord`, `statusFromRecord` (`src/data/projects/from-record.ts`) |
| `src/data/projects/{lifeos,ostinato,braavolabs}.ts` | App Store link | typed by hand (`lifeos.ts:101`, `ostinato.ts:94`, `braavolabs.ts:120`) | `storeLinkFromRecord` (live surface address, else `null`) |
| `src/data/projects/{lifeos,ostinato}.ts` | Google Play link | `href: null` by hand | `storeLinkFromRecord(…, "playstore")`: `null` while the record has no live Android surface |
| Home cards and scenes, index cards, product pages, JSON-LD, other-product lists | name, state, store links | read `ProjectConfig` | unchanged code; the values now come from the record through the line above |
| Row card store slots (`src/lib/store-slots.ts`) | Google Play "coming soon" | drawn on every mobile product | drawn only where the record names the store (LifeOS: Android surface "coming-soon"); Ostinato and Braavolabs: nothing (the record names no Google Play surface) |
| `README.md` product rows | name, state, version, store, category | typed by hand | written by `scripts/write-readme-rows.ts` between two marks; `--check` is red when they differ; `tests/record-feeds-cards.test.ts` runs the same comparison |
| `public/portfolio-registry.json` | everything | generated | unchanged (guarded by `registry-export-withheld.test.ts`, `pnpm verify:claims`) |
| `scripts/release/store-manifest.json` | name, version, price, store address | written by hand | DE rows added from the same read; read back by `store-readback.py` (`docs/operations/store-readback.md`); guarded by `store-address-records.test.ts`, `registry-single-source.test.ts`, `record-all-outputs.test.ts` |
| `src/app/[locale]/page.tsx:100` | name check against the record | compared | unchanged (now always equal) |
| `src/components/experience/**` | | reads what `page.tsx` hands over | not touched |
| `links.yulalab.com` copy of the registry | | older than this file | not touched; re-vendor after the merge (see the receipt) |

