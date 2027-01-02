"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useHydrated, WAITS_AGAIN } from "@/lib/forms/use-hydrated";
import { track } from "@/lib/analytics/client";
import {
  STUDIO_QUALIFIERS,
  validateStudioApplication,
  type StudioApplication,
  type StudioErrorCode,
} from "@/lib/studio";
import { isProcessLocale } from "@/i18n/process-locale";
import { leadLanguages, studioLeadMessage, submitLead, supportsLeadIntake } from "@/lib/forms/lead-submission";
import { useAltchaProof } from "@/lib/forms/use-altcha-proof";
import type { Locale } from "@/i18n/routing";

/** Outcomes that editing a field cannot cure: these name the address to write to. */
const NEEDS_ADDRESS = new Set(["rate", "closed", "server", "challenge", "uncertain"]);
/** The fields by `name`, in the order of the form; an error code is the name, or the name with `-long`. */
const FIELDS = ["name", "email", "company", ...STUDIO_QUALIFIERS.map((q) => q.id), "problem", "consent"] as const;
const isAbout = (code: string, field: string) => code === field || code === `${field}-long`;

/**
 * The studio application.
 *
 * Rides the existing lead pipeline (`intent: "studio"`, which the schema and
 * the router already know) rather than opening a second channel: one place
 * that stores personal data, one retention rule, one deletion path, one
 * privacy text describing all of it. Behind the same switch as every other
 * form, so the page can be read while the site is not yet collecting.
 *
 * EVERY reader-facing string lives in messages/*.json. Not style: an
 * independent review put a funding promise into ~20 strings that were still
 * inline here and the claim scanner could not see any of them. Copy in a
 * component is copy nothing checks.
 */
export function StudioApplicationForm({ open }: { open: boolean }) {
  const t = useTranslations("studio.form");
  const ta = useTranslations("altcha");
  const altcha = useAltchaProof("lead");
  const locale = useLocale() as Locale;
  const id = useId();

  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorCodes, setErrorCodes] = useState<string[]>([]);
  /** Keys the error list: a repeated error is a new alert, an unchanged one would not be announced again. */
  const [attempt, setAttempt] = useState(0);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [contact, setContact] = useState<string | undefined>(undefined);
  const [consent, setConsent] = useState(false);
  const started = useRef(false);
  /** Where the focus was when the form was sent: only from there (or from nowhere) may an error move it. */
  const sentFrom = useRef<Element | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const sentRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);
  useEffect(() => {
    if (open) return;
    inFlight.current?.abort();
    inFlight.current = null;
    setState("idle");
    setErrorCodes([]);
    setReceipt(null);
    setConsent(false);
    started.current = false;
  }, [open]);

  // Disabling the focused button (sending) and removing the form (sent) both drop
  // keyboard focus to <body>: bring it back, but never pull it from elsewhere.
  // An error about a field leads to the first such field, also after Enter in another one.
  useEffect(() => {
    const active = document.activeElement;
    // An ancestor is not another control: Safari gives a clicked button no focus, <main tabindex="-1"> gets it.
    const here = sentRef.current ?? submitRef.current;
    const nowhere = !active || (active !== here && active.contains(here));
    const wrong = state === "error" ? FIELDS.find((field) => errorCodes.some((code) => isAbout(code, field))) : undefined;
    if (wrong && (nowhere || active === sentFrom.current)) {
      submitRef.current?.form?.querySelector<HTMLElement>(`[name="${wrong}"]`)?.focus();
      return;
    }
    if (!nowhere) return;
    if (state === "sent") sentRef.current?.focus();
    // No scroll: someone reading elsewhere on the page has <body> focused too.
    else if (state === "error") submitRef.current?.focus({ preventScroll: true });
  }, [state, errorCodes]);

  /** Fired once, on first real interaction — not on render. */
  function markStarted() {
    // Idempotent, and also what prepares the next proof after a refusal.
    altcha.warm();
    if (started.current) return;
    started.current = true;
    track({ event: "studio_application_started" });
  }

  if (!open) {
    // The closed branch is a real branch, not an absence: it states what is
    // true right now and gives the reader a working alternative.
    return (
      <div className="rounded-2xl border border-hairline bg-surface-inset p-6">
        <h3 className="font-display text-base font-semibold text-ink-50">{t("closedTitle")}</h3>
        <p className="mt-3 text-[14.5px] leading-relaxed text-ink-300">{t("closedBody")}</p>
        <p className="mt-4 text-[14.5px] leading-relaxed text-ink-200">
          {t("closedAlt")}
          <Link href="/contact" className="link-wipe text-ink-100">
            {t("closedAltLink")}
          </Link>
        </p>
      </div>
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    sentFrom.current = document.activeElement;
    setAttempt((n) => n + 1);
    // A page language the site does not have: say closed, send nothing.
    if (!supportsLeadIntake(locale)) {
      setErrorCodes([studioErrorKey("studio_not_accepting_submissions", 503)]);
      setState("error");
      return;
    }
    const form = new FormData(event.currentTarget);

    const application: StudioApplication = {
      name: String(form.get("name") ?? ""),
      email: String(form.get("email") ?? ""),
      company: String(form.get("company") ?? "") || undefined,
      problem: String(form.get("problem") ?? ""),
      budgetBand: String(form.get("budgetBand") ?? "") as StudioApplication["budgetBand"],
      timing: String(form.get("timing") ?? "") as StudioApplication["timing"],
      decisionRole: String(form.get("decisionRole") ?? "") as StudioApplication["decisionRole"],
      locale: leadLanguages(locale).locale,
    };

    // Compose FIRST, then check what actually goes on the wire: the route
    // caps `message`, and a maximal problem plus the qualification summary
    // exceeded it while the visitor saw only "could not send".
    const message = studioLeadMessage(application);
    // The box "I have read the privacy notice" is checked here too, together with the fields: the form uses
    // noValidate, so `required` would enforce nothing, and one at a time would send a person through the form twice.
    const problems = [...validateStudioApplication(application, { composedMessage: message }), ...(consent ? [] : ["consent"])];
    if (problems.length) {
      setErrorCodes(problems);
      setState("error");
      return;
    }

    const pending = new AbortController();
    inFlight.current = pending;
    setState("sending");
    setErrorCodes([]);
    setContact(undefined);
    // Normally already solved while the person was typing; undefined when the
    // server issues no challenges (flag off) or the attempt failed.
    const taken = altcha.take(pending.signal);
    const proof = typeof taken === "object" ? await taken : taken;
    if (inFlight.current !== pending) return;
    const result = await submitLead({
      name: application.name,
      email: application.email,
      company: application.company,
      intent: "studio",
      message,
      ...leadLanguages(locale),
      // The server validates these closed enums and derives the routing
      // verdict. A browser can describe answers, never mint a verdict.
      budgetBand: application.budgetBand,
      timing: application.timing,
      decisionRole: application.decisionRole,
      // Read from the form, never hardcoded: both were literals, which
      // made the honeypot inert and made the record say "read"
      // regardless of the box.
      consent,
      website: String(form.get("website") ?? ""),
      ...(proof ? { altcha: proof } : {}),
    }, pending.signal);
    if (inFlight.current !== pending) return;
    inFlight.current = null;
    if (result.kind === "accepted") {
      setReceipt(result.receiptId);
      setState("sent");
      // Anonymous telemetry keeps only the accepted-submission denominator.
      // The qualified numerator is the server-bound `studio-qualified`
      // internal-route record written atomically with the lead.
      track({ event: "studio_application_submitted" });
    } else {
      // A refusal (403/503) may mean the "no challenges" answer was stale or
      // transient: forget it so the next attempt asks the server again.
      if (result.kind === "rejected" && (result.status === 403 || result.status === 503)) altcha.reset();
      setErrorCodes([result.kind === "uncertain" ? "uncertain" : studioErrorKey(result.error, result.status)]);
      setContact(result.kind === "rejected" ? result.contact : undefined);
      setState("error");
    }
  }

  if (state === "sent") {
    return (
      <div ref={sentRef} tabIndex={-1} role="status" aria-labelledby={`${id}-sent`} aria-describedby={receipt ? `${id}-receipt` : undefined} className="focusable rounded-2xl border border-hairline bg-surface p-6">
        <h3 id={`${id}-sent`} className="font-display text-base font-semibold text-ink-50">{t("sentTitle")}</h3>
        {receipt ? (
          <p id={`${id}-receipt`} className="mt-3 font-mono text-[12px] text-ink-300">
            {t("reference")}: <bdi>{receipt}</bdi>
          </p>
        ) : null}
      </div>
    );
  }

  const codeAt = (name: string) => (state === "error" ? errorCodes.find((code) => isAbout(code, name)) : undefined);
  /** Marks the fields the last answer was about and ties the sentence below each to it. */
  const check = (name: string) => (codeAt(name) ? { "aria-invalid": true, "aria-describedby": `${id}-${name}-error` } as const : {});
  /** The same sentence at the field: the focus goes there, and on a phone the list at the button is then off screen. */
  const sentenceAt = (name: string) => {
    const code = codeAt(name);
    return code ? <p id={`${id}-${name}-error`} data-field-error className="mt-2 text-[13.5px] leading-relaxed text-[color:var(--yula-danger)]">{t(`errors.${code}`)}</p> : null;
  };
  // 16px: a smaller field makes iOS zoom in on focus and the page then scrolls sideways.
  const field = "w-full rounded-xl border border-hairline bg-surface px-4 py-3 text-base text-ink-100 disabled:opacity-60 aria-[invalid=true]:border-[color:var(--yula-danger)]!";
  const label = "block font-mono text-[10px] uppercase tracking-widest text-ink-400";
  // Deduped: a long problem tripped both length branches, so the reader saw
  // the same sentence twice and React saw duplicate keys.
  const shown = Array.from(new Set(errorCodes));
  /** Every sentence is seen at its field: the list at the button is then for a screen reader only, all of it in one go. */
  const atFields = shown.every((code) => FIELDS.some((name) => isAbout(code, name)));

  return (
    <form method="post" noValidate onSubmit={submit} onFocusCapture={markStarted} aria-busy={state === "sending"} className="flex flex-col gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={`${id}-name`}>
            {t("name")}
          </label>
          <input id={`${id}-name`} name="name" {...check("name")} className={`mt-2 ${field}`} autoComplete="name" disabled={state === "sending"} />
          {sentenceAt("name")}
        </div>
        <div>
          <label className={label} htmlFor={`${id}-email`}>
            {t("email")}
          </label>
          <input
            id={`${id}-email`}
            name="email"
            type="email"
            dir="ltr"
            {...check("email")}
            className={`mt-2 ${field}`}
            autoComplete="email" disabled={state === "sending"}
          />
          {sentenceAt("email")}
        </div>
      </div>

      <div>
        <label className={label} htmlFor={`${id}-company`}>
          {t("company")}
        </label>
        <input
          id={`${id}-company`}
          name="company"
          {...check("company")}
          className={`mt-2 ${field}`}
          autoComplete="organization" disabled={state === "sending"}
        />
        {sentenceAt("company")}
      </div>

      {/* Closed choices: a band cannot hold an exact figure, a role cannot
          hold a third party's name. */}
      {STUDIO_QUALIFIERS.map((q) => (
        <div key={q.id}>
          <label className={label} htmlFor={`${id}-${q.id}`}>
            {t(`qualifiers.${q.id}.label`)}
          </label>
          <select id={`${id}-${q.id}`} name={q.id} {...check(q.id)} className={`mt-2 ${field}`} defaultValue="" disabled={state === "sending"}>
            <option value="" disabled>
              {t("choose")}
            </option>
            {q.options.map((option) => (
              <option key={option.value} value={option.value}>
                {t(`qualifiers.${q.id}.options.${option.value}`)}
              </option>
            ))}
          </select>
          {sentenceAt(q.id)}
        </div>
      ))}

      <div>
        <label className={label} htmlFor={`${id}-problem`}>
          {t("problem")}
        </label>
        <textarea id={`${id}-problem`} name="problem" {...check("problem")} rows={5} className={`mt-2 ${field}`} disabled={state === "sending"} />
        {sentenceAt("problem")}
      </div>

      {/* Honeypot. Positioned off-screen rather than hidden by a class an
          edit could drop — a review of the sibling form found one that had
          become a visible "Website" input silently discarding real messages.
          On the START side, so that a right-to-left page does not grow 9999px. */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          insetInlineStart: "-9999px",
          top: "auto",
          width: 1,
          height: 1,
          overflow: "hidden",
        }}
      >
        <label htmlFor={`${id}-website`}>{t("website")}</label>
        <input id={`${id}-website`} name="website" tabIndex={-1} autoComplete="off" />
      </div>

      <label className="flex items-start gap-3 text-[13.5px] leading-relaxed text-ink-300">
        <input
          type="checkbox"
          name="consent"
          {...check("consent")}
          disabled={state === "sending"}
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-1"
        />
        <span>
          {t("consent")}{" "}
          <Link href="/privacy" className="link-wipe text-ink-200">
            {t("consentLink")}
          </Link>
        </span>
      </label>
      {sentenceAt("consent")}

      {isProcessLocale(locale) ? null : <p data-reply-language className="text-[13px] leading-relaxed text-ink-300">{t("replyLanguageNote")}</p>}

      {/* The alert is the box and the list is inside it: a role on the list itself would leave the items without a list. */}
      {shown.length > 0 ? (
        <div
          key={attempt}
          id={`${id}-errors`}
          role="alert"
          aria-live="polite"
          className={atFields ? "sr-only" : "rounded-xl border border-hairline bg-surface-inset p-4 text-[13.5px] text-ink-200"}
        >
          <ul>
            {shown.map((code) => (
              <li key={code}>
                {code === "challenge" ? ta("refused") : t(`errors.${code}`)}
                {NEEDS_ADDRESS.has(code) ? <> <a className="underline focusable" href={`mailto:${contact ?? "support@yulalab.com"}`}>{contact ?? "support@yulalab.com"}</a></> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div role="status" aria-live="polite">{state === "sending" ? t("sending") : null}</div>

      <button
        ref={submitRef}
        type="submit"
        aria-describedby={shown.length > 0 ? `${id}-errors` : undefined}
        disabled={!hydrated || state === "sending"}
        {...WAITS_AGAIN}
        className="focusable rounded-full border border-hairline-strong px-6 py-3 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-50 disabled:opacity-60"
      >
        {state === "sending" ? t("sending") : t("submit")}
      </button>

      {/* Without JavaScript the form cannot send (it posts through fetch). */}
      <noscript>
        <p className="text-[13.5px] leading-relaxed text-ink-300">
          {ta("noscript")}{" "}
          <a className="underline focusable" href="mailto:support@yulalab.com">support@yulalab.com</a>
        </p>
      </noscript>
    </form>
  );
}

/** The route's error envelope, mapped to an error key this form has copy for. */
export function studioErrorKey(
  error: string | undefined,
  status: number,
): StudioErrorCode | "rate" | "closed" | "server" | "challenge" {
  if (status === 429) return "rate";
  if (status === 403 && error === "challenge") return "challenge";
  // The check is broken, the intake is not closed: do not say it is.
  if (error === "challenge_unavailable") return "server";
  if (status === 503) return "closed";
  switch (error) {
    case "name":
    case "email":
    case "company":
      return error === "company" ? "company-long" : (error as StudioErrorCode);
    case "message":
      return "problem-long";
    case "not_accepting_submissions":
    case "studio_not_accepting_submissions":
      return "closed";
    default:
      return "server";
  }
}
