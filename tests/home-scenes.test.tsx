import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeScenes } from "@/components/landing/HomeScenes";
import { HOME_SCENES } from "@/components/landing/home-scenes";

const state = vi.hoisted(() => ({ studio: false }));
vi.mock("next-intl/server", () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    const t = (key: string) => `${namespace}.${key}`;
    return t;
  },
}));
vi.mock("@/server/studio-surface", () => ({ studioEnabled: () => state.studio }));
vi.mock("@/components/landing/Scene1Identity", () => ({ Scene1Identity: () => <i data-body="1" /> }));
vi.mock("@/components/landing/Scene2Difference", () => ({ Scene2Difference: () => <i data-body="2" /> }));
vi.mock("@/components/landing/Scene3Products", () => ({
  Scene3Products: ({ locale, now }: { locale: string; now: Date }) => <i data-body="3" data-locale={locale} data-now={now.toISOString()} />,
}));
vi.mock("@/components/landing/Scene4Engineering", () => ({
  Scene4Engineering: ({ lang, studioOpen, locale }: { lang: string; studioOpen: boolean; locale: string }) => (
    <i data-body="4" data-lang={lang} data-locale={locale} data-studio={String(studioOpen)} />
  ),
}));
vi.mock("@/components/landing/Scene5Lab", () => ({ Scene5Lab: ({ locale }: { locale: string }) => <i data-body="5" data-locale={locale} /> }));
vi.mock("@/components/landing/Scene6Trust", () => ({ Scene6Trust: ({ locale }: { locale: string }) => <i data-body="6" data-locale={locale} /> }));
vi.mock("@/components/landing/Scene7Start", () => ({ Scene7Start: ({ locale }: { locale: string }) => <i data-body="7" data-locale={locale} /> }));

const render = async (locale: "tr" | "en" | "ja", now?: Date) =>
  renderToStaticMarkup(await HomeScenes({ locale, ...(now ? { now } : {}) }));

afterEach(() => {
  state.studio = false;
});

describe("HomeScenes", () => {
  it("renders the seven scenes in order, each with its anchor, heading and message", async () => {
    const html = await render("en");
    let last = -1;
    for (const scene of HOME_SCENES) {
      const at = html.indexOf(`id="${scene.id}"`);
      expect(at).toBeGreaterThan(last);
      last = at;
      expect(html).toContain(`aria-labelledby="${scene.id}-title"`);
      expect(html).toContain(`>home.${scene.key}.title<`);
      expect(html).toContain(`>home.${scene.key}.message<`);
    }
    expect(html.match(/data-home-scene="/g)).toHaveLength(7);
  });

  it("builds a numbered in-page navigation to every scene", async () => {
    const html = await render("en");
    expect(html).toContain('aria-label="home.navLabel"');
    for (const scene of HOME_SCENES) {
      expect(html).toContain(`href="#${scene.id}"`);
      expect(html).toContain(`data-home-scene-link="${scene.n}"`);
      expect(html).toContain(`>home.${scene.key}.label`);
    }
    expect(html).toContain(">01 / 07<");
    expect(html).toContain(">07 / 07<");
  });

  it("places each body inside its own scene", async () => {
    const html = await render("en");
    for (const scene of HOME_SCENES) {
      const section = html.split(`id="${scene.id}"`)[1].split("</section>")[0];
      expect(section).toContain(`data-body="${scene.n}"`);
    }
  });

  it("hands the locale to the scenes that need it and the engineering scene its language", async () => {
    const html = await render("ja");
    expect(html).toContain('data-body="3" data-locale="ja"');
    expect(html).toContain('data-body="5" data-locale="ja"');
    expect(html).toContain('data-body="6" data-locale="ja"');
    expect(html).toContain('data-body="7" data-locale="ja"');
    expect(html).toContain('data-lang="en"');
    expect(await render("tr")).toContain('data-lang="tr"');
  });

  it("passes the studio switch to the engineering scene", async () => {
    expect(await render("en")).toContain('data-studio="false"');
    state.studio = true;
    expect(await render("en")).toContain('data-studio="true"');
  });

  it("uses the given time for the products scene, else the current time", async () => {
    const fixed = new Date("2026-01-02T03:04:05.000Z");
    expect(await render("en", fixed)).toContain('data-now="2026-01-02T03:04:05.000Z"');
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-05-06T07:08:09.000Z"));
    try {
      expect(await render("en")).toContain('data-now="2027-05-06T07:08:09.000Z"');
    } finally {
      vi.useRealTimers();
    }
  });
});
