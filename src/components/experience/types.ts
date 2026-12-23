import type { EvidenceKind, Locale } from "@/lib/types";
export type ExperienceMode = "desktop" | "mobile";
export type QualityTier = "high" | "medium" | "low";
export type ExperienceStage =
  | "hero"
  | "portfolio"
  | "proof"
  | "crossing"
  | "mission"
  | "vision"
  | "values"
  | "stella"
  | "closing";

export type Vec3 = readonly [number, number, number];

export type CameraPose = {
  position: Vec3;
  target: Vec3;
  fov: number;
};

export type CameraKey = CameraPose & {
  progress: number;
};

export type TimelineFrame = {
  progress: number;
  stage: ExperienceStage;
  stageProgress: number;
  productFloat: number;
  productIndex: number;
  productProgress: number;
  proofFloat: number;
  proofIndex: number;
  proofProgress: number;
  valueFloat: number;
  valueIndex: number;
  valueProgress: number;
  camera: CameraPose;
  glyph: {
    position: Vec3;
    rotation: Vec3;
    scale: number;
    glassMix: number;
    outlineMix: number;
  };
  world: {
    whiteMix: number;
    themeMix: number;
    bladeProgress: number;
    roomOpacity: number;
    wordmarkOpacity: number;
    proofMorph: number;
    closingDraw: number;
    worksBackdropMix: number;
    visionPortal: number;
    servicePortalOpacity: number;
    serviceIn: number;
    serviceOut: number;
    closingContent: number;
  };
  overlay: Record<ExperienceStage, number>;
};

export type ExperienceScreenshot = {
  captureKind?: "functional" | "onboarding";
  path: string;
  alt: string;
  sourceBuild: string;
  capturedAt: string;
};

export type ExperienceClaim = {
  id: string;
  figure: string | null;
  statement: string;
  evidenceKind: EvidenceKind;
  /** evidenceKind in words, resolved on the server. */
  evidenceLabel: string;
  source: string;
  scope: string;
  verifiedAt: string;
  expiresAt: string;
  /** SEC-WEB-01: the window had closed when the page was built; prose is blanked. */
  withheld?: boolean;
};

export type ExperienceProduct = {
  slug: string;
  name: string;
  monogram: string;
  icon?: string;
  lifecycle: "live" | "beta" | "research" | "archived";
  category: string;
  tagline: string;
  short: string;
  href: string;
  /** Public store listings (App Store / Google Play) for the full-screen product section; empty while coming soon. */
  storeLinks?: { kind: "appstore" | "playstore"; name: string; href: string }[];
  ctaLabel: string;
  lifecycleLabel: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
    background: string;
  };
  screenshots: ExperienceScreenshot[];
  developmentPreviews?: ExperienceScreenshot[];
  claims: ExperienceClaim[];
  updatedAt: string;
};

export type ExperienceValue = {
  title: string;
  description: string;
};

export type ExperienceInstrumentCopy = Record<
  | "top" | "works" | "proof" | "crossing" | "mission" | "vision" | "values" | "contact"
  | "glyph" | "quality" | "scroll" | "refraction" | "product" | "off"
  | "tierLow" | "tierMedium" | "tierHigh" | "wallService" | "reset",
  string
>;

export type ExperienceCopy = {
  locale: Locale;
  /** Ruler, HUD and 3D wall titles; localized like every other visible label. */
  instruments: ExperienceInstrumentCopy;
  navigation: {
    home: string;
    consulting: string;
    projects: string;
    manifesto: string;
    transparency: string;
    contact: string;
    soundOn: string;
    soundOff: string;
    soundPrompt: string;
    soundSkip: string;
  };
  loader: readonly [string, string, string, string];
  hero: {
    eyebrow: string;
    title: string;
    lede: string;
    notice: string;
    scroll: string;
  };
  portfolio: {
    kicker: string;
    liveAction: string;
    researchAction: string;
    noPublicBuild: string;
    productCounter: string;
    allProjects: string;
  };
  proof: {
    kicker: string;
    title: string;
    source: string;
    scope: string;
    verified: string;
    stale: string;
    freshnessPending: string;
    refreshDue: string;
  };
  mission: { kicker: string; title: string; body: string; sub: string };
  vision: { kicker: string; title: string; body: string };
  values: {
    kicker: string;
    title: string;
    items: ExperienceValue[];
  };
  closing: {
    kicker: string;
    title: string;
    body: string;
    email: string;
    privacy: string;
    terms: string;
    support: string;
    rights: string;
  };
  fallback: {
    label: string;
    reason: string;
  };
  /**
   * Small interface labels, resolved on the server. Client components never
   * import the content catalogue: it would ship every locale to the browser.
   */
  ui: {
    glyphLabel: string;
    /** Opt-in to the 3D journey on small screens (MOBILE_STATIC_DEFAULT). */
    open3d: string;
    /** Polite announcement once the 3D journey is running. */
    open3dOpened: string;
    /** Visible and announced when 3D was requested but could not start. */
    open3dFailed: string;
    /** The way out of the moving opening: name of the 2D button and of the link behind the header. */
    plainPage: string;
    glyphHelp: string;
    developmentView: string;
    closeImage: string;
    datedBuild: string;
    completeScreen: string;
    firstStartPreview: string;
    developmentPreview: string;
    enlargeScreen: string;
    previewNote: string;
    firstStartDevelopmentView: string;
    inAppDevelopmentView: string;
  };
};
