"use client";

import { PerformanceMonitor } from "@react-three/drei";
import {
  _roots,
  Canvas,
  events as createPointerEvents,
  reconciler,
  unmountComponentAtNode,
  useFrame,
  useThree,
} from "@react-three/fiber";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ACESFilmicToneMapping,
  PCFShadowMap,
  SRGBColorSpace,
} from "three";
import { downgradeTier, QUALITY } from "./quality";
import type {
  ExperienceMode,
  ExperienceProduct,
  QualityTier,
  Vec3,
} from "./types";
import { ExperienceWorld } from "./ExperienceWorld";
import { loadWordmarkSdf } from "./wordmark-sdf-load";
import type { WallTitles } from "./GridRoom";
import type { ResolvedTheme } from "@/lib/theme";

export type ExperienceCanvasProps = {
  displayTheme?: ResolvedTheme;
  products: ExperienceProduct[];
  glyphRotation?: Vec3;
  progress: number;
  mode: ExperienceMode;
  tier: QualityTier;
  onTierChange: (tier: QualityTier) => void;
  onReady: () => void;
  onContextLost: () => void;
  wallTitles?: WallTitles;
  sceneOpened?: boolean;
  /**
   * Content pages hold the scene as a still backdrop: after the warmup and
   * any camera travel (driven by `progress`), no ambient frames are drawn.
   */
  ambient?: boolean;
};

// Antialiasing is a WebGL context-creation option, so it is intentionally
// tier-independent. Keeping this object stable lets a quality downgrade update
// DPR/shadows without remounting the Canvas and reloading portfolio textures.
const IMMUTABLE_GL_OPTIONS = {
  alpha: false,
  antialias: false,
  logarithmicDepthBuffer: false,
  powerPreference: "high-performance" as const,
  outputColorSpace: SRGBColorSpace,
  toneMapping: ACESFilmicToneMapping,
};

/**
 * R3F's default pointer events (kept as-is, so listeners, passive flags and
 * target are unchanged), except for one case the library cannot survive.
 *
 * <Canvas> restarts its async `run()` (configure, then render) on every
 * re-render. When the host removes the canvas in the same turn (SceneHost
 * releases the renderer for the linear view), that stale `run()` still renders
 * the inner root again after `unmountComponentAtNode`; its Provider then calls
 * `connect(divRef.current)` with the already-null wrapper div and
 * `target.addEventListener` throws (events chunk: connect, then Provider's
 * layout effect). With no error boundary above Provider, React treats that as
 * an uncaught error and unmounts the whole orphan root (captureCommitPhaseError
 * -> root element null), which is what silently cleaned it up until now.
 *
 * A null target means exactly that stale root: the wrapper div is gone, so
 * nothing can ever receive events. Swallowing the throw alone would leave the
 * scene tree, its effects and loaders mounted on a removed canvas on every
 * back navigation, so the orphan is unmounted explicitly instead.
 *
 * Late stale run (> 500 ms after the live unmount): the library deletes its
 * `_roots` entry 500 ms after `unmountComponentAtNode`, so by then
 * `unmountComponentAtNode(canvas)` finds nothing and is a silent no-op. The
 * root fiber is therefore captured when this factory runs (inside `configure`,
 * after the renderer exists and after `createRoot` registered the root) and
 * released through the reconciler (the same `updateContainer(null, fiber)`
 * call `unmountComponentAtNode` makes). The library's disposal timer already
 * ran for that root, so nothing is disposed twice.
 *
 * Internal-API note: `_roots` and `reconciler` are public exports of
 * @react-three/fiber 9.7.0 (pinned exactly in package.json) but `_roots` is
 * undocumented. `tests/experience-canvas-events.test.tsx` pins the installed
 * version and exercises both paths against the real library, so a version
 * change turns that suite red instead of failing silently here.
 */
export const createGuardedPointerEvents: typeof createPointerEvents = (store) => {
  const events = createPointerEvents(store);
  const canvas = store.getState().gl.domElement;
  const fiber = _roots.get(canvas)?.fiber;
  return {
    ...events,
    connect: (target) => {
      if (!target) {
        const registered = _roots.has(canvas);
        unmountComponentAtNode(canvas);
        if (!registered && fiber) reconciler.updateContainer(null, fiber, null, () => undefined);
        return;
      }
      events.connect?.(target);
    },
  };
};

// PerformanceMonitor gets a bounded visible-frame warmup. Afterwards the
// reading scenes sleep; the hero and SERVICE keep the same owner awake for
// ambient motion only while visible. Reduced motion uses the static document.
const PERFORMANCE_WARMUP_SECONDS = 2.5;
const PORTFOLIO_MEDIA_ENTRY_PROGRESS = 0.065;
const TRANSMISSION_RESOLUTION_SCALE: Record<QualityTier, number> = {
  high: 0.5,
  medium: 0.35,
  low: 0.25,
};

type CanvasLifecycleProps = Pick<
  ExperienceCanvasProps,
  "mode" | "onReady" | "onContextLost" | "progress" | "tier" | "displayTheme"
> & { assetsSettled: boolean; ambient: boolean };

function CanvasLifecycle({
  ambient,
  displayTheme,
  assetsSettled,
  mode,
  onReady,
  onContextLost,
  progress,
  tier,
}: CanvasLifecycleProps) {
  const renderer = useThree((state) => state.gl);
  const invalidate = useThree((state) => state.invalidate);
  const readySent = useRef(false);
  const postAssetsFrameSeen = useRef(false);
  const visibleWarmupElapsed = useRef(0);
  const onReadyRef = useRef(onReady);
  const onContextLostRef = useRef(onContextLost);

  useEffect(() => {
    onReadyRef.current = onReady;
    onContextLostRef.current = onContextLost;
  }, [onContextLost, onReady]);

  useEffect(() => {
    const canvas = renderer.domElement;
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      onContextLostRef.current();
    };

    canvas.addEventListener("webglcontextlost", handleContextLost, false);
    return () => {
      canvas.removeEventListener("webglcontextlost", handleContextLost, false);
    };
  }, [renderer]);

  useEffect(() => {
    invalidate();
  }, [displayTheme, invalidate, mode, progress, tier]);

  useEffect(() => {
    const wakeVisibleCanvas = () => {
      if (document.visibilityState === "visible") invalidate();
    };

    document.addEventListener("visibilitychange", wakeVisibleCanvas);
    return () => {
      document.removeEventListener("visibilitychange", wakeVisibleCanvas);
    };
  }, [invalidate]);

  useEffect(() => {
    renderer.transmissionResolutionScale = TRANSMISSION_RESOLUTION_SCALE[tier];
    invalidate();
  }, [invalidate, renderer, tier]);

  useEffect(() => {
    postAssetsFrameSeen.current = false;
    if (assetsSettled) invalidate();
  }, [assetsSettled, invalidate]);

  useFrame((_state, delta) => {
    if (
      document.visibilityState === "visible"
      && (visibleWarmupElapsed.current < PERFORMANCE_WARMUP_SECONDS
        || (ambient && (progress < 0.065 || (progress > 0.785 && progress < 0.965))))
    ) {
      visibleWarmupElapsed.current += Math.min(1 / 15, Math.max(0, delta));
      invalidate();
    }

    if (!assetsSettled || readySent.current) return;
    if (!postAssetsFrameSeen.current) {
      postAssetsFrameSeen.current = true;
      invalidate();
      return;
    }
    readySent.current = true;
    onReadyRef.current();
  }, -100);

  return null;
}

export function ExperienceCanvas({
  ambient = true,
  displayTheme = "dark",
  glyphRotation,
  products,
  progress,
  mode,
  tier,
  onTierChange,
  onReady,
  onContextLost,
  wallTitles,
  sceneOpened = true,
}: ExperienceCanvasProps) {
  const quality = QUALITY[tier];
  const assetKey = products
    .flatMap((product) => product.screenshots.map((shot) => shot.path))
    .join("\u0000");
  const [assetState, setAssetState] = useState({
    key: "",
    settled: false,
  });
  // The hero deliberately requests no portfolio screenshots. Its readiness
  // therefore depends only on a committed WebGL frame; later capture points
  // still wait for every media asset that PortfolioField actually requests.
  const heroDefersPortfolioMedia = progress < PORTFOLIO_MEDIA_ENTRY_PROGRESS;
  // W8-62: the hero wordmark atlas is fetched at runtime; until it is in memory the wordmark is fully transparent,
  // so the scene must not report ready. A cold connection simply keeps the loader up (the loader's own canvas
  // timeout falls back to the document); two failed attempts take the same fallback instead of a wordmark-less hero.
  const [wordmarkSdf, setWordmarkSdf] = useState<"loading" | "ready" | "failed">("loading");
  const onContextLostRef = useRef(onContextLost);
  useEffect(() => {
    onContextLostRef.current = onContextLost;
  }, [onContextLost]);
  useEffect(() => {
    let active = true;
    void loadWordmarkSdf().then((bytes) => {
      if (!active) return;
      setWordmarkSdf(bytes ? "ready" : "failed");
      if (!bytes) onContextLostRef.current();
    });
    return () => {
      active = false;
    };
  }, []);
  const assetsSettled = wordmarkSdf === "ready"
    && (heroDefersPortfolioMedia || (assetState.key === assetKey && assetState.settled));

  const requestDowngrade = useCallback(() => {
    const nextTier = downgradeTier(tier);
    if (nextTier !== tier) onTierChange(nextTier);
  }, [onTierChange, tier]);

  const handleAssetsSettled = useCallback(() => {
    setAssetState((current) => {
      if (current.key === assetKey && current.settled) return current;
      return { key: assetKey, settled: true };
    });
  }, [assetKey]);

  return (
    <Canvas
      aria-hidden="true"
      tabIndex={-1}
      camera={{
        position: mode === "mobile" ? [0, 0.65, 13.8] : [0, 0.25, 11.5],
        fov: mode === "mobile" ? 52 : 39,
        near: 0.05,
        far: 130,
      }}
      dpr={quality.dpr}
      events={createGuardedPointerEvents}
      flat={false}
      frameloop="demand"
      gl={IMMUTABLE_GL_OPTIONS}
      legacy={false}
      onCreated={({ gl }) => {
        gl.outputColorSpace = SRGBColorSpace;
        gl.toneMapping = ACESFilmicToneMapping;
        gl.shadowMap.type = PCFShadowMap;
        gl.transmissionResolutionScale = TRANSMISSION_RESOLUTION_SCALE[tier];
      }}
      shadows={progress >= 0.085 ? quality.shadows : false}
      style={{ width: "100%", height: "100%", pointerEvents: "none" }}
    >
      <PerformanceMonitor
        bounds={(refreshRate) => [Math.min(45, refreshRate * 0.82), refreshRate]}
        flipflops={1}
        iterations={8}
        ms={250}
        onDecline={requestDowngrade}
        onFallback={requestDowngrade}
        threshold={0.7}
      >
        <CanvasLifecycle
          ambient={ambient}
          displayTheme={displayTheme}
          assetsSettled={assetsSettled}
          mode={mode}
          onContextLost={onContextLost}
          onReady={onReady}
          progress={progress}
          tier={tier}
        />
        <ExperienceWorld
          displayTheme={displayTheme}
          glyphRotation={glyphRotation}
          mode={mode}
          onAssetsSettled={handleAssetsSettled}
          products={products}
          wallTitles={wallTitles}
          progress={progress}
          tier={tier}
          sceneOpened={sceneOpened}
        />
      </PerformanceMonitor>
    </Canvas>
  );
}

export default ExperienceCanvas;
