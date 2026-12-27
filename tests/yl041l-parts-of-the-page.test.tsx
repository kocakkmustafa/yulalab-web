import { Activity, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// YL-041: a tap before React has taken over the page makes React take over the tapped part at once. The home sections and
// the footer are parts of their own, so that a tap on the opening does not wait for them. Suspense would not do: the
// server moves large markup out of a Suspense part and a script puts it back.
vi.mock("next/font/google", () => ({ IBM_Plex_Mono: () => ({ variable: "font-mono-var" }) }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); } }));
vi.mock("next-intl", () => ({ hasLocale: () => true, NextIntlClientProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("next-intl/server", () => ({ setRequestLocale: () => {}, getMessages: async () => ({}), getTranslations: async () => (key: string) => key }));
vi.mock("@/server/studio-surface", () => ({ studioEnabled: () => false }));
vi.mock("@/components/layout/PageTransition", () => ({ PageTransition: () => null }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/components/layout/Header", () => ({ Header: function Header() { return null; } }));
vi.mock("@/components/layout/Footer", () => ({ Footer: function Footer() { return null; } }));
vi.mock("@/components/experience/SceneHost", () => ({ SceneHost: function SceneHost() { return null; } }));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: function YulaExperience() { return null; } }));
vi.mock("@/components/landing/HomeScenes", () => ({ HomeScenes: function HomeScenes() { return null; } }));

import LocaleLayout from "@/app/[locale]/layout";
import LandingPage from "@/app/[locale]/page";
import { MONO_LATER_SCRIPT } from "@/lib/mono-later";
import { PAGE_FILES_SCRIPT } from "@/lib/page-files";
import { THEME_BOOTSTRAP } from "@/lib/theme";

/** For every component of the written tree: does it stand in a part of its own (and is that part shown)? */
function parts(node: ReactNode, part: ReactElement | null = null, found = new Map<string, boolean>()) {
  if (Array.isArray(node)) node.forEach((child) => parts(child, part, found));
  else if (isValidElement<{ children?: ReactNode; mode?: string }>(node)) {
    if (typeof node.type === "function") found.set(node.type.name, part !== null);
    if (node.type === Activity) expect(node.props.mode ?? "visible").toBe("visible");
    parts(node.props.children, node.type === Activity ? node : part, found);
  }
  return found;
}

afterEach(() => vi.unstubAllEnvs());

describe("what React takes over on its own (YL-041)", () => {
  it("the 3D opening and the home sections under it, each a part of its own (YL-085: the page around the opening is a piece of its own)", async () => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    const found = parts(await LandingPage({ params: Promise.resolve({ locale: "tr" }) }));
    expect([found.get("YulaExperience"), found.get("HomeScenes")]).toEqual([true, true]);
    expect(found.get("PageWithout3d"), "stands beside the opening: read before React can take over the page").toBe(false);
  });

  it("the footer of every page, not the header", async () => {
    const found = parts(await LocaleLayout({ children: null, params: Promise.resolve({ locale: "tr" }) }));
    expect([found.get("Header"), found.get("Footer")]).toEqual([false, true]);
  });

  it("no inline script of the head goes into the page data, where it would stand a second time", async () => {
    const params = Promise.resolve({ locale: "tr" });
    const tree = await LocaleLayout({ children: null, params });
    const written = JSON.stringify(tree, (key, value) => (key === "_owner" || key === "_store" ? undefined : value));
    expect(written).toContain('"name":"theme"');
    for (const text of [THEME_BOOTSTRAP, MONO_LATER_SCRIPT, PAGE_FILES_SCRIPT]) expect(written).not.toContain(JSON.stringify(text));
  });
});
