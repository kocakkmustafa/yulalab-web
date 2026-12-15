"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useHydrated } from "@/lib/forms/use-hydrated";
import { useAltchaProof } from "@/lib/forms/use-altcha-proof";
import {
  deletionRequestLocale,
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
 * Turkish and English only (WEB-061 decision): the verification email exists in
 * these two languages, and the other twelve page languages show the English copy
 * plus a notice. Written as nested objects, not `text()` pairs, so the catalogue
 * gate does not ask for twelve translations of copy that is not translated yet.
 * No sentence here states a processing time, says anything was deleted or
 * promises a hand-off: the site stores the request as `pending` at submission and marks it
 * verified once the address is confirmed (data-requests.ts) (nothing notifies a team yet: WEB-064).
 */
const COPY = {
  tr: {
    heading: "Çevrimiçi silme talebi",
    intro: "{product} hesabının e-posta adresini yaz. Talebin gönderdiğin anda saklanır, ama bu adresi e-postayla doğrulayana kadar doğrulanmış sayılmaz. Parola ya da başka bir gizli bilgi yazma.",
    email: "Hesap e-posta adresi",
    submit: "Silme talebi gönder",
    sending: "Gönderiliyor…",
    sentTitle: "Talebin alındı",
    sentBody: "Bu adres için yakın zamanda bir talep gönderilmişse yenisi açılmaz ve yeni e-posta gönderilmez; yoksa yazdığın adrese bir doğrulama bağlantısı gönderilir. Bağlantı henüz gönderilmemiş olabilir; bu durumda sırası gelince gönderilir. Bağlantıyı açıp onayladığında talebin doğrulanmış olur.",
    sentHelp: "E-posta gelmezse ya da talebinin durumunu sormak istersen şu adrese yaz:",
    langNotice: "",
    errors: {
      email: "Geçerli bir e-posta adresi yaz.",
      closed: "Bu form şu an talep almıyor. Bunun yerine e-postayla yaz:",
      rateLimited: "Çok fazla deneme yapıldı. Daha sonra yeniden dene ya da e-postayla yaz:",
      challenge: "Otomatik doğrulama tamamlanamadı. Yeniden dene ya da e-postayla yaz:",
      uncertain: "Talebinin ulaşıp ulaşmadığını doğrulayamadık. Yeniden dene ya da e-postayla yaz:",
      generic: "Talep gönderilemedi. Bunun yerine e-postayla yaz:",
    },
    noscript: "Bu form JavaScript gerektirir. Bu sayfadaki e-posta yolunu kullan:",
  },
  en: {
    heading: "Request deletion online",
    intro: "Enter the email address of your {product} account. Your request is stored as soon as you submit it, but it counts as verified only after you confirm that address by email. Do not enter a password or any other secret.",
    email: "Account email address",
    submit: "Send deletion request",
    sending: "Sending…",
    sentTitle: "Your request was received",
    sentBody: "If a request for this address was sent recently, no new request is opened and no new email is sent; otherwise a confirmation link is sent to the address you entered. The link may not have been sent yet; if so, it is sent when its turn comes. Once you open the link and confirm, your request counts as verified.",
    sentHelp: "If no email arrives, or to ask about the status of your request, write to:",
    langNotice: "This request form and its confirmation email are available in Turkish and English only; your request and the email will be in English.",
    errors: {
      email: "Enter a valid email address.",
      closed: "This form is not accepting requests right now. Email us instead:",
      rateLimited: "Too many attempts. Try again later or email us:",
      challenge: "The automatic check could not be completed. Try again or email us:",
      uncertain: "We could not confirm that your request arrived. Try again or email us:",
      generic: "The request could not be sent. Email us instead:",
    },
    noscript: "This form needs JavaScript. Use the email option on this page:",
  },
} as const;

const PRODUCT_NAME: Record<DeletionProduct, string> = { lifeos: "LifeOS", motion: "Motion" };
const SUBJECT: Record<DeletionProduct, string> = {
  lifeos: "LifeOS%20account%20deletion",
  motion: "Motion%20account%20deletion",
};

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
}: {
  product: DeletionProduct;
  locale: string;
}) {
  const copy = COPY[deletionRequestLocale(locale)];
  const showLangNotice = locale !== "tr" && locale !== "en";
  const altcha = useAltchaProof("data_request");
  const id = useId();
  const hydrated = useHydrated();
  const [state, setState] = useState<State>({ kind: "idle" });
  const inFlight = useRef<AbortController | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  // Focus follows the outcome. The submit button (where focus sat) leaves the page on
  // success, so focus would fall to <body>: move it to the confirmation heading. After an
  // error the field is enabled again: return to it so the person can fix and retry.
  useEffect(() => {
    if (state.kind === "sent") sentRef.current?.focus();
    else if (state.kind === "error") emailRef.current?.focus();
  }, [state]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A synchronous latch also covers re-entry before React commits state.
    if (inFlight.current) return;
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

  const intro = copy.intro.replace("{product}", PRODUCT_NAME[product]);

  const field =
    "mt-2 w-full rounded-lg bg-white/[0.04] border border-white/10 px-4 py-3 text-[15px] text-ink-100 placeholder:text-ink-400 disabled:opacity-60 focusable";
  const sending = state.kind === "sending";
  const sent = state.kind === "sent";
  const contact = state.kind === "error" ? state.contact ?? FALLBACK_CONTACT : FALLBACK_CONTACT;
  const mailto = `mailto:${FALLBACK_CONTACT}?subject=${SUBJECT[product]}`;
  const statusId = `${id}-status`;

  return (
    // The wrapper outlives every state, so its live region is already in the page when the
    // confirmation arrives (a live region inserted together with its text is often not
    // announced). Outside tr/en the copy is English: say so to screen readers (lang) and keep
    // the text left-to-right inside a right-to-left page.
    <div
      className="mt-8"
      data-account-deletion-request
      data-product={product}
      lang={showLangNotice ? "en" : undefined}
      dir={showLangNotice ? "ltr" : undefined}
    >
      {sent ? null : (
        <>
          <h3 className="font-display font-bold text-ink-50 text-[18px]">{copy.heading}</h3>
          <p className="mt-2">{intro}</p>
          {showLangNotice ? <p className="mt-2 text-[14px] leading-[1.6] text-ink-300" data-account-deletion-lang-notice>{COPY.en.langNotice}</p> : null}
          <form
            method="post"
            onSubmit={onSubmit}
            onFocusCapture={() => altcha.warm()}
            noValidate
            aria-busy={sending}
            className="mt-4 glass p-7 flex flex-col gap-5"
          >
            <div>
              <label className="font-mono text-[11px] tracking-widest uppercase text-ink-300" htmlFor={`${id}-email`}>
                {copy.email}
              </label>
              <input
                ref={emailRef}
                id={`${id}-email`}
                name="email"
                type="email"
                required
                maxLength={254}
                autoComplete="email"
                className={field}
                disabled={sending}
                aria-invalid={state.kind === "error" && state.code === "email" ? true : undefined}
                aria-describedby={statusId}
              />
            </div>

            <div id={statusId} role="status" aria-live="polite" className="min-h-[1.5rem] text-[14px] leading-[1.6]">
              {state.kind === "error" ? (
                <span className="text-[#FF8A8A]">
                  {copy.errors[state.code]}
                  {state.code !== "email" ? (
                    <>{" "}<a className="underline focusable" href={`mailto:${contact}?subject=${SUBJECT[product]}`}>{contact}</a></>
                  ) : null}
                </span>
              ) : sending ? copy.sending : null}
            </div>

            <button
              type="submit"
              disabled={!hydrated || sending}
              className="self-start rounded-lg bg-[#C3F400] px-6 py-3 font-medium text-black disabled:opacity-60 focusable"
            >
              {sending ? copy.sending : copy.submit}
            </button>

            {/* Without JavaScript the form cannot send (it posts through fetch); say so
                and point at the working path instead of a dead button. */}
            <noscript>
              <p className="text-[14px] leading-[1.6] text-ink-300">
                {copy.noscript}{" "}
                <a className="underline focusable" href={mailto}>{FALLBACK_CONTACT}</a>
              </p>
            </noscript>
          </form>
        </>
      )}

      <div role="status" aria-live="polite" data-account-deletion-outcome>
        {sent ? (
          <div className="glass p-7" data-account-deletion-sent>
            <h3 ref={sentRef} tabIndex={-1} className="font-display font-bold text-ink-50 text-[18px] focusable">{copy.sentTitle}</h3>
            <p className="mt-2 text-[15.5px] leading-[1.65] text-ink-200">{copy.sentBody}</p>
            <p className="mt-3 text-[14px] leading-[1.6] text-ink-300">
              {copy.sentHelp}{" "}
              <a className="underline focusable" href={mailto}>{FALLBACK_CONTACT}</a>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
