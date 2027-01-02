"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MeasurementTexts } from "@/data/measurement-choice-texts";
import { forgetVisit } from "@/lib/analytics/client";
import {
  CHOICE_EVENT, CHOICE_PATH, browserAllows, browserSignalsNo, choiceCookies, storedAnswer, type Answer, type Purpose,
} from "@/lib/measurement-choice";

const BUTTON = "focusable inline-flex min-h-[44px] flex-1 basis-[8rem] items-center justify-center rounded-full border border-ink-300 px-5 py-2 text-[15px] font-semibold text-ink-50 aria-disabled:opacity-60";

type Answers = Partial<Record<Purpose, Answer>>;

/**
 * YL-079, YL-103: one question for both purposes, each of which can be answered alone. Loaded by MeasurementChoice.tsx,
 * which the layout renders only while one of them is switched on, and shown in the browser only after it is known that an answer is missing, so a visitor
 * who has answered never sees it flash. It covers no more than the lower part of the page and never takes the focus by
 * itself. In a very low window (400 % zoom) it stands above the page instead, so that it hides nothing. The footer link
 * (data-measurement-choice) opens it again.
 */
export function MeasurementChoicePanel({ purposes, texts: t }: { purposes: readonly Purpose[]; texts: MeasurementTexts }) {
  /** asking: an answer is missing. settings: opened from the footer. */
  const [mode, setMode] = useState<"closed" | "asking" | "settings">("closed");
  const [answers, setAnswers] = useState<Answers>({});
  /** What the question is about: only what has no answer yet. Fixed while an answer is on its way. */
  const [missing, setMissing] = useState<Purpose[]>([]);
  const [signal, setSignal] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const active = purposes.join();

  /** Reads what is stored and returns what is still to be asked. A tab without a yes keeps nothing of the count. */
  const read = useCallback((): Purpose[] => {
    const asked = active.split(",") as Purpose[];
    const now: Answers = Object.fromEntries(asked.map((purpose) => [purpose, storedAnswer(document.cookie, purpose)]));
    const no = browserSignalsNo();
    setAnswers(now);
    setSignal(no);
    if (!browserAllows("visits")) forgetVisit();
    return no || !navigator.cookieEnabled ? [] : asked.filter((purpose) => !now[purpose]);
  }, [active]);

  useEffect(() => {
    // Also after a choice in another tab, and when the visitor comes back to this one or to a page that was put aside.
    const update = () => {
      const open = read();
      setMissing(open);
      setMode((now) => (now === "settings" ? now : open.length ? "asking" : "closed"));
    };
    update();
    const other = () => {
      update();
      window.dispatchEvent(new Event(CHOICE_EVENT));
    };
    const back = (event: PageTransitionEvent) => { if (event.persisted) other(); };
    const seen = () => { if (document.visibilityState === "visible") other(); };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel(CHOICE_EVENT);
      channel.current.onmessage = other;
    }
    const open = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.<HTMLElement>("[data-measurement-choice]");
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation(); // or the page would fade out as for a link that leads away (PageTransition)
      opener.current = link;
      read();
      setMessage("");
      setMode("settings");
      heading.current?.focus();
    };
    document.addEventListener("click", open, true);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("pageshow", back);
    return () => {
      document.removeEventListener("click", open, true);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("pageshow", back);
      channel.current?.close();
      channel.current = null;
    };
  }, [read]);

  // Opened on request: the focus goes there. While the panel is open, a focused field further down is scrolled above it.
  useEffect(() => {
    if (mode === "closed") return;
    if (mode === "settings") heading.current?.focus();
    const root = document.documentElement;
    const box = panel.current;
    const measure = () => {
      const covers = box && getComputedStyle(box).position === "fixed";
      root.style.scrollPaddingBottom = covers ? `${box.offsetHeight + 16}px` : "";
      // The room above only helps what is focused from now on. What already has the focus and now lies under the panel is
      // brought above it (WCAG 2.4.11); what the visitor has scrolled out of sight, or is too tall for the room, stays.
      const focused = document.activeElement;
      if (!covers || !focused || focused === document.body || box.contains(focused)) return;
      const top = box.getBoundingClientRect().top;
      const at = focused.getBoundingClientRect();
      if (at.bottom > top && at.top < window.innerHeight && at.height < top) focused.scrollIntoView({ block: "nearest" });
    };
    measure();
    // It grows with the separate choices, a message or a larger font.
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    if (box) watch?.observe(box);
    return () => {
      watch?.disconnect();
      root.style.scrollPaddingBottom = "";
    };
  }, [mode]);

  function close() {
    const focused = document.activeElement;
    const free = !focused || focused === document.body || panel.current?.contains(focused);
    setMode("closed");
    if (mode === "settings") opener.current?.focus();
    // Somebody who went on in the page while the answer was on its way stays there.
    else if (free) document.getElementById("main-content")?.focus({ preventScroll: true });
  }

  const shown = mode === "settings" ? purposes : missing;

  async function answer(given: Answers) {
    // Not `disabled`: that would take the focus away from the button that was just pressed.
    if (busy) return;
    setBusy(true);
    setMessage("");
    const entries = Object.entries(given) as [Purpose, Answer][];
    // A no holds at once, also when the message below gets lost. The server stores it again, because some browsers
    // keep a cookie that a script set for a few days only.
    for (const [purpose, value] of entries) {
      if (value === "no") for (const cookie of choiceCookies(purpose, value, window.location.hostname)) document.cookie = cookie;
    }
    read();
    try {
      // The answer is a redirect to a page nobody needs here; the cookies come with it.
      await fetch(CHOICE_PATH, { method: "POST", body: new URLSearchParams(entries), redirect: "manual", cache: "no-store", keepalive: true, signal: AbortSignal.timeout?.(10_000) });
    } catch {
      /* the cookies tell */
    }
    const kept = entries.every(([purpose, value]) => storedAnswer(document.cookie, purpose) === value);
    const open = read();
    // The button that was just pressed goes away with its question: the focus goes to the one that is left.
    if (mode === "asking" && open.length && open.length < shown.length && panel.current?.contains(document.activeElement)) heading.current?.focus();
    if (open.length) setMissing(open);
    window.dispatchEvent(new Event(CHOICE_EVENT));
    channel.current?.postMessage(0);
    setBusy(false);
    setMessage(kept ? t.saved : t.failed);
    if (kept && !open.length && mode === "asking") close();
  }

  const all = (value: Answer) => answer(Object.fromEntries(shown.map((purpose) => [purpose, value])));
  const both = shown.length > 1;

  const pair = (purpose: Purpose) => (
    <div className="mt-3 flex flex-wrap gap-3">
      {(["no", "yes"] as const).map((value) => (
        <button
          key={value}
          type="button"
          className={BUTTON}
          aria-disabled={busy}
          aria-label={`${t[purpose]}: ${t[value]}`}
          aria-pressed={answers[purpose] === value}
          onClick={() => answer({ [purpose]: value })}
        >
          {answers[purpose] === value ? <span aria-hidden="true" className="me-2">✓</span> : null}
          {t[value]}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <p role="status" className="sr-only">{message}</p>
      {mode === "closed" ? null : (
        <section
          ref={panel}
          data-measurement-panel={mode}
          data-lenis-prevent
          aria-labelledby="measurement-choice-title"
          className="fixed inset-x-0 bottom-0 z-[90] max-h-[60dvh] overflow-y-auto border-t border-ink-300 bg-ink-900 px-[clamp(24px,3.5vw,50px)] py-5 text-[15px] leading-relaxed text-ink-100 [@media(max-height:480px)]:static [@media(max-height:480px)]:max-h-none [@media(max-height:480px)]:pt-[88px]"
          onKeyDown={(event) => { if (event.key === "Escape" && mode === "settings") close(); }}
        >
          <div className="mx-auto max-w-[60rem]">
            <h2 ref={heading} id="measurement-choice-title" tabIndex={-1} className="text-[18px] font-semibold text-ink-50 outline-none">
              {mode === "settings" ? t.settings : both ? t.titleBoth : shown[0] === "visits" ? t.titleVisits : t.titleSpeed}
            </h2>
            {signal ? <p className="mt-2">{t.signal}</p> : (
              <>
                <p className="mt-2">{t.intro}</p>
                {both ? (
                  <>
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button type="button" className={BUTTON} aria-disabled={busy} onClick={() => all("no")}>{t.noBoth}</button>
                      <button type="button" className={BUTTON} aria-disabled={busy} onClick={() => all("yes")}>{t.yesBoth}</button>
                    </div>
                    <details key={mode} className="mt-3" open={mode === "settings"}>
                      <summary className="focusable min-h-[44px] cursor-pointer py-2 text-ink-50">{t.separate}</summary>
                      {shown.map((purpose) => (
                        <div key={purpose} className="mt-3">
                          <h3 className="font-semibold text-ink-50">{t[purpose]}</h3>
                          <p>{t[`${purpose}Text`]}</p>
                          {pair(purpose)}
                        </div>
                      ))}
                    </details>
                  </>
                ) : (
                  <>
                    <p className="mt-2">{t[`${shown[0]}Text`]}</p>
                    {pair(shown[0])}
                  </>
                )}
              </>
            )}
            {message ? <p aria-hidden="true" className="mt-3 text-ink-50">{message}</p> : null}
            {mode === "settings" ? (
              <button type="button" className={`${BUTTON} mt-4`} onClick={close}>{t.close}</button>
            ) : null}
          </div>
        </section>
      )}
    </>
  );
}
