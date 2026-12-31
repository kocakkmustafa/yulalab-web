"use client";

import { useEffect, useState, type ComponentProps } from "react";
import type { MeasurementTexts } from "@/data/measurement-choice-texts";
import type { Locale } from "@/i18n/locales";
import type { MeasurementChoicePanel } from "./MeasurementChoicePanel";

/**
 * YL-079, YL-103: the question about counting and measuring (MeasurementChoicePanel.tsx). Its code and its texts are files of their own,
 * asked for as soon as React has taken over, so it is not part of the first load of any page. Until it has arrived the
 * footer link leads to the choice as a page of its own, as it does without JavaScript. Where the file cannot be loaded
 * nothing is asked and nothing is counted or measured.
 */
export function MeasurementChoice({ purposes, locale }: Pick<ComponentProps<typeof MeasurementChoicePanel>, "purposes"> & { locale: Locale }) {
  const [loaded, setLoaded] = useState<{ Panel: typeof MeasurementChoicePanel; texts: Readonly<Record<Locale, MeasurementTexts>> } | null>(null);
  useEffect(() => {
    void Promise.all([import("./MeasurementChoicePanel"), import("@/data/measurement-choice-texts")]).then(
      ([panel, data]) => setLoaded({ Panel: panel.MeasurementChoicePanel, texts: data.MEASUREMENT_TEXTS }),
      () => {},
    );
  }, []);
  // Until then only the place for the spoken answer, as the panel itself draws it while it is closed.
  return loaded ? <loaded.Panel purposes={purposes} texts={loaded.texts[locale]} /> : <p role="status" className="sr-only" />;
}
