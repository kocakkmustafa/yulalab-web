import { forwardRef } from "react";
import {
  ArrowUpRight as ArrowUpRightDrawing,
  ArrowRight as ArrowRightDrawing,
  ArrowLeft as ArrowLeftDrawing,
  Mail as MailDrawing,
  Menu as MenuDrawing,
  X as XDrawing,
  Globe as GlobeDrawing,
  Github as GithubDrawing,
  Apple as AppleDrawing,
  Play as PlayDrawing,
  Instagram as InstagramDrawing,
  Youtube as YoutubeDrawing,
  Linkedin as LinkedinDrawing,
  FileText as FileTextDrawing,
  Send as SendDrawing,
  Eye as EyeDrawing,
  Lock as LockDrawing,
  Cpu as CpuDrawing,
  Microscope as MicroscopeDrawing,
  ShieldCheck as ShieldCheckDrawing,
  Sparkles as SparklesDrawing,
  Receipt as ReceiptDrawing,
  LayoutDashboard as LayoutDashboardDrawing,
  LayoutGrid as LayoutGridDrawing,
  BadgeCheck as BadgeCheckDrawing,
  Database as DatabaseDrawing,
  TrendingUp as TrendingUpDrawing,
  ShieldAlert as ShieldAlertDrawing,
  KeyRound as KeyRoundDrawing,
  FileSearch as FileSearchDrawing,
  Network as NetworkDrawing,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import type { LinkKind, FeatureIconName } from "@/lib/types";

/** The drawings of this lucide version are not hidden by themselves: a screen reader met a picture without a text. */
function decoration(Drawing: LucideIcon): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, LucideProps>((props, ref) => <Drawing ref={ref} aria-hidden="true" {...props} />);
  Icon.displayName = Drawing.displayName;
  return Icon;
}

// `PURE`: an icon nobody imports still stays out of the bundle.
export const ArrowUpRight = /* @__PURE__ */ decoration(ArrowUpRightDrawing);
export const ArrowRight = /* @__PURE__ */ decoration(ArrowRightDrawing);
export const ArrowLeft = /* @__PURE__ */ decoration(ArrowLeftDrawing);
export const Mail = /* @__PURE__ */ decoration(MailDrawing);
export const Menu = /* @__PURE__ */ decoration(MenuDrawing);
export const X = /* @__PURE__ */ decoration(XDrawing);
export const Globe = /* @__PURE__ */ decoration(GlobeDrawing);
export const Github = /* @__PURE__ */ decoration(GithubDrawing);
export const Apple = /* @__PURE__ */ decoration(AppleDrawing);
export const Play = /* @__PURE__ */ decoration(PlayDrawing);
export const Instagram = /* @__PURE__ */ decoration(InstagramDrawing);
export const Youtube = /* @__PURE__ */ decoration(YoutubeDrawing);
export const Linkedin = /* @__PURE__ */ decoration(LinkedinDrawing);
export const FileText = /* @__PURE__ */ decoration(FileTextDrawing);
const Send = /* @__PURE__ */ decoration(SendDrawing);
export const Eye = /* @__PURE__ */ decoration(EyeDrawing);
export const Lock = /* @__PURE__ */ decoration(LockDrawing);
export const Cpu = /* @__PURE__ */ decoration(CpuDrawing);
export const Microscope = /* @__PURE__ */ decoration(MicroscopeDrawing);
export const ShieldCheck = /* @__PURE__ */ decoration(ShieldCheckDrawing);
export const Sparkles = /* @__PURE__ */ decoration(SparklesDrawing);
export const Receipt = /* @__PURE__ */ decoration(ReceiptDrawing);
const LayoutDashboard = /* @__PURE__ */ decoration(LayoutDashboardDrawing);
const LayoutGrid = /* @__PURE__ */ decoration(LayoutGridDrawing);
const BadgeCheck = /* @__PURE__ */ decoration(BadgeCheckDrawing);
const Database = /* @__PURE__ */ decoration(DatabaseDrawing);
const TrendingUp = /* @__PURE__ */ decoration(TrendingUpDrawing);
const ShieldAlert = /* @__PURE__ */ decoration(ShieldAlertDrawing);
const KeyRound = /* @__PURE__ */ decoration(KeyRoundDrawing);
const FileSearch = /* @__PURE__ */ decoration(FileSearchDrawing);
const Network = /* @__PURE__ */ decoration(NetworkDrawing);

/** Twitter/X logo — lucide's `X` is a close-icon, not the logo, so we draw our own. */
export function XLogo({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817-5.96 6.817H1.687l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  );
}

/** Discord icon — lucide does not ship one. */
export function DiscordLogo({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.07.07 0 0 0-.073.035c-.21.375-.444.864-.608 1.249-1.844-.276-3.68-.276-5.486 0a12.51 12.51 0 0 0-.616-1.249.077.077 0 0 0-.073-.035A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
    </svg>
  );
}

export const LINK_ICON: Record<LinkKind, LucideIcon | typeof XLogo> = {
  web: Globe,
  github: Github,
  appstore: Apple,
  playstore: Play,
  x: XLogo,
  instagram: Instagram,
  youtube: Youtube,
  linkedin: Linkedin,
  discord: DiscordLogo,
  telegram: Send,
  documentation: FileText,
  pressKit: FileText,
};

/** Feature icon registry — maps a project feature's `icon` name to a Lucide glyph.
 *  Keyed by FeatureIconName so an unknown name fails typecheck (and the build). */
export const FEATURE_ICON: Record<FeatureIconName, LucideIcon> = {
  LayoutDashboard,
  Lock,
  Cpu,
  Microscope,
  FileText,
  Sparkles,
  Eye,
  BadgeCheck,
  Database,
  TrendingUp,
  ShieldAlert,
  LayoutGrid,
  KeyRound,
  FileSearch,
  Network,
  ShieldCheck,
  Globe,
};
