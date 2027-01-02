"use client";

import { LinkedHeading } from "@/components/journey/LinkedHeading";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { processLocaleFor } from "@/i18n/process-locale";
import { useHydrated, WAITS_AGAIN } from "@/lib/forms/use-hydrated";
import { useAltchaProof } from "@/lib/forms/use-altcha-proof";
import {
  deletionRequestPayload,
  submitDeletionRequest,
  type DeletionProduct,
} from "@/lib/forms/deletion-request";

/** Public address named by every refusal when the server does not carry one. */
const FALLBACK_CONTACT = "support@yulalab.com";
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type State =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent" }
  | { kind: "error"; code: ErrorCode; contact?: string };

type ErrorCode = "email" | "closed" | "rateLimited" | "challenge" | "uncertain" | "generic";

/**
 * The text lives in the message catalogue (`accountDeletion` in messages/<locale>.json, one
 * entry per page language, delivered to this client component by the layout of the `delete-account`
 * section, SEGMENT_MESSAGE_PATHS; no other page carries it, about 1.4-3.3 KB raw per language). The form is shown in all fourteen page
 * languages; the verification email that SendGrid stores exists in Turkish and English only
 * (`processLocaleFor`), so the twelve other languages also show `langNotice`: the
 * email will arrive in English.
 * No sentence states a processing time, says anything was deleted or promises a hand-off:
 * the site stores the request as `pending` at submission and marks it verified once the
 * address is confirmed (data-requests.ts) (nothing notifies a team yet: WEB-064).
 */
const PRODUCT_NAME: Record<DeletionProduct, string> = { lifeos: "LifeOS", motion: "Motion" };

/**
 * Maps a server error code onto a message. Anything unrecognised becomes the
 * generic message: the 400 bodies name the failed field, which means nothing to
 * a person, and echoing an unknown string would put server detail on screen.
 */
export function deletionErrorCode(code: string): ErrorCode {
  switch (code) {
    case "not_accepting_submissions":
    case "temporarily_unavailable":
      return "closed";
    case "rate_limited":
      return "rateLimited";
    case "challenge":
      return "challenge";
    case "email":
      return "email";
    case "uncertain":
      return "uncertain";
    default:
      return "generic";
  }
}

/**
 * The online deletion request of the delete-account pages.
 *
 * Rendered by a page only when the surface is open (`leadsEnabled()`, server-side,
 * baked in at build): the route answers 503 while closed, and a form that cannot
 * submit is worse than the mailto link the page keeps either way.
 */
export function AccountDeletionRequestForm({
  product,
  locale,
  intro: ownIntro,
  subject = `${PRODUCT_NAME[product]} account deletion`,
}: {
  product: DeletionProduct;
  locale: string;
  /** First sentence and mail subject of a page that has its own name for the account. */
  intro?: string;
  subject?: string;
}) {
  const t = useTranslations("accountDeletion");
  // SendGrid sends its stored text, in the process language: a page in another language gets the notice. With Google
  // and Amazon the text is ours, in the language of the page (`mail-content.ts`).
  const showLangNotice = MAIL_PROVIDER === "sendgrid" && processLocaleFor(locale) !== locale;
  const altcha = useAltchaProof("data_request");
  const id = useId();
  const hydrated = useHydrated();
  const [state, setState] = useState<State>({ kind: "idle" });
  /** Keys the error text: a repeated error is a new node, an unchanged one would not be announced again. */
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<AbortController | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  // Focus follows the outcome. The submit button (where focus sat) leaves the page on
  // success, so focus would fall to <body>: move it to the confirmation heading. After an
  // error return to the field so the person can fix and retry, without scrolling the page.
  // Never pull it from another control on the page: the answer can take a while. An ancestor
  // is not another control: Safari gives a clicked button no focus, <main tabindex="-1"> gets it.
  useEffect(() => {
    const active = document.activeElement;
    const wrapper = wrapperRef.current;
    if (!wrapper || (active && !active.contains(wrapper) && !wrapper.contains(active))) return;
    if (state.kind === "sent") sentRef.current?.focus();
    else if (state.kind === "error") emailRef.current?.focus({ preventScroll: true });
  }, [state]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A synchronous latch also covers re-entry before React commits state.
    if (inFlight.current) return;
    setAttempt((n) => n + 1);
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    if (!EMAIL.test(email) || email.length > 254) {
      setState({ kind: "error", code: "email" });
      return;
    }
    const payload = deletionRequestPayload({ email, product, locale });
    const pending = new AbortController();
    inFlight.current = pending;
    setState({ kind: "sending" });
    // Undefined when the server issues no challenges (flag off) or the attempt
    // failed: the post goes out unchanged and the server decides.
    const taken = altcha.take(pending.signal);
    const proof = typeof taken === "object" ? await taken : taken;
    if (inFlight.current !== pending) return;
    if (proof) payload.altcha = proof;
    const result = await submitDeletionRequest(payload, pending.signal);
    if (inFlight.current !== pending) return;
    inFlight.current = null;
    if (result.kind === "accepted") {
      setState({ kind: "sent" });
      return;
    }
    if (result.kind === "rejected" && (result.status === 403 || result.status === 503)) altcha.reset();
    setState({
      kind: "error",
      code: result.kind === "uncertain" ? "uncertain" : deletionErrorCode(result.error ?? ""),
      contact: result.kind === "rejected" ? result.contact : undefined,
    });
  }

  const intro = ownIntro ?? t("intro", { product: PRODUCT_NAME[product] });

  // 16px: a smaller field makes iOS zoom in on focus and the page then scrolls sideways.
  const field =
    "mt-2 w-full rounded-lg bg-white/[0.04] border border-white/10 px-4 py-3 text-base text-ink-100 placeholder:text-ink-400 read-only:opacity-60 focusable";
  const sending = state.kind === "sending";
  const sent = state.kind === "sent";
  const contact = state.kind === "error" ? state.contact ?? FALLBACK_CONTACT : FALLBACK_CONTACT;
  const mailto = `mailto:${FALLBACK_CONTACT}?subject=${encodeURIComponent(subject)}`;
  const statusId = `${id}-status`;

  return (
    // The wrapper outlives every state, so its live region is already in the page when the
    // confirmation arrives (a live region inserted together with its text is often not
    // announced). The text is in the page language, so the wrapper sets no lang or dir.
    <div ref={wrapperRef} className="mt-8" data-account-deletion-request data-product={product}>
      {sent ? null : (
        <>
          <LinkedHeading as="h3" id="request-form" className="font-display font-bold text-ink-50 text-[18px]">{t("heading")}</LinkedHeading>
          <p className="mt-2">{intro}</p>
          {showLangNotice ? <p className="mt-2 text-[14px] leading-[1.6] text-ink-300" data-account-deletion-lang-notice>{t("langNotice")}</p> : null}
          <form
            method="post"
            onSubmit={onSubmit}
            onFocusCapture={() => altcha.warm()}
            noValidate
            className="mt-4 glass p-7 flex flex-col gap-5"
          >
            <div>
              <label className="font-mono text-[11px] tracking-widest uppercase text-ink-300" htmlFor={`${id}-email`}>
                {t("email")}
              </label>
              <input
                ref={emailRef}
                id={`${id}-email`}
                name="email"
                type="email"
                required
                maxLength={254}
                autoComplete="email"
                dir="ltr"
                className={field}
                readOnly={sending}
                aria-invalid={state.kind === "error" && state.code === "email" ? true : undefined}
                aria-describedby={statusId}
              />
            </div>

            <div id={statusId} role="status" aria-live="polite" className="min-h-[1.5rem] text-[14px] leading-[1.6]">
              {state.kind === "error" ? (
                <span key={attempt} className="text-[var(--yula-danger)]">
                  {t(`errors.${state.code}`)}
                  {state.code !== "email" ? (
                    <>{" "}<a className="underline focusable" href={`mailto:${contact}?subject=${encodeURIComponent(subject)}`}>{contact}</a></>
                  ) : null}
                </span>
              ) : sending ? t("sending") : null}
            </div>

            {/* While it sends: not `disabled`, which would drop the focus to <body>; `inFlight` stops a second send.
                Busy is said here and not on the form: it would hold back the live region inside.
                The outline colour: `focusable` takes the text colour, black on the dark page. */}
            <button
              type="submit"
              disabled={!hydrated}
              {...WAITS_AGAIN}
              aria-disabled={sending || undefined}
              aria-busy={sending}
              style={{ outlineColor: "var(--yula-focus)" }}
              className="self-start rounded-lg bg-[#C3F400] px-6 py-3 font-medium text-black disabled:opacity-60 aria-disabled:opacity-60 focusable"
            >
              {sending ? t("sending") : t("submit")}
            </button>

            {/* Without JavaScript the form cannot send (it posts through fetch); say so
                and point at the working path instead of a dead button. */}
            <noscript>
              <p className="text-[14px] leading-[1.6] text-ink-300">
                {t("noscript")}{" "}
                <a className="underline focusable" href={mailto}>{FALLBACK_CONTACT}</a>
              </p>
            </noscript>
          </form>
        </>
      )}

      <div role="status" aria-live="polite" data-account-deletion-outcome>
        {sent ? (
          <div className="glass p-7" data-account-deletion-sent>
            <h3 ref={sentRef} tabIndex={-1} className="font-display font-bold text-ink-50 text-[18px] focusable">{t("sentTitle")}</h3>
            <p className="mt-2 text-[15.5px] leading-[1.65] text-ink-200">{t("sentBody")}</p>
            <p className="mt-2 text-[15.5px] leading-[1.65] text-ink-200" data-account-deletion-expiry>{t("sentExpiry")}</p>
            <p className="mt-3 text-[14px] leading-[1.6] text-ink-300">
              {t("sentHelp")}{" "}
              <a className="underline focusable" href={mailto}>{FALLBACK_CONTACT}</a>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
