import type { TimelineFrame } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { segmentProgress, smoothstep } from "./timeline";

export const WORLD_DARK_COLOR = "#000000";
export const WORLD_LIGHT_COLOR = "#e6eef0";

/** Keep narrative geometry/timing intact while honoring the chosen surface. */
export function applyExperienceTheme(frame: TimelineFrame, theme: ResolvedTheme): TimelineFrame {
  return { ...frame, world: { ...frame.world, themeMix: theme === "light" ? 1 : 0 } };
}

// The renderer keeps its spatial background transition continuous. Text must
// not follow the same interpolation curve: near the midpoint foreground and
// background would converge. This switch sits where the interpolated surface
// luminance is approximately 0.18, so pure white immediately before it and
// pure black immediately after it both retain at least WCAG AA contrast.
export const THEME_CONTRAST_SWITCH = 0.216;

export type ExperiencePalette = {
  foreground: "#000000" | "#ffffff";
  muted: "#000000" | "#ffffff";
  line: "#000000" | "#ffffff";
  surface: "dark" | "light";
};

export function resolveExperiencePalette(themeMix: number): ExperiencePalette {
  const lightSurface = Number.isFinite(themeMix) && themeMix >= THEME_CONTRAST_SWITCH;
  const polarity = lightSurface ? "#000000" : "#ffffff";

  return {
    foreground: polarity,
    muted: polarity,
    line: polarity,
    surface: lightSurface ? "light" : "dark",
  };
}

/** On the way back from the light room to the dark one the ground is darker at the same mix than on the way in. */
export const RETURN_CONTRAST_SWITCH = 0.55;

/**
 * What the overlay's text really stands on. In the light theme that is not always a light room: the product wall is
 * nearly black in both themes, and the product section before the closing is a dark picture.
 */
export function resolveOverlaySurface(frame: TimelineFrame): ExperiencePalette["surface"] {
  const { themeMix, whiteMix, worksBackdropMix } = frame.world;
  if (frame.stage === "stella" || worksBackdropMix >= 0.78) return "dark";
  if (themeMix >= THEME_CONTRAST_SWITCH) return "light";
  if (frame.stage === "vision" && frame.progress > 0.788) return whiteMix >= RETURN_CONTRAST_SWITCH ? "light" : "dark";
  return resolveExperiencePalette(whiteMix).surface;
}

// Section light for the LED wall, as linear RGB multipliers. The room leaves
// the gallery in petrol and turns night blue just before the white blade, so
// the light change announces the crossing. Text is drawn over darker panels
// than with white light, so the contrast switch above still holds.
export const WALL_TINTS = {
  neutral: [1, 1, 1],
  petrol: [1, 1, 1],
  night: [0.24, 0.42, 1],
} as const satisfies Record<string, readonly [number, number, number]>;

export function resolveWallTint(progress: number): [number, number, number] {
  const petrol = smoothstep(segmentProgress(progress, 0.46, 0.51))
    * (1 - smoothstep(segmentProgress(progress, 0.53, 0.57)));
  const night = smoothstep(segmentProgress(progress, 0.53, 0.57))
    * (1 - smoothstep(segmentProgress(progress, 0.6, 0.66)));
  return [0, 1, 2].map((channel) => {
    const base = WALL_TINTS.neutral[channel] + (WALL_TINTS.petrol[channel] - WALL_TINTS.neutral[channel]) * petrol;
    return base + (WALL_TINTS.night[channel] - base) * night;
  }) as [number, number, number];
}

/**
 * Screen-space room light. Each set is a wide glow plus a narrow peak around
 * a centre (uv, origin bottom left) falling off to a dark edge; colours are
 * sRGB hex, spreads are squared-uv variances. Values come from the measured
 * ground light of the reference scenes (cell colours of the 4x3 grid).
 */
export type GroundSet = {
  edge: string; mid: string; peak: string;
  centre: [number, number, number, number];
  spread: [number, number, number, number];
};

export const GROUND_SETS = {
  hero: { edge: "#02010b", mid: "#130940", peak: "#7a4cd0", centre: [0.5, 0.5, 0.5, 0.5], spread: [0.08, 0.075, 0.05, 0.05] },
  portfolio: { edge: "#030203", mid: "#0a080b", peak: "#0d0a10", centre: [0.5, 0.55, 0.5, 0.55], spread: [0.05, 0.06, 0.05, 0.06] },
  proof: { edge: "#050505", mid: "#121310", peak: "#181a14", centre: [0.24, 0.5, 0.36, 0.5], spread: [0.16, 0.45, 0.034, 0.03] },
  night: { edge: "#000104", mid: "#031030", peak: "#041a3c", centre: [0.5, 0.5, 0.5, 0.5], spread: [0.12, 0.3, 0.06, 0.15] },
  closing: { edge: "#000000", mid: "#000203", peak: "#010305", centre: [0.5, 0.5, 0.5, 0.5], spread: [0.12, 0.3, 0.06, 0.15] },
  light: { edge: "#abb4b7", mid: "#e2ecef", peak: "#e2ecef", centre: [0.5, 0.5, 0.5, 0.5], spread: [0.67, 0.76, 0.2, 0.3] }, // W7 A1T7 Z15: back to the accepted deviation (one parameter cannot hold corner and radius)
} as const satisfies Record<string, GroundSet>;

export type GroundWeights = { hero: number; portfolio: number; proof: number; night: number; closing: number; light: number };

export function resolveGroundWeights(progress: number, themeMix: number): GroundWeights {
  const ss = (a: number, b: number) => smoothstep(segmentProgress(progress, a, b));
  const dark = 1 - themeMix;
  return {
    // W1D-F H1-f: the purple opening ground hands over to the grey/black portfolio ground as the first card arrives
    // (card at 0.085), not slowly after it.
    // W7 Z19 (founder decision "a"): no scroll-bound purple to grey hand-over; the opening ground runs until works_intro.
    hero: (1 - ss(0.078, 0.092)) * dark,
    portfolio: ss(0.078, 0.092) * (1 - ss(0.46, 0.52)) * dark,
    proof: ss(0.82, 0.84) * (1 - ss(0.88, 0.93)) * dark,
    night: ss(0.57, 0.62) * (1 - ss(0.69, 0.74)) * dark,
    closing: ss(0.90, 0.935) * dark,
    light: themeMix,
  };
}
