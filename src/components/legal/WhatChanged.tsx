import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { useLocale } from "next-intl";
import type { LegalDocKey } from "@/data/legal-versions";
import type { Locale } from "@/i18n/locales";
import { legalDoc } from "@/lib/legal-text";
import { text } from "@/lib/localized";

/**
 * WEB-073: "what changed in this version" box and the list of earlier versions for a legal page.
 * The current version's items go through the normal TR/EN + catalogue path (all fourteen languages).
 * Archived items are Turkish and English only: other locales read the English text, marked "English".
 * The legal text itself is untouched: this is a dated summary, not a replacement for the text.
 */
export function WhatChanged({ doc }: { doc: LegalDocKey }) {
  const locale = useLocale();
  const { current, archive } = legalDoc(doc);
  if (current.withoutList) return null;
  const archiveInEnglishOnly = locale !== "tr" && locale !== "en";

  return (
    <aside
      aria-labelledby={`what-changed-${doc}`}
      className="mt-8 rounded-2xl border border-white/15 px-5 py-5 text-[15px] leading-[1.7] text-ink-200"
    >
      <LinkedHeading always id={`what-changed-${doc}`} className="font-display font-bold text-ink-50 text-[18px] mb-1">
        {text(locale, "Bu sürümde ne değişti", "What changed in this version")}
      </LinkedHeading>
      <p className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
        {text(locale, "Son güncelleme", "Last updated")}: <time dateTime={current.date}>{current.date}</time>
      </p>
      <ul className="mt-3 list-disc ps-5 space-y-2">
        {current.changes.map((change) => (
          <li key={change.en}>{change.all?.[locale as Locale] ?? text(locale, change.tr, change.en)}</li>
        ))}
      </ul>
      <p className="mt-3 text-[13px] text-ink-400">
        {text(locale, "Bu özet, metnin kendisinin yerine geçmez.", "This summary does not replace the text itself.")}
      </p>
      {archive.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer font-mono text-[11px] tracking-widest uppercase text-ink-300 link-wipe">
            {text(locale, "Önceki sürümler", "Previous versions")}
          </summary>
          <div className="mt-3 space-y-4">
            {archive.map((version) => (
              <div key={version.date}>
                <p className="font-mono text-[11px] tracking-widest uppercase text-ink-400">
                  <time dateTime={version.date}>{version.date}</time>
                  {archiveInEnglishOnly && <> · {text(locale, "İngilizce", "English")}</>}
                </p>
                <ul className="mt-2 list-disc ps-5 space-y-2" lang={archiveInEnglishOnly ? "en" : undefined} dir={archiveInEnglishOnly ? "ltr" : undefined}>
                  {version.changes.map(([tr, en]) => (
                    <li key={en}>{locale === "tr" ? tr : en}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </aside>
  );
}
