"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@/i18n/locales";
import type { MeasurementTexts } from "@/data/measurement-choice-texts";
import type { MeasurementChoicePanel } from "./MeasurementChoicePanel";
import type { Purpose } from "@/lib/measurement-choice";

/**
 * YL-079, YL-103: the question about counting and measuring (MeasurementChoicePanel.tsx). Its code and its words are files
 * of their own, asked for as soon as React has taken over, so they are part neither of the first load of a page nor of the
 * data in its HTML. Until they have arrived the footer link leads to the choice as a page of its own, as it does without
 * JavaScript. Where a file cannot be loaded nothing is asked and nothing is counted or measured.
 */
export function MeasurementChoice({ purposes, locale }: { purposes: readonly Purpose[]; locale: Locale }) {
  const [loaded, setLoaded] = useState<{ Panel: typeof MeasurementChoicePanel; all: Readonly<Record<Locale, MeasurementTexts>> } | null>(null);
  useEffect(() => {
    void Promise.all([import("./MeasurementChoicePanel"), import("@/data/measurement-choice-texts")]).then(
      ([panel, texts]) => setLoaded({ Panel: panel.MeasurementChoicePanel, all: texts.MEASUREMENT_TEXTS }), () => {});
  }, []);
  // Until then only the place for the spoken answer, as the panel itself draws it while it is closed.
  return loaded ? <loaded.Panel purposes={purposes} texts={loaded.all[locale]} /> : <p role="status" className="sr-only" />;
}
