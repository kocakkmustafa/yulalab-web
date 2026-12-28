"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent,
} from "react";
import { homeSceneIdFromHash } from "@/components/landing/home-scenes";
import { createAmbientAudio, type AmbientAudioController } from "./audio";
import { ExperienceLoader } from "./ExperienceLoader";
import { resolveVisibleFrameDelta } from "./loader";
import { ExperienceOverlay } from "./ExperienceOverlay";
import { detectExperienceCapabilities } from "./quality";
import { MOBILE_STATIC_DEFAULT, MOBILE_STATIC_QUERY } from "./mobile-default";
import { StaticExperience } from "./StaticExperience";
import { SoundPrompt } from "./SoundPrompt";
import { useSceneHostAvailable, useSceneJourney, type SceneJourney } from "./SceneHost";
import { scrollProgressForTimeline } from "./storyboard";
import { evaluateTimeline, STAGES } from "./timeline";

import type {
  ExperienceCopy,
  ExperienceMode,
  ExperienceStage,
  ExperienceProduct,
  QualityTier,
  Vec3,
} from "./types";
import { useExperienceProgress } from "./useExperienceProgress";
import { useSmoothScroll } from "./useSmoothScroll";
import styles from "./Experience.module.css";
import { useTheme } from "@/components/theme/ThemeProvider";
import { returnToLanguageList } from "@/components/layout/LocaleSwitcher";
import { applyExperienceTheme } from "./theme";

const STAGE_ORDER = Object.keys(STAGES) as ExperienceStage[];
/** The names on the ruler; the stage of one product is called by that product's name. */
const STAGE_LABEL = {
  hero: "top", portfolio: "works", proof: "proof", crossing: "crossing", mission: "mission", vision: "vision",
  values: "values", stella: null, closing: "contact",
} as const satisfies Record<ExperienceStage, keyof ExperienceCopy["instruments"] | null>;
const STAGE_REST_MS = 700;
/** The stage each target of the menu lies in. */
const TARGET_STAGE: Record<string, ExperienceStage> = {
  "experience-portfolio": "portfolio", "experience-proof": "proof", "experience-manifesto": "mission",
};
const CONTROLS = "a[href], button, input, select, textarea, summary, [tabindex]";

type YulaExperienceProps = {
  products: ExperienceProduct[];
  copy: ExperienceCopy;
};

type WebGLState = "checking" | "available" | "unavailable";

const LINEAR_SCROLL_KEY = "yula.linear-scroll.v1";

const PRIMARY_HASH = "#experience-portfolio";

// YL-041d: the hero (title, copy, main link) stands on the opening card from the first paint.
// "server": the linear document's hero, laid out exactly where the journey's hero will be; the rest of it waits.
//   Without scripts <noscript> has a real <style> child, so the whole document stays as it is (reduced motion and
//   short phones likewise, by the media query). Sizes repeat .heroCopy and .scrollCue of Experience.module.css.
// The card is black in every theme, so both use the dark theme's colours.
// "card": the journey's own hero lifted above the card, so nothing moves when the scene arrives.
//   A tap on the main link before (or without) the scripts makes the section :target: then the linear document opens.
const SERVER = `[data-first-view="server"]:not(:has(> noscript > style, ${PRIMARY_HASH}:target))`;
const CARD = `[data-first-view="card"]`;
const HERO = `${SERVER} #experience-hero`;
const CUE = `${HERO} a[href="${PRIMARY_HASH}"]`;
const FIRST_VIEW_CSS = `
html{scrollbar-gutter:stable}
[data-first-view="server"]:has(${PRIMARY_HASH}:target) [data-yula-loader]{display:none}
[data-first-view] .${styles.loaderLine}{visibility:hidden}
[data-first-view] .${styles.loaderSkip}{--yula-focus:#d7ff00;top:calc(clamp(16px,2.4vh,32px) + var(--safe-top));bottom:auto}
${CARD} .${styles.viewport}{--yula-focus:#d7ff00;--yula-exp-fg:#fff;--yula-exp-muted:#ded8e8;--yula-exp-line:#b9acc4;--yula-exp-rgb:9 6 14;z-index:101;color:#fff;background:none!important;visibility:hidden;pointer-events:none}
${CARD} .${styles.overlay}{--yula-focus:#d7ff00!important;--experience-fg:#fff!important;--experience-muted:#ded8e8!important;--experience-line:#b9acc4!important}
${CARD} .${styles.viewport} .${styles.heroStage}{visibility:visible}
${CARD} .${styles.heroCopy}{pointer-events:auto}
${CARD} .${styles.heroCopy}>*,${CARD} .${styles.scrollCue}{opacity:1!important;transform:none!important}
${CARD} .${styles.productLink}:not(:hover){border-color:rgba(255,255,255,.5)!important}
@media (prefers-reduced-motion:no-preference) and (min-width:768px) and (min-height:560px),(prefers-reduced-motion:no-preference) and (min-height:601px){
${SERVER} [data-yula-static]{--yula-focus:#d7ff00;--yula-exp-fg:#fff;--yula-exp-muted:#ded8e8;--yula-exp-line:#b9acc4;--yula-exp-rgb:9 6 14;z-index:101;color:#fff;background:none!important;position:fixed;inset:0;height:100dvh;overflow:hidden;pointer-events:none}
${SERVER} [data-experience-static]{min-height:0;background:none}
${SERVER} [data-experience-static]>:not(#experience-hero),${HERO}>:not(.${styles.kicker},h1,.${styles.staticLede},.${styles.staticNotice},a){display:none}
${HERO}{position:absolute;display:block;right:calc(clamp(28px,3.5vw,56px) + var(--safe-right));bottom:calc(44px + var(--safe-bottom));width:min(330px,25vw);min-height:0;margin:0;padding:0;pointer-events:auto}
${HERO} .${styles.kicker}{margin-bottom:12px;letter-spacing:.1em}
${HERO} h1{max-width:24ch;font-size:clamp(21px,1.7vw,28px);font-weight:400;line-height:1.2;letter-spacing:-.02em;text-wrap:balance}
${HERO} .${styles.staticLede}{max-width:53ch;margin-top:12px;font-size:12px;line-height:1.55}
${HERO} a{margin-top:10px}
${HERO} a:not(:hover){border-color:rgba(255,255,255,.5)}
${HERO} .${styles.staticNotice}{display:inline-flex;margin-top:10px;font-size:8px;line-height:1.6;letter-spacing:.06em}
html:is([dir="rtl"],[lang="hi"],[lang="ko"],[lang="zh-Hans"]) ${HERO} :is(h1,p){letter-spacing:normal}
${CUE}{background:none!important;position:fixed;left:calc(clamp(28px,5vw,90px) + var(--safe-left));bottom:calc(52px + var(--safe-bottom));gap:13px;min-height:0;margin:0;padding:0;border:0;border-radius:0;color:var(--yula-exp-muted);font-size:9px;letter-spacing:.14em}
${CUE}>span{display:none}
${CUE}::after{position:static;display:block;width:58px;transform:none}
}
@media (prefers-reduced-motion:no-preference) and (min-width:768px) and (max-width:900px) and (min-height:560px){
${HERO}{right:48px;bottom:48px;width:340px}
${HERO} .${styles.staticNotice}{display:table;max-width:100%}
}
@media (prefers-reduced-motion:no-preference) and (min-width:901px) and (min-height:560px){html[dir="rtl"] ${CUE}{right:calc(clamp(28px,3.5vw,56px) + min(330px,25vw) + 40px + var(--safe-right));left:auto}}
@media (prefers-reduced-motion:no-preference) and (min-width:901px) and (min-height:560px) and (max-height:640px){${HERO}{bottom:28px}}
@media (prefers-reduced-motion:no-preference) and (max-width:767px) and (min-height:601px){
${HERO}{right:calc(66px + var(--safe-right));bottom:calc(78px + var(--safe-bottom));left:calc(20px + var(--safe-left));width:auto}
${HERO} .${styles.kicker}{margin-bottom:8px;font-size:8px}
${HERO} h1{font-size:21px}
${HERO} .${styles.staticLede}{max-width:46ch;margin-top:8px;font-size:10px;line-height:1.5}
${HERO} a{margin-top:6px;font-size:9px}
${HERO} .${styles.staticNotice}{font-size:7px;line-height:1.5}
${CUE}{right:calc(8px + var(--safe-right));bottom:calc(24px + var(--safe-bottom));left:auto;width:44px;min-height:160px;margin:0;justify-content:center;writing-mode:vertical-rl;font-size:8px}
${CUE}::after{display:none}
html[dir="rtl"] ${HERO}{left:calc(56px + var(--safe-left))}
html[dir="rtl"] ${CUE}{right:auto;left:calc(8px + var(--safe-left))}
}`;

// A soft navigation fires popstate only on history traversal (Back/Forward); a fresh link or the site logo never does.
// Remember that, so a saved linear position is restored for Back only and never on an ordinary visit.
let traversalPending = false;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    traversalPending = true;
  });
}

function isHistoryTraversal(): boolean {
  if (traversalPending) return true;
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return nav?.type === "back_forward";
  } catch {
    return false;
  }
}

// Scroll position of the linear document, kept per URL for Back (the browser restores before it is shown).
// Consumed on read, and only honoured when this visit is a history traversal.
function readLinearScroll(): number {
  try {
    const raw = window.sessionStorage.getItem(LINEAR_SCROLL_KEY);
    window.sessionStorage.removeItem(LINEAR_SCROLL_KEY);
    const traversal = isHistoryTraversal();
    traversalPending = false;
    if (!traversal) return 0;
    const saved = JSON.parse(raw ?? "null") as { href: string; y: number } | null;
    return saved && saved.href === window.location.href && Number.isFinite(saved.y) ? saved.y : 0;
  } catch {
    return 0;
  }
}

function writeLinearScroll(y: number, href: string): void {
  try {
    window.sessionStorage.setItem(LINEAR_SCROLL_KEY, JSON.stringify({ href, y }));
  } catch {
    // Blocked storage only loses the restored position.
  }
}

// The same limits stand in FIRST_VIEW_CSS and twice in Experience.module.css.
const COMPACT_QUERY = "(max-width: 767px) and (max-height: 600px), (max-height: 559.98px)";
const MOBILE_SCENE_QUERY = "(max-width: 767px)";
const PHONE_SCENE_DELAY_MS = 0;
const LOADER_DRAW_DURATION_MS = 3_200;
const LOADER_EXIT_DURATION_MS = 120; // W8-61: the black curtain must be gone by t=5 s (the exit starts when the canvas is ready, about 4.9 s)
const LOADER_CANVAS_TIMEOUT_MS = LOADER_DRAW_DURATION_MS + 6_000;
const LOADER_HOLD_PROGRESS = 0.9;
const LOADER_OPEN_PROGRESS = 0.91;
const TIER_ORDER: Record<QualityTier, number> = { high: 0, medium: 1, low: 2 };

// Store only this journey's UI position on its own browser-history entry.
// Next's routing fields are preserved; fresh entries/reloads retain the opening.
const JOURNEY_HISTORY_KEY = "__yulaJourneyV1";
type JourneyHistory = { pathname: string; scrollY: number; documentStartedAt: number; entryId: string };
// Client-only UI snapshots; never populated during server rendering.
const latestJourneyPositions = new Map<string, number>();
let journeyEntrySequence = 0;

function readJourneyReturn(): JourneyHistory | null {
  const saved = window.history.state?.[JOURNEY_HISTORY_KEY] as JourneyHistory | undefined;
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (!saved || saved.pathname !== window.location.pathname ||
      !Number.isFinite(saved.scrollY) || saved.scrollY < 0) return null;
  return saved.documentStartedAt === performance.timeOrigin || navigation?.type === "back_forward"
    ? { ...saved, scrollY: latestJourneyPositions.get(saved.entryId) ?? saved.scrollY }
    : null;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

function GlyphControl({ label, help, rotation, onChange }: {
  label: string;
  help: string;
  rotation: Vec3;
  onChange: (rotation: Vec3) => void;
}) {
  const drag = useRef<{ x: number; y: number; rotation: Vec3 } | null>(null);
  const moved = useRef(false);
  /** A click turns the emblem one step; at either end the next clicks turn it back. */
  const turn = useRef(1);
  const [dragging, setDragging] = useState(false);
  const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
  const stop = () => { drag.current = null; setDragging(false); };

  // On a phone the label must not lie on a text: it rises above the hero's copy, and is not shown where that would
  // take it up into the word behind the emblem or the reset button. The button keeps its name (aria-label).
  const hint = useRef<HTMLSpanElement>(null);
  const turned = rotation.some((value) => Math.abs(value) > 0.001);
  useLayoutEffect(() => {
    const label = hint.current;
    const button = label?.parentElement;
    const root = button?.closest("[data-yula-experience]");
    const copy = root?.querySelector(`.${styles.heroCopy}`);
    if (!label || !button || !root || !copy) return;
    const place = () => {
      label.style.bottom = label.style.visibility = "";
      if (!window.matchMedia("(max-width: 767px)").matches) return;
      const frame = button.getBoundingClientRect();
      const own = label.getBoundingClientRect();
      const bottom = Math.min(own.bottom, copy.getBoundingClientRect().top - 8);
      const reset = root.querySelector("[data-yula-glyph-reset]")?.getBoundingClientRect();
      // The word behind the emblem is drawn in the scene, not in the page: it ends about half way down the window,
      // above the lowest three tenths of this button.
      const floor = Math.max(frame.top + frame.height * 0.7, reset ? reset.bottom + 4 : 0);
      if (bottom - own.height < floor) label.style.visibility = "hidden";
      else if (bottom < own.bottom) label.style.bottom = `${frame.bottom - bottom}px`;
    };
    // Where the browser has no ResizeObserver the label is placed once and on every resize of the window.
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    sizes?.observe(button);
    sizes?.observe(copy);
    window.addEventListener("resize", place);
    place();
    return () => { sizes?.disconnect(); window.removeEventListener("resize", place); };
  }, [label, turned]);

  return (
    <button
      type="button"
      className={styles.glyphControl}
      data-yula-glyph-control="true"
      data-glyph-pitch={rotation[0].toFixed(3)}
      data-glyph-yaw={rotation[1].toFixed(3)}
      data-dragging={dragging ? "true" : "false"}
      aria-label={label}
      aria-describedby="yula-glyph-help"
      title={help}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        moved.current = false;
        drag.current = { x: event.clientX, y: event.clientY, rotation };
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        // Vertical touch gestures belong to document scrolling, even when
        // they start over the emblem. Horizontal gestures can turn the Y.
        if (event.pointerType === "touch" && Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
        if (event.pointerType === "touch" && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
          event.currentTarget.releasePointerCapture(event.pointerId);
          stop();
          return;
        }
        if (Math.abs(dx) + Math.abs(dy) < 3) return;
        moved.current = true;
        onChange([clamp(start.rotation[0] + dy * 0.004, 0.35), clamp(start.rotation[1] + dx * 0.005, 0.65), 0]);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onClick={(event) => {
        if (event.detail !== 0 && moved.current) return;
        if (rotation[1] >= 0.65) turn.current = -1;
        else if (rotation[1] <= -0.65 || rotation.every((value) => value === 0)) turn.current = 1;
        onChange([rotation[0], clamp(rotation[1] + turn.current * 0.12, 0.65), 0]);
      }}
      onKeyDown={(event) => {
        const steps: Record<string, Vec3> = {
          ArrowLeft: [0, -0.12, 0], ArrowRight: [0, 0.12, 0],
          ArrowUp: [-0.08, 0, 0], ArrowDown: [0.08, 0, 0],
        };
        if (event.key === "Home" || event.key === "Escape") {
          event.preventDefault();
          moved.current = false;
          onChange([0, 0, 0]);
        } else if (steps[event.key]) {
          event.preventDefault();
          const step = steps[event.key];
          onChange([clamp(rotation[0] + step[0], 0.35), clamp(rotation[1] + step[1], 0.65), 0]);
        }
      }}
    >
      <span ref={hint} className={styles.glyphHint}>{label}</span>
      <span id="yula-glyph-help" className={styles.srOnly}>{help}</span>
    </button>
  );
}

export function YulaExperience({ products, copy }: YulaExperienceProps) {
  const theme = useTheme();
  const [mounted, setMounted] = useState(false);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const mobile = useMediaQuery("(max-width: 767px)");
  // Latched once, at mount: a phone-sized viewport starts static and stays
  // static for the session until the visitor asks for 3D, even if the window
  // later widens (rotate, resize). A desktop mount keeps the 3D default and is
  // never switched to static by narrowing. The value only affects output after
  // `mounted`, so the lazy client read cannot mismatch the server markup.
  const [latchedMobile] = useState(
    () => MOBILE_STATIC_DEFAULT && typeof window !== "undefined" && window.matchMedia(MOBILE_STATIC_QUERY).matches,
  );
  const [mobile3d, setMobile3d] = useState(false);
  const [open3dTried, setOpen3dTried] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const focusAfterOpen = useRef(false);
  useLayoutEffect(() => {
    // The capture harness (?capture=1&progress=…) renders an exact journey
    // frame; it is an explicit request for the 3D path, like the button.
    const params = new URLSearchParams(window.location.search);
    if (params.get("capture") === "1" && params.get("progress") !== null) setMobile3d(true);
  }, []);
  const mobileStatic = latchedMobile && !mobile3d;
  // A small phone, and any low window (a phone held sideways): the scene would cut its own texts there.
  const compactViewport = useMediaQuery(COMPACT_QUERY);
  const sceneHostAvailable = useSceneHostAvailable();
  const [webgl, setWebgl] = useState<WebGLState>("checking");
  const [canvasFailed, setCanvasFailed] = useState(false);
  const [canvasReady, setCanvasReady] = useState(false);
  const [tier, setTier] = useState<QualityTier>("low");
  // The opening card is part of the server response so the first paint and
  // hydrated experience begin on the same visual frame.
  const [loaderVisible, setLoaderVisible] = useState(true);
  const [loaderProgress, setLoaderProgress] = useState(0);
  // three.js is fetched and compiled behind the opening card, after the
  // card's first frame and the page's own load, not alongside hydration.
  const [sceneRequested, setSceneRequested] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  /** The keyboard came to the header or the emblem before their entrance: they are shown at once and stay. */
  const [controlsShown, setControlsShown] = useState(false);
  const [glyphRotation, setGlyphRotation] = useState<Vec3>([0, 0, 0]);
  const [forceStatic, setForceStatic] = useState(false);
  const linearTarget = useRef<string | null>(null);
  const audio = useRef<AmbientAudioController | null>(null);
  const canvasReadyRef = useRef(false);
  const loaderSkipRef = useRef(false);
  const journeyReturn = useRef<JourneyHistory | null>(null);
  const returnRestored = useRef(false);
  const openedWithout3d = useRef(false);
  /** A phone held sideways gets the plain page. Turned back, the opening has been seen: no card, no entrance again. */
  const turned = useRef(false);
  /** Visible time the card has had, so a card cut off by turning the phone goes on where it was. */
  const cardTime = useRef(0);
  /** The card has run to its end. */
  const cardOver = useRef(false);
  const skipLoader = useCallback(() => {
    loaderSkipRef.current = true;
  }, []);
  // The main link works on the card too: the page is pinned until the card leaves, so keep the target in the
  // address (as the plain anchor does before hydration), shorten the card and go there when it opens.
  const followPrimaryLink = useCallback((event: ReactMouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!(event.target instanceof Element) || !event.target.closest(`a[href="${PRIMARY_HASH}"]`)) return;
    event.preventDefault();
    if (window.location.hash !== PRIMARY_HASH) window.history.pushState(null, "", PRIMARY_HASH);
    skipLoader();
  }, [skipLoader]);
  // The targets of the menu stand before the header in the document. From a chosen section the next Tab goes into the
  // stage that is shown there; a stage without a control keeps the browser's own order.
  const tabIntoStage = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-section-target]")) return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(
      '[data-experience-stage][data-active="true"] :is(a[href], button)',
    )].filter((element) => element.tabIndex >= 0 && !element.closest("[inert]"));
    // A control that is not drawn at this width takes no focus: then the next one, or the browser's own order.
    for (const control of controls) {
      control.focus({ preventScroll: true });
      if (document.activeElement !== control) continue;
      event.preventDefault();
      return;
    }
  };
  // Shift+Tab from the page below: that page still covers the opening, and the browser does not scroll to something
  // that is fixed in the window. So the opening is shown to its end.
  const showCovered = (target: HTMLElement) => {
    if (!timelineEnabled || target === rootRef.current || !target.matches(":focus-visible")) return;
    const covered = window.innerHeight - rootRef.current!.getBoundingClientRect().bottom;
    if (covered > 1) window.scrollBy({ top: -covered, behavior: "instant" });
  };
  // The element that has the keyboard focus. React is silent while it replaces a tree, so a removed element stays here.
  const focused = useRef<HTMLElement | null>(null);
  const timelineEnabled =
    mounted &&
    !forceStatic &&
    !mobileStatic &&
    !reducedMotion &&
    !compactViewport &&
    webgl === "available" &&
    !canvasFailed;
  // The new language opens with the card again: its header can take the focus back only when the card is gone.
  useEffect(() => {
    if (!mounted || loaderVisible || webgl === "checking") return;
    // Not at once: the first state after mounting has no card yet, the next one brings it and takes this back.
    const frame = requestAnimationFrame(() => returnToLanguageList(rootRef.current?.querySelector<HTMLSelectElement>("header label select")));
    return () => cancelAnimationFrame(frame);
  }, [loaderVisible, mounted, webgl]);
  const { progress, capture, scrollRange } = useExperienceProgress(timelineEnabled, journeyReturn.current !== null || turned.current);
  // While the opening card covers the window, the rest of the page is covered too: no Tab goes there, only to the page's skip link and
  // to the measurement question, which lies above the card. Set on the
  // elements themselves, not through React, so no other component is rendered again for it.
  const cardShown = mounted && loaderVisible && timelineEnabled && !capture.enabled;
  useEffect(() => {
    if (!cardShown) return;
    const covered: HTMLElement[] = [];
    for (let node: Element | null = rootRef.current; node && node !== document.body; node = node.parentElement) {
      for (const next of node.parentElement?.children ?? []) {
        if (next === node || !(next instanceof HTMLElement) || next.matches(".skip-link, [data-measurement-panel]") || next.hasAttribute("inert") || next.contains(document.activeElement)) continue;
        if (!next.matches(CONTROLS) && !next.querySelector(CONTROLS)) continue;
        next.setAttribute("inert", "");
        covered.push(next);
      }
    }
    return () => covered.forEach((element) => element.removeAttribute("inert"));
  }, [cardShown]);
  // Desktop wheel only; the opening card locks scrolling until it leaves.
  useSmoothScroll(timelineEnabled && !capture.enabled && !loaderVisible && !mobile);
  // Native anchors use document pixels; the timeline uses the scrollable range.
  // Land at the first card's center, after both entry fades have completed.
  const firstProductCenter = STAGES.portfolio[0] +
    (STAGES.portfolio[1] - STAGES.portfolio[0]) / (2 * Math.max(1, products.length));

  // Start with the first proof card fully exposed, rather than skipping
  // cards by measuring a percentage of the taller journey element.
  const proofCount = Math.max(1, products.filter((product) => product.claims.length > 0).length);
  const firstProofCenter = STAGES.proof[0] +
    (STAGES.proof[1] - STAGES.proof[0]) / (2 * proofCount);
  const missionCenter = (STAGES.mission[0] + STAGES.mission[1]) / 2;

  // Focus survives each change of tree (server hero, journey, linear document, card): same link, else the journey root.
  useLayoutEffect(() => {
    const lost = focused.current;
    if (!lost || lost.isConnected) return;
    focused.current = null;
    if (!lost.closest('[data-experience-stage="hero"], #experience-hero, [data-yula-loader]')) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const href = lost.closest("a")?.getAttribute("href");
    const heroLinks = rootRef.current?.querySelectorAll<HTMLElement>('[data-experience-stage="hero"] a, [data-yula-static] #experience-hero a');
    const same = href ? Array.from(heroLinks ?? []).find((link) => link.getAttribute("href") === href) : undefined;
    (same ?? rootRef.current)?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    // A link focused before hydration never sent React a focus event.
    const active = document.activeElement;
    // The main link was tapped before hydration: no full card in front of the section it leads to.
    if (window.location.hash === PRIMARY_HASH) loaderSkipRef.current = true;
    if (active instanceof HTMLElement && active !== rootRef.current && rootRef.current?.contains(active)) focused.current = active;
  }, []);

  useLayoutEffect(() => {
    journeyReturn.current = capture.enabled ? null : readJourneyReturn();
    if (journeyReturn.current) {
      setLoaderVisible(false);
      setLoaderProgress(1);
    }
    // YL-041: PageWithout3d.tsx has already opened the linear document. Keep its answer: no card, no pin to the top.
    if (!capture.enabled && rootRef.current?.dataset.firstView === "none") {
      openedWithout3d.current = true;
      setWebgl("unavailable");
      setLoaderVisible(false);
      setLoaderProgress(1);
      const saved = readLinearScroll();
      if (saved > 0 && window.scrollY === 0) window.scrollTo({ top: saved, behavior: "instant" });
    }
    setMounted(true);
  }, [capture.enabled]);

  useEffect(() => {
    canvasReadyRef.current = canvasReady;
  }, [canvasReady]);

  // The WebGL probe is skipped while the mobile static default is active; the
  // opt-in handler runs it in the same batch as the state change instead.
  const probeCapabilities = useCallback(() => {
    const capabilities = detectExperienceCapabilities();
    const allowSoftwareCapture = capture.enabled && capabilities.available;
    return {
      webgl: (sceneHostAvailable && capabilities.available && (!capabilities.software || allowSoftwareCapture)
        ? "available"
        : "unavailable") as WebGLState,
      tier: capture.tier ?? capabilities.tier,
    };
  }, [capture.enabled, capture.tier, sceneHostAvailable]);

  useEffect(() => {
    if (mobileStatic || openedWithout3d.current) return;
    const probed = probeCapabilities();
    setWebgl(probed.webgl);
    setTier(probed.tier);
  }, [mobileStatic, probeCapabilities]);

  useEffect(() => {
    // Mobile static default: three.js is not fetched until the visitor opts in.
    if (!mounted || mobileStatic || webgl !== "available" || sceneRequested) return;
    // Capture frames and history returns have no card to load behind.
    if (capture.enabled || !loaderVisible) {
      setSceneRequested(true);
      return;
    }
    // Start WebGL behind the first painted frame of the black loader on both desktop and mobile
    // so shader compilation finishes well before the 2-6 s transition window (W8 T8, T9).
    let timer: number | null = null;
    const raf = window.requestAnimationFrame(() => {
      const delay = window.matchMedia(MOBILE_SCENE_QUERY).matches ? Math.max(40, PHONE_SCENE_DELAY_MS) : 40;
      timer = window.setTimeout(() => setSceneRequested(true), delay);
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [capture.enabled, loaderVisible, mobileStatic, mounted, sceneRequested, webgl]);

  useEffect(() => {
    return () => {
      const controller = audio.current;
      audio.current = null;
      if (controller) void controller.dispose();
    };
  }, []);

  useEffect(() => {
    // Remember where the linear document was scrolled to: a soft navigation away (a product link)
    // unmounts the journey with the DOM already gone and without a pagehide, so track it while it is shown.
    const href = window.location.href;
    let y = 0;
    const track = () => {
      // Navigation resets the scroll before the unmount: ignore events once the URL has moved on.
      if (window.location.href !== href) return;
      const linear = document.querySelector<HTMLElement>("[data-yula-static]");
      if (linear && linear.style.display !== "none") y = window.scrollY;
    };
    const save = () => {
      if (y > 0) writeLinearScroll(y, href);
    };
    window.addEventListener("scroll", track, { passive: true });
    // A plain link leaves with a real page load: only pagehide runs then.
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("scroll", track);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);

  useEffect(() => {
    // The static phone path has no opening card: no scroll lock, no reset to
    // the top, so native hash deep links and Back restoration keep working.
    if (!mounted || mobileStatic || capture.enabled || !loaderVisible || journeyReturn.current) return;

    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const previousOverscroll = root.style.overscrollBehavior;
    const previousRestoration = window.history.scrollRestoration;
    const resetOpeningScroll = () => window.scrollTo(0, 0);
    // Where the browser restored the page before the opening pinned it (Back navigation).
    const restoredScroll = Math.max(window.scrollY, readLinearScroll());

    window.history.scrollRestoration = "manual";
    root.style.overflow = "hidden";
    root.style.overscrollBehavior = "none";
    resetOpeningScroll();
    window.addEventListener("pageshow", resetOpeningScroll);

    return () => {
      window.removeEventListener("pageshow", resetOpeningScroll);
      root.style.overflow = previousOverflow;
      root.style.overscrollBehavior = previousOverscroll;
      window.history.scrollRestoration = previousRestoration;
      // The opening pins the page to the top; a deep link such as
      // `/#scene-3-products` is honoured once the opening card leaves. Only
      // the seven known ASCII ids qualify (no decoding, so a malformed hash
      // cannot throw), and this runs after the page is scrollable again.
      const sceneId = homeSceneIdFromHash(window.location.hash);
      const target = sceneId ? document.getElementById(sceneId) : null;
      if (target) {
        requestAnimationFrame(() => target.scrollIntoView({ block: "start", behavior: "instant" }));
        return;
      }
      // W1D K8: without WebGL the phone lands on the linear document once the card leaves; honour an
      // `#experience-*` deep link into it, or the position the browser restored on Back. YL-041d: in the 3D journey
      // the same address lands on the section's anchor, which is where a tap on the card's main link leads.
      const linearMatch = /^#experience-[a-z0-9-]+$/.exec(window.location.hash);
      const linearTarget = linearMatch
        ? document.querySelector<HTMLElement>(`[data-yula-experience] ${linearMatch[0]}`)
        : null;
      if (linearTarget) {
        requestAnimationFrame(() => {
          linearTarget.scrollIntoView({ block: "start", behavior: "instant" });
          // The followed link leaves with the hero; its focus goes to the section it names.
          if (document.activeElement?.getAttribute("href") === linearMatch![0]) linearTarget.focus({ preventScroll: true });
        });
      } else if (restoredScroll > 0 && document.querySelector("[data-yula-static]")) {
        // The linear document is only just shown: keep asking until it is tall enough to reach the spot.
        let tries = 0;
        const restore = () => {
          window.scrollTo(0, restoredScroll);
          tries += 1;
          if (Math.abs(window.scrollY - restoredScroll) > 2 && tries < 40) requestAnimationFrame(restore);
        };
        requestAnimationFrame(restore);
      }
    };
  }, [capture.enabled, loaderVisible, mobileStatic, mounted]);

  useEffect(() => {
    if (!mounted) return;

    if (
      reducedMotion ||
      compactViewport ||
      mobileStatic ||
      forceStatic ||
      webgl !== "available" ||
      canvasFailed
    ) {
      if (compactViewport) turned.current ||= cardOver.current;
      else cardTime.current = 0;
      setLoaderVisible(false);
      setLoaderProgress(1);
      return;
    }

    if (!capture.enabled && (journeyReturn.current || turned.current)) {
      setLoaderVisible(false);
      setLoaderProgress(1);
      return;
    }

    if (capture.enabled) {
      setLoaderVisible(capture.loader);
      setLoaderProgress(capture.loader ? capture.loaderProgress : 1);
      return;
    }

    let animationFrame = 0;
    let previousTimestamp: number | null = null;
    let visibleElapsed = cardTime.current;
    // Real visible time; "skip intro" never shortens the canvas time-out.
    let realElapsed = 0;
    let exitStartedAt: number | null = null;
    setLoaderVisible(true);
    setLoaderProgress(0);

    const tick = (now: number) => {
      const frameDelta = resolveVisibleFrameDelta(
        now,
        previousTimestamp,
        document.visibilityState,
      );
      visibleElapsed += frameDelta;
      realElapsed += frameDelta;
      cardTime.current = visibleElapsed;
      if (loaderSkipRef.current) {
        // "Skip intro" only completes the drawing phase; the hold, the exit
        // and the scene hand-off below run exactly as without it.
        visibleElapsed = Math.max(visibleElapsed, LOADER_DRAW_DURATION_MS);
      }
      previousTimestamp = now;
      const elapsed = visibleElapsed;
      const drawProgress = Math.min(
        1,
        elapsed / LOADER_DRAW_DURATION_MS,
      );
      let next = drawProgress * LOADER_HOLD_PROGRESS;

      if (
        drawProgress >= 1 &&
        !canvasReadyRef.current &&
        realElapsed >= LOADER_CANVAS_TIMEOUT_MS
      ) {
        // A broken or exceptionally slow GPU must never turn the opening into
        // an interaction gate. Fall back to the complete linear document.
        setLoaderProgress(1);
        setLoaderVisible(false);
        setCanvasFailed(true);
        return;
      }

      if (drawProgress >= 1 && canvasReadyRef.current) {
        exitStartedAt ??= elapsed;
        const exitProgress = Math.min(
          1,
          Math.max(0, (elapsed - exitStartedAt) / LOADER_EXIT_DURATION_MS),
        );
        next = LOADER_HOLD_PROGRESS + exitProgress * (1 - LOADER_HOLD_PROGRESS);
      }

      setLoaderProgress(next);
      if (next < 1) {
        animationFrame = requestAnimationFrame(tick);
        return;
      }

      cardTime.current = 0;
      cardOver.current = true;
      setLoaderVisible(false);
    };

    animationFrame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animationFrame);
  }, [
    canvasFailed,
    compactViewport,
    capture.enabled,
    capture.loader,
    capture.loaderProgress,
    forceStatic,
    mobileStatic,
    mounted,
    reducedMotion,
    webgl,
  ]);

  useLayoutEffect(() => {
    if (!timelineEnabled || !journeyReturn.current || returnRestored.current) return;
    returnRestored.current = true;
    // The immersive document must have its final height before restoration.
    const savedY = journeyReturn.current.scrollY;
    window.scrollTo({ top: savedY, behavior: "instant" });
    const frame = requestAnimationFrame(() => window.scrollTo({ top: savedY, behavior: "instant" }));
    return () => cancelAnimationFrame(frame);
  }, [timelineEnabled]);

  useEffect(() => {
    if (!timelineEnabled || capture.enabled || loaderVisible) return;
    const pathname = window.location.pathname;
    let pending = 0;
    let activeEntryId: string | null = null;
    const remember = (persist = true) => {
      if (window.location.pathname !== pathname) return;
      const previous = window.history.state?.[JOURNEY_HISTORY_KEY] as JourneyHistory | undefined;
      const hasEntry = previous?.pathname === pathname && typeof previous.entryId === "string";
      const entryId = hasEntry ? previous.entryId : `${performance.timeOrigin}:${++journeyEntrySequence}`;
      const saved: JourneyHistory = {
        pathname,
        scrollY: window.scrollY,
        documentStartedAt: performance.timeOrigin,
        entryId,
      };
      activeEntryId = entryId;
      latestJourneyPositions.set(entryId, saved.scrollY);
      if (latestJourneyPositions.size > 64) {
        latestJourneyPositions.delete(latestJourneyPositions.keys().next().value!);
      }
      if (persist || !hasEntry) {
        window.history.replaceState({ ...window.history.state, [JOURNEY_HISTORY_KEY]: saved }, "");
      }
    };
    const onScroll = () => {
      remember(false);
      clearTimeout(pending);
      pending = window.setTimeout(() => remember(), 120);
    };
    const onLeave = () => remember();
    const onBeforeNavigate = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType !== "traverse" ||
          window.location.pathname !== pathname) return;
      // The Navigation API fires before traversal changes persisted scroll.
      // popstate can be too late to read the outgoing document position.
      // Snapshot only; never mutate or intercept the browser's navigation.
      if (activeEntryId) latestJourneyPositions.set(activeEntryId, window.scrollY);
    };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    remember();
    window.addEventListener("scroll", onScroll, { passive: true });
    // Capture before a Link pushes the destination's history entry.
    document.addEventListener("click", onLeave, true);
    window.addEventListener("pagehide", onLeave);
    navigation?.addEventListener("navigate", onBeforeNavigate);
    return () => {
      clearTimeout(pending);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("click", onLeave, true);
      window.removeEventListener("pagehide", onLeave);
      navigation?.removeEventListener("navigate", onBeforeNavigate);
    };
  }, [capture.enabled, loaderVisible, timelineEnabled]);

  const toggleSound = useCallback(async () => {
    const controller = audio.current ?? createAmbientAudio();
    audio.current = controller;

    if (controller.isEnabled()) {
      await controller.setEnabled(false);
    } else {
      // enable() is deliberately invoked from this gesture handler; it is
      // the only operation allowed to construct an AudioContext.
      await controller.enable();
    }
    setSoundEnabled(controller.isEnabled());
  }, []);

  const handleTierChange = useCallback(
    (nextTier: QualityTier) => {
      if (capture.enabled && capture.tier) return;
      setTier((currentTier) =>
        TIER_ORDER[nextTier] >= TIER_ORDER[currentTier] ? nextTier : currentTier,
      );
    },
    [capture.enabled, capture.tier],
  );

  const handleCanvasReady = useCallback(() => setCanvasReady(true), []);
  const handleCanvasFailure = useCallback(() => setCanvasFailed(true), []);

  // Keep the server and first hydration frame identical. Capture parameters
  // take effect immediately after mount, avoiding a mismatched active panel.
  const renderedProgress = mounted ? progress : 0;
  const mode: ExperienceMode = mobile ? "mobile" : "desktop";
  const wallTitles = useMemo(
    () => ({
      works: copy.instruments.works.toLocaleUpperCase(copy.locale),
      service: copy.instruments.wallService.toLocaleUpperCase(copy.locale),
    }),
    [copy.instruments.works, copy.instruments.wallService, copy.locale],
  );
  const frame = useMemo(
    () => applyExperienceTheme(evaluateTimeline(renderedProgress, mode), theme.resolved),
    [mode, renderedProgress, theme.resolved],
  );

  // Stage-entry cue, like the reference's section sounds: only while the
  // visitor has sound on, never in capture mode, never on the first frame.
  const cueStage = useRef<ExperienceStage | null>(null);
  useEffect(() => {
    const previous = cueStage.current;
    cueStage.current = frame.stage;
    if (!previous || previous === frame.stage || !soundEnabled || capture.enabled) return;
    audio.current?.cue(STAGE_ORDER.indexOf(frame.stage));
  }, [frame.stage, soundEnabled, capture.enabled]);
  // Only the stage that is shown is in the accessibility tree: say its name once the visitor has come to rest in it.
  const [spokenStage, setSpokenStage] = useState("");
  const heardStage = useRef<ExperienceStage | null>(null);
  /** The stage a menu choice led to: the target says its own name when it takes the focus. */
  const chosenStage = useRef<ExperienceStage | null>(null);
  const stageLabel = STAGE_LABEL[frame.stage];
  const stageName = stageLabel ? copy.instruments[stageLabel] : products.find(({ slug }) => slug === "lifeos")?.name ?? "";
  useEffect(() => {
    if (!timelineEnabled || capture.enabled || loaderVisible) {
      heardStage.current = null;
      return;
    }
    heardStage.current ??= frame.stage;
    if (heardStage.current === frame.stage) return;
    const timer = window.setTimeout(() => {
      heardStage.current = frame.stage;
      setSpokenStage(chosenStage.current === frame.stage ? "" : stageName);
      chosenStage.current = null;
    }, STAGE_REST_MS);
    return () => window.clearTimeout(timer);
  }, [capture.enabled, frame.stage, loaderVisible, stageName, timelineEnabled]);
  const activeProduct = products[frame.productIndex] ?? products[0];
  useLayoutEffect(() => {
    if (!forceStatic || !linearTarget.current) return;
    const target = document.getElementById(linearTarget.current);
    linearTarget.current = null;
    // The linear document has different geometry. Keep the visitor on the
    // same content and transfer focus before the old scroll can be clamped.
    target?.scrollIntoView({ block: "start", behavior: "instant" });
    target?.focus({ preventScroll: true });
  }, [forceStatic]);

  // Opt-in: mobile visitors (and anyone who returned to the linear view) ask
  // for the journey. Capability guards (WebGL2, software renderer, reduced
  // motion, quality tier) still decide whether it can run.
  const open3d = () => {
    // One batch: probe, opening card and mode switch land in the same commit,
    // so there is no frame with the journey tree but no card (or a blank page).
    const probed = probeCapabilities();
    turned.current = false;
    cardOver.current = false;
    cardTime.current = 0;
    setWebgl(probed.webgl);
    setTier(probed.tier);
    if (probed.webgl === "available" && !reducedMotion && !compactViewport) {
      setLoaderVisible(true);
      setLoaderProgress(0);
    }
    focusAfterOpen.current = true;
    setOpen3dTried(true);
    setForceStatic(false);
    setMobile3d(true);
  };
  const open3dFailed = open3dTried && (webgl === "unavailable" || canvasFailed);
  // Focus must not fall to <body> when the button's tree is replaced: land on
  // the failure message, or on the journey root (tabIndex -1).
  useEffect(() => {
    if (!focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    const target = open3dFailed ? document.getElementById("open3d-failed") : rootRef.current;
    target?.focus({ preventScroll: true });
  }, [open3dTried, open3dFailed]);
  const open3dAnnouncement = !open3dTried
    ? ""
    : open3dFailed
      ? copy.ui.open3dFailed
      : canvasReady ? copy.ui.open3dOpened : "";
  const showLinearView = () => {
    linearTarget.current = frame.stage === "portfolio" && activeProduct
      ? `experience-product-${activeProduct.slug}`
      : frame.stage === "mission" || frame.stage === "crossing"
        ? "experience-manifesto"
        : `experience-${frame.stage}`;
    setForceStatic(true);
  };
  // Server markup is the complete linear document. Hydration may promote it
  // to WebGL, but no-JS users and the first accessibility tree keep every
  // product, proof item and trust link discoverable.
  const useStatic =
    !mounted ||
    forceStatic ||
    reducedMotion ||
    compactViewport ||
    mobileStatic ||
    webgl === "unavailable" ||
    canvasFailed;
  const fallbackActive = !reducedMotion && (webgl === "unavailable" || canvasFailed);
  // The renderer itself lives in the locale layout (SceneHost) so it survives
  // route changes; the journey only tells it what to show.
  const sceneSession = useId();
  // W8-3: the opening starts while the loader's last fade is still on screen, so the empty-scene gap
  // between the loader and the first lens frame closes (the lens needs ~0.35 s to show).
  const sceneOpened = capture.enabled ? !capture.loader : !loaderVisible || loaderProgress >= LOADER_OPEN_PROGRESS;
  const openingStage =
    !mounted || capture.enabled || journeyReturn.current !== null || turned.current || useStatic
      ? "settled"
      : loaderVisible
        ? "loading"
        : "entering";
  const sceneJourney = useMemo<SceneJourney>(() => ({
    session: sceneSession,
    requested: webgl === "available" && theme.ready && sceneRequested,
    // Before mount the server's linear document is shown, but nothing has
    // chosen it yet: keep a scene that is already live instead of dropping it.
    visible: !mounted || !useStatic,
    sceneOpened,
    progress: renderedProgress,
    glyphRotation,
    products,
    wallTitles,
    mode,
    tier,
    onReady: handleCanvasReady,
    onContextLost: handleCanvasFailure,
    onTierChange: handleTierChange,
  }), [
    glyphRotation, handleCanvasFailure, handleCanvasReady, handleTierChange, mode,
    mounted, products, renderedProgress, sceneOpened, sceneRequested, sceneSession, theme.ready, tier,
    useStatic, wallTitles, webgl,
  ]);
  useSceneJourney(sceneJourney);
  const firstView = !mounted ? "server" : loaderVisible && !useStatic && !capture.enabled ? "card" : undefined;
  const experienceReady =
    mounted && (useStatic || canvasReady || (capture.enabled && capture.loader));

  return (
    <div
      className={`${styles.journey} ${useStatic ? styles.staticJourney : ""}`}
      ref={rootRef}
      tabIndex={-1}
      onFocus={(event) => {
        focused.current = event.target;
        const lies = TARGET_STAGE[event.target.id];
        if (lies && lies !== heardStage.current) chosenStage.current = lies;
        showCovered(event.target);
        if (openingStage === "entering" && event.target.matches("header *, [data-yula-glyph-control]") && event.target.matches(":focus-visible")) setControlsShown(true);
      }}
      onBlur={() => { focused.current = null; }}
      onKeyDown={tabIntoStage}
      data-yula-experience="true"
      data-first-view={firstView}
      data-experience-mounted={mounted ? "true" : "false"}
      data-experience-ready={experienceReady ? "true" : "false"}
      data-stage={frame.stage}
      data-active-product={activeProduct?.slug ?? "none"}
      data-white-mix={frame.world.whiteMix.toFixed(3)}
      data-tier={tier}
      data-loader-visible={loaderVisible ? "true" : "false"}
      data-opening-stage={openingStage}
      data-controls-shown={controlsShown ? "true" : undefined}
      data-experience-fallback={fallbackActive ? "true" : undefined}
      data-mobile-static-default={MOBILE_STATIC_DEFAULT ? "true" : undefined}
      data-mobile-3d={mobile3d ? "true" : undefined}
      data-mobile-latched={mounted && latchedMobile ? "true" : undefined}
      suppressHydrationWarning
    >
      <div
        className={styles.srOnly}
        aria-live="polite"
        aria-atomic="true"
        data-open3d-status="true"
      >
        {open3dAnnouncement}
      </div>
      <div className={styles.srOnly} aria-live="polite" aria-atomic="true" data-stage-status="true">
        {spokenStage}
      </div>
      <noscript>
        <style>{
          `[data-yula-loader="true"]{display:none!important}` +
          `[data-yula-static="true"]{display:block!important}` +
          `[data-sound-control="true"]{display:none!important}`
        }</style>
      </noscript>
      {firstView ? <style dangerouslySetInnerHTML={{ __html: FIRST_VIEW_CSS }} /> : null}
      {useStatic ? (
        <div data-yula-static="true">
          <StaticExperience
            copy={copy}
            products={products}
            soundEnabled={soundEnabled}
            onSoundToggle={() => void toggleSound()}
            onOpen3d={
              MOBILE_STATIC_DEFAULT && !reducedMotion && !compactViewport &&
              (!mounted || mobileStatic || (forceStatic && latchedMobile) || open3dFailed)
                ? open3d
                : undefined
            }
            open3dFailed={open3dFailed}
          />
        </div>
      ) : (
        <>
          <span id="experience-hero" className={styles.scrollAnchor} style={{ top: 0 }} />
          {/* The menu's targets take the keyboard focus; the scene has no content here, so each says its section's name. */}
          <span id="experience-portfolio" tabIndex={-1} data-section-target="" role="group" aria-label={copy.navigation.projects} className={styles.scrollAnchor} style={{ outline: "none", top: capture.enabled ? "8.5%" : scrollRange * scrollProgressForTimeline(firstProductCenter, mobile ? "mobile" : "desktop") }} />
          <span id="experience-proof" tabIndex={-1} data-section-target="" role="group" aria-label={copy.navigation.transparency} className={styles.scrollAnchor} style={{ outline: "none", top: scrollRange * scrollProgressForTimeline(firstProofCenter, mobile ? "mobile" : "desktop") }} />
          <span id="experience-manifesto" tabIndex={-1} data-section-target="" role="group" aria-label={copy.navigation.manifesto} className={styles.scrollAnchor} style={{ outline: "none", top: scrollRange * scrollProgressForTimeline(missionCenter, mobile ? "mobile" : "desktop") }} />

          <div
            className={styles.viewport}
            aria-hidden={(loaderVisible && firstView !== "card") || undefined}
            inert={loaderVisible && firstView !== "card"}
            onClickCapture={firstView === "card" ? followPrimaryLink : undefined}
          >
            <ExperienceOverlay
              copy={copy}
              products={products}
              frame={frame}
              tier={tier}
              glyphRotation={glyphRotation}
              onGlyphRotate={setGlyphRotation}
              soundEnabled={soundEnabled}
              onSoundToggle={() => void toggleSound()}
              onLinearView={showLinearView}
              emblem={(
                <>
                  {frame.stage === "hero" && frame.overlay.hero > 0.6 ? (
                    <GlyphControl label={copy.ui.glyphLabel} help={copy.ui.glyphHelp} rotation={glyphRotation} onChange={setGlyphRotation} />
                  ) : null}
                  {frame.stage === "hero" && frame.overlay.hero > 0.6 && glyphRotation.some((value) => Math.abs(value) > 0.001) ? (
                    // Like the reference's "reset quaternion": once the visitor has
                    // turned the glass, one press returns it to its resting pose.
                    <button
                      type="button"
                      className={styles.glyphReset}
                      data-yula-glyph-reset="true"
                      onClick={() => {
                        // This button leaves the page with the reset: the focus goes to the emblem.
                        rootRef.current?.querySelector<HTMLElement>("[data-yula-glyph-control]")?.focus({ preventScroll: true });
                        setGlyphRotation([0, 0, 0]);
                      }}
                    >
                      <span aria-hidden="true">↺</span> {copy.instruments.reset}
                    </button>
                  ) : null}
                </>
              )}
            />
            {!capture.enabled && !loaderVisible ? (
              <SoundPrompt
                copy={{ prompt: copy.navigation.soundPrompt, on: copy.navigation.soundOn, skip: copy.navigation.soundSkip }}
                soundEnabled={soundEnabled}
                onSoundToggle={() => void toggleSound()}
              />
            ) : null}
          </div>

        </>
      )}
      {loaderVisible && !(mounted && useStatic) ? (
        <ExperienceLoader
          lines={copy.loader}
          tagline={copy.hero.title}
          progress={loaderProgress}
          onSkip={mounted && !capture.enabled ? skipLoader : undefined}
        />
      ) : null}
    </div>
  );
}

export default YulaExperience;
