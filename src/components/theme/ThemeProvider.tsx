"use client";

import { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
  const update = useCallback((preference: ThemePreference, systemDark: boolean, sessionOnly = sessionOnlyRef.current, tell = (state: () => void) => state()) => {
    preferenceRef.current = preference;
    sessionOnlyRef.current = sessionOnly;
    const resolved = resolveTheme(preference, systemDark);
    applyThemeToDocument(document, preference, resolved);
    tell(() => setState({ preference, resolved, ready: true, sessionOnly }));
  }, []);

  useEffect(() => {
    let preference: ThemePreference = DEFAULT_THEME_PREFERENCE;
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (isThemePreference(saved)) preference = saved;
    } catch { /* System CSS remains usable when storage is blocked. */ }
    // YL-085: the document has its colours already. While the 3D opening still waits for React, the state is told as a transition,
    // or React takes the whole opening over at once and in one piece, and a tap in that moment waits for it. The transition is done
    // only when React has the rest of the page too, and the opening card, which draws every frame, can hold that up for seconds;
    // the scene waits for the theme. So from the first frame after the takeover the state is told once more, at once.
    let finish = () => {};
    const opening = document.querySelector('[data-yula-experience][data-experience-mounted="false"]');
    if (!opening) update(preference, systemIsDark());
    else {
      update(preference, systemIsDark(), undefined, startTransition);
      const taken = new MutationObserver(() => {
        taken.disconnect();
        finish = afterPaint(() => {
          const known = preferenceRef.current;
          const told = { preference: known, resolved: resolveTheme(known, systemIsDark()), ready: true, sessionOnly: sessionOnlyRef.current };
          setState((now) => (now.ready ? now : told));
        });
      });
      taken.observe(opening, { attributeFilter: ["data-experience-mounted"] });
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
