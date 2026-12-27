"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { isLocale, LOCALE_LABELS, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";

/** A language chosen by keyboard: the new page replaces the list, so the focus goes to the list that stands there now. */
let chosen: { locale: string; compact: boolean; at: number } | null = null;
/** The new page and its opening card take no longer; after that the choice is forgotten. */
const CHOICE_MS = 20_000;

/**
 * The section the visitor stood at. English is reached through `/en/…`, which leads on to the address without it, and
 * WebKit does not tell a page what stood behind the # once a request was led on: Next then opens the page without it.
 */
let section: { locale: string; page: string; hash: string; at: number } | null = null;
function returnToSection(locale: string, page: string): void {
  const kept = section;
  if (kept?.locale !== locale || kept.page !== page) return;
  section = null;
  if (window.location.hash || performance.now() - kept.at > CHOICE_MS) return;
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${kept.hash}`);
  let id = kept.hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* a broken % stays as it is */ }
  document.getElementById(id)?.scrollIntoView({ behavior: "instant" });
}

/** The 3D opening asks for its own list, when its card has left (YulaExperience). */
export function returnToLanguageList(list: HTMLElement | null | undefined): void {
  if (chosen && performance.now() - chosen.at > CHOICE_MS) chosen = null;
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
  useEffect(() => returnToSection(locale, pathname), [locale, pathname]);
  useEffect(() => {
    if (chosen?.locale !== locale || chosen.compact !== compact || list.current?.closest("[data-yula-experience]")) return;
    // The list of the menu drawer: the new page has the drawer closed, so the focus goes to the button that opens it.
    const drawer = list.current?.closest("dialog");
    returnToLanguageList(drawer && !drawer.open ? document.querySelector<HTMLElement>(`[aria-controls="${drawer.id}"]`) : list.current);
  }, [compact, locale]);
  const shown = looking ?? locale;
  const hint = useSyncExternalStore(noChange, hasKeyboard, () => false);
  // Until the scripts are there nobody hears a choice, and React would take it back: the list takes none before.
  const ready = useSyncExternalStore(noChange, alive, () => false);

  // The closed list changes together with the key press; a choice in the opened list comes later.
  const step = () => {
    stepping.current = true;
    setTimeout(() => {
      stepping.current = false;
    }, 0);
  };

  const open = (nextLocale: Locale) => {
    setLooking(null);
    if (nextLocale === locale) return;
    chosen = list.current?.matches(":focus-visible") ? { locale: nextLocale, compact, at: performance.now() } : null;
    section = window.location.hash ? { locale: nextLocale, page: pathname, hash: window.location.hash, at: performance.now() } : null;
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
