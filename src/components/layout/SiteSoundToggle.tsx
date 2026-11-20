"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { createAmbientAudio, type AmbientAudioController } from "@/components/experience/audio";

/**
 * W3-7: the header sound button the home page carries, on every other page.
 * One controller per tab (module scope) so the button keeps its state while the
 * visitor navigates. Audio is only ever constructed from this click: same rule
 * as the home page (no autoplay).
 */
let controller: AmbientAudioController | null = null;

export function SiteSoundToggle() {
  const t = useTranslations("experience.navigation");
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    setEnabled(controller?.isEnabled() ?? false);
  }, []);

  const toggle = useCallback(async () => {
    controller = controller ?? createAmbientAudio();
    if (controller.isEnabled()) await controller.setEnabled(false);
    else await controller.enable();
    setEnabled(controller.isEnabled());
  }, []);

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      data-sound-control="true"
      data-sound-enabled={enabled}
      aria-pressed={enabled}
      className="focusable inline-flex h-10 items-center gap-2 rounded-full border border-white/30 px-4 font-mono text-[11px] uppercase tracking-[0.1em] text-ink-50 transition-colors hover:bg-white/10"
    >
      <span aria-hidden className="flex h-3 items-end gap-[2px]">
        <i className={`block w-[2px] bg-current ${enabled ? "h-3" : "h-1"}`} />
        <i className={`block w-[2px] bg-current ${enabled ? "h-2" : "h-1"}`} />
        <i className={`block w-[2px] bg-current ${enabled ? "h-3" : "h-1"}`} />
      </span>
      {enabled ? t("soundOff") : t("soundOn")}
    </button>
  );
}
