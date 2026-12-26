# Content security rule of the pages (YL-102)

One text, `contentSecurityPolicy()` in `next.config.mjs`. Next and Netlify send it from there; `scripts/cloudflare-static-config.mjs` derives the Cloudflare `_headers` and the Worker's answer rules from the same text. It is binding, there is no report-only copy, and no address receives reports: nothing about visitors is collected. The two private pages (`/data-request/verify`, `/motion/consent`) have their own, stricter rule: a new nonce per answer from their route, or, from the ready files on Cloudflare, the fingerprints of exactly their scripts and style (`docs/cloudflare-preview.md`, "Private pages"); they get no second header. Their rule names one kind of picture, `img-src 'self'`, for the tab icon (`public/favicon.ico`) that the browser asks for by itself. The pages themselves show no picture.

## Why each line is what it is
| Line | Who needs it |
| --- | --- |
| `default-src 'self'` | everything not named below, for example the web manifest |
| `script-src 'self' 'unsafe-inline'` | Next: the inline scripts with each page's start-up data (`self.__next_f.push`), and the theme script in `src/app/[locale]/layout.tsx` and `src/app/global-not-found.tsx`, which must run before the first paint. See "Without 'unsafe-inline'" |
| `script-src-attr 'none'` | nobody: React attaches its handlers from code, no page holds an `onclick=` or `onerror=` attribute |
| `style-src 'self' 'unsafe-inline'` | only browsers that do not know the next two lines |
| `style-src-elem 'self'` and two fingerprints | our style files. With the 3D opening off (Netlify and `pnpm build` today) the fingerprints are the only `<style>` elements there are: Next's built-in error page and its built-in not-found page |
| with the 3D opening on (`scripts/cloudflare-profile.mjs` always builds production so): two more fingerprints, `OPENING_STYLE_HASHES` | `src/components/experience/YulaExperience.tsx`: `<style>` with `FIRST_VIEW_CSS` and the one in `<noscript>`. The class names in `FIRST_VIEW_CSS` come from the build: `_8IKkYa_` and the name, where the first part is made from the path of `Experience.module.css`. All finished 3D builds at hand on 2026-12-23, in four folders, gave the same one |
| `style-src-attr 'unsafe-inline'` | `style={{…}}` in components: the server writes it as an attribute. Fingerprints do not work for these in all browsers; replacing it means moving every such value into a style file |
| `font-src 'self'` | the site typeface in `public/brand/fonts`; `next/font` copies IBM Plex Mono into the build |
| `img-src 'self' data:` | our pictures; `data:` for the small drawings in `src/app/globals.css` |
| `connect-src 'self'` | forms, the invisible form check, page data, visit counting: all our own `/api/*` |
| `media-src`, `worker-src`, `frame-src`, `object-src` `'none'` | nobody: no video or sound file (the 3D sound is computed), no worker, no embedded page. The form check computes in the page itself (`src/lib/forms/altcha-client.ts`) |
| `base-uri 'none'` | nobody: no page has a `<base>` |
| `form-action 'self'` | the "Reload" button of Next's error page; our forms send from code |
| `frame-ancestors 'none'` | nobody may embed the site |

Development (`next dev`) also gets `'unsafe-eval'` and inline `<style>` elements for hot reload.

## When something new is needed
A new `<style>` element, worker, sound file, embedded page or outside address is stopped until its line is here. Prefer a style file. After a Next update `tests/content-security.test.ts` may turn red because Next changed the style of its error page: check the new text and put its fingerprint in. `tests/content-security-opening.test.tsx` turns red when a style text of the 3D opening changes, and prints the new fingerprint for `OPENING_STYLE_HASHES`. If the first part of the class names changes (style file moved, another bundler), the test stays green, but the browser spec of the 3D build and the Cloudflare step stop: take the new first part from the built page, put it into that test and renew the fingerprint. `scripts/cloudflare-static-config.mjs` stops the Cloudflare build when a copied ready page (all languages, same components) holds a `<style>` element the rule would stop.

## Proof
- `tests/content-security.test.ts`: the exact rule, the rule per kind of page on both serving paths, the fingerprints from their sources.
- `e2e/content-security.spec.ts` (3D off) and `e2e/experience-content-security.spec.ts` (3D on): the page kinds listed in `e2e/helpers/content-security-suite.ts` are loaded in Chromium, scrolled, typed into and clicked with nothing stopped; injected handlers, styles, workers, blob pictures and a base address are stopped.

## Without 'unsafe-inline' for scripts
**A nonce (one-time permission) for all pages: not built.** Next 16.5.2 can only put a nonce into a page it renders for that one visit ("you must use dynamic rendering", "Static optimization and Incremental Static Regeneration (ISR) are disabled", "Pages cannot be cached by CDNs without additional configuration"; Partial Prerendering is "incompatible with nonce-based CSP" there too: `node_modules/next/dist/docs/app/guides/content-security-policy.md`). `@opennextjs/cloudflare` 1.21.1 runs that same Next, so the same holds there; the copied pages on Cloudflare are files and cannot hold a value that is new per visit.

Tried on 2026-12-22 in a throwaway copy (nonce set in the middleware, read in the root layout), local production builds, 40 answers per address after warm-up:

| | ready pages (now) | with a nonce |
| --- | --- | --- |
| page addresses in `prerender-manifest.json` | 449 | 1 |
| processor time per answer of `next start` (`/`, `/en`, `/projects/lifeos`, `/en/privacy`; addresses of that time) | 3.8 to 6.3 ms | 17.5 to 27.8 ms |
| `Cache-Control` | `s-maxage=31536000` | `private, no-cache, no-store` |
| pages Cloudflare can answer as files, without a Worker call | 403 | 0 |

So every page view would become a Worker call with a full render, above the 10 ms a call may use on the free plan (`docs/cloudflare-preview.md`), and `scripts/cloudflare-static-config.mjs` would stop the build because no ready home page is left. The times are from a Mac under load, not from Cloudflare; the difference counts, not the exact value.

A Worker that writes a new nonce into each ready page would save the render, but every page view would still become a Worker call and the page could no longer be answered as a file. The fingerprints below give the same protection without that call.

A nonce in a ready page would be the same for every visitor, which is no protection. The two pages that are never ready already have a real one.

**Next's own fingerprints (`experimental.sri`): not used.** They mark script files, not the inline scripts, and the feature is experimental (same document).

**Fingerprints of the inline scripts: built, switched off.** `scripts/script-fingerprints.mjs` writes `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-…'">` into every ready page of a finished build (not into Next's own `500.html` nor pages made on demand, such as an unknown address; those keep the header rule). The page stays ready, nothing runs per visit. The header stays as it is and both apply, so an injected inline script is stopped even though the header allows it. Not in the header, because the scripts differ per page: of 7,248 different inline scripts on 449 ready pages only two are on every page; a page has 25 (median) to 42 of them. The line would be 1,367 characters long at the median and over the 2,000 a `_headers` line may have on 43 pages, and 449 pages need more than the 100 rules a `_headers` file may have. Inside the page it costs 1,174 bytes (median) to 1,893 bytes of compressed HTML.

It is off because a page whose fingerprint does not fit stays without function: any step that changes a page after it (a proxy that rewrites HTML, a script inserted by the host) would break it. To switch it on:
1. Next or Netlify: `node scripts/script-fingerprints.mjs .next` right after `next build`. Cloudflare: `node scripts/script-fingerprints.mjs .open-next` after the static step of `cf:build` and of `buildProduction()` in `scripts/cloudflare-profile.mjs`, before its last check.
2. Remove the test "is off" in `tests/content-security.test.ts`, run both browser specs on that build.
3. On a preview: open a page of each kind, check that the served HTML equals the built file.

Way back: build without the step.
