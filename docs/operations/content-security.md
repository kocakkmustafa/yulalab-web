# Content security rule of the pages (YL-102)

One text, `contentSecurityPolicy()` in `next.config.mjs`. Next and Netlify send it from there; `scripts/cloudflare-static-config.mjs` derives the Cloudflare `_headers` and the Worker's answer rules from the same text. It is binding, there is no report-only copy, and no address receives reports: nothing about visitors is collected. The two private pages (`/data-request/verify`, `/motion/consent`) are answered by their own route with their own, stricter rule and a new nonce per answer; they get no second header.

## Why each line is what it is
| Line | Who needs it |
| --- | --- |
| `default-src 'self'` | everything not named below, for example the web manifest |
| `script-src 'self' 'unsafe-inline'` | Next: the inline scripts with each page's start-up data (`self.__next_f.push`), and the theme script in `src/app/[locale]/layout.tsx` and `src/app/global-not-found.tsx`, which must run before the first paint. See "Without 'unsafe-inline'" |
| `script-src-attr 'none'` | nobody: React attaches its handlers from code, no page holds an `onclick=` or `onerror=` attribute |
| `style-src 'self' 'unsafe-inline'` | only browsers that do not know the next two lines |
| `style-src-elem 'self'` and three fingerprints | our style files. The fingerprints are the only `<style>` elements there are: Next's built-in error page, Next's built-in not-found page, and the `<noscript>` block of the 3D home page (`YulaExperience.tsx`) |
| `style-src-attr 'unsafe-inline'` | `style={{…}}` in components: the server writes it as an attribute. Fingerprints do not work for these in all browsers; replacing it means moving every such value into a style file |
| `font-src 'self'` | `next/font` copies the fonts into the build |
| `img-src 'self' data:` | our pictures; `data:` for the small drawings in `src/app/globals.css` |
| `connect-src 'self'` | forms, the invisible form check, page data, visit counting: all our own `/api/*` |
| `media-src`, `worker-src`, `frame-src`, `object-src` `'none'` | nobody: no video or sound file (the 3D sound is computed), no worker, no embedded page. The form check computes in the page itself (`src/lib/forms/altcha-client.ts`) |
| `base-uri 'none'` | nobody: no page has a `<base>` |
| `form-action 'self'` | the "Reload" button of Next's error page; our forms send from code |
| `frame-ancestors 'none'` | nobody may embed the site |

Development (`next dev`) also gets `'unsafe-eval'` and inline `<style>` elements for hot reload.

## When something new is needed
A new `<style>` element, worker, sound file, embedded page or outside address is stopped until its line is here. Prefer a style file. After a Next update `tests/content-security.test.ts` may turn red because Next changed the style of its error page: check the new text and put its fingerprint in.

## Proof
- `tests/content-security.test.ts`: the exact rule, the rule per kind of page on both serving paths, the fingerprints from their sources.
- `e2e/content-security.spec.ts` (3D off) and `e2e/experience-content-security.spec.ts` (3D on): every kind of page is loaded, scrolled, typed into and clicked with nothing stopped; injected handlers, styles, workers, blob pictures and a base address are stopped.

## Without 'unsafe-inline' for scripts
**A nonce (one-time permission) for all pages: not built.** Next 16.5.2 can only put a nonce into a page it renders for that one visit ("you must use dynamic rendering", "Static optimization and Incremental Static Regeneration (ISR) are disabled", "Pages cannot be cached by CDNs": `node_modules/next/dist/docs/app/guides/content-security-policy.md`). `@opennextjs/cloudflare` 1.21.1 runs that same Next, so the same holds there; the copied pages on Cloudflare are files and cannot hold a value that is new per visit. NONCE_NUMBERS

A nonce in a ready page would be the same for every visitor, which is no protection. The two pages that are never ready already have a real one.

**Next's own fingerprints (`experimental.sri`): not used.** They mark script files, not the inline scripts, and the feature is experimental (same document).

**Fingerprints of the inline scripts: built, switched off.** `scripts/script-fingerprints.mjs` writes `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-…'">` into every ready page of a finished build. The page stays ready, nothing runs per visit. The header stays as it is and both apply, so an injected inline script is stopped even though the header allows it. Not in the header, because the scripts differ per page: FINGERPRINT_NUMBERS

It is off because a page whose fingerprint does not fit stays without function: any step that changes a page after it (a proxy that rewrites HTML, a script inserted by the host) would break it. To switch it on:
1. Next or Netlify: `node scripts/script-fingerprints.mjs .next` right after `next build`. Cloudflare: `node scripts/script-fingerprints.mjs .open-next` as the last step of `cf:build`, before the upload.
2. Remove the test "is off" in `tests/content-security.test.ts`, run both browser specs on that build.
3. On a preview: open a page of each kind, check that the served HTML equals the built file.

Way back: build without the step.
