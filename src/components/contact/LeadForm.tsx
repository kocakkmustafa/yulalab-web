"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { CURRENT_NOTICE_VERSION } from "@/lib/consent";
import { useHydrated, WAITS_AGAIN } from "@/lib/forms/use-hydrated";
import { track } from "@/lib/analytics/client";
import { isProcessLocale } from "@/i18n/process-locale";
import { leadLanguages, submitLead } from "@/lib/forms/lead-submission";
import { useAltchaProof } from "@/lib/forms/use-altcha-proof";
import { localePath } from "@/i18n/locales";
import type { Locale } from "@/i18n/routing";

const INTENTS = ["product", "studio", "partnership", "press", "privacy"] as const;
type Intent = (typeof INTENTS)[number];
const NON_STUDIO_INTENTS = INTENTS.filter((intent) => intent !== "studio");

/** The fields nobody may leave empty, in the order they stand on the page; each name is also its error key. */
const REQUIRED = ["name", "email", "message", "consent"] as const;
type Field = (typeof REQUIRED)[number];

type State =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; receiptId: string }
  | { kind: "error"; code: string; contact?: string; empty?: Field[] };

/** Fallback when a refusal does not carry the address; same one the page prints. */
const FALLBACK_CONTACT = "support@yulalab.com";
/** Errors a person cures by editing the form; every other one names the address. */
const FIELD_ERRORS = new Set(["name", "email", "message", "consent", "tooLarge"]);
/** Keeps a date in its written order inside right-to-left text (2026-10-20 was shown as 20-10-2026). */
const LTR = (value: string) => `\u2066${value}\u2069`;
/** Each field an error is about, by its `name`, with the key of its sentence; none when no field cures it. */
function wrongFields(state: State): Map<string, string> {
  if (state.kind !== "error") return new Map();
  if (state.empty) return new Map(state.empty.map((name) => [name, name]));
  const key = errorKey(state.code);
  return new Map(FIELD_ERRORS.has(key) ? [[key === "tooLarge" ? "message" : key, key]] : []);
}

/**
 * The lead form.
 *
 * Rendered by the contact page only when the surface is actually open (see
 * `leadsEnabled`), because a form that answers every submission with 503 is
 * worse than the mail links it would replace — it takes a person's time and
 * gives nothing back.
 *
 * Two things here are load-bearing rather than decorative:
 *
 * The checkbox says that the privacy notice was read, not that anything is
 * agreed to, and names its VERSION, read from the same constant the server
 * writes into `lead_consents`. That row exists to answer "which notice did
 * they read"; if this label and that column can drift, the answer is wrong and nobody finds out.
 *
 * A successful API receipt confirms the recorded message, not email
 * delivery. Provider configuration cannot establish that a worker sent it.
 */
export function LeadForm({
  products,
  studioEnabled,
  intent: fixedIntent,
}: {
  /**
   * Pins the submission to one intent (e.g. /consulting posts `partnership`).
   * The topic selector and product picker are then not rendered. Omitted on
   * /contact, which keeps its selector.
   */
  intent?: Intent;
  products: { slug: string; name: string }[];
  /** @deprecated Configuration never confirms delivery; retained for callers. */
  mailConfigured?: boolean;
  /**
   * Server-owned Studio publication truth. When false, the general contact
   * form must neither advertise nor submit the Studio intent: the dedicated
   * Studio API sink deliberately remains fail-closed during rollback.
   */
  studioEnabled: boolean;
}) {
  const t = useTranslations("leadForm");
  const ta = useTranslations("altcha");
  const altcha = useAltchaProof("lead");
  const locale = useLocale() as Locale;
  const id = useId();
  const intents = studioEnabled ? INTENTS : NON_STUDIO_INTENTS;
  const [intent, setIntent] = useState<Intent>(studioEnabled ? "studio" : "product");
  const [state, setState] = useState<State>({ kind: "idle" });
  /** Keys the error text: a repeated error is a new node, an unchanged one would not be announced again. */
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  const started = useRef(false);
  /** Where the focus was when the form was sent: only from there (or from nowhere) may an error move it. */
  const sentFrom = useRef<Element | null>(null);
  const sentRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  /** Fired once, on first real interaction — not on render. Carries no field value. */
  function markStarted(event: React.FocusEvent<HTMLFormElement>) {
    // The honeypot is a trap, not a field: a focus there is not a visitor
    // starting the form.
    if ((event.target as HTMLElement).getAttribute("name") === "website") return;
    // Idempotent, and also what prepares the next proof after a refusal.
    altcha.warm();
    if (started.current) return;
    started.current = true;
    track({ event: "lead_form_started" });
  }
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);
  // Disabling the focused button (sending) and removing the form (sent) both drop
  // keyboard focus to <body>: bring it back, but never pull it from elsewhere.
  // An error about one field leads to that field, also after Enter in another one.
  useEffect(() => {
    const active = document.activeElement;
    // An ancestor is not another control: Safari gives a clicked button no focus, <main tabindex="-1"> gets it.
    const here = sentRef.current ?? submitRef.current;
    const nowhere = !active || (active !== here && active.contains(here));
    const [wrong] = wrongFields(state).keys();
    if (wrong && (nowhere || active === sentFrom.current)) {
      submitRef.current?.form?.querySelector<HTMLElement>(`[name="${wrong}"]`)?.focus();
      return;
    }
    if (!nowhere) return;
    if (state.kind === "sent") sentRef.current?.focus();
    // No scroll: someone reading elsewhere on the page has <body> focused too.
    else if (state.kind === "error") submitRef.current?.focus({ preventScroll: true });
  }, [state]);
  // A server prop is stable for this rendered page, but keeping the selected
  // value fail-closed also protects hydration/re-render boundaries: a stale
  // client value cannot post Studio after the server disabled it.
  const effectiveIntent: Intent = fixedIntent ?? (!studioEnabled && intent === "studio" ? "product" : intent);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A synchronous latch also covers re-entry before React commits state.
    if (inFlight.current) return;
    sentFrom.current = document.activeElement;
    setAttempt((n) => n + 1);
    const data = new FormData(event.currentTarget);

    // Checked here, not left to `required`. The form sets noValidate, so the
    // browser enforces nothing — the box could be left unticked and the
    // submission posted, and only the server's 400 stopped it, a round trip
    // later.
    // Every empty field is named at once: one at a time would send a person
    // through the form as often as there are fields.
    const empty = REQUIRED.filter((name) => (name === "consent" ? data.get(name) !== "on" : !String(data.get(name) ?? "").trim()));
    if (empty.length) {
      setState({ kind: "error", code: empty[0], empty });
      return;
    }
    const payload: Record<string, unknown> = {
      name: String(data.get("name") ?? "").trim(),
      email: String(data.get("email") ?? "").trim(),
      intent: effectiveIntent,
      message: String(data.get("message") ?? "").trim(),
      ...leadLanguages(locale),
      // Read from the field, never asserted. Hardcoding `true` here is
      // currently EQUIVALENT — the guard above returns before this line
      // whenever the box is unticked, so no test can tell the difference.
      // It stays a read anyway: the guard is the only thing making it
      // equivalent, and if that is ever relaxed this is what stops a
      // lead_consents row claiming someone read a notice they never
      // saw. Deleting the guard DOES fail the suite.
      consent: data.get("consent") === "on",
      // Present but empty on a real submission. The server treats any value
      // as a bot and answers 201 anyway, so nothing here reveals the trap.
      website: String(data.get("website") ?? ""),
    };
    const company = String(data.get("company") ?? "").trim();
    if (company) payload.company = company;
    const slug = String(data.get("productSlug") ?? "");
    // Only for a product intent: the database rejects the pair otherwise,
    // and a routing rule must never read a slug nobody asked about.
    if (effectiveIntent === "product" && slug) payload.productSlug = slug;

    const pending = new AbortController();
    inFlight.current = pending;
    setState({ kind: "sending" });
    // Normally already solved while the person was typing. Undefined when the
    // server issues no challenges (flag off) or the attempt failed: the post
    // goes out unchanged and the server decides.
    const taken = altcha.take(pending.signal);
    const proof = typeof taken === "object" ? await taken : taken;
    if (inFlight.current !== pending) return;
    if (proof) payload.altcha = proof;
    const result = await submitLead(payload, pending.signal);
    if (inFlight.current !== pending) return;
    inFlight.current = null;
    if (result.kind === "accepted") {
      setState({ kind: "sent", receiptId: result.receiptId });
      // Closed-vocabulary event: no name, email, message or intent travels.
      // A privacy message may be a data request, and those are never counted (YL-079).
      if (effectiveIntent !== "privacy") track({ event: "lead_form_submitted" });
    } else {
      // A refusal (403/503) may mean the "no challenges" answer was stale or
      // transient: forget it so the next attempt asks the server again.
      if (result.kind === "rejected" && (result.status === 403 || result.status === 503)) altcha.reset();
      setState({
        kind: "error",
        code: result.kind === "uncertain" ? "uncertain" : result.error ?? "unknown",
        contact: result.kind === "rejected" ? result.contact : undefined,
      });
    }
  }

  if (state.kind === "sent") {
    return (
      <div ref={sentRef} tabIndex={-1} className="glass p-7 focusable" role="status" aria-labelledby={`${id}-sent`} aria-describedby={`${id}-receipt`}>
        <div id={`${id}-sent`} className="font-mono text-[11px] tracking-widest uppercase text-ink-300 mb-2">
          {t("sentEyebrow")}
        </div>
        <p className="text-[15.5px] leading-[1.65] text-ink-200">
          {t("sentBody")}
        </p>
        <p id={`${id}-receipt`} className="mt-4 font-mono text-[13px] text-ink-100 [overflow-wrap:anywhere]">
          {t("reference")}: <bdi>{state.receiptId}</bdi>
        </p>
      </div>
    );
  }

  const wrong = wrongFields(state);
  /** Marks a field the last answer was about and ties the sentence below it to it. */
  const check = (name: string) => (wrong.has(name) ? { "aria-invalid": true, "aria-describedby": `${id}-${name}-error` } as const : {});
  /** The sentence at the field: the focus goes to the first one, and on a phone the place at the button is then off screen. */
  const sentenceAt = (name: string) =>
    wrong.has(name) ? (
      <p id={`${id}-${name}-error`} data-field-error className="mt-2 text-[14px] leading-[1.6] text-[color:var(--yula-danger)]">
        {t(`errors.${wrong.get(name)}`)}
      </p>
    ) : null;
  // 16px: a smaller field makes iOS zoom in on focus and the page then scrolls sideways.
  const field =
    "mt-2 w-full rounded-lg bg-white/[0.04] border border-white/10 px-4 py-3 text-base text-ink-100 placeholder:text-ink-400 disabled:opacity-60 focusable aria-[invalid=true]:border-[color:var(--yula-danger)]!";
  const label = "font-mono text-[11px] tracking-widest uppercase text-ink-300";

  return (
    <form method="post" onSubmit={onSubmit} onFocusCapture={markStarted} noValidate aria-busy={state.kind === "sending"} className="glass p-7 flex flex-col gap-5">
      <div>
        <label className={label} htmlFor={`${id}-name`}>
          {t("name")}
        </label>
        <input id={`${id}-name`} name="name" {...check("name")} required maxLength={120} className={field} autoComplete="name" disabled={state.kind === "sending"} />
        {sentenceAt("name")}
      </div>

      <div>
        <label className={label} htmlFor={`${id}-email`}>
          {t("email")}
        </label>
        <input id={`${id}-email`} name="email" type="email" dir="ltr" {...check("email")} required maxLength={254} className={field} autoComplete="email" disabled={state.kind === "sending"} />
        {sentenceAt("email")}
      </div>

      <div>
        <label className={label} htmlFor={`${id}-company`}>
          {t("company")}
        </label>
        <input id={`${id}-company`} name="company" maxLength={160} className={field} autoComplete="organization" disabled={state.kind === "sending"} />
      </div>

      {fixedIntent ? null : <div>
        <label className={label} htmlFor={`${id}-intent`}>
          {t("intent")}
        </label>
        <select
          id={`${id}-intent`}
          name="intent"
          className={field}
          disabled={state.kind === "sending"}
          value={effectiveIntent}
          onChange={(e) => {
            const value = e.target.value as Intent;
            setIntent(!studioEnabled && value === "studio" ? "product" : value);
          }}
        >
          {intents.map((value) => (
            <option key={value} value={value}>
              {t(`intents.${value}`)}
            </option>
          ))}
        </select>
      </div>}

      {effectiveIntent === "product" ? (
        <div>
          <label className={label} htmlFor={`${id}-product`}>
            {t("product")}
          </label>
          <select id={`${id}-product`} name="productSlug" className={field} defaultValue="" disabled={state.kind === "sending"}>
            <option value="">{t("productAny")}</option>
            {products.map((product) => (
              <option key={product.slug} value={product.slug}>
                {product.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div>
        <label className={label} htmlFor={`${id}-message`}>
          {t("message")}
        </label>
        <textarea id={`${id}-message`} name="message" {...check("message")} required maxLength={4000} rows={6} className={field} disabled={state.kind === "sending"} />
        {sentenceAt("message")}
      </div>

      {/* Honeypot. Off-screen rather than display:none, which a bot that
          reads computed styles skips; aria-hidden and tabIndex keep it away
          from anyone using a keyboard or a screen reader. Moved out on the START
          side: a page scrolls towards its end, so `left` made the Arabic page
          9999px wide. */}
      <div aria-hidden="true" style={{ position: "absolute", insetInlineStart: "-9999px" }}>
        <label htmlFor={`${id}-website`}>{t("website")}</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      <label className="flex items-start gap-3 text-[14px] leading-[1.6] text-ink-300">
        <input type="checkbox" name="consent" {...check("consent")} required className="mt-1 focusable" disabled={state.kind === "sending"} />
        <span>
          {t("consent", { version: locale === "ar" ? LTR(CURRENT_NOTICE_VERSION) : CURRENT_NOTICE_VERSION })}{" "}
          <a className="underline focusable" href={localePath(locale, "/privacy")}>
            {t("consentLink")}
          </a>
        </span>
      </label>
      {sentenceAt("consent")}

      {isProcessLocale(locale) ? null : <p data-reply-language className="text-[13px] leading-[1.6] text-ink-300">{t("replyLanguageNote")}</p>}

      <div id={`${id}-outcome`} role="status" aria-live="polite" className="min-h-[1.5rem] text-[14px] leading-[1.6]">
        {wrong.size ? (
          // Seen at the fields; here only for a screen reader, all of it in one go.
          <span key={attempt} className="sr-only">{[...wrong.values()].map((key) => t(`errors.${key}`)).join(" ")}</span>
        ) : state.kind === "error" ? (
          <span key={attempt} className="text-[color:var(--yula-danger)]">
            {state.code === "challenge" ? ta("refused") : t(`errors.${errorKey(state.code)}`)}
            {" "}<a className="underline focusable" href={`mailto:${state.contact ?? FALLBACK_CONTACT}`}>{state.contact ?? FALLBACK_CONTACT}</a>
          </span>
        ) : state.kind === "sending" ? t("sending") : null}
      </div>

      <button
        ref={submitRef}
        type="submit"
        aria-describedby={state.kind === "error" ? `${id}-outcome` : undefined}
        disabled={!hydrated || state.kind === "sending"}
        {...WAITS_AGAIN}
        // `focusable` takes the text colour, black on the dark page.
        style={{ outlineColor: "var(--yula-focus)" }}
        className="narrow-pad self-start rounded-lg bg-[#C3F400] px-6 py-3 font-medium text-black disabled:opacity-60 focusable"
      >
        {state.kind === "sending" ? t("sending") : t("submit")}
      </button>

      {/* Without JavaScript the form cannot send at all (it posts through
          fetch); say so and give the working path instead of a dead button. */}
      <noscript>
        <p className="text-[14px] leading-[1.6] text-ink-300">
          {ta("noscript")}{" "}
          <a className="underline focusable" href={`mailto:${FALLBACK_CONTACT}`}>{FALLBACK_CONTACT}</a>
        </p>
      </noscript>
    </form>
  );
}

/**
 * Maps a server error code onto a message.
 *
 * Anything unrecognised becomes the generic message rather than being shown
 * raw: the 400 bodies name the field that failed, which is useful to a
 * developer and meaningless to a person, and echoing an unknown string into
 * the page is how server detail reaches a screen it was never written for.
 */
export function errorKey(code: string): string {
  const known: Record<string, string> = {
    not_accepting_submissions: "closed",
    rate_limited: "rateLimited",
    storage_unavailable: "unavailable",
    challenge_unavailable: "unavailable",
    too_large: "tooLarge",
    offline: "offline",
    uncertain: "uncertain",
    email: "email",
    consent: "consent",
    message: "message",
    name: "name",
  };
  return known[code] ?? "generic";
}
