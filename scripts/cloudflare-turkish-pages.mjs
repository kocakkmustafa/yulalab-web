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

/**
 * The form of LeadForm.tsx as the server renders it, tag by tag: nothing filled in, the choices as they stand at the start.
 * Classes are left out, the changing part of the ids is "id", every text is "t", all in small letters. The product list
 * stands there only while the studio is closed. When the component changes, this changes with it: tests/cloudflare-turkish-forms.test.tsx.
 */
const row = (name, control) => `<div><label for="id-${name}">t</label>${control}</div>`;
/** The choices before anybody touched them; `*` is the one the form starts with. */
const choice = (name, values, id = name) => row(id, `<select id="id-${id}" name="${name}">${values.map((v) => `<option value="${v.replace("*", "")}"${v.endsWith("*") ? ' selected=""' : ""}>t</option>`).join("")}</select>`);
const leadForm = (subject) => '<form novalidate="" aria-busy="false" method="post">'
  + row("name", '<input id="id-name" required="" maxlength="120" autocomplete="name" name="name"/>')
  + row("email", '<input id="id-email" type="email" dir="ltr" required="" maxlength="254" autocomplete="email" name="email"/>')
  + row("company", '<input id="id-company" maxlength="160" autocomplete="organization" name="company"/>')
  + subject
  + row("message", '<textarea id="id-message" name="message" required="" maxlength="4000" rows="6"></textarea>')
  + '<div aria-hidden="true" style="position:absolute;inset-inline-start:-9999px"><label for="id-website">t</label><input id="id-website" tabindex="-1" autocomplete="off" name="website" value=""/></div>'
  + '<label><input type="checkbox" required="" name="consent"/><span>t<a href="/privacy">t</a></span></label>'
  + '<div id="id-outcome" role="status" aria-live="polite"></div><button type="submit" disabled="" style="outline-color:var(--yula-focus)">t</button>'
  + '<noscript><p>t<a href="mailto:support@yulalab.com">t</a></p></noscript></form>';
export const EMPTY_CONTACT_FORM = leadForm(choice("intent", ["product", "studio*", "partnership", "press", "privacy"]));
const STUDIO_CLOSED = leadForm(choice("intent", ["product*", "partnership", "press", "privacy"]) + choice("productslug", ["*"], "product"));
/** One product to choose: a name, no number of anybody. */
const PRODUCT = /<option value="([a-z]+(?:-[a-z]+)*)">[^<>\d]{1,40}<\/option>/g;

function shapeOf(form) {
  const id = first(form, /\sid="([\w-]+)-name"/);
  const plain = form.replace(/\sclass="[^"<>]*"/g, "").replace(/<!-- -->/g, "").replace(/>[^<>]+/g, (text) => (text.trim() === ">" ? ">" : ">t"));
  return (id ? plain.replaceAll(`"${id}-`, '"id-') : plain).toLowerCase();
}

/**
 * The same for the contact page: takes the empty form of LeadForm.tsx out of the main text, or returns null when it is not
 * exactly that form, tag by tag, or stands where nobody sees or can use it. The rest of the page meets the rules below.
 */
function withoutContactForm(markup) {
  const main = first(markup, /(<main\b[\s\S]*<\/main>)/i);
  const [, before, form, after] = /^([\s\S]*?)(<form\b[\s\S]*?<\/form>)([\s\S]*)$/i.exec(main) ?? [];
  if (!form || /<(?:template|noscript|fieldset)\b|<[^>]*[\s"'/](?:hidden|inert)(?=[\s=/>])/i.test(before.replace(/\sclass="[^"<>]*"/g, " "))) return null;
  const [, start, list, end] = /^([\s\S]*name="productSlug"[^>]*><option value="" selected="">[^<>]*<\/option>)([\s\S]*?)(<\/select>[\s\S]*)$/.exec(form) ?? [];
  if (start === undefined) return shapeOf(form) === EMPTY_CONTACT_FORM ? markup.replace(main, () => before + after) : null;
  const products = [...list.matchAll(PRODUCT)];
  const right = products.length > 0 && products.map((m) => m[0]).join("") === list && new Set(products.map((m) => m[1])).size === products.length;
  return right && shapeOf(start + end) === STUDIO_CLOSED ? markup.replace(main, () => before + after) : null;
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
  // A tag with "-" in its name is a control of its own kind; a button may do something here, but carry nothing.
  need(!/<(?:object|embed|frame|[a-z]+-[a-z-]+)\b/i.test(markup) && (demo ? !/<(?:form|iframe)\b|[\s"'/]formaction\b/i.test(markup)
    : !/<(?:form|input|textarea|iframe)\b|<[^>]*[\s"'/](?:formaction|contenteditable)\b|<button\b[^>]*\s(?:name|value)=/i.test(markup) && !/<select\b/i.test(first(markup, /(<main\b[\s\S]*<\/main>)/i))), "holds a form");
  need(!/<!--(?!(?: |\$[?!]?|\/\$|\/?&)-->)/.test(whole), "holds a comment that is not React's");
  need(!/<base\b|<script\b[^>]*\ssrc=(?!"\/(?!\/))/i.test(html), "takes its addresses or a script from elsewhere");
  // Next's own page data names the nonce it does not have: "nonce":"$undefined".
  need(!/\snonce=|'nonce-|\bnonce\\?":\\?"(?!\$undefined)/i.test(html), "holds a per-answer nonce");
  need(!/csrf|data-altcha/i.test(html) && !(/\bchallenge\\?":/.test(html) && /\bsignature\\?":/.test(html)), "holds a proof that is good once");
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
