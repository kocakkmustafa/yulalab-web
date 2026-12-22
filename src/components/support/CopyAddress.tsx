"use client";

import { useEffect, useRef, useState } from "react";

export type CopyAddressLabels = { copy: string; copied: string; failed: string };

/**
 * YL-028: the support address as plain text that can be selected, with a copy button beside it. The button is drawn
 * only once the script runs, so without a script there is no dead control. The result is written in words in a live
 * region; when the browser refuses, the address is selected so that the visitor can copy it by hand.
 */
export function CopyAddress({ address, labels }: { address: string; labels: CopyAddressLabels }) {
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<"" | "copied" | "failed">("");
  const text = useRef<HTMLSpanElement>(null);
  useEffect(() => setReady(true), []);

  async function copy() {
    let outcome: "copied" | "failed" = "copied";
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      outcome = "failed";
    }
    // The region stands empty for a moment, so that the same words are announced again after a second press.
    setResult("");
    await new Promise((resolve) => setTimeout(resolve, 100));
    setResult(outcome);
  }

  return (
    <div className="mt-5" data-testid="support-copy">
      <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2">
        <span ref={text} dir="ltr" className="select-all break-all text-[16px] text-ink-100">{address}</span>
        {ready && (
          <button
            type="button"
            onClick={copy}
            className="inline-flex min-h-11 items-center rounded-[10px] border border-white/15 px-4 text-[14px] text-ink-100 hover:border-white/30 transition-colors focusable"
          >
            {labels.copy}
          </button>
        )}
      </div>
      <p role="status" className="min-h-6 text-[14px] leading-[1.6] text-ink-300">
        {result === "copied" ? labels.copied : result === "failed" ? labels.failed : ""}
      </p>
    </div>
  );
}
