"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MeasurementTexts } from "@/data/measurement-choice-texts";
import { forgetVisit } from "@/lib/analytics/client";
import {
  CHOICE_EVENT, CHOICE_PATH, browserAllows, browserSignalsNo, choiceCookie, storedAnswer, type Answer, type Purpose,
} from "@/lib/measurement-choice";

const BUTTON = "focusable inline-flex min-h-[44px] flex-1 basis-[8rem] items-center justify-center rounded-full border border-ink-300 px-5 py-2 text-[15px] font-semibold text-ink-50 disabled:opacity-60";

type Answers = Partial<Record<Purpose, Answer>>;

/**
 * YL-079, YL-103: one question for both purposes, each of which can be answered alone. Rendered by the layout only while
 * one of them is switched on, and shown in the browser only after it is known that an answer is missing, so a visitor
 * who has answered never sees it flash. It covers no more than the lower part of the page and never takes the focus by
 * itself. The footer link (data-measurement-choice) opens it again.
 */
export function MeasurementChoice({ purposes, texts: t }: { purposes: readonly Purpose[]; texts: MeasurementTexts }) {
  /** asking: an answer is missing. settings: opened from the footer. */
  const [mode, setMode] = useState<"closed" | "asking" | "settings">("closed");
  const [answers, setAnswers] = useState<Answers>({});
  const [signal, setSignal] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const active = purposes.join();

  /** Reads what is stored; true: something is still to be asked. A tab without a yes keeps nothing of the count. */
  const read = useCallback(() => {
    const asked = active.split(",") as Purpose[];
    const now: Answers = Object.fromEntries(asked.map((purpose) => [purpose, storedAnswer(document.cookie, purpose)]));
    const no = browserSignalsNo();
    setAnswers(now);
    setSignal(no);
    if (!browserAllows("visits")) forgetVisit();
    return !no && navigator.cookieEnabled && asked.some((purpose) => !now[purpose]);
  }, [active]);

  useEffect(() => {
    // Also after a choice in another tab, and when the browser brings back a page it had put aside.
    const update = () => {
      const missing = read();
      setMode((now) => (now === "settings" ? now : missing ? "asking" : "closed"));
    };
    update();
    const other = () => {
      update();
      window.dispatchEvent(new Event(CHOICE_EVENT));
    };
    const back = (event: PageTransitionEvent) => { if (event.persisted) other(); };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel(CHOICE_EVENT);
      channel.current.onmessage = other;
    }
    const open = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.<HTMLElement>("[data-measurement-choice]");
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      opener.current = link;
      read();
      setMessage("");
      setMode("settings");
      heading.current?.focus();
    };
    document.addEventListener("click", open);
    window.addEventListener("pageshow", back);
    return () => {
      document.removeEventListener("click", open);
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
    root.style.scrollPaddingBottom = `${(panel.current?.offsetHeight ?? 0) + 16}px`;
    return () => { root.style.scrollPaddingBottom = ""; };
  }, [mode]);

  function close() {
    const back = mode === "settings" ? opener.current : document.getElementById("main-content");
    setMode("closed");
    back?.focus({ preventScroll: true });
  }

  async function answer(given: Answers) {
    setBusy(true);
    setMessage("");
    const entries = Object.entries(given) as [Purpose, Answer][];
    // A no counts at once, also when the message below gets lost.
    for (const [purpose, value] of entries) {
      if (value === "no") document.cookie = choiceCookie(purpose, undefined, window.location.hostname);
    }
    read();
    try {
      // The answer is a redirect to a page nobody needs here; the cookies come with it.
      await fetch(CHOICE_PATH, { method: "POST", body: new URLSearchParams(entries), redirect: "manual", cache: "no-store" });
    } catch {
      /* the cookies tell */
    }
    const kept = entries.every(([purpose, value]) => storedAnswer(document.cookie, purpose) === value);
    const missing = read();
    window.dispatchEvent(new Event(CHOICE_EVENT));
    channel.current?.postMessage(0);
    setBusy(false);
    setMessage(kept ? t.saved : t.failed);
    if (kept && !missing && mode === "asking") close();
  }

  const all = (value: Answer) => answer(Object.fromEntries(purposes.map((purpose) => [purpose, value])));
  const both = purposes.length > 1;

  const pair = (purpose: Purpose) => (
    <div className="mt-3 flex flex-wrap gap-3">
      {(["no", "yes"] as const).map((value) => (
        <button
          key={value}
          type="button"
          className={BUTTON}
          disabled={busy}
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
          aria-labelledby="measurement-choice-title"
          className="fixed inset-x-0 bottom-0 z-[90] max-h-[60dvh] overflow-y-auto border-t border-ink-300 bg-ink-900 px-[clamp(24px,3.5vw,50px)] py-5 text-[15px] leading-relaxed text-ink-100"
          onKeyDown={(event) => { if (event.key === "Escape" && mode === "settings") close(); }}
        >
          <div className="mx-auto max-w-[60rem]">
            <h2 ref={heading} id="measurement-choice-title" tabIndex={-1} className="text-[18px] font-semibold text-ink-50 outline-none">
              {mode === "settings" ? t.settings : both ? t.titleBoth : purposes[0] === "visits" ? t.titleVisits : t.titleSpeed}
            </h2>
            {signal ? <p className="mt-2">{t.signal}</p> : (
              <>
                <p className="mt-2">{t.intro}</p>
                {both ? (
                  <>
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button type="button" className={BUTTON} disabled={busy} onClick={() => all("no")}>{t.noBoth}</button>
                      <button type="button" className={BUTTON} disabled={busy} onClick={() => all("yes")}>{t.yesBoth}</button>
                    </div>
                    <details key={mode} className="mt-3" open={mode === "settings"}>
                      <summary className="focusable min-h-[44px] cursor-pointer py-2 text-ink-50">{t.separate}</summary>
                      {purposes.map((purpose) => (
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
                    <p className="mt-2">{t[`${purposes[0]}Text`]}</p>
                    {pair(purposes[0])}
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
