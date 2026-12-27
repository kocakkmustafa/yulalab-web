import { Activity } from "react";
import { localized, text } from "@/lib/localized";
import { isLocale, localePath } from "@/i18n/locales";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { TrackView } from "@/components/common/TrackView";
import { HomeScenes } from "@/components/landing/HomeScenes";
import type {
  ExperienceCopy,
  ExperienceProduct,
} from "@/components/experience/types";
import { company } from "@/data/company";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { toExperienceClaims } from "@/lib/experience-claims";
import { storeLinksOf } from "@/lib/store-slots";
import { PRODUCT_ORDER, SCENE_PRODUCT_ORDER } from "@/lib/product-index";
import type { Locale, ProductLifecycle } from "@/lib/types";

// YL-LANG3: what the opening's types name and no file of it reads is not sent: it would only make the page larger. The last
// seven belong to development pictures, and the opening gets none (K1 below). tests/home-page-sent.test.ts guards both.
type UnreadUi =
  | "datedBuild" | "completeScreen" | "firstStartPreview" | "developmentPreview" | "enlargeScreen"
  | "firstStartDevelopmentView" | "inAppDevelopmentView";
type SentProduct = Omit<ExperienceProduct, "updatedAt">;
type SentCopy = Omit<ExperienceCopy, "portfolio" | "ui"> & {
  portfolio: Omit<ExperienceCopy["portfolio"], "liveAction" | "researchAction" | "productCounter">;
  ui: Omit<ExperienceCopy["ui"], UnreadUi>;
};

// WEB-180-F: fully static (SSG), no ISR. The flag-on W8 path still reads `now` at
// render; that is a separate W8 change.

function localizeInternalRoute(route: string, locale: Locale): string {
  if (!route.startsWith("/") || route.startsWith("//")) {
    throw new Error(`Homepage product CTA must be an internal route: ${route}`);
  }
  return localePath(locale, route);
}

export default async function LandingPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale: rawLocale } = await params;
  if (!isLocale(rawLocale)) {
    notFound();
  }

  const locale = rawLocale;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "experience" });
  const tStatus = await getTranslations({ locale, namespace: "status" });

  const projectSlugs = projects.map((project) => project.slug);
  const sceneProjects = SCENE_PRODUCT_ORDER.map((slug) => {
    const found = projects.find((project) => project.slug === slug);
    if (!found) throw new Error(`Homepage scene product missing from projects: ${slug}`);
    return found;
  });
  const sceneSlugs = sceneProjects.map((project) => project.slug);
  if (
    sceneSlugs.length !== projects.length ||
    sceneSlugs.join("|") !== SCENE_PRODUCT_ORDER.join("|")
  ) {
    throw new Error(
      `Homepage scene order drifted: expected ${SCENE_PRODUCT_ORDER.join(", ")}; received ${sceneSlugs.join(", ")}`,
    );
  }
  if (projectSlugs.join("|") !== PRODUCT_ORDER.join("|")) {
    throw new Error(
      `Homepage project order drifted: expected ${PRODUCT_ORDER.join(", ")}; received ${projectSlugs.join(", ")}`,
    );
  }

  const registryBySlug = new Map<string, (typeof publicRegistry)[number]>();
  for (const record of publicRegistry) {
    if (registryBySlug.has(record.slug)) {
      throw new Error(`Duplicate public registry record for homepage product: ${record.slug}`);
    }
    registryBySlug.set(record.slug, record);
  }

  const unexpectedRecords = publicRegistry.filter(
    (record) => !projectSlugs.includes(record.slug),
  );
  if (unexpectedRecords.length > 0 || publicRegistry.length !== projects.length) {
    throw new Error(
      `Homepage registry/project join is not one-to-one; unexpected records: ${unexpectedRecords.map((record) => record.slug).join(", ") || "none"}`,
    );
  }

  // Founder decision 2026-11-09 ("Evet, rozet ekle"): every product carries a
  // status label taken from its registry lifecycle; no label is invented here.
  // Publication evidence itself lives on /transparency.
  const lifecycleLabels: Record<ProductLifecycle, string> = {
    live: tStatus("live"),
    beta: tStatus("beta"),
    research: tStatus("research"),
    archived: "",
  };

  const now = new Date();
  const experienceProducts: SentProduct[] = sceneProjects.map((project) => {
    const record = registryBySlug.get(project.slug);
    if (!record) {
      throw new Error(`Missing public registry record for homepage product: ${project.slug}`);
    }
    if (record.name !== project.name) {
      throw new Error(
        `Homepage product name mismatch for ${project.slug}: ${project.name} != ${record.name}`,
      );
    }

    const expectedRoute = `/projects/${project.slug}`;
    if (record.primaryCta.url !== expectedRoute) {
      throw new Error(
        `Homepage product route mismatch for ${project.slug}: expected ${expectedRoute}; received ${record.primaryCta.url}`,
      );
    }

    return {
      slug: project.slug,
      name: project.name,
      monogram: project.monogram,
      icon: project.visuals.icon,
      lifecycle: record.lifecycle,
      category: localized(project.category, locale),
      tagline: localized(project.tagline, locale),
      short: localized(project.short, locale),
      href: localizeInternalRoute(record.primaryCta.url, locale),
      storeLinks: storeLinksOf(project).map((link) => ({
        kind: link.kind,
        name: link.kind === "appstore" ? "App Store" : "Google Play",
        href: link.href,
      })),
      ctaLabel: t("portfolio.liveAction"),
      lifecycleLabel: lifecycleLabels[record.lifecycle],
      colors: {
        primary: project.brand.primary,
        secondary: project.brand.secondary,
        accent: project.brand.accent,
        background: project.brand.background,
      },
      // Founder decision 2026-10-31 (K1): the home journey introduces every
      // product by its approved app icon, not by screenshots or dated
      // development captures. Those stay on each product page.
      screenshots: [],
      developmentPreviews: [],
      // Claim prose and every provenance field travel as one indivisible
      // record so the client cannot display a figure without its caveat.
      claims: toExperienceClaims(record, locale, now),
    };
  });

  const lifecycleCounts = experienceProducts.reduce(
    (counts, product) => {
      counts[product.lifecycle] += 1;
      return counts;
    },
    { live: 0, beta: 0, research: 0, archived: 0 },
  );

  const copy: SentCopy = {
    locale,
    instruments: {
      top: t("instruments.top"),
      works: t("instruments.works"),
      proof: t("instruments.proof"),
      crossing: t("instruments.crossing"),
      mission: t("instruments.mission"),
      vision: t("instruments.vision"),
      values: t("instruments.values"),
      contact: t("instruments.contact"),
      glyph: t("instruments.glyph"),
      quality: t("instruments.quality"),
      scroll: t("instruments.scroll"),
      refraction: t("instruments.refraction"),
      product: t("instruments.product"),
      off: t("instruments.off"),
      tierLow: t("instruments.tierLow"),
      tierMedium: t("instruments.tierMedium"),
      tierHigh: t("instruments.tierHigh"),
      wallService: t("instruments.wallService"),
      reset: t("instruments.reset"),
    },
    navigation: {
      home: t("navigation.home"),
      consulting: t("navigation.consulting"),
      projects: t("navigation.projects"),
      manifesto: t("navigation.manifesto"),
      transparency: t("navigation.transparency"),
      contact: t("navigation.contact"),
      soundOn: t("navigation.soundOn"),
      soundOff: t("navigation.soundOff"),
      soundPrompt: t("navigation.soundPrompt"),
      soundSkip: t("navigation.soundSkip"),
    },
    loader: [
      t("loader.geometry"),
      t("loader.registry"),
      t("loader.material"),
      t("loader.ready"),
    ],
    hero: {
      eyebrow: t("hero.eyebrow"),
      title: t("hero.title"),
      lede: t("hero.lede"),
      notice: t("hero.notice", {
        liveCount: lifecycleCounts.live,
        betaCount: lifecycleCounts.beta,
        researchCount: lifecycleCounts.research,
      }),
      scroll: t("hero.scroll"),
    },
    portfolio: {
      kicker: t("portfolio.kicker"),
      noPublicBuild: tStatus("research"),
      allProjects: t("portfolio.allProjects"),
    },
    proof: {
      kicker: t("proof.kicker"),
      title: t("proof.title"),
      source: t("proof.source"),
      scope: t("proof.scope"),
      verified: t("proof.verified"),
      stale: t("proof.stale"),
      freshnessPending: t("proof.freshnessPending"),
      refreshDue: t("proof.refreshDue"),
    },
    mission: {
      kicker: t("mission.kicker"),
      title: t("mission.title"),
      body: localized(company.mission, locale),
      sub: t("mission.sub"),
    },
    vision: {
      kicker: t("vision.kicker"),
      title: t("vision.title"),
      body: localized(company.vision, locale),
    },
    values: {
      kicker: t("values.kicker"),
      title: t("values.title"),
      items: company.values.map((value) => ({
        title: localized(value.title, locale),
        description: localized(value.description, locale),
      })),
    },
    closing: {
      kicker: t("closing.kicker"),
      title: t("closing.title"),
      body: t("closing.body"),
      email: company.contact.email,
      privacy: t("closing.privacy"),
      terms: t("closing.terms"),
      support: t("closing.support"),
      rights: t("closing.rights"),
    },
    fallback: {
      label: t("fallback.label"),
      reason: t("fallback.reason"),
    },
    ui: {
      open3d: t("open3d"),
      open3dOpened: t("open3dOpened"),
      open3dFailed: t("open3dFailed"),
      plainPage: t("plainPage"),
      glyphLabel: text(locale, "Amblemi döndür", "Rotate the emblem"),
      glyphHelp: text(locale, "Sürükle veya ok tuşlarını kullan. Home veya Escape ile sıfırla.", "Drag or use the arrow keys. Press Home or Escape to reset."),
      developmentView: text(locale, "Geliştirme görünümü", "Development view"),
      closeImage: text(locale, "Görüntüyü kapat", "Close image"),
      previewNote: text(locale, "Ürün kimlikleri ve tarihli geliştirme görünümleri", "Product identities and dated development views"),
    },
  };

  // W8 build flag (NEXT_PUBLIC_W8_EXPERIENCE, default off; inlined by next.config.mjs).
  // Kept inline, with the import() inside the branch, so the bundler drops it on a flag-off build.
  if (process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1") {
    const { YulaExperience } = await import("@/components/experience/YulaExperience");
    const { PageWithout3d } = await import("@/components/landing/PageWithout3d");
    return (
      <>
        <TrackView event="home_view" />
        {/* YL-085: a part of its own as well: React takes over the page around it and the opening in two pieces, not in one. */}
        <Activity><YulaExperience products={experienceProducts as ExperienceProduct[]} copy={copy as ExperienceCopy} /></Activity>
        <PageWithout3d />
        {/* YL-041: a part of its own. A tap on the opening before React has taken over the page makes React take over what is
            tapped at once; without this line that was the whole page. Activity, not Suspense: Suspense moves large markup. */}
        <Activity><HomeScenes locale={locale} now={now} /></Activity>
      </>
    );
  }

  // Flag off (default): the 2D showcase alone. The journey owned the page h1, so it is
  // restated here from the non-W8 `site` catalogue; the top padding clears the fixed header.
  // YL-041d: on a phone (360-479 px) title and first link share the first screen; `!` beats the unlayered h1 rule in globals.css.
  const tSite = await getTranslations({ locale, namespace: "site" });
  return (
    <>
      <TrackView event="home_view" />
      {/* The ground runs over the whole window (YL-090): as wide as the text only, it stood behind the title as a box from 1281 px on. */}
      <div className="bg-[rgb(var(--yula-page-rgb))] relative z-[1]">
        <div className="max-w-7xl mx-auto px-6 lg:px-10 pt-32 pb-12 min-[360px]:max-[480px]:pt-24 min-[360px]:max-[480px]:pb-5">
          <h1 className="font-display text-3xl md:text-5xl min-[360px]:max-[480px]:hyphens-none! min-[360px]:max-[480px]:text-[34px]! font-semibold leading-[1.1] min-[360px]:max-[480px]:leading-[1.02]! tracking-tight max-w-[26ch]">
            {tSite("title")}
          </h1>
        </div>
      </div>
      <HomeScenes locale={locale} now={now} firstView />
    </>
  );
}
