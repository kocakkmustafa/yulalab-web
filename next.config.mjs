import { readFileSync } from "node:fs";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Security headers applied to every response. Apple/Google submit
// reviewers (and Lighthouse / Mozilla Observatory) check these.
const isDev = process.env.NODE_ENV === "development";
// Exact public UI locales only. Capability pages own a nonce policy, while
// unrelated and unsupported paths continue to receive the general policy.
// The former English address goes straight to its target. Permanent, like ENGLISH_PREFIX_STATUS (src/i18n/locales.ts).
const fromEnglish = (source, destination) => ({ source: `/en${source}`, destination, permanent: true });
const verificationLocales = ["tr", "en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];
// Kept in step with src/i18n (tests/static-contract.test.ts): English is the language of an address without one.
const prefixedLocales = verificationLocales.filter((locale) => locale !== "en");

// YENI-32-B / YENI-32 remainder: `Cross-Origin-Resource-Policy: same-origin` goes on every path
// (pages in every locale including the unprefixed English ones, API answers, 404s) EXCEPT the static
// files below, so social previews, e-mail clients and other sites keep embedding them. One rule with
// a negative lookahead instead of a list of page routes: scripts/cloudflare-static-config.mjs turns
// it into one `/*` rule plus one `! Cross-Origin-Resource-Policy` rule per exception, which keeps
// `_headers` far under its 100-rule limit (the old per-locale list left the unprefixed pages out).
// Every file under public/ must fall under one of these exceptions (tests/headers.test.ts walks it).
// `rss` (the per-locale feeds /rss/<locale>) is excluded like /rss.xml: feeds are read, not embedded,
// and both stay as they were before.
const corpFreePrefixes = ["_next", "_img", "og", "opengraph-image", "brand", "experience", "\\.well-known", "rss"];
const corpFreeFiles = [
  "icon\\.svg",
  "apple-icon\\.svg",
  "favicon\\.ico",
  "manifest\\.webmanifest",
  "portfolio-registry\\.json",
  "robots\\.txt",
  "sitemap\\.xml",
  "rss\\.xml",
  "version\\.json",
];
// public/projects/<slug>/<file> (exactly two segments; the page /projects/<slug> is one segment).
const corpSource = `/:path((?!(?:${corpFreePrefixes.join("|")})/|(?:${corpFreeFiles.join("|")})$|projects/[^/]+/[^/]+$).*)`;
// WEB-180-E: variants written by scripts/build/image-variants.mjs (git-ignored). Absent before the
// script ran (plain `next dev`): the loader then returns every source unchanged.
function imageVariantManifest() {
  try {
    return JSON.stringify(JSON.parse(readFileSync(new URL("./public/_img/manifest.json", import.meta.url), "utf8")));
  } catch {
    return "{}";
  }
}

// YL-102: the built-in error and not-found page of Next, the only <style> elements while the 3D opening is
// off. tests/content-security.test.ts recomputes both from the installed Next.
export const STYLE_ELEMENT_HASHES = [
  "'sha256-Wwucq8eX2r0YFymkQhDXm5hN0+FfSvI3s4JSSaqa4iw='",
  "'sha256-Z5XTK23DFuEMs0PwnyZDO9SWxemQ5HxcpVaBNuUJyWY='",
];
// YL-102: the two <style> elements of the 3D opening (YulaExperience.tsx): the one in <noscript> and
// FIRST_VIEW_CSS with the class names of the build. tests/content-security-opening.test.tsx recomputes both.
export const OPENING_STYLE_HASHES = [
  "'sha256-2Eq+xsx2PJXvrD4Jxbkg7mVJCnpVTD5AbLpmdVM8VtM='",
  "'sha256-ljxlfdIWdEFSQsgC+oB/JBPLkfMETJhkgh3RxMU6CQ4='",
];

/**
 * YL-102: what a page may load; first party only. Reason per line: docs/operations/content-security.md.
 * scripts/cloudflare-static-config.mjs derives the Cloudflare `_headers` from this same text.
 */
export function contentSecurityPolicy({ dev = isDev, opening3d = process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1" } = {}) {
  return [
    "default-src 'self'",
    // Next writes its start-up data as inline scripts that differ per page, hence 'unsafe-inline'.
    // 'unsafe-eval' only in dev: Fast Refresh patches modules with eval(). Production never gets it.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    // No event-handler attribute (onerror=…) exists in our pages.
    "script-src-attr 'none'",
    // style-src only counts in browsers that do not know the two lines after it.
    "style-src 'self' 'unsafe-inline'",
    // Dev adds <style> elements for hot reload. Those of the 3D opening can also appear after a move from any
    // other page, so every page of such a build names them.
    `style-src-elem 'self' ${dev ? "'unsafe-inline'" : [...STYLE_ELEMENT_HASHES, ...(opening3d ? OPENING_STYLE_HASHES : [])].join(" ")}`,
    "style-src-attr 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "media-src 'none'",
    "worker-src 'none'",
    // No project embeds a live page (ProjectAsset kind "live" is unused;
    // captures only). Re-enabling an embed needs its origin listed here.
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "upgrade-insecure-requests",
  ].join("; ");
}

const securityHeaders = [
  // HSTS — force HTTPS for 2 years, include subdomains, preload-eligible
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  // YENI-32-B: the site opens no window that needs its opener (no OAuth, payment or share popup;
  // outbound target=_blank links carry rel=noopener), so full isolation is safe.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Disable MIME-sniffing
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Block legacy framing (clickjacking)
  { key: "X-Frame-Options", value: "DENY" },
  // Modern frame-ancestors control (covered also by CSP below)
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  // No camera / mic / geolocation usage on this site
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  },
  { key: "Content-Security-Policy", value: contentSecurityPolicy() },
];

// WEB-182: commit SHA of this build, inlined so the dynamic /api/health can report it at run time.
// Workers Builds exposes WORKERS_CI_COMMIT_SHA (and Netlify COMMIT_REF) while building; the Worker does
// not see it later. Same sources and order as buildSha() in src/server/platform.ts; "" unless a full SHA.
/** @param {Record<string, string | undefined>} [source] */
export function buildShaAtBuild(source = process.env) {
  const raw = source.YULA_BUILD_SHA || source.COMMIT_REF || source.VERCEL_GIT_COMMIT_SHA || source.WORKERS_CI_COMMIT_SHA || "";
  return /^[0-9a-f]{40}$/i.test(raw) ? raw.toLowerCase() : "";
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // YL-041: the browser fills the gaps of its few texts itself; the parser for the whole message syntax stays on the
  // server. Same name and place as the `precompile` option of next-intl uses, for the browser files only.
  turbopack: { resolveAlias: { "use-intl/format-message": { browser: "./src/i18n/format-message.browser.ts" } } },
  reactStrictMode: true,
  // WEB-P2-01b: inline the Lab demo flags at build. Pages revalidate (ISR) at
  // runtime where Netlify's toml env is not present; without inlining a
  // re-render would silently close the demos. Unset stays "" (closed).
  env: {
    // WEB-152: W8 build flag, always defined so the bundler can drop the dead branch.
    NEXT_PUBLIC_W8_EXPERIENCE: process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1" ? "1" : "0",
    // YL-079, YL-103: always defined for the same reason, and fixed at build so that pages and server agree.
    NEXT_PUBLIC_ATTRIBUTION_ENABLED: process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED === "1" ? "1" : "0",
    NEXT_PUBLIC_FIELD_SPEED_ENABLED: process.env.NEXT_PUBLIC_FIELD_SPEED_ENABLED === "1" ? "1" : "0",
    // YL-104: the new look of the list and content pages; off until the founder says otherwise.
    NEXT_PUBLIC_JOURNEY_PAGES: process.env.NEXT_PUBLIC_JOURNEY_PAGES === "1" ? "1" : "0",
    // YL-106: the scroll scene of the projects list; does nothing without the line above.
    NEXT_PUBLIC_JOURNEY_SCENE: process.env.NEXT_PUBLIC_JOURNEY_SCENE === "1" ? "1" : "0",
    YULA_IMG_VARIANTS: imageVariantManifest(),
    LIFEOS_DEMO_ENABLED: process.env.LIFEOS_DEMO_ENABLED ?? "",
    OSTINATO_DEMO_ENABLED: process.env.OSTINATO_DEMO_ENABLED ?? "",
    BRAAVOLABS_DEMO_ENABLED: process.env.BRAAVOLABS_DEMO_ENABLED ?? "",
    // WEB-182: the commit SHA for /api/health, read while building (see buildShaAtBuild).
    YULA_BUILD_SHA: buildShaAtBuild(),
  },
  poweredByHeader: false,
  // (Next 16 renamed skipMiddlewareUrlNormalize to skipProxyUrlNormalize; the file stays src/middleware.ts.)
  // Preserve middleware-produced origins verbatim. Without this, Next's
  // production adapter can normalize a 127.0.0.1 canonical locale redirect
  // back to localhost after the middleware has returned it.
  skipProxyUrlNormalize: true,
  images: {
    // WEB-180-E: build-time WebP variants under /_img, no /_next/image. Widths stay on the variant ladder.
    // Only while the W8 flag is off (the build that ships): the 3D experience hard-codes
    // `/_next/image?url=…` addresses, which a custom loader would turn into 404s, so the flag-on
    // regression build keeps Next's default loader and sizes.
    ...(process.env.NEXT_PUBLIC_W8_EXPERIENCE === "1"
      ? {}
      : {
          loader: "custom",
          loaderFile: "./src/lib/image-loader.ts",
          deviceSizes: [640, 828, 1080, 1200, 1920],
          imageSizes: [64, 128, 256, 384],
        }),
    remotePatterns: [
      // YENI-32-B: exact hosts only. No next/image source in the repo is remote today; these are the
      // only hosts of the two sibling products that the repo names.
      { protocol: "https", hostname: "braavolabs.com" },
      { protocol: "https", hostname: "www.braavolabs.com" },
      { protocol: "https", hostname: "burunfark.com" },
      { protocol: "https", hostname: "kocakkmustafa.github.io" },
    ],
  },
  experimental: {
    globalNotFound: true,
    optimizePackageImports: ["lucide-react"],
    // YL-041: fewer, larger script files. A page asked for 10 to 12, half of them 1 to 5 KB, and on a slow phone line each
    // costs a round trip of its own. Bytes of minified code before compression; the default is 20000. The price is that
    // two pages can carry the same small part twice. scripts/quality/js-budget.mjs limits both: files per page and total.
    turbopackChunking: { minChunkSize: 50_000 },
  },
  // Founder decision 2026-11-18: the Burun Farkı product page is removed.
  // Old links and the store marketing URL keep working: permanent redirect to
  // the product list, in every locale. /privacy/burunfarki stays live.
  async redirects() {
    return [
      { source: "/projects/burunfarki", destination: "/projects", permanent: true },
      fromEnglish("/projects/burunfarki", "/projects"),
      {
        source: `/:locale(${prefixedLocales.join("|")})/projects/burunfarki`,
        destination: "/:locale/projects",
        permanent: true,
      },
      // WEB-083: the Ostinato privacy page lives at /privacy/motion (the
      // store-registered URL). /privacy/ostinato is the product name people
      // guess; permanent redirect (308) in every locale, English unprefixed.
      { source: "/privacy/ostinato", destination: "/privacy/motion", permanent: true },
      fromEnglish("/privacy/ostinato", "/privacy/motion"),
      {
        source: `/:locale(${prefixedLocales.join("|")})/privacy/ostinato`,
        destination: "/:locale/privacy/motion",
        permanent: true,
      },
      // WEB-010: Braavolabs account deletion lives on www.braavolabs.com (the
      // store-registered address). No yulalab.com page exists; the old path
      // answers a permanent redirect (308) to it in every locale, English unprefixed.
      {
        source: "/delete-account/braavolabs",
        destination: "https://www.braavolabs.com/legal/account-deletion",
        permanent: true,
      },
      {
        source: `/:locale(${verificationLocales.join("|")})/delete-account/braavolabs`,
        destination: "https://www.braavolabs.com/legal/account-deletion",
        permanent: true,
      },
      // WEB-034: the case-study pages were removed while no case is publishable
      // (the gate in src/lib/case-studies.ts stays for a later return). The
      // list and every detail path answer a TEMPORARY redirect (307, not 308:
      // the pages may come back) to the Lab hub, in every locale, English unprefixed.
      { source: "/case-studies/:path*", destination: "/lab", permanent: false },
      // Temporary also under the former /en spelling: this wins over the permanent status of the other /en addresses.
      { source: "/en/case-studies/:path*", destination: "/lab", permanent: false },
      // WEB-180-D: social cards are static files written at build time. The two
      // former runtime addresses answer a permanent redirect (308) to them.
      { source: "/opengraph-image", destination: "/opengraph-image/en.png", permanent: true },
      // One static rule per project: Cloudflare `_redirects` has no mid-path placeholder here.
      ...["braavolabs", "choreia", "gravita", "jablab", "lifeos", "lissom", "ostinato"].map((slug) => ({
        source: `/projects/${slug}/opengraph-image`,
        destination: `/og/projects/${slug}.png`,
        permanent: true,
      })),
      {
        source: `/:locale(${prefixedLocales.join("|")})/case-studies/:path*`,
        destination: "/:locale/lab",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      // YENI-17: Cloudflare preview only. `pnpm cf:build` sets YULA_PREVIEW_NOINDEX=1 so pages the
      // Worker renders carry noindex (the `_headers` file reaches static assets, not these pages).
      // Unset on Netlify and in `pnpm build`: no header, output unchanged. A Netlify build (NETLIFY is
      // set by Netlify itself) ignores the flag, so a mistake in the Netlify panel cannot de-index the live site.
      ...(process.env.YULA_PREVIEW_NOINDEX === "1" && !process.env.NETLIFY
        ? [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }]
        : []),
      {
        source: "/:path*",
        headers: securityHeaders.filter(
          ({ key }) => key !== "Content-Security-Policy" && key !== "Referrer-Policy",
        ),
      },
      {
        // Next preserves config headers over route Response headers. The
        // capability document must own its per-response nonce and referrer
        // policy. Middleware canonicalizes encoded spellings before rendering.
        // The Motion parental-consent page owns its policy the same way.
        source: `/:path((?!(?:(?:${verificationLocales.join("|")})/)?(?:data-request/verify|motion/consent)/?$).*)`,
        headers: securityHeaders.filter(
          ({ key }) => key === "Content-Security-Policy" || key === "Referrer-Policy",
        ),
      },
      // YENI-32-B: pages and API answers are never embeddable by another origin (static files are).
      { source: corpSource, headers: [{ key: "Cross-Origin-Resource-Policy", value: "same-origin" }] },
      {
        // YL-041b: the font files carry their content hash in the name, so a browser may keep them for good
        // (as it did while next/font served them from /_next/static).
        source: "/brand/fonts/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // YL-098: the graphic wordmark of the 3D opening is 3.2 MB of raw bytes and packs to about 84 KB (gzip) or 63 KB (brotli). As
        // `application/octet-stream` (what `.bin` gets by itself) Cloudflare and Next send it unpacked; both pack
        // `text/plain`. The scene reads the bytes only, so the name of the kind changes nothing there.
        // The name carries the content, so a browser may keep it for a year without asking.
        source: "/experience/yula-wordmark-sdf-6a831e6d3140.bin",
        headers: [{ key: "Content-Type", value: "text/plain" }, { key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/experience/values-band-148030d7b566.webp",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // links.yulalab.com (a separate origin) fetches this at runtime
        // (Y-P0-003) — CORS must be explicit and public-GET-only, scoped to
        // just this one static artifact rather than opened site-wide.
        source: "/portfolio-registry.json",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "https://links.yulalab.com" },
          { key: "Access-Control-Allow-Methods", value: "GET" },
          { key: "Cache-Control", value: "public, max-age=300, must-revalidate" },
        ],
      },
    ];
  },
  // The fixed Links alias is resolved in middleware before locale routing.
  // Duplicating it as a config redirect changes adapter ordering and copies
  // incoming query values to the external URL before middleware can filter them.
};

export default withNextIntl(nextConfig);
