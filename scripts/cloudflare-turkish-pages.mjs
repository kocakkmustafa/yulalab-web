// YL-032 slice a: the Turkish (unprefixed) pages that may be served as ready files, without the Worker.
// An explicit allow list: a page that is not named here is never copied, whatever the build produces.
// Both builds check the list and, with `--turkish-pages`, write the files to READY_DIR, never to the
// page's own address: a ready file at /privacy would answer before the Worker, so a visitor with an
// English browser or a saved language would get Turkish instead of the redirect to /en/privacy. The
// Worker still answers first and uses a file only when its own answer failed.
// docs/cloudflare-preview.md, "Turkish pages". Bundled into the Worker by slice b: no Node imports here.

/**
 * Cloudflare keeps /cdn-cgi/ for itself: only the Worker can read a file there, a visitor cannot
 * (OpenNext keeps its page cache there for the same reason).
 */
export const READY_DIR = "cdn-cgi/_yula_ready";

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

/** The pages that show the deletion form while the forms are open, and the product the form must name. */
export const DELETION_FORMS = Object.freeze({ "/delete-account/lifeos": "lifeos", "/delete-account/motion": "motion" });

const ANY = /^[^<>]*$/;
const ID = /^[\w-]+$/;
const FORM_TAG = { method: /^post$/, novalidate: /^$/, class: ANY };
const EMAIL_FIELD = {
  id: ID, name: /^email$/, type: /^email$/, required: /^$/, maxlength: /^254$/, autocomplete: /^email$/, dir: /^ltr$/, class: ANY, "aria-describedby": ID,
};

/** True when the tag has exactly these attributes, in any order, with such values. */
function isTag(tag, wanted) {
  const inside = tag.replace(/^<[a-z]+|\s*\/?>$/gi, "");
  const found = [...inside.matchAll(/\s+([^\s"'<>/=]+)="([^"]*)"/g)];
  return found.map((m) => m[0]).join("") === inside && found.length === Object.keys(wanted).length
    && Object.entries(wanted).every(([name, value]) => found.some((m) => m[1].toLowerCase() === name && value.test(m[2])));
}

/**
 * Takes the one form a page may hold out of its markup, or returns null when it is not exactly that form: the empty
 * deletion form of AccountDeletionRequestForm.tsx, inside the main text, for this product. One field, for the e-mail
 * address, without a value; no address to send to. Only the form's own two tags and that field are taken out; all the
 * rest stays and meets the rules below, so a second field, a frame or another form is refused as on every other page.
 */
function withoutDeletionForm(markup, product) {
  const main = first(markup, /(<main\b[\s\S]*<\/main>)/i);
  const [, before, open, inside, after] = /^([\s\S]*?)(<form\b[^>]*>)([\s\S]*?)<\/form>([\s\S]*)$/i.exec(main) ?? [];
  const fields = inside?.match(/<input\b[^>]*>/gi) ?? [];
  if (fields.length !== 1 || !isTag(open, FORM_TAG) || !isTag(fields[0], EMAIL_FIELD)) return null;
  const box = before.slice(before.lastIndexOf("<div", before.lastIndexOf("data-account-deletion-request=")));
  if (!/^<div\b[^>]*\sdata-account-deletion-request="true"/.test(box) || first(box, /^<div\b[^>]*\sdata-product="([^"]*)"/) !== product) return null;
  return markup.replace(main, () => before + inside.replace(fields[0], "") + after);
}

/** The page that shows the contact form while the forms are open (YL-091; a file only behind its own switch). */
export const CONTACT_PAGE = "/contact";

const LEAD_FORM_TAG = { method: /^post$/, novalidate: /^$/, "aria-busy": /^false$/, class: ANY };
const field = (name, more) => ({ id: ID, name: new RegExp(`^${name}$`), class: ANY, ...more });
const REQUIRED = /^$/;
/** Every control of LeadForm.tsx in its order, as the server renders it: nothing filled in. "productSlug" stands there only while the studio is closed. */
const LEAD_FIELDS = [
  ["input", field("name", { required: REQUIRED, maxlength: /^120$/, autocomplete: /^name$/ })],
  ["input", field("email", { type: /^email$/, dir: /^ltr$/, required: REQUIRED, maxlength: /^254$/, autocomplete: /^email$/ })],
  ["input", field("company", { maxlength: /^160$/, autocomplete: /^organization$/ })],
  ["select", field("intent")],
  ["select", field("productSlug")],
  ["textarea", field("message", { required: REQUIRED, maxlength: /^4000$/, rows: /^6$/ })],
  ["input", { id: ID, name: /^website$/, tabindex: /^-1$/, autocomplete: /^off$/, value: /^$/ }],
  ["input", { type: /^checkbox$/, name: /^consent$/, required: REQUIRED, class: ANY }],
];
const SUBMIT = { type: /^submit$/, disabled: /^$/, style: ANY, class: ANY };
/** The choices as they stand before anybody touched them; `*` is the one the form starts with. */
const choices = (...values) => new RegExp(`^${values.map((v) => `<option value="${v.replace("*", "")}"${v.endsWith("*") ? ' selected=""' : ""}>[^<>]*</option>`).join("")}$`);
const STUDIO_OPEN = choices("product", "studio*", "partnership", "press", "privacy");
const STUDIO_CLOSED = choices("product*", "partnership", "press", "privacy");
const NO_PRODUCT_CHOSEN = /^<option value="" selected="">[^<>]*<\/option>(?:<option value="[a-z0-9-]+">[^<>]*<\/option>)+$/;

/**
 * The same for the contact page: takes the empty form of LeadForm.tsx out of the main text, or returns null when it is not
 * exactly that form. Only the form's two tags and the controls named above go, each with nothing filled in; the rest stays
 * and meets the rules below.
 */
function withoutContactForm(markup) {
  const main = first(markup, /(<main\b[\s\S]*<\/main>)/i);
  const [, before, open, inside, after] = /^([\s\S]*?)(<form\b[^>]*>)([\s\S]*?)<\/form>([\s\S]*)$/i.exec(main) ?? [];
  if (!open || !isTag(open, LEAD_FORM_TAG)) return null;
  const found = inside.match(/<input\b[^>]*>|<(select|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi) ?? [];
  const contents = found.map((whole) => whole.replace(/^<[^>]*>|<\/[a-z]+>$/gi, ""));
  const studio = STUDIO_OPEN.test(contents[3]);
  const wanted = LEAD_FIELDS.filter((_, i) => !studio || i !== 4);
  if (found.length !== wanted.length || !wanted.every(([kind, attributes], i) => found[i].startsWith(`<${kind} `) && isTag(/^<[^>]*>/.exec(found[i])[0], attributes)
    && (kind !== "select" ? contents[i] === "" : i === 3 ? studio || STUDIO_CLOSED.test(contents[i]) : NO_PRODUCT_CHOSEN.test(contents[i])))) return null;
  const buttons = inside.match(/<button\b[^>]*>/gi) ?? [];
  if (buttons.length !== 1 || !isTag(buttons[0], SUBMIT) || /<(?:object|embed)\b|\scontenteditable\b/i.test(inside)) return null;
  return markup.replace(main, () => before + found.reduce((rest, whole) => rest.replace(whole, ""), inside) + after);
}

const textOf = (html) => html.replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160|#xa0);/gi, " ").replace(/\s+/g, " ").trim();
const first = (html, pattern) => html.match(pattern)?.[1] ?? "";

/**
 * Problems of one built page. Every rule reads the HTML as a visitor without script gets it.
 * `preview`: a preview build puts noindex on every page (YL-031), so the rule is off only there.
 * `demo`: a product page (YL-039, cloudflare-turkish-address.mjs), whose demo has fields that send nothing.
 * `formsOpen`: the build was made with LEADS_ENABLED=1. Then the two pages of DELETION_FORMS must hold their empty form,
 * exactly that one, and CONTACT_PAGE its own; on every other page, and while the forms are closed, a form is refused.
 */
export function turkishPageProblems(html, url, { contact = "main", preview = false, demo = false, formsOpen = false } = {}) {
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
  const whole = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  const product = formsOpen && Object.hasOwn(DELETION_FORMS, url) ? DELETION_FORMS[url] : null;
  const contactForm = formsOpen && url === CONTACT_PAGE;
  const without = contactForm ? withoutContactForm(whole) : product && withoutDeletionForm(whole, product);
  need(!(product || contactForm) || without !== null, `the forms are open and it does not hold exactly its own empty ${contactForm ? "contact" : "deletion"} form`);
  const markup = without ?? whole;
  need(demo ? !/<(?:form|iframe)\b|\sformaction=/i.test(markup)
    : !/<(?:form|input|textarea|iframe)\b|\s(?:formaction|contenteditable)=/i.test(markup) && !/<select\b/i.test(first(markup, /(<main\b[\s\S]*<\/main>)/i)), "holds a form");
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

// React does not own the links, so they would stay, for the wrong page, after a move without a full load.
export const LEAVE = "(()=>{const p=location.pathname,n=document.currentScript.parentNode,"
  + "t=setInterval(()=>{if(location.pathname!==p){n.remove();clearInterval(t)}},200)})()";

/**
 * The ready file of a page: the built HTML plus plain links to the other languages, because the
 * language menu needs script. The links come first in the body, where React skips an element it does
 * not know, and clear the fixed header (120px on wide screens, globals.css).
 * @param {string} html
 * @param {string} url
 * @param {Record<string, string>} names LOCALE_LABELS
 */
export function withLanguageLinks(html, url, names) {
  const links = Object.entries(names).filter(([locale]) => locale !== "tr").map(([locale, name]) =>
    `<a href="/${locale}${url}" hreflang="${locale}" lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}" style="text-decoration:underline;padding:.25rem 0">${name}</a>`);
  const nav = '<nav aria-label="Diğer diller" data-ready-languages="" style="display:flex;flex-wrap:wrap;align-items:center;'
    + `gap:.25rem 1rem;padding:8rem 1.5rem 0;font-size:.875rem;line-height:1.5"><span>Diğer diller:</span>${links.join("")}<script>${LEAVE}</script></nav>`;
  const parts = html.split(/(<body\b[^>]*>)/i);
  if (parts.length !== 3) throw new Error(`${url}: the page must have exactly one body tag`);
  return parts[0] + parts[1] + nav + parts[2];
}
