"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { isLocale, LOCALE_LABELS, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

/**
 * A language chosen by keyboard: the other language is a new page, so the focus goes to the list that stands there. The
 * note for it lives in this tab only and is taken away by the page that reads it.
 */
type Choice = { locale: string; compact: boolean; at: number };
const NOTE = "yula.language-focus";
/** The new page and its opening card take no longer; after that the choice is forgotten. */
const CHOICE_MS = 20_000;
let chosen: Choice | null = null;

function remember(choice: Choice | null): void {
  chosen = choice;
  try {
    if (choice) window.sessionStorage.setItem(NOTE, JSON.stringify(choice));
    else window.sessionStorage.removeItem(NOTE);
  } catch { /* storage closed: the focus starts at the top of the new page */ }
}
function recall(): void {
  try {
    const note = window.sessionStorage.getItem(NOTE);
    if (!note) return;
    window.sessionStorage.removeItem(NOTE);
    chosen = JSON.parse(note) as Choice;
  } catch { /* the same */ }
}

/** The 3D opening asks for its own list, when its card has left (YulaExperience). */
export function returnToLanguageList(list: HTMLElement | null | undefined): void {
  if (chosen && Date.now() - chosen.at > CHOICE_MS) chosen = null;
  if (!chosen || !list) return;
  if (document.activeElement === document.body) list.focus({ preventScroll: true });
  if (document.activeElement !== document.body) chosen = null;
}

// Where there is a mouse there is a keyboard; on a phone the sentence about Enter would only be noise.
const noChange = () => () => {};
const hasKeyboard = () => window.matchMedia?.("(hover: hover)").matches ?? false;
const alive = () => true;

type Props = { onNavigate?: () => void; compact?: boolean };

export function LocaleSwitcher({ onNavigate, compact = false }: Props) {
  const id = useId();
  const locale = useLocale();
  const t = useTranslations("header");
  const pathname = usePathname();
  const router = useRouter();
  // On Windows and Linux an arrow key on the closed list changes the value at once. That only looks through the
  // languages: Enter opens the chosen one, leaving the control takes it back (WCAG 3.2.2).
  const [looking, setLooking] = useState<Locale | null>(null);
  const stepping = useRef(false);
  const list = useRef<HTMLSelectElement>(null);
  // Until the scripts are there nobody hears a choice, and React would take it back: the list takes none before.
  const ready = useSyncExternalStore(noChange, alive, () => false);
  useEffect(() => {
    if (!ready) return; // a list that takes no choice yet takes no focus either
    recall();
    if (chosen?.locale !== locale || chosen.compact !== compact || list.current?.closest("[data-yula-experience]")) return;
    // The list of the menu drawer: the new page has the drawer closed, so the focus goes to the button that opens it.
    const drawer = list.current?.closest("dialog");
    returnToLanguageList(drawer && !drawer.open ? document.querySelector<HTMLElement>(`[aria-controls="${drawer.id}"]`) : list.current);
  }, [compact, locale, ready]);
  // A page that is shown again from the browser's memory (Back) still holds the choice that led away from it.
  useEffect(() => {
    const again = (event: PageTransitionEvent) => {
      if (event.persisted) setLooking(null); // the first showing, after the load, is not one of them
    };
    window.addEventListener("pageshow", again);
    return () => window.removeEventListener("pageshow", again);
  }, []);
  const shown = looking ?? locale;
  const hint = useSyncExternalStore(noChange, hasKeyboard, () => false);

  // The closed list changes together with the key press; a choice in the opened list comes later.
  const step = () => {
    stepping.current = true;
    setTimeout(() => {
      stepping.current = false;
    }, 0);
  };

  const open = (nextLocale: Locale) => {
    if (nextLocale === locale) return setLooking(null);
    setLooking(nextLocale); // the choice shows at once, the new page follows
    remember(list.current?.matches(":focus-visible") ? { locale: nextLocale, compact, at: Date.now() } : null);
    // Preserve page sections; private query values never cross locales.
    router.replace(`${pathname}${window.location.hash}`, { locale: nextLocale });
    onNavigate?.();
  };

  return (
    <label htmlFor={id} className={`relative inline-flex min-w-0 items-center gap-2 text-xs ${compact ? "h-11 w-11 shrink-0 justify-center rounded-full border border-current text-inherit focus-within:outline focus-within:outline-2 focus-within:outline-offset-4" : "text-ink-200"}`}>
      <span className="sr-only">{t("language")}</span>
      {compact ? <span aria-hidden="true" dir="ltr" className="font-mono uppercase">{shown.split("-")[0]}</span> : null}
      <select
        ref={list}
        id={id}
        disabled={!ready}
        autoComplete="off" // or Firefox brings the usable list back when the page is loaded again
        aria-describedby={hint ? `${id}-hint` : undefined}
        value={shown}
        onKeyDown={(event) => {
          if (event.key === "Enter" && looking) {
            event.preventDefault();
            open(looking);
            return;
          }
          // These keys open the list: it starts at the language of the page, so that every other one is a change.
          if (["Enter", " ", "F4"].includes(event.key) || event.altKey) setLooking(null);
          else if (event.key !== "Tab") step();
        }}
        onKeyPress={(event) => {
          // Typing the first letters of a language: the browser looks it up on this second event.
          if (!["Enter", " "].includes(event.key)) step();
        }}
        onPointerDown={() => setLooking(null)}
        onBlur={() => setLooking(null)}
        onChange={(event) => {
          const nextLocale = event.target.value;
          if (!isLocale(nextLocale)) return;
          if (stepping.current) setLooking(nextLocale);
          else open(nextLocale);
        }}
        className={compact ? "absolute inset-0 h-full w-full cursor-pointer opacity-0" : "focusable min-h-[44px] max-w-full rounded-full border border-white/15 bg-ink-900 px-3 py-2 text-[12px] text-ink-50"}
      >
        {SUPPORTED_LOCALES.map((language) => (
          <option key={language} value={language} lang={language} dir={language === "ar" ? "rtl" : "ltr"}>
            {LOCALE_LABELS[language]}
          </option>
        ))}
      </select>
      {/* Not part of the label: hidden, and read through aria-describedby only. */}
      <span id={`${id}-hint`} hidden>{t("languageHint")}</span>
    </label>
  );
}
