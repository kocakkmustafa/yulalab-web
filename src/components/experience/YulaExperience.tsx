"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
import { applyExperienceTheme } from "./theme";

const STAGE_ORDER = Object.keys(STAGES) as ExperienceStage[];

type YulaExperienceProps = {
  products: ExperienceProduct[];
  copy: ExperienceCopy;
};

type WebGLState = "checking" | "available" | "unavailable";

const LINEAR_SCROLL_KEY = "yula.linear-scroll.v1";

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
  const [dragging, setDragging] = useState(false);
  const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
  const stop = () => { drag.current = null; setDragging(false); };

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
        if (event.detail === 0 || !moved.current) onChange([rotation[0], clamp(rotation[1] + 0.12, 0.65), 0]);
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
      <span className={styles.glyphHint}>{label}</span>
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
  const compactViewport = useMediaQuery("(max-width: 767px) and (max-height: 600px)");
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
  const [glyphRotation, setGlyphRotation] = useState<Vec3>([0, 0, 0]);
  const [forceStatic, setForceStatic] = useState(false);
  const linearTarget = useRef<string | null>(null);
  const audio = useRef<AmbientAudioController | null>(null);
  const canvasReadyRef = useRef(false);
  const loaderSkipRef = useRef(false);
  const journeyReturn = useRef<JourneyHistory | null>(null);
  const returnRestored = useRef(false);
  const skipLoader = useCallback(() => {
    loaderSkipRef.current = true;
  }, []);
  const timelineEnabled =
    mounted &&
    !forceStatic &&
    !mobileStatic &&
    !reducedMotion &&
    !compactViewport &&
    webgl === "available" &&
    !canvasFailed;
  const { progress, capture, scrollRange } = useExperienceProgress(timelineEnabled, journeyReturn.current !== null);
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

  useLayoutEffect(() => {
    journeyReturn.current = capture.enabled ? null : readJourneyReturn();
    if (journeyReturn.current) {
      setLoaderVisible(false);
      setLoaderProgress(1);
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
    if (mobileStatic) return;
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
      // `#experience-*` deep link into it, or the position the browser restored on Back.
      const linearMatch = /^#experience-[a-z0-9-]+$/.exec(window.location.hash);
      const linearTarget = linearMatch
        ? document.querySelector<HTMLElement>(`[data-yula-static] ${linearMatch[0]}`)
        : null;
      if (linearTarget) {
        requestAnimationFrame(() => linearTarget.scrollIntoView({ block: "start", behavior: "instant" }));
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
      setLoaderVisible(false);
      setLoaderProgress(1);
      return;
    }

    if (!capture.enabled && journeyReturn.current) {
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
    let visibleElapsed = 0;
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
    !mounted || capture.enabled || journeyReturn.current !== null || useStatic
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
  const experienceReady =
    mounted && (useStatic || canvasReady || (capture.enabled && capture.loader));

  return (
    <div
      className={`${styles.journey} ${useStatic ? styles.staticJourney : ""}`}
      ref={rootRef}
      tabIndex={-1}
      data-yula-experience="true"
      data-experience-mounted={mounted ? "true" : "false"}
      data-experience-ready={experienceReady ? "true" : "false"}
      data-stage={frame.stage}
      data-active-product={activeProduct?.slug ?? "none"}
      data-white-mix={frame.world.whiteMix.toFixed(3)}
      data-tier={tier}
      data-loader-visible={loaderVisible ? "true" : "false"}
      data-opening-stage={openingStage}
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
      <noscript>
        <style>{
          `[data-yula-loader="true"]{display:none!important}` +
          `[data-yula-static="true"]{display:block!important}` +
          `[data-sound-control="true"]{display:none!important}`
        }</style>
      </noscript>
      {useStatic ? (
        <div
          data-yula-static="true"
          aria-hidden={mounted && loaderVisible && !mobileStatic ? "true" : undefined}
          inert={mounted && loaderVisible && !mobileStatic}
          style={loaderVisible ? { display: "none" } : undefined}
        >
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
          <span id="experience-portfolio" tabIndex={-1} role="group" aria-label={copy.navigation.projects} className={styles.scrollAnchor} style={{ outline: "none", top: capture.enabled ? "8.5%" : scrollRange * scrollProgressForTimeline(firstProductCenter, mobile ? "mobile" : "desktop") }} />
          <span id="experience-proof" tabIndex={-1} role="group" aria-label={copy.navigation.transparency} className={styles.scrollAnchor} style={{ outline: "none", top: scrollRange * scrollProgressForTimeline(firstProofCenter, mobile ? "mobile" : "desktop") }} />
          <span id="experience-manifesto" tabIndex={-1} role="group" aria-label={copy.navigation.manifesto} className={styles.scrollAnchor} style={{ outline: "none", top: scrollRange * scrollProgressForTimeline(missionCenter, mobile ? "mobile" : "desktop") }} />

          <div
            className={styles.viewport}
            aria-hidden={loaderVisible || undefined}
            inert={loaderVisible}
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
            />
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
                onClick={() => setGlyphRotation([0, 0, 0])}
              >
                <span aria-hidden="true">↺</span> {copy.instruments.reset}
              </button>
            ) : null}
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
      {loaderVisible && !(mounted && mobileStatic) ? (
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
