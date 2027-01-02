import { useLocale } from "next-intl";
import { LinkedHeading } from "@/components/journey/LinkedHeading";
import type { PrivacyBriefPage } from "@/data/privacy-brief-switch";
import type { Locale } from "@/i18n/locales";
import { shownPrivacyBrief } from "@/lib/privacy-brief";

/** WEBSITE-M50: the short lines under the date of a privacy page, in the look of `WhatChanged`. Nothing while the page has no day for it. */
export function InBrief({ page, version }: { page: PrivacyBriefPage; /** The date the page shows. */ version: string }) {
  const brief = shownPrivacyBrief(page, useLocale() as Locale, version);
  if (!brief) return null;

  return (
    <aside
      aria-labelledby="in-brief"
      data-privacy-brief={page}
      className="mt-8 rounded-2xl border border-white/15 px-5 py-5 text-[15px] leading-[1.7] text-ink-200"
    >
      <LinkedHeading always id="in-brief" className="font-display font-bold text-ink-50 text-[18px] mb-1">
        {brief.heading}
      </LinkedHeading>
      <ul className="mt-3 list-disc ps-5 space-y-2">
        {brief.lines.map((line) => <li key={line}>{line}</li>)}
      </ul>
    </aside>
  );
}
