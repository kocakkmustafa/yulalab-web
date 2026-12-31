import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { MOTION_CONSENT_COPY } from "@/data/motion-consent-copy";
import { motionConsentEndpoint } from "@/data/motion-consent-config";
import { formatDate } from "@/lib/locale-format";
import { privateLanguageLine } from "@/i18n/language-line";
import { THEME_BOOTSTRAP, THEME_COLORS } from "@/lib/theme";

// Capability page for Motion parent/guardian approval. Like the data-request
// verification page it is independent of the main layout: its policy
// names its own scripts and CSS, and the only allowed connection is the
// configured Motion Core function. The link token lives in the URL fragment,
// is removed from the address bar before any request, and is only ever sent
// in a POST body to that function.
const STYLES = `
  :root { color-scheme: dark; --bg:#09060e; --panel:#15101d; --ink:#f7f4ff; --muted:#d1c9dc; --border:#625370; --link:#e3d9ff; --focus:#c4b5fd; --danger:#ffb4a8; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  :root[data-theme="light"] { color-scheme:light; --bg:#f5f3ee; --panel:#fffefa; --ink:#17141e; --muted:#4b4455; --border:#756a81; --link:#4f3181; --focus:#6035a0; --danger:#9d1c0c; }
  @media (prefers-color-scheme:light) { :root:not([data-theme="dark"]) { color-scheme:light; --bg:#f5f3ee; --panel:#fffefa; --ink:#17141e; --muted:#4b4455; --border:#756a81; --link:#4f3181; --focus:#6035a0; --danger:#9d1c0c; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--ink); }
  main { width: 100%; max-width: 560px; padding: clamp(24px, 5vw, 48px); border: 1px solid var(--border); border-radius: 24px; background: var(--panel); overflow-wrap: anywhere; }
  .brand { margin: 0 0 24px; color: var(--muted); font-size: .75rem; letter-spacing: .18em; }
  h1 { margin: 0; font-size: clamp(1.75rem, 6vw, 2.5rem); line-height: 1.15; letter-spacing: -.035em; }
  :lang(hi) h1,:lang(ar) h1 { line-height:1.4; letter-spacing:normal; }
  :lang(ko) { word-break:keep-all; overflow-wrap:anywhere; }
  :lang(zh-Hans),:lang(ja) { line-break:strict; }
  p { line-height: 1.65; color: var(--muted); }
  .request p { margin: 8px 0; color: var(--ink); }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 16px; }
  button { min-height: 48px; max-width: 100%; padding: 12px 24px; border: 1px solid var(--ink); border-radius: 999px; background: var(--ink); color: var(--panel); font: inherit; font-weight: 650; cursor: pointer; }
  button.secondary { background: transparent; color: var(--ink); }
  button.danger { border-color: var(--danger); background: transparent; color: var(--danger); }
  button:disabled { cursor: wait; opacity: .75; }
  button:focus-visible, a:focus-visible { outline: 3px solid var(--focus); outline-offset: 5px; }
  #warning, #withdraw-warning { color: var(--danger); }
  #status { margin: 0; }
  #status:not(:empty), noscript p { margin-top: 24px; padding: 16px; border: 1px solid var(--border); border-radius: 12px; }
  a { display: inline-flex; align-items: center; min-height: 44px; margin-top: 20px; color: var(--link); text-underline-offset: 4px; }
  [hidden] { display: none !important; }
`;

function htmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// Translations and configuration stay data even if they contain HTML delimiters.
function scriptData(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function script(locale: string, endpoint: string | null): string {
  return `(() => {
  const COPY = ${scriptData(MOTION_CONSENT_COPY)};
  const LOCALES = ${scriptData(SUPPORTED_LOCALES)};
  const ALIASES = { es: "es-419", pt: "pt-BR", zh: "zh-Hans" };
  const ENDPOINT = ${scriptData(endpoint)};
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  history.replaceState(null, "", location.pathname + location.search);
  const token = new URLSearchParams(raw).get("token") || "";
  // The link opened again in this tab changes only the fragment: start afresh,
  // so that it is read and removed from the address bar like the first time.
  addEventListener("hashchange", () => { if (location.hash) location.reload(); });
  const el = (id) => document.getElementById(id);
  const status = el("status"), request = el("request"), actions = el("actions"), confirm = el("confirm");
  const approve = el("approve"), deny = el("deny"), denyConfirm = el("deny-confirm"), cancel = el("cancel"), retry = el("retry");
  let locale = ${scriptData(locale)};
  let copy = COPY[locale];
  let summary = null;
  // The state of a link that was already decided: { status, device, email, day }.
  let decided = null;
  const withdraw = el("withdraw"), withdrawConfirm = el("withdraw-confirm"), withdrawCancel = el("withdraw-cancel");
  // The shared helper of src/lib/locale-format.ts; this document cannot import.
  // Its text is copied, so it must not use anything outside itself.
  const formatDay = ${formatDate.toString()};
  function resolveLocale(value) {
    if (typeof value !== "string") return null;
    const exact = LOCALES.find((item) => item.toLowerCase() === value.toLowerCase());
    if (exact) return exact;
    const base = ALIASES[value.toLowerCase().split("-")[0]] || value.toLowerCase().split("-")[0];
    return LOCALES.includes(base) ? base : null;
  }
  function fill(template, key, value) { return template.split("{" + key + "}").join(value); }
  function formatDate(value) {
    try { return new Intl.DateTimeFormat(locale, { numberingSystem: "latn", dateStyle: "long", timeStyle: "short" }).format(new Date(value)); }
    catch { return String(value).slice(0, 10); }
  }
  // "" when the day is missing or unreadable: then no day is shown at all.
  function dayText(template, value) {
    const day = typeof value === "string" ? new Date(value) : null;
    return day && !Number.isNaN(day.getTime()) ? fill(template, "date", formatDay(day, locale)) : "";
  }
  function line(id, text) { el(id).textContent = text; el(id).hidden = !text; }
  // A link whose mail said that a refusal keeps the account starts with "kept-"
  // (Motion Core). After such a refusal no new request is possible.
  function expiredText() { return token.startsWith("kept-") || (summary && summary.refusal === "kept") ? copy.expiredKept : copy.expired; }
  function withdrawnText() { return decided.device ? copy.withdrawnDevice : copy.withdrawn; }
  function paint() {
    const kept = summary !== null && summary.refusal === "kept";
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
    document.title = copy.title;
    el("heading").textContent = copy.heading;
    el("intro").textContent = kept ? copy.introKept : copy.intro;
    approve.textContent = copy.approve;
    deny.textContent = copy.deny;
    denyConfirm.textContent = kept ? copy.denyConfirmKept : copy.denyConfirm;
    cancel.textContent = copy.cancel;
    retry.textContent = copy.retry;
    el("warning").textContent = kept ? copy.denyWarningKept : copy.denyWarning;
    el("email").textContent = copy.email;
    if (summary) {
      el("teen").textContent = fill(copy.pending, "email", summary.teenEmail);
      el("expiry").textContent = fill(copy.expires, "date", formatDate(summary.expiresAt));
    }
    if (decided) {
      const approved = decided.status === "approved";
      withdraw.textContent = copy.withdraw;
      withdrawConfirm.textContent = copy.withdrawConfirm;
      withdrawCancel.textContent = copy.cancel;
      el("withdraw-warning").textContent = decided.device ? copy.withdrawWarningDevice : copy.withdrawWarning;
      line("decided-day", dayText(approved ? copy.approvedOn : copy.withdrawnOn, decided.day));
      line("decided-account", !approved ? "" : decided.device ? copy.approvedDevice : fill(copy.approvedAccount, "email", decided.email));
    }
  }
  function show(message, alert) {
    status.textContent = message;
    status.setAttribute("role", alert ? "alert" : "status");
  }
  function settle(message, alert) {
    actions.hidden = true;
    confirm.hidden = true;
    retry.hidden = true;
    el("withdraw-actions").hidden = true;
    el("withdraw-ask").hidden = true;
    show(message, alert);
  }
  async function call(body) {
    const controller = new AbortController();
    let timeout;
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => { reject(new Error("timeout")); controller.abort(); }, 15000);
    });
    try {
      // text/plain keeps this a CORS simple request (no preflight); the
      // function parses the JSON body regardless of the declared type.
      const result = (async () => {
        const response = await fetch(ENDPOINT, {
          method: "POST",
          headers: { "content-type": "text/plain;charset=UTF-8" },
          body: JSON.stringify(body),
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          signal: controller.signal
        });
        let data = null;
        try { data = await response.json(); } catch {}
        return { code: response.status, data: data && typeof data === "object" && !Array.isArray(data) ? data : {} };
      })();
      return await Promise.race([result, deadline]);
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  function busy(on) {
    for (const button of [approve, deny, denyConfirm, cancel, retry, withdraw, withdrawConfirm, withdrawCancel]) button.disabled = on;
    status.setAttribute("aria-busy", on ? "true" : "false");
  }
  function setLocale(value) {
    const preferred = resolveLocale(value);
    if (preferred) { locale = preferred; copy = COPY[locale]; }
  }
  // Answers for a link that was already decided. null: not such an answer.
  function readDecided(data) {
    const device = data.subject === "device";
    if (data.status === "withdrawn") return { status: "withdrawn", device, email: "", day: data.decidedAt };
    if (data.status !== "approved" || (!device && typeof data.teenEmail !== "string")) return null;
    return { status: "approved", device, email: device ? "" : data.teenEmail, day: data.decidedAt };
  }
  function showDecided() {
    paint();
    el("intro").hidden = true;
    el("decided").hidden = false;
    if (decided.status === "withdrawn") settle(withdrawnText(), false);
    else { el("withdraw-actions").hidden = false; show("", false); }
    // Not a live region: the focus lets a screen reader read the decision.
    el("decided").focus();
  }
  // A pressed button that was disabled or hidden drops the keyboard to the page.
  function dropped() { return !document.activeElement || document.activeElement === document.body; }
  // Move the keyboard to what appeared instead of the button, unless the reader is elsewhere.
  function land(node) { if (dropped()) { node.tabIndex = -1; node.focus(); } }
  async function view() {
    const pressed = document.activeElement === retry;
    retry.hidden = true;
    busy(true);
    show(copy.loading, false);
    let result;
    try { result = await call({ action: "view", token }); }
    catch { busy(false); return failed(pressed); }
    busy(false);
    if (result.code === 200 && result.data.status === "pending" && typeof result.data.teenEmail === "string" && typeof result.data.expiresAt === "string") {
      const refusal = result.data.refusal;
      summary = { teenEmail: result.data.teenEmail, expiresAt: result.data.expiresAt, refusal: refusal === "kept" || refusal === "deleted" ? refusal : null };
      setLocale(result.data.locale);
      paint();
      request.hidden = false;
      actions.hidden = false;
      show("", false);
      if (pressed) land(el("heading"));
      return;
    }
    decided = result.code === 200 ? readDecided(result.data) : null;
    if (decided) { setLocale(result.data.locale); return showDecided(); }
    if (result.code === 404 || result.code === 410) {
      settle(result.code === 404 ? copy.invalid : expiredText(), true);
      if (pressed) land(status);
      return;
    }
    failed(pressed);
  }
  function failed(pressed) {
    retry.hidden = false;
    show(copy.serverError, true);
    if (pressed && dropped()) retry.focus();
  }
  async function decide(decision) {
    const button = decision === "approve" ? approve : denyConfirm;
    const pressed = document.activeElement === button;
    // The pressed button is gone: keep the keyboard and the reader at the result.
    function done(message, alert) {
      settle(message, alert);
      if (pressed) land(status);
    }
    busy(true);
    show(copy.working, false);
    let result;
    const body = { action: "decide", token, decision };
    // What this page promised about a refusal goes back with the decision.
    if (summary.refusal) body.refusal = summary.refusal;
    try { result = await call(body); }
    catch { busy(false); return done(copy.uncertain, true); }
    busy(false);
    if (result.code === 200 && result.data.status === "approved" && decision === "approve") return done(copy.approved, false);
    // The answer says what really happened to the account, not the earlier view.
    if (result.code === 200 && result.data.status === "denied" && decision === "deny") return done(result.data.refusal === "kept" ? copy.deniedKept : copy.denied, false);
    if (result.code === 404) return done(copy.invalid, true);
    if (result.code === 410) return done(expiredText(), true);
    show(copy.serverError, true);
    if (pressed && dropped()) button.focus();
  }
  async function takeBack() {
    busy(true);
    show(copy.working, false);
    let result = null;
    try { result = await call({ action: "withdraw", token }); } catch {}
    busy(false);
    if (result && result.code === 200 && result.data.status === "withdrawn") {
      el("decided").hidden = true;
      settle(withdrawnText(), false);
    } else if (!result) settle(copy.uncertain, true);
    else if (result.code === 409) settle(copy.withdrawConflict, true);
    else if (result.code === 404) settle(copy.withdrawGone, true);
    else { show(copy.serverError, true); withdrawConfirm.focus(); return; }
    // The pressed button is gone: keep the keyboard and the reader at the result.
    status.tabIndex = -1;
    status.focus();
  }
  approve.addEventListener("click", () => decide("approve"));
  deny.addEventListener("click", () => { actions.hidden = true; confirm.hidden = false; denyConfirm.focus(); });
  cancel.addEventListener("click", () => { confirm.hidden = true; actions.hidden = false; deny.focus(); });
  denyConfirm.addEventListener("click", () => decide("deny"));
  retry.addEventListener("click", () => view());
  // The question gets the focus, not its button: a key that is still held down
  // must not answer it.
  withdraw.addEventListener("click", () => { el("withdraw-actions").hidden = true; el("withdraw-ask").hidden = false; el("withdraw-warning").focus(); });
  withdrawCancel.addEventListener("click", () => { el("withdraw-ask").hidden = true; el("withdraw-actions").hidden = false; show("", false); withdraw.focus(); });
  withdrawConfirm.addEventListener("click", () => takeBack());
  paint();
  if (!ENDPOINT) return settle(copy.unavailable, true);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return settle(copy.invalid, true);
  view();
})();`;
}

/**
 * `key`: the attribute of its two scripts and its style, or nothing in a file, where their fingerprints stand in the policy.
 * `endpoint`: the function it may ask; a file gets the committed one, never the setting of a machine that builds.
 */
export function consentPage(locale: Locale, key = "", endpoint = motionConsentEndpoint()): { html: string; connect: string } {
  const copy = MOTION_CONSENT_COPY[locale];
  const line = privateLanguageLine(locale, key);
  const html = `<!doctype html>
<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <title>${htmlText(copy.title)}</title>
  <meta name="theme-color" content="${THEME_COLORS.dark}">
  ${line.head}<script${key}>${THEME_BOOTSTRAP}</script>
  <style${key}>${STYLES}${line.styles}</style>
</head>
<body>
  ${line.body}
  <main data-motion-consent>
    <p class="brand" dir="ltr">Yula Lab · MOTION</p>
    <h1 id="heading">${htmlText(copy.heading)}</h1>
    <p id="intro">${htmlText(copy.intro)}</p>
    <div id="request" class="request" hidden>
      <p id="teen"></p>
      <p id="expiry"></p>
    </div>
    <div id="actions" class="actions" hidden>
      <button id="approve" type="button">${htmlText(copy.approve)}</button>
      <button id="deny" type="button" class="danger">${htmlText(copy.deny)}</button>
    </div>
    <div id="confirm" hidden>
      <p id="warning">${htmlText(copy.denyWarning)}</p>
      <div class="actions">
        <button id="deny-confirm" type="button" class="danger">${htmlText(copy.denyConfirm)}</button>
        <button id="cancel" type="button" class="secondary">${htmlText(copy.cancel)}</button>
      </div>
    </div>
    <div id="decided" class="request" tabindex="-1" hidden>
      <p id="decided-day"></p>
      <p id="decided-account"></p>
    </div>
    <div id="withdraw-actions" class="actions" hidden>
      <button id="withdraw" type="button" class="danger"></button>
    </div>
    <div id="withdraw-ask" hidden>
      <p id="withdraw-warning" tabindex="-1"></p>
      <div class="actions">
        <button id="withdraw-confirm" type="button" class="danger"></button>
        <button id="withdraw-cancel" type="button" class="secondary"></button>
      </div>
    </div>
    <p id="status" role="status" aria-live="polite" aria-atomic="true"></p>
    <button id="retry" type="button" class="secondary" hidden>${htmlText(copy.retry)}</button>
    <noscript><p>${htmlText(copy.noScript)}</p></noscript>
    <a id="email" href="mailto:support@yulalab.com">${htmlText(copy.email)}</a>
  </main>
  <script${key}>${script(locale, endpoint)}</script>
</body>
</html>`;
  return { html, connect: endpoint ?? "'none'" };
}
