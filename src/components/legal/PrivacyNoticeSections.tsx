import { LinkedHeading } from "@/components/journey/LinkedHeading";
import type { PrivacyNotice } from "@/data/privacy-notice";
import type { Locale } from "@/i18n/locales";
import { noticeParagraph, noticeText, type NoticeState } from "@/lib/privacy-notice";

/** YL-073: the sections of the next site privacy notice, in the look of the published ones. */
export function PrivacyNoticeSections({ notice, locale, state }: { notice: PrivacyNotice; locale: Locale; state: NoticeState }) {
  return notice.sections.map((section) => (
    <section key={section.id} id={section.id} className="mt-16 pt-10 border-t border-white/10 scroll-mt-28" data-privacy-section={section.id}>
      <LinkedHeading id={`${section.id}-heading`} to={section.id} className="font-mono text-[11px] tracking-widest uppercase text-ink-300 mb-3">{noticeText(notice, section.title, locale)}</LinkedHeading>
      {section.paragraphs.filter(({ when }) => !when || state[when]).map((paragraph, index) => (
        <p key={index} className="mt-4 text-[15px] leading-[1.65] text-ink-200 max-w-[60ch]">
          {noticeParagraph(notice, paragraph, locale, undefined, undefined, state)}
        </p>
      ))}
    </section>
  ));
}
