// YL-109a: template for a next product. docs/operations/new-product.md is the human side of this file.
//
// A made-up product (tests/fixtures/new-product-template.ts) is laid over the REAL repository state. One function,
// checkWorld(), asks the repository's own checks (validateRegistry, diffCatalogue, diffContent,
// extractRequiredPhrases, storeLinksOf, STATUS_PILL_KEY, sitemap(), parseEventPayload, ...) whether the product may
// be shown as usable, and names every part that is missing. Complete: no part named. One part removed: exactly
// that part named. The same function run on the real Ostinato and LifeOS finds nothing, so the template is not
// a fantasy of what a product needs.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffCatalogue, diffContent, extractRequiredPhrases, flatten } from "../scripts/lib/locale-audit";
import { IMAGE_DIMENSIONS } from "@/data/image-dimensions";
import { developmentPreviews, type DevelopmentPreview } from "@/data/product-presentations";
import { productShowcase } from "@/data/product-showcase";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { DEV_PREVIEW_WIDTHS, previewWebpPath } from "@/lib/preview-webp";
import { PRODUCT_ORDER, SCENE_PRODUCT_ORDER } from "@/lib/product-index";
import { validateRegistry } from "@/lib/public-registry";
import { COUNTED_PRODUCTS } from "@/lib/analytics/pages";
import { STATUS_PILL_KEY } from "@/lib/status-pill-key";
import { CLOSED_TEST_HREF, isComingSoon, storeLinksOf } from "@/lib/store-slots";
import { DELETION_PRODUCTS } from "@/lib/forms/deletion-request";
import { DATA_REQUEST_PRODUCTS } from "@/server/data-requests";
import type { ProductPublicRecord, ProjectConfig } from "@/lib/types";
import {
  TEMPLATE_PREVIEW_PATH,
  TEMPLATE_PREVIEW_SIZE,
  TEMPLATE_SLUG,
  templateConfig,
  templateCopy,
  templatePreview,
  templateRecord,
} from "./fixtures/new-product-template";

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

type Messages = Record<string, unknown>;
type Size = { width: number; height: number };

/** Everything the checks look at, for one product slug. */
export type World = {
  slug: string;
  projects: ProjectConfig[];
  registry: ProductPublicRecord[];
  productOrder: readonly string[];
  sceneOrder: readonly string[];
  /** Products whose pages the visit count knows (COUNTED_PRODUCTS, src/lib/analytics/pages.ts). */
  countedProducts: readonly string[];
  /** `product.<slug>` of messages/<locale>.json, per locale. */
  messages: Record<string, Messages | undefined>;
  /** messages/content-<locale>.json, per non-source locale. */
  content: Record<string, Record<string, string>>;
  showcase: unknown;
  previews: readonly DevelopmentPreview[];
  imageDimensions: Record<string, Size>;
  /** Real PNG size of each preview. */
  pngSizes: Record<string, Size>;
  /** Files under public/projects/<slug>, as site paths. */
  files: ReadonlySet<string>;
  /** Files that carry a reviewed-source receipt in .github/ci/reviewed. */
  receipts: ReadonlySet<string>;
  /** Files of the published baseline (.github/ci/published-files.json); they need no reviewed receipt. */
  published: ReadonlySet<string>;
  /** scripts/translation-same-as-en.json: words deliberately kept the same as English, per locale. */
  sameAsEn: Record<string, { messages?: string[]; content?: string[] }>;
  /** Own-site page routes under src/app/[locale]. */
  routes: ReadonlySet<string>;
  /** Hand-kept slug lists in files nobody tests against the registry. */
  handLists: Record<string, string>;
};

/** Slug lists kept by hand. `anchor` is the text just before the list's `[`; the slug must stand inside that list. */
export const HAND_LISTS: Record<string, { anchor: string; what: string }> = {
  "scripts/verify-switch.mjs": { anchor: "PRODUCT_SLUGS =", what: "live readback of every product page" },
  "e2e/core-routes.spec.ts": { anchor: "const PRODUCT_SLUGS =", what: "browser run over every product page" },
  "tests/fixtures/url-matrix.ts": { anchor: "OG_PROJECT_SLUGS =", what: "/projects/<slug>/opengraph-image redirect rows" },
  "next.config.mjs": { anchor: "One static rule per project", what: "the social-card redirect per project (real rule behind the matrix row)" },
  "scripts/release/live-readback.py": { anchor: "SLUGS =", what: "live page-by-page readback" },
  "e2e/experience-continuity.spec.ts": { anchor: "const PRODUCTS =", what: "browser run of the experience" },
  "e2e/lab-transparency.spec.ts": { anchor: "const SLUGS =", what: "browser run of the transparency pages" },
};

/** The text between the `[` and `]` that follow `anchor`, or undefined. */
function listAfter(text: string, anchor: string): { from: number; to: number } | undefined {
  const at = text.indexOf(anchor);
  if (at < 0) return undefined;
  const from = text.indexOf("[", at);
  const to = from < 0 ? -1 : text.indexOf("]", from);
  return to < 0 ? undefined : { from: from + 1, to };
}

function slugInList(text: string, anchor: string, slug: string): boolean {
  const span = listAfter(text, anchor);
  return Boolean(span && new RegExp(`["']${slug}["']`).test(text.slice(span.from, span.to)));
}

/** What the file would look like once the slug is added to its list. */
function withSlug(text: string, anchor: string, slug: string): string {
  const span = listAfter(text, anchor);
  return span ? `${text.slice(0, span.to)}, "${slug}"${text.slice(span.to)}` : text;
}

const NON_SOURCE = SUPPORTED_LOCALES.filter((l) => l !== "en" && l !== "tr") as Exclude<Locale, "tr" | "en">[];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function pngSize(path: string): Size {
  const bytes = readFileSync(join(ROOT, "public", path));
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function realRoutes(): Set<string> {
  const base = join(ROOT, "src/app/[locale]");
  const routes = new Set<string>();
  for (const file of walk(base)) {
    const rel = file.slice(base.length).replace(/\\/g, "/");
    const m = rel.match(/^(.*)\/page\.(tsx|ts|jsx|js|mdx)$/);
    if (m && !m[1].includes("[")) routes.add(m[1] || "/");
  }
  return routes;
}

function realReceipts(slug: string): Set<string> {
  const out = new Set<string>();
  const prefix = `p-public/projects/${slug}/`;
  for (const name of readdirSync(join(ROOT, ".github/ci/reviewed"))) {
    const decoded = decodeURIComponent(name);
    if (decoded.startsWith(prefix) && decoded.endsWith(".json")) out.add(`/${decoded.slice("p-public/".length, -".json".length)}`);
  }
  return out;
}

function realFiles(slug: string): Set<string> {
  const base = join(ROOT, "public/projects", slug);
  try {
    return new Set(walk(base).map((f) => `/projects/${slug}/${f.slice(base.length + 1)}`));
  } catch {
    return new Set();
  }
}

/** The repository as it stands, looked at for one existing product. */
export function realWorld(slug: string): World {
  const previews = developmentPreviews[slug] ?? [];
  return {
    slug,
    projects: [...projects],
    registry: [...publicRegistry],
    productOrder: PRODUCT_ORDER,
    sceneOrder: SCENE_PRODUCT_ORDER,
    countedProducts: COUNTED_PRODUCTS,
    messages: Object.fromEntries(
      SUPPORTED_LOCALES.map((l) => [l, (JSON.parse(read(`messages/${l}.json`)) as { product: Record<string, Messages> }).product[slug]]),
    ),
    content: Object.fromEntries(NON_SOURCE.map((l) => [l, JSON.parse(read(`messages/content-${l}.json`)) as Record<string, string>])),
    showcase: productShowcase[slug],
    previews,
    imageDimensions: { ...IMAGE_DIMENSIONS },
    pngSizes: Object.fromEntries(previews.map((p) => [p.path, pngSize(p.path)])),
    files: realFiles(slug),
    receipts: realReceipts(slug),
    routes: realRoutes(),
    published: new Set(
      (JSON.parse(read(".github/ci/published-files.json")) as { files: { path: string }[] }).files.map((f) => `/${f.path.replace(/^public\//, "")}`),
    ),
    sameAsEn: JSON.parse(read("scripts/translation-same-as-en.json")),
    handLists: Object.fromEntries(Object.keys(HAND_LISTS).map((f) => [f, read(f)])),
  };
}

/** The real repository plus the made-up, complete product. Nothing is written anywhere. */
export function fixtureWorld(): World {
  const real = realWorld("ostinato");
  const icon = templateConfig.visuals.icon as string;
  const twins = DEV_PREVIEW_WIDTHS.map((w) => previewWebpPath(TEMPLATE_PREVIEW_PATH, w));
  const files = [icon, `/projects/${TEMPLATE_SLUG}/icon-512.webp`, TEMPLATE_PREVIEW_PATH, ...twins];
  return {
    ...real,
    slug: TEMPLATE_SLUG,
    projects: [...real.projects, structuredClone(templateConfig)],
    registry: [...real.registry, structuredClone(templateRecord)],
    productOrder: [...real.productOrder, TEMPLATE_SLUG],
    sceneOrder: [...real.sceneOrder, TEMPLATE_SLUG],
    countedProducts: [...COUNTED_PRODUCTS, TEMPLATE_SLUG],
    messages: Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, templateCopy(l)])),
    content: Object.fromEntries(
      NON_SOURCE.map((l) => {
        const required = extractRequiredPhrases([{ path: "src/data/projects/x.ts", content: sourceOf(templateConfig, templateRecord, undefined) }]);
        return [l, Object.fromEntries([...required.keys()].map((en) => [en, `[${l}] ${en}`]))];
      }),
    ),
    showcase: undefined,
    previews: [structuredClone(templatePreview)],
    imageDimensions: { ...real.imageDimensions, [TEMPLATE_PREVIEW_PATH]: { ...TEMPLATE_PREVIEW_SIZE } },
    pngSizes: { [TEMPLATE_PREVIEW_PATH]: { ...TEMPLATE_PREVIEW_SIZE } },
    files: new Set(files),
    receipts: new Set(files),
    handLists: Object.fromEntries(Object.entries(real.handLists).map(([f, t]) => [f, withSlug(t, HAND_LISTS[f].anchor, TEMPLATE_SLUG)])),
  };
}

/** Product data as TypeScript source, so the repository's own phrase scanner can read it. */
function sourceOf(config: ProjectConfig | undefined, record: ProductPublicRecord | undefined, showcase: unknown): string {
  return `export const x = ${JSON.stringify({ config, record, showcase })};`;
}

type Finding = { part: string; detail: string };

/** Parts that need only the world. Each returns the details of what is wrong; empty means present. */
const SYNC_PARTS: Record<string, (w: World, config?: ProjectConfig, record?: ProductPublicRecord) => string[]> = {
  config: (w, config) => {
    if (!config) return [`${w.slug} is not in src/data/projects/index.ts`];
    return [config.name, config.monogram, config.visuals.logo].every((v) => v?.trim()) ? [] : ["name, monogram or logo is empty"];
  },
  registry: (w, _c, record) => {
    if (!record) return [`${w.slug} is not in src/data/public-registry.ts`];
    return validateRegistry(w.registry).filter((e) => e.startsWith(`${w.slug}:`) || e.includes(`"${w.slug}"`));
  },
  order: (w) => [
    ...(w.productOrder.includes(w.slug) ? [] : ["PRODUCT_ORDER (src/lib/product-index.ts)"]),
    ...(w.sceneOrder.includes(w.slug) ? [] : ["SCENE_PRODUCT_ORDER (src/lib/product-index.ts)"]),
  ],
  status: (_w, config, record) =>
    STATUS_PILL_KEY[config!.status] === record!.lifecycle && !isComingSoon(config!)
      ? []
      : [`status "${config!.status}" does not show as lifecycle "${record!.lifecycle}"`],
  "store-links": (w, config, record) => {
    const stores = storeLinksOf(config!);
    const out: string[] = [];
    if (record!.lifecycle === "live" && stores.length === 0) out.push("a live product has no public store link");
    for (const s of stores) {
      if (CLOSED_TEST_HREF.test(s.href)) out.push(`${s.href} is a closed-test listing`);
      const surface = record!.surfaces.find((x) => x.url === s.href);
      if (!surface || surface.status !== "live") out.push(`${s.href} is not a live surface in the registry`);
    }
    return out;
  },
  messages: (w) => {
    const en = w.messages.en;
    if (!en || Object.keys(en).length === 0) return ["en: no product.<slug> copy in messages/en.json"];
    const source = flatten({ product: { [w.slug]: en } });
    const out: string[] = [];
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === "en") continue;
      const sub = w.messages[locale];
      if (!sub) {
        out.push(`${locale}: no product.${w.slug} in messages/${locale}.json`);
        continue;
      }
      const actual = flatten({ product: { [w.slug]: sub } });
      const d = diffCatalogue(source, actual, locale);
      const allowed = new Set(w.sameAsEn[locale]?.messages ?? []);
      const args = (v: string) => JSON.stringify([...collapsePlurals(v).matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).sort());
      for (const [kind, all] of Object.entries(d)) {
        // The gate that runs in CI (scripts/verify-translations.ts) lets deliberate loanwords stay English
        // and counts an ICU plural block as one argument.
        const keys =
          kind === "pending" ? all.filter((k) => !allowed.has(k)) : kind === "placeholder" ? all.filter((k) => args(source[k]) !== args(actual[k] ?? "")) : all;
        if (keys.length) out.push(`${locale}: ${kind} ${keys.join(", ")}`);
      }
    }
    return out;
  },
  content: (w, config, record) => {
    const required = extractRequiredPhrases([{ path: "src/data/projects/x.ts", content: sourceOf(config, record, w.showcase) }]);
    const out: string[] = [];
    for (const locale of NON_SOURCE) {
      const d = diffContent([...required.keys()], w.content[locale] ?? {});
      const allowed = new Set(w.sameAsEn[locale]?.content ?? []);
      // An ICU plural block counts as one argument, as in scripts/verify-translations.ts.
      const args = (v: string) => JSON.stringify([...collapsePlurals(v).matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).sort());
      const found = {
        missing: d.missing,
        placeholder: d.placeholder.filter((k) => args(k) !== args(w.content[locale]?.[k] ?? "")),
        pending: d.pending.filter((k) => !allowed.has(k)),
      };
      for (const kind of ["missing", "placeholder", "pending"] as const) {
        if (found[kind].length) out.push(`${locale}: ${kind} ${found[kind].slice(0, 3).join(" | ")}`);
      }
    }
    return out;
  },
  picture: (w, config) => {
    const icon = config!.visuals.icon;
    const out: string[] = [];
    if (!icon || !w.files.has(icon)) out.push(`icon file ${icon ?? "(none)"} is missing in public/`);
    if (!w.files.has(`/projects/${w.slug}/icon-512.webp`)) out.push("icon-512.webp is missing (ProjectStrip reads it)");
    return out;
  },
  "picture-size": (w) =>
    w.previews.flatMap((p) => [
      ...(w.imageDimensions[p.path] && w.imageDimensions[p.path].width === w.pngSizes[p.path]?.width && w.imageDimensions[p.path].height === w.pngSizes[p.path]?.height
        ? []
        : [`${p.path} has no matching entry in src/data/image-dimensions.ts`]),
      ...DEV_PREVIEW_WIDTHS.map((width) => previewWebpPath(p.path, width)).filter((f) => !w.files.has(f)).map((f) => `${f} (WebP twin) is missing`),
    ]),
  "picture-origin": (w) => {
    const out = [...w.files].filter((f) => !w.receipts.has(f) && !w.published.has(f)).map((f) => `${f} has no receipt in .github/ci/reviewed`);
    for (const p of w.previews) {
      if (!p.sourceBuild.trim()) out.push(`${p.path}: sourceBuild empty`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.capturedAt)) out.push(`${p.path}: capturedAt is not a date`);
      if (!p.alt.tr.trim() || !p.alt.en.trim()) out.push(`${p.path}: alt text needs tr and en`);
      if (!p.path.startsWith(`/projects/${w.slug}/`)) out.push(`${p.path}: not under /projects/${w.slug}/`);
    }
    return out;
  },
  privacy: (w, _c, record) => ownRoute(w, "privacyUrl", record!.privacyUrl),
  support: (w, _c, record) => ownRoute(w, "supportUrl", record!.supportUrl),
  deletion: (w, _c, record) => {
    const url = record!.deleteAccountUrl;
    if (!url) return ["no deleteAccountUrl"];
    if (!record!.deleteAccountSource?.trim()) return ["no deleteAccountSource"];
    if (!url.startsWith("/")) return [];
    const seg = url.replace(/^\/delete-account\//, "");
    return [
      ...ownRoute(w, "deleteAccountUrl", url),
      ...((DELETION_PRODUCTS as readonly string[]).includes(seg) ? [] : [`/delete-account/${seg} offers no online request (DELETION_PRODUCTS, src/lib/forms/deletion-request.ts)`]),
      ...((DATA_REQUEST_PRODUCTS as readonly string[]).includes(seg) ? [] : [`${seg} is not in DATA_REQUEST_PRODUCTS (src/server/data-requests.ts; the database constraint is migration 0011)`]),
    ];
  },
  "hand-lists": (w) =>
    Object.keys(HAND_LISTS)
      .filter((f) => !slugInList(w.handLists[f] ?? "", HAND_LISTS[f].anchor, w.slug))
      .map((f) => `${f}: list after "${HAND_LISTS[f].anchor}" (${HAND_LISTS[f].what})`),
};

const collapsePlurals = (v: string) => v.replace(/\{(\w+),\s*plural,(?:[^{}]|\{[^{}]*\})*\}/g, "{$1}");

function ownRoute(w: World, field: string, url: string): string[] {
  if (!url?.trim()) return [`${field} is empty`];
  if (!url.startsWith("/")) return /^https:\/\/[^\s/]+\.[^\s/]+/.test(url) ? [] : [`${field} "${url}" is neither an own-site path nor https`];
  return w.routes.has(url.split(/[?#]/)[0]) ? [] : [`${field} ${url}: no page under src/app/[locale]`];
}

/** Parts that run the repository's own derived code (sitemap, event intake) on the product list. */
async function loadWith(w: World) {
  vi.resetModules();
  vi.doMock("@/data/projects", () => ({
    projects: w.projects,
    getProjectSlugs: () => w.projects.map((p) => p.slug),
    getProjectBySlug: (s: string) => w.projects.find((p) => p.slug === s),
  }));
  vi.doMock("@/data/public-registry", () => ({ publicRegistry: w.registry }));
  // The list is fixed in the source. A product that this world adds to it gets the real rules of a product that is on it.
  const added = w.countedProducts.includes(w.slug) && !(COUNTED_PRODUCTS as readonly string[]).includes(w.slug);
  vi.doMock("@/lib/analytics/pages", async (original) => {
    const real = await original<typeof import("@/lib/analytics/pages")>();
    const page = (path: string) => (added && path === `/projects/${w.slug}` ? `/projects/${COUNTED_PRODUCTS[0]}` : path);
    return { ...real, isCounted: (event: Parameters<typeof real.isCounted>[0], path: string) => real.isCounted(event, page(path)) };
  });
  const sitemap = (await import("@/app/sitemap")).default;
  const events = await import("@/lib/analytics/events");
  return { sitemap, events };
}

async function addressMatrix(w: World): Promise<string[]> {
  const { sitemap } = await loadWith(w);
  const entries = sitemap();
  const record = w.registry.find((r) => r.slug === w.slug);
  const out: string[] = [];
  for (const locale of SUPPORTED_LOCALES) {
    const tail = locale === DEFAULT_LOCALE ? "" : `/${locale}`;
    const url = `https://yulalab.com${tail}/projects/${w.slug}`;
    const entry = entries.find((e) => e.url === url);
    if (!entry) {
      out.push(`${locale}: ${url} is not in the sitemap`);
      continue;
    }
    const langs = Object.keys(entry.alternates?.languages ?? {});
    for (const l of [...SUPPORTED_LOCALES, "x-default"]) if (!langs.includes(l)) out.push(`${locale}: alternate ${l} missing`);
    if (!record?.updatedAt || entry.lastModified !== record.updatedAt) out.push(`${locale}: lastModified is not the record's updatedAt`);
  }
  return out;
}

async function events(w: World): Promise<string[]> {
  const { events } = await loadWith(w);
  const config = w.projects.find((p) => p.slug === w.slug);
  const base = { v: events.EVENT_VERSION, locale: "en", page: `/projects/${w.slug}`, product: w.slug, session: "a".repeat(32) };
  const out: string[] = [];
  const view = events.parseEventPayload({ ...base, event: "product_view" });
  if (!view.ok) out.push(`product_view: ${view.reason}`);
  const store = config ? storeLinksOf(config)[0] : undefined;
  if (store) {
    const r = events.parseEventPayload({ ...base, event: "store_outbound", target: store.href, targetCategory: "store" });
    if (!r.ok) out.push(`store_outbound: ${r.reason}`);
  }
  return out;
}

/** Names every missing part. A part whose base (record or config) is missing is not named twice. */
export async function checkWorld(w: World): Promise<Finding[]> {
  const config = w.projects.find((p) => p.slug === w.slug);
  const record = w.registry.find((r) => r.slug === w.slug);
  const needsBoth = new Set(["status", "store-links", "content"]);
  const needsRecord = new Set(["privacy", "support", "deletion"]);
  const findings: Finding[] = [];
  for (const [part, fn] of Object.entries(SYNC_PARTS)) {
    if (needsBoth.has(part) && (!config || !record)) continue;
    if (needsRecord.has(part) && !record) continue;
    if (part === "picture" && !config) continue;
    for (const detail of fn(w, config, record)) findings.push({ part, detail });
  }
  if (config && record) {
    for (const detail of await addressMatrix(w)) findings.push({ part: "address-matrix", detail });
    for (const detail of await events(w)) findings.push({ part: "events", detail });
  }
  return findings;
}

const parts = (f: Finding[]) => [...new Set(f.map((x) => x.part))];

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_SITE_URL;
});
afterEach(() => {
  vi.doUnmock("@/data/projects");
  vi.doUnmock("@/data/public-registry");
  vi.doUnmock("@/lib/analytics/pages");
  vi.resetModules();
});

describe("template: the checks run on the real repository", () => {
  it.each(["ostinato", "lifeos"])("%s (live) has every part", async (slug) => {
    expect(await checkWorld(realWorld(slug))).toEqual([]);
  });
});

describe("template: a complete made-up product", () => {
  it("passes every part", async () => {
    expect(await checkWorld(fixtureWorld())).toEqual([]);
  });
});

/** Each removal takes out one part and nothing else. */
const REMOVALS: Record<string, (w: World) => void> = {
  config: (w) => {
    w.projects = w.projects.filter((p) => p.slug !== w.slug);
  },
  registry: (w) => {
    w.registry = w.registry.filter((r) => r.slug !== w.slug);
  },
  order: (w) => {
    w.sceneOrder = w.sceneOrder.filter((s) => s !== w.slug);
  },
  status: (w) => {
    w.projects.find((p) => p.slug === w.slug)!.status = "beta";
  },
  "store-links": (w) => {
    const rec = w.registry.find((r) => r.slug === w.slug)!;
    rec.surfaces[0].status = "in-development" as never;
  },
  messages: (w) => {
    delete w.messages.de;
  },
  content: (w) => {
    const first = Object.keys(w.content.ja)[0];
    delete w.content.ja[first];
  },
  picture: (w) => {
    w.files = new Set([...w.files].filter((f) => !f.endsWith("icon.png")));
    w.receipts = new Set([...w.receipts].filter((f) => !f.endsWith("icon.png")));
  },
  "picture-size": (w) => {
    delete w.imageDimensions[TEMPLATE_PREVIEW_PATH];
  },
  "picture-origin": (w) => {
    w.receipts = new Set([...w.receipts].filter((f) => !f.endsWith("icon-512.webp")));
  },
  privacy: (w) => {
    w.registry.find((r) => r.slug === w.slug)!.privacyUrl = "/privacy/zz-template";
  },
  support: (w) => {
    w.registry.find((r) => r.slug === w.slug)!.supportUrl = "";
  },
  deletion: (w) => {
    const rec = w.registry.find((r) => r.slug === w.slug)!;
    delete rec.deleteAccountUrl;
    delete rec.deleteAccountSource;
  },
  "hand-lists": (w) => {
    w.handLists["next.config.mjs"] = read("next.config.mjs");
  },
};

describe("template: one part missing, exactly that part is named", () => {
  it("has a removal for every part, and the checker has no part the removals do not cover", () => {
    const checked = new Set([...Object.keys(SYNC_PARTS), "address-matrix", "events"]);
    const covered = new Set([...Object.keys(REMOVALS), "address-matrix", "events"]);
    expect([...checked].sort()).toEqual([...covered].sort());
  });

  it.each(Object.keys(REMOVALS))("without %s", async (part) => {
    const w = fixtureWorld();
    REMOVALS[part](w);
    const found = await checkWorld(w);
    expect(parts(found), JSON.stringify(found)).toEqual([part]);
  });

  it("without the sitemap date (updatedAt): the address matrix is named", async () => {
    const w = fixtureWorld();
    w.registry.find((r) => r.slug === w.slug)!.updatedAt = "";
    const found = await checkWorld(w);
    expect(parts(found), JSON.stringify(found)).toEqual(["address-matrix"]);
  });

  it("the derived parts also fail on their own when their source is gone (not hidden by the skip rule)", async () => {
    const w = fixtureWorld();
    w.registry = w.registry.filter((r) => r.slug !== w.slug);
    expect((await addressMatrix(w)).length).toBeGreaterThan(0);
    expect((await events(w)).join()).toMatch(/product_view/);
  });

  it("without COUNTED_PRODUCTS (the visit count): the events part is named", async () => {
    const w = fixtureWorld();
    w.countedProducts = COUNTED_PRODUCTS;
    const found = await checkWorld(w);
    expect(parts(found), JSON.stringify(found)).toEqual(["events"]);
    expect(found.map((f) => f.detail).join()).toMatch(/not counted on this page/);
  });

  it("without PRODUCT_ORDER (the other order list): the order part is named", async () => {
    const w = fixtureWorld();
    w.productOrder = w.productOrder.filter((s) => s !== w.slug);
    expect(parts(await checkWorld(w))).toEqual(["order"]);
  });

  it("an own delete page without an online request form is named (deletion), once", async () => {
    const w = fixtureWorld();
    w.routes = new Set([...w.routes, "/delete-account/zz-template"]);
    w.registry.find((r) => r.slug === w.slug)!.deleteAccountUrl = "/delete-account/zz-template";
    const found = await checkWorld(w);
    expect(parts(found), JSON.stringify(found)).toEqual(["deletion"]);
    expect(found.map((f) => f.detail).join("\n")).toMatch(/DELETION_PRODUCTS[\s\S]*DATA_REQUEST_PRODUCTS/);
  });

  it("names the language when one of the 14 is missing", async () => {
    const w = fixtureWorld();
    REMOVALS.messages(w);
    const found = await checkWorld(w);
    expect(found.map((f) => f.detail).join("\n")).toContain("de:");
    const w2 = fixtureWorld();
    REMOVALS.content(w2);
    expect((await checkWorld(w2)).map((f) => f.detail).join("\n")).toContain("ja:");
  });
});

describe("template: nothing in mails or contact lists a product", () => {
  // Mails and the contact page carry no per-product code, so a new product needs nothing there. If one starts
  // naming a product slug, this fails and docs/operations/new-product.md must gain that step.
  const files = [
    ...readdirSync(join(ROOT, "src/server")).filter((f) => /^mail.*\.ts$/.test(f)).map((f) => `src/server/${f}`),
    ...readdirSync(join(ROOT, "src/lib/forms")).filter((f) => /^lead.*\.ts$/.test(f)).map((f) => `src/lib/forms/${f}`),
    ...walk(join(ROOT, "src/app/[locale]/contact")).map((f) => f.slice(ROOT.length + 1)),
  ];
  it.each(files)("%s names no product", (file) => {
    const text = read(file);
    for (const p of projects) expect(text, `${file} names "${p.slug}"`).not.toMatch(new RegExp(`["']${p.slug}["']`));
  });
});
