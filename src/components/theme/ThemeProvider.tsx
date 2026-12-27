"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  applyThemeToDocument, DEFAULT_THEME_PREFERENCE, isThemePreference, resolveTheme, THEME_STORAGE_KEY,
  type ResolvedTheme, type ThemePreference,
} from "@/lib/theme";
import { afterPaint } from "@/lib/after-paint";

type ThemeState = {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  ready: boolean;
  sessionOnly: boolean;
};
type ThemeContextValue = ThemeState & { choose: (preference: ThemePreference) => void };
const ThemeContext = createContext<ThemeContextValue | null>(null);

function systemIsDark(): boolean {
  try { return window.matchMedia("(prefers-color-scheme: dark)").matches; }
  catch { return true; }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // Match SSR and hydration. Prepaint CSS/boot already owns visible colors;
  // the client-only WebGL surface waits for `ready`, not a guessed SSR mode.
  const [state, setState] = useState<ThemeState>({
    preference: DEFAULT_THEME_PREFERENCE, resolved: "dark", ready: false, sessionOnly: false,
  });
  const preferenceRef = useRef<ThemePreference>(DEFAULT_THEME_PREFERENCE);
  const sessionOnlyRef = useRef(false);
  const update = useCallback((preference: ThemePreference, systemDark: boolean, sessionOnly = sessionOnlyRef.current, tell = true) => {
    preferenceRef.current = preference;
    sessionOnlyRef.current = sessionOnly;
    const resolved = resolveTheme(preference, systemDark);
    applyThemeToDocument(document, preference, resolved);
    if (tell) setState({ preference, resolved, ready: true, sessionOnly });
  }, []);

  useEffect(() => {
    let preference: ThemePreference = DEFAULT_THEME_PREFERENCE;
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (isThemePreference(saved)) preference = saved;
    } catch { /* System CSS remains usable when storage is blocked. */ }
    // YL-085: the document has its colours already. While the 3D opening still waits for React, the state is not told, or React takes
    // the whole opening over at once and in one piece, and a tap in that moment waits for it. It is told in the first frame after
    // the takeover, or a second later where no frame comes (a tab in the background); the scene waits for it. Not as a transition:
    // the opening card, which draws every frame, can hold one up for seconds, and with it the router's way to the next page.
    let finish = () => {};
    const opening = document.querySelector<HTMLElement>('[data-yula-experience][data-experience-mounted="false"]');
    if (!opening) update(preference, systemIsDark());
    else {
      update(preference, systemIsDark(), undefined, false);
      const tell = () => {
        finish();
        const known = preferenceRef.current;
        const told = { preference: known, resolved: resolveTheme(known, systemIsDark()), ready: true, sessionOnly: sessionOnlyRef.current };
        setState((now) => (now.ready ? now : told));
      };
      const taken = new MutationObserver(() => {
        // Taken over, or gone: another page came first, or React has drawn it anew.
        if (opening.isConnected && opening.dataset.experienceMounted === "false") return;
        taken.disconnect();
        const frame = afterPaint(tell);
        const late = setTimeout(tell, 1_000);
        finish = () => { frame(); clearTimeout(late); };
      });
      // Nobody waits for the opening then, and React would leave it, and all it does first (is there 3D? then the card), for when
      // nothing else is to do: a page without the card for up to a second. What the mouse is over React takes over next, in small steps.
      opening.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      taken.observe(document.body, { childList: true, subtree: true, attributeFilter: ["data-experience-mounted"] });
      finish = () => taken.disconnect();
    }

    let media: MediaQueryList | undefined;
    const onSystem = (event: MediaQueryListEvent) => {
      if (preferenceRef.current === "system") update("system", event.matches);
    };
    try {
      media = window.matchMedia("(prefers-color-scheme: dark)");
      media.addEventListener("change", onSystem);
    } catch { /* Older/blocked media APIs keep the initial safe preference. */ }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      try {
        if (event.storageArea && event.storageArea !== window.localStorage) return;
      } catch { return; }
      update(isThemePreference(event.newValue) ? event.newValue : DEFAULT_THEME_PREFERENCE, systemIsDark(), false);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      finish();
      media?.removeEventListener?.("change", onSystem);
      window.removeEventListener("storage", onStorage);
    };
  }, [update]);

  const choose = useCallback((preference: ThemePreference) => {
    if (!isThemePreference(preference)) return;
    let sessionOnly = false;
    try { window.localStorage.setItem(THEME_STORAGE_KEY, preference); }
    catch { sessionOnly = true; }
    update(preference, systemIsDark(), sessionOnly);
  }, [update]);

  const value = useMemo(() => ({ ...state, choose }), [choose, state]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("ThemeProvider is required");
  return theme;
}
