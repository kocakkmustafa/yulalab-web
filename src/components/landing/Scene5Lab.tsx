import type { getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/locales";
import { notes } from "@/data/notes";
import { keepDates } from "@/lib/locale-format";
import { recordLangAttrs } from "./record-lang";
import { LAB_FIELDS, pickNoteText, type LabField, type NoteLang } from "./scene5-lab";

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/**
 * The one design decision told here: a real record in the repository, with a
 * real date and a link to its public summary. The ADR is ACCEPTED (2026-11-08); its
 * implementation is reviewed separately, and the section says so. Its text lives in the `home.scene5.decision.*`
 * catalogue keys; hypothesis is left unwritten because the source does not
 * state one. See docs/yula-execution/scene-5-evidence.md.
 */
const DECISION = {
  slug: "adr-003",
  date: "2026-11-08",
  written: ["question", "did", "learned", "next"] as readonly LabField[],
} as const;

function Fields({
  t,
  locale,
  written,
}: {
  t: Translate;
  locale: string;
  written: Partial<Record<LabField, { text: string; lang?: NoteLang }>>;
}) {
  return (
    <dl className="home-fields">
      {LAB_FIELDS.map((field) => {
        const value = written[field];
        return (
          <div key={field} data-scene5-field={field} className="contents">
            <dt className="home-tag sm:pt-1">
              {t(`scene5.fields.${field}`)}
            </dt>
            <dd
              data-scene5-empty={value ? undefined : "true"}
              {...recordLangAttrs(value?.lang, locale)}
              className={value ? "text-base text-ink-50" : "text-base italic text-ink-300"}
            >
              {value ? value.text : t("scene5.empty")}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * Body of scene 5 (WEB-P0-03f): the living lab. Real notes are read from
 * `src/data/notes.ts` (title, date, body) and set into the question →
 * hypothesis → what we did → what we learned → next test template. A note
 * carries only a body, so it fills "what we did"; the other four fields say
 * "not written yet" instead of being invented. One real design record
 * (ADR-003, accepted) stands beside them. Server rendered, no script, no
 * animation, no new dependency. Each note links to its card on /notes.
 */
export function Scene5Lab({ t, locale }: { t: Translate; locale: string }) {
  const want: NoteLang = locale === "tr" ? "tr" : "en";
  const decisionWritten = Object.fromEntries(
    DECISION.written.map((f) => [f, { text: t(`scene5.decision.${f}`) }]),
  ) as Partial<Record<LabField, { text: string }>>;

  return (
    <div data-scene5-lab="true" className="mt-12">
      <ul role="list" aria-label={t("scene5.listLabel")} className="grid gap-4">
        <li
          data-scene5-entry={DECISION.slug}
          data-scene5-kind="decision"
          className="home-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="home-badge">
              {t("scene5.kindDecision")}
            </span>
            <time dateTime={DECISION.date} className="font-mono text-[11px] tracking-widest text-ink-300">
              {DECISION.date}
            </time>
          </div>
          <h3 className="mt-3 font-display text-xl font-semibold text-ink-50">
            {t("scene5.decision.title")}
          </h3>
          <Fields t={t} locale={locale} written={decisionWritten} />
          <p data-scene5-status="accepted" className="mt-4 text-sm text-ink-200">
            {keepDates(t("scene5.decision.status"), locale)}
          </p>
          <p
            data-scene5-source={DECISION.slug}
            className="mt-2 home-tag [overflow-wrap:anywhere]"
          >
            {t("scene5.sourceLabel")}: <a
              href={`${localePath(locale, "/transparency")}#${DECISION.slug}`}
              className="focusable home-ref"
            >
              ADR-003
            </a>
            <span aria-hidden="true">{" · "}</span>
            {t("scene5.decision.sourceNote")}
            <span aria-hidden="true">{" · "}</span>
            {t("scene5.decision.sourceLang")}
          </p>
        </li>

        {notes.filter((note) => note.kind === "changelog").map((note) => {
          const title = pickNoteText(note.title, want);
          const body = pickNoteText(note.body, want);
          const missing = [
            { part: "scene5.partTitle", p: title },
            { part: "scene5.partBody", p: body },
          ].filter(({ p }) => p.written && !p.translated);
          return (
            <li
              key={note.slug}
              data-scene5-entry={note.slug}
              data-scene5-kind="note"
              className="home-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="home-badge-solid">
                  {t("scene5.kindNote")}
                </span>
                <time dateTime={note.date} className="font-mono text-[11px] tracking-widest text-ink-300">
                  {note.date}
                </time>
              </div>
              <h3 className="mt-3 font-display text-xl font-semibold text-ink-50">
                {title.written ? (
                  <a
                    href={`${localePath(locale, "/notes")}#${note.slug}`}
                    {...recordLangAttrs(title.lang, locale)}
                    data-scene5-note-link={note.slug}
                    className="focusable underline underline-offset-4 hover:text-ink-200"
                  >
                    {title.text}
                  </a>
                ) : (
                  <span data-scene5-empty="true" className="italic text-ink-300">
                    {t("scene5.empty")}
                  </span>
                )}
              </h3>
              {missing.map(({ part, p }) => (
                <p key={part} data-scene5-no-translation="true" className="mt-2 text-sm text-ink-200">
                  {t(p.lang === "tr" ? "scene5.onlyTr" : "scene5.onlyEn", { part: t(part) })}
                </p>
              ))}
              <Fields
                t={t}
                locale={locale}
                written={body.written ? { did: { text: body.text, lang: body.lang } } : {}}
              />
              <p
                data-scene5-source={note.slug}
                className="mt-4 home-tag [overflow-wrap:anywhere]"
              >
                {t("scene5.sourceLabel")}: <a
                  href={`${localePath(locale, "/notes")}#${note.slug}`}
                  className="focusable home-ref"
                >
                  {t("scene5.kindNote")}
                  <span className="sr-only">{` (${note.slug})`}</span>
                </a>
                <span aria-hidden="true">{" · "}</span>
                <NoteId text={t("scene5.noteId", { slug: note.slug })} slug={note.slug} />
              </p>
            </li>
          );
        })}
      </ul>
      <p className="mt-6">
        <a
          href={localePath(locale, "/notes")}
          data-scene5-all-notes="true"
          className="focusable inline-flex min-h-[44px] items-center text-base text-ink-50 underline underline-offset-4 hover:text-ink-200"
        >
          {t("scene5.allNotes")}
        </a>
      </p>
      <p className="mt-2 max-w-[62ch] text-xs text-ink-300">{t("scene5.note")}</p>
    </div>
  );
}

/** A record's id is English: in Turkish small capitals "lifeos-live" would be drawn "LİFEOS-LİVE". */
function NoteId({ text, slug }: { text: string; slug: string }) {
  const [before, after = ""] = text.split(slug);
  return <>{before}<span lang="en">{slug}</span>{after}</>;
}
