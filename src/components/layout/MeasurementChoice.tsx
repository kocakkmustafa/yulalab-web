"use client";

import { useEffect, useState, type ComponentProps } from "react";
import type { MeasurementChoicePanel } from "./MeasurementChoicePanel";

/**
 * YL-079, YL-103: the question about counting and measuring (MeasurementChoicePanel.tsx). Its code is a file of its own,
 * asked for as soon as React has taken over, so it is not part of the first load of any page. Until it has arrived the
 * footer link leads to the choice as a page of its own, as it does without JavaScript. Where the file cannot be loaded
 * nothing is asked and nothing is counted or measured.
 */
export function MeasurementChoice(props: ComponentProps<typeof MeasurementChoicePanel>) {
  const [Panel, setPanel] = useState<typeof MeasurementChoicePanel | null>(null);
  useEffect(() => {
    void import("./MeasurementChoicePanel").then((file) => setPanel(() => file.MeasurementChoicePanel), () => {});
  }, []);
  // Until then only the place for the spoken answer, as the panel itself draws it while it is closed.
  return Panel ? <Panel {...props} /> : <p role="status" className="sr-only" />;
}
