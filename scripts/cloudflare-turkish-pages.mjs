// YL-032 slice a: the Turkish (unprefixed) pages that may be served as ready files, without the Worker.
// An explicit allow list: a page that is not named here is never copied, whatever the build produces.
// `cf:build` checks the list against every build and copies nothing: a ready file at /privacy would
// answer before the Worker, so a visitor with an English browser or a saved language would get Turkish
// instead of today's redirect to /en/privacy. That order is slice b; it turns on `--turkish-pages`.
// docs/cloudflare-preview.md, "Turkish pages".

/**
 * Address -> where the contact address must be readable: "main" (legal and support pages carry it in
 * their own text) or "page" (the footer is enough). `/projects` is here because the old address
 * /projects/burunfarki, used as a store marketing link, redirects to it.
 */
export const TURKISH_STATIC_PAGES = Object.freeze({
  "/accessibility": "main",
  "/delete-account/lifeos": "main",
  "/delete-account/motion": "main",
  "/privacy": "main",
  "/privacy/braavolabs": "main",
  "/privacy/burunfarki": "main",
  "/privacy/lifeos": "main",
  "/privacy/motion": "main",
  "/projects": "page",
  "/support": "main",
  "/terms": "main",
});

const ORIGIN = "https://yulalab.com";
const CONTACT = 'href="mailto:support@yulalab.com';
const MIN_MAIN_TEXT = 500;

// Second lock on the list itself: only these areas may ever be named. `/`, the two private
// verification addresses, api, links, contact, start, studio, lab and every locale prefix fall outside.
const ALLOWED_AREA = /^\/(?:(?:privacy|delete-account)(?:\/(?!(?:index|verify|confirm|consent)$)[a-z0-9]+(?:-[a-z0-9]+)*)?|terms|accessibility|support|projects)$/;

/** Problems of the list itself. `isRedirected(url)` tells whether a `_redirects` rule owns the address. */
export function turkishListProblems(urls, isRedirected) {
  return urls.flatMap((url) => [
    ...(ALLOWED_AREA.test(url) ? [] : [`${url}: outside the areas a ready Turkish page may come from`]),
    ...(isRedirected(url) ? [`${url}: a _redirects rule owns this address`] : []),
  ]);
}

const textOf = (html) => html.replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160|#xa0);/gi, " ").replace(/\s+/g, " ").trim();
const first = (html, pattern) => html.match(pattern)?.[1] ?? "";

/**
 * Problems of one built page. Every rule reads the HTML as a visitor without script gets it.
 * `preview`: a preview build puts noindex on every page (YL-031), so the rule is off only there.
 */
export function turkishPageProblems(html, url, { contact = "main", preview = false } = {}) {
  const out = [];
  const visible = html.replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "");
  const main = first(visible, /(<main\b[\s\S]*<\/main>)/i);
  const need = (ok, problem) => ok || out.push(`${url}: ${problem}`);

  // Complete without script.
  need(/<html\b[^>]*\slang="tr"/i.test(visible), 'the language is not "tr"');
  need(textOf(first(visible, /<title\b[^>]*>([^<]*)<\/title>/i)), "no title");
  need(textOf(first(main, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i)), "no heading in the main text");
  need(textOf(main).length >= MIN_MAIN_TEXT, `main text under ${MIN_MAIN_TEXT} characters`);
  // React marks a part that script swaps in later with <!--$?--> or <!--$!--> and ids B:n / S:n.
  need(!/<!--\$[?!]-->|\bstyle="[^"]*(?:opacity:\s*0(?![.\d])|visibility:\s*hidden|display:\s*none)/i.test(main)
    && !/\sid="[BS]:|BAILOUT_TO_CLIENT_SIDE_RENDERING/.test(html), "part of the main text appears only with script");
  need((contact === "main" ? main : visible).includes(CONTACT), "no contact address");
  const canonical = [...visible.matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/gi)].map((m) => first(m[0], /\bhref="([^"]*)"/i));
  need(canonical.length === 1 && canonical[0] === `${ORIGIN}${url}`, "the canonical link is not the page's own address");

  // Nothing that belongs to one visitor, one answer or a closed surface.
  // (The language and theme menus in the header and footer are plain <select>s and hold no visitor data.)
  const markup = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  need(!/<(?:form|input|textarea|iframe)\b|\s(?:formaction|contenteditable)=/i.test(markup) && !/<select\b/i.test(main), "holds a form");
  need(!/\snonce=/i.test(html), "holds a per-answer nonce");
  // Next's inline page data writes & as &; addresses may be percent-encoded.
  const plain = html.replace(/\\u0026|&amp;/gi, "&").replace(/%2f/gi, "/").replace(/%40/g, "@");
  need(!/data-request\/verify|motion\/consent|[?&][\w-]*(?:token|code|session|signature)=/i.test(plain), "names a private verification address or a token");
  need(!/http-equiv=["']?(?:set-cookie|refresh)\b/i.test(html), "sets a cookie or moves the visitor on");
  const mails = plain.match(/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g) ?? [];
  need(mails.every((a) => /@yulalab\.com$|\.(?:png|jpe?g|webp|avif|svg)$/i.test(a)), "holds an e-mail address outside yulalab.com");
  need(!/data-testid="lab-demo/i.test(html), "holds a Lab experiment");
  need(preview || !/<meta\b[^>]*\bcontent=["'][^"']*(?:noindex|none)\b/i.test(visible), "is marked noindex");
  return out;
}
