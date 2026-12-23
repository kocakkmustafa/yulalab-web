// @vitest-environment jsdom
import "./helpers/sender-sendgrid";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { AccountDeletionRequestForm } from "@/components/legal/AccountDeletionRequestForm";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { processLocaleFor } from "@/i18n/process-locale";
import {
  DELETION_REQUEST_TIMEOUT_MS,
  deletionRequestPayload,
  submitDeletionRequest,
} from "@/lib/forms/deletion-request";

// WEB-061 (front end): the online deletion request of the delete-account pages posts to the
// existing /api/data-request route. The site only records and verifies the request: no copy
// states a processing time and none says anything was deleted.

const proofHook = vi.hoisted(() => ({ proof: undefined as string | undefined, reset: vi.fn(), warm: vi.fn() }));
vi.mock("@/lib/forms/use-altcha-proof", () => ({
  useAltchaProof: () => ({ warm: proofHook.warm, take: () => proofHook.proof, reset: proofHook.reset }),
}));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const CONTACT = { contact: "support@yulalab.com" };

// The text comes from the catalogue (WEB-061 c): the form is mounted the way the section's layout mounts it,
// inside the provider of the page language.
type Block = {
  heading: string; intro: string; email: string; submit: string; sending: string;
  sentTitle: string; sentBody: string; sentExpiry: string; sentHelp: string; langNotice: string; noscript: string;
  errors: Record<string, string>;
};
const catalogue = (locale: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Record<string, unknown>;
const block = (locale: string) => catalogue(locale).accountDeletion as Block;
const OTHER_LOCALES = SUPPORTED_LOCALES.filter((locale) => locale !== "tr" && locale !== "en");

function mount(product: "lifeos" | "motion", locale: string) {
  const view = render(
    <NextIntlClientProvider locale={locale} messages={catalogue(locale)}>
      <AccountDeletionRequestForm product={product} locale={locale} />
    </NextIntlClientProvider>,
  );
  const form = view.container.querySelector("form")!;
  const email = form.querySelector<HTMLInputElement>('[name="email"]')!;
  return { ...view, form, email, button: () => within(form).getByRole("button") as HTMLButtonElement };
}

function posted(mocked: ReturnType<typeof vi.fn>, index = 0): Record<string, unknown> {
  expect(mocked.mock.calls[index][0]).toBe("/api/data-request");
  return JSON.parse(String(mocked.mock.calls[index][1].body)) as Record<string, unknown>;
}

beforeEach(() => {
  // Never fall through to a host or provider request.
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected synthetic request"); }));
  proofHook.proof = undefined;
  proofHook.reset.mockClear();
  proofHook.warm.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("request payload", () => {
  it("is a delete request for the page's product; only tr and en pick their own email language", () => {
    expect(processLocaleFor("tr")).toBe("tr");
    expect(processLocaleFor("en")).toBe("en");
    for (const locale of ["de", "fr", "es-419", "pt-BR", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"]) {
      expect(processLocaleFor(locale)).toBe("en");
    }
    expect(deletionRequestPayload({ email: "  ada@example.com ", product: "lifeos", locale: "tr" })).toEqual({
      email: "ada@example.com", requestType: "delete", product: "lifeos", locale: "tr", displayLocale: "tr",
    });
    expect(deletionRequestPayload({ email: "ada@example.com", product: "motion", locale: "ja" })).toEqual({
      email: "ada@example.com", requestType: "delete", product: "motion", locale: "en", displayLocale: "ja",
    });
    expect(deletionRequestPayload({ email: "ada@example.com", product: "motion", locale: "xx" })).not.toHaveProperty("displayLocale");
  });
});

describe.each([["lifeos", "LifeOS"], ["motion", "Motion"]] as const)("%s form", (product, name) => {
  it("posts exactly the contract fields, nothing else, and tells the person what happens next", async () => {
    const fetched = vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" })));
    vi.stubGlobal("fetch", fetched);
    const view = mount(product, "en");
    expect(view.container.textContent).toContain(name);
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(posted(fetched)).toEqual({ email: "ada@example.com", requestType: "delete", product, locale: "en", displayLocale: "en" });
    const sent = view.container.querySelector<HTMLElement>("[data-account-deletion-sent]")!;
    expect(sent.textContent).toContain("Your request was received");
    // What the route really does (data-requests.ts, route.ts): the answer is the same whether the account exists,
    // whether an earlier request in the repeat window is pending or verified, and whether the mail budget deferred
    // the mail. So the text is true in every state: no state-specific claim ("saved as pending now", "use the first
    // link") and no duration. Never "recorded once you confirm".
    expect(sent.textContent).toContain("no new request is opened and no new email is sent");
    expect(sent.textContent).toContain("may still be waiting to be sent");
    // WEB-231: "verified" is stated only for a link that is still valid; an expired one is told to send the form again.
    expect(sent.textContent).toContain("While the link is still valid, opening it and confirming makes your request count as verified.");
    expect(sent.textContent).toContain("If it has expired, the page that opens says the result cannot be confirmed with this link; send this form again to get a new link.");
    expect(sent.textContent).not.toMatch(/pending now|use the first link|soon after|when its turn comes/i);
    expect(sent.textContent).not.toMatch(/recorded once/i);
    expect(view.container.textContent).not.toMatch(/recorded once/i);
    expect(sent.textContent).toContain("ask about the status of your request");
    expect(sent.querySelector<HTMLAnchorElement>('a[href^="mailto:support@yulalab.com"]')).not.toBeNull();
    expect(view.container.querySelector("form")).toBeNull();
  });

  it("moves focus to the confirmation and announces it in a live region that was already on the page", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" }))));
    const view = mount(product, "en");
    const region = view.container.querySelector<HTMLElement>("[data-account-deletion-outcome]")!;
    // Present, live and empty before the outcome exists: that is what makes the later text announce.
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(view.container.querySelector("[data-account-deletion-outcome]")).toBe(region);
    expect(region.textContent).toContain("Your request was received");
    const heading = region.querySelector("h3")!;
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
  });

  it("states no processing time and never says anything was deleted, in either language, sent or not", async () => {
    for (const locale of ["tr", "en"] as const) {
      const fetched = vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" })));
      vi.stubGlobal("fetch", fetched);
      const view = mount(product, locale);
      const before = view.container.textContent ?? "";
      fireEvent.change(view.email, { target: { value: "ada@example.com" } });
      await act(async () => { fireEvent.click(view.button()); });
      const after = view.container.textContent ?? "";
      for (const copy of [before, after]) {
        expect(copy).not.toMatch(/\d/);
        expect(copy).not.toMatch(/\b(?:days?|hours?|minutes?|weeks?|immediately|instantly)\b/i);
        expect(copy).not.toMatch(/(?:gün|saat|dakika|hafta|hemen|anında)/i);
        expect(copy).not.toMatch(/\b(?:deleted|removed|erased)\b/i);
        expect(copy).not.toMatch(/silindi|kaldırıldı/i);
        // No hand-off the system does not perform: nothing notifies a team after verification (WEB-064).
        expect(copy).not.toMatch(/\b(?:team|staff|forwarded|passed on|passed to|handed)\b/i);
        // Stems, so the suffixed and the active forms are caught alike (ekip/ekibe, iletir/iletilir, aktarır, işlenir).
        expect(copy).not.toMatch(/ekip|ekib|ilet|aktar|yönlendir|işlen/i);
      }
      // Before the server accepted the request nothing is said to be sent (stem: gönderil…).
      expect(before).not.toMatch(/gönderil/i);
      // "A link is sent" is said only once the server accepted the request, never before or on a failure.
      expect(before).not.toMatch(/confirmation link|doğrulama bağlantısı/i);
      // The old promise ("recorded / kayda geçer once you confirm") is false: the row exists from submission.
      expect(before + after).not.toMatch(/kayda geçer|recorded once/i);
      expect(before + after).not.toMatch(/şimdi bekleyen|ilk bağlantıyı|kısa süre|pending now|first link|soon after|sırası gelince|when its turn comes/i);
      expect(after).toMatch(/confirmation link|doğrulama bağlantısı/i);
      if (locale === "tr") {
        expect(after).toContain("Bu adres ve bu ürün için yakın zamanda");
        expect(after).toContain("sırada bekliyor olabilir");
        expect(after).toContain("doğrulanmış sayılır");
      }
      cleanup();
    }
  });

  it("attaches a proof of work when the server issues one and resets after a refusal", async () => {
    proofHook.proof = "PROOF";
    const fetched = vi.fn<typeof fetch>(() => Promise.resolve(json(403, { error: "challenge", ...CONTACT })));
    vi.stubGlobal("fetch", fetched);
    const view = mount(product, "tr");
    fireEvent.focus(view.email);
    expect(proofHook.warm).toHaveBeenCalled();
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(posted(fetched).altcha).toBe("PROOF");
    expect(proofHook.reset).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain("Otomatik doğrulama tamamlanamadı");
  });
});

describe("closed surface (LEADS off): the route's 503 and the page's mailto stay the way out", () => {
  it.each(["not_accepting_submissions", "temporarily_unavailable"])("%s shows the closed message with the public address as a mailto", async (error) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(json(503, { error, ...CONTACT }))));
    const view = mount("lifeos", "en");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(view.container.textContent).toContain("not accepting requests right now");
    const link = view.container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!;
    expect(link.getAttribute("href")).toBe("mailto:support@yulalab.com?subject=LifeOS%20account%20deletion");
    expect(proofHook.reset).toHaveBeenCalledTimes(1);
    // The draft survives: the person can fix and retry, or copy the address.
    expect(view.email.value).toBe("ada@example.com");
  });

  it("falls back to the fixed public address when a refusal carries a malformed one", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(json(503, { error: "not_accepting_submissions", contact: "x<script>@y.z" }))));
    const view = mount("motion", "tr");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(view.container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!.getAttribute("href"))
      .toBe("mailto:support@yulalab.com?subject=Motion%20account%20deletion");
  });
});

describe("failures", () => {
  it("rejects a malformed address before any request", async () => {
    const fetched = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetched);
    const view = mount("lifeos", "en");
    for (const bad of ["", "not-an-email", "a@b", "a b@c.de", `${"a".repeat(250)}@b.co`]) {
      fireEvent.change(view.email, { target: { value: bad } });
      await act(async () => { fireEvent.submit(view.form); });
    }
    expect(fetched).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("Enter a valid email address.");
  });

  it("429 asks to wait or write; a 5xx or a dropped connection is 'uncertain', never 'sent'", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [() => Promise.resolve(json(429, { error: "rate_limited", ...CONTACT })), "Too many attempts"],
      [() => Promise.resolve(json(500, { error: "boom" })), "could not confirm that your request arrived"],
      [() => Promise.resolve(json(503, { error: "storage_unavailable" })), "could not confirm that your request arrived"],
      [() => Promise.reject(new TypeError("offline")), "could not confirm that your request arrived"],
      [() => Promise.resolve(new Response("not json", { status: 502 })), "could not confirm that your request arrived"],
      [() => Promise.resolve(json(200, { status: "submitted" })), "could not confirm that your request arrived"],
      [() => Promise.resolve(json(400, { error: "unknown_field" })), "could not be sent"],
    ];
    for (const [answer, message] of cases) {
      vi.stubGlobal("fetch", vi.fn<typeof fetch>(answer));
      const view = mount("lifeos", "en");
      fireEvent.change(view.email, { target: { value: "ada@example.com" } });
      await act(async () => { fireEvent.click(view.button()); });
      expect(view.container.textContent).toContain(message);
      expect(view.container.textContent).not.toContain("Your request was received");
      expect(view.container.textContent).not.toMatch(/confirmation link/i);
      expect(view.container.querySelector("form")).not.toBeNull();
      // Focus returns to the field so the person can fix and retry.
      expect(document.activeElement).toBe(view.email);
      cleanup();
    }
  });

  it("ties the error to the field: aria-invalid on a bad address, described by the live region, focus on the field", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>());
    const view = mount("lifeos", "en");
    expect(view.email.getAttribute("aria-invalid")).toBeNull();
    fireEvent.change(view.email, { target: { value: "nope" } });
    await act(async () => { fireEvent.submit(view.form); });
    expect(view.email.getAttribute("aria-invalid")).toBe("true");
    const describedBy = view.email.getAttribute("aria-describedby")!;
    const region = view.container.querySelector<HTMLElement>(`[id="${describedBy}"]`)!;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toContain("Enter a valid email address.");
    expect(document.activeElement).toBe(view.email);
  });

  it("the same mistake twice is announced twice: Enter in the field moves no focus, so only new content is heard (YL-072)", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>());
    const view = mount("lifeos", "en");
    const region = view.container.querySelector<HTMLElement>(`[id="${view.email.getAttribute("aria-describedby")}"]`)!;
    fireEvent.change(view.email, { target: { value: "nope" } });
    await act(async () => { fireEvent.submit(view.form); });
    const first = region.firstElementChild!;
    expect(document.activeElement).toBe(view.email);
    await act(async () => { fireEvent.submit(view.form); });
    expect(region.isConnected).toBe(true); // the region stays, its content is new
    expect(region.textContent).toBe("Enter a valid email address.");
    expect(region.firstElementChild).not.toBe(first);
    expect(first.isConnected).toBe(false);
    expect(document.activeElement).toBe(view.email);
  });

  it.each([[429, { error: "rate_limited", ...CONTACT }], [202, { status: "submitted" }]])(
    "%i: does not pull focus away from where the person has moved meanwhile (YL-072)",
    async (status, body) => {
      let answer!: (response: Response) => void;
      vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => { answer = resolve; })));
      const view = mount("lifeos", "en");
      const elsewhere = document.body.appendChild(document.createElement("button"));
      try {
        fireEvent.change(view.email, { target: { value: "ada@example.com" } });
        await act(async () => { fireEvent.click(view.button()); });
        elsewhere.focus();
        await act(async () => { answer(json(status, body)); });
        expect(view.container.textContent).toContain(status === 202 ? "Your request was received" : "Too many attempts");
        expect(document.activeElement).toBe(elsewhere);
      } finally {
        elsewhere.remove();
      }
    },
  );

  it.each([[429, { error: "rate_limited", ...CONTACT }], [202, { status: "submitted" }]])(
    "%i: focus on the <main> around the form (Safari after a click) still goes to the outcome (YL-072)",
    async (status, body) => {
      vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => json(status, body)));
      const main = document.body.appendChild(document.createElement("main"));
      main.tabIndex = -1;
      try {
        const view = mount("lifeos", "en");
        main.append(view.container);
        fireEvent.change(view.email, { target: { value: "ada@example.com" } });
        main.focus();
        await act(async () => { fireEvent.submit(view.form); });
        expect(document.activeElement).toBe(status === 202 ? view.container.querySelector("[data-account-deletion-sent] h3") : view.email);
      } finally {
        main.remove();
      }
    },
  );

  it("while it sends, focus stays on the button and the live region is not inside anything busy (YL-072)", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => new Promise<Response>(() => {})));
    const view = mount("lifeos", "en");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    view.button().focus();
    await act(async () => { fireEvent.click(view.button()); });
    expect(document.activeElement).toBe(view.button());
    expect(view.button().getAttribute("aria-disabled")).toBe("true");
    const region = view.container.querySelector('form [role="status"]')!;
    expect(region.textContent).toBe("Sending…");
    expect(region.closest('[aria-busy="true"]')).toBeNull();
  });

  it("keeps a double click to one pending request and bounds a request that never answers", async () => {
    vi.useFakeTimers();
    const fetched = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetched);
    const view = mount("lifeos", "en");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    fireEvent.click(view.button());
    fireEvent.submit(view.form);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(view.button().getAttribute("aria-busy")).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(DELETION_REQUEST_TIMEOUT_MS + 10); });
    expect(view.container.textContent).toContain("could not confirm that your request arrived");
    expect(view.email.value).toBe("ada@example.com");
  });
});

// "Turkish" and "English" as each page language writes them: the note must name both.
const NOTICE_WORDS: Record<string, { turkish: string; english: string }> = {
  ar: { turkish: "التركية", english: "الإنجليزية" },
  de: { turkish: "Türkisch", english: "Englisch" },
  "es-419": { turkish: "turco", english: "inglés" },
  fr: { turkish: "turc", english: "anglais" },
  hi: { turkish: "तुर्की", english: "अंग्रेज़ी" },
  id: { turkish: "Turki", english: "Inggris" },
  it: { turkish: "turco", english: "inglese" },
  ja: { turkish: "トルコ語", english: "英語" },
  ko: { turkish: "튀르키예어", english: "영어" },
  pl: { turkish: "turecku", english: "angielsku" },
  "pt-BR": { turkish: "turco", english: "inglês" },
  "zh-Hans": { turkish: "土耳其语", english: "英语" },
};

// Forbidden meanings in the twelve other languages (the digit check cannot see "tres días" or "三十天"): a
// number of days, hours or weeks, "was deleted", and "the team" / "passed on". Latin-script roots match at a word
// start (any suffix); the other scripts (and Arabic, whose prefixes attach to the word) match anywhere.
// Narrowed on purpose: the page's own word for "deletion" (eliminación, suppression, usunięcie, 削除, 삭제, 删除, حذف,
// हटाने) is not a root; only the past-tense "was deleted" forms are.
const FORBIDDEN_ROOTS: Record<string, { anywhere: boolean; roots: string[] }> = {
  ar: { anywhere: true, roots: ["يوم", "أيام", "ساعة", "ساعات", "أسبوع", "أسابيع", "دقيقة", "دقائق", "تم حذف", "تم الحذف", "حُذف", "حذفنا", "فريق", "أُحيل", "حُوّل", "ساعت", "ايام", "إحالة"] },
  de: { anywhere: false, roots: ["tag", "tage", "stunde", "woche", "minute", "gelöscht", "entfernt", "team", "mitarbeiter", "weitergeleitet", "weitergegeben", "werktag", "arbeitstag", "supportteam"] },
  "es-419": { anywhere: false, roots: ["día", "hora", "semana", "minuto", "eliminad", "eliminó", "borrad", "equipo", "reenviad", "transferid", "eliminamos", "borr"] },
  fr: { anywhere: false, roots: ["jour", "heure", "semaine", "minute", "supprimé", "effacé", "équipe", "transmis", "supprimons"] },
  hi: { anywhere: true, roots: ["दिन", "घंटे", "घंटा", "सप्ताह", "हफ्ते", "हफ़्ते", "मिनट", "हटा दिया", "हटा दी", "हटाया गया", "मिटा", "टीम", "आगे भेज"] },
  id: { anywhere: false, roots: ["hari", "jam", "minggu", "menit", "dihapus", "dihilangkan", "tim", "diteruskan", "seminggu", "sehari", "terhapus"] },
  it: { anywhere: false, roots: ["giorn", "ore", "settiman", "minut", "eliminat", "cancellat", "rimoss", "team", "squadra", "inoltrat"] },
  ja: { anywhere: true, roots: ["日以内", "日間", "営業日", "日後", "時間", "週間", "分以内", "削除されました", "削除しました", "削除済み", "チーム", "担当", "転送", "数日", "削除された"] },
  ko: { anywhere: true, roots: ["일 이내", "(?<!메)일 내", "영업일", "시간", "주일", "분 이내", "삭제되었", "삭제됨", "삭제했", "팀", "담당", "전달", "며칠", "이틀"] },
  pl: { anywhere: false, roots: ["dzie", "dni", "godzin", "tydzie", "minut", "usunięt", "skasowan", "zespół", "zespo", "przekazan", "tygod", "usunęli", "przekazali"] },
  "pt-BR": { anywhere: false, roots: ["dia", "hora", "semana", "minuto", "excluíd", "apagad", "removid", "equipe", "encaminhad", "excluím", "time"] },
  "zh-Hans": { anywhere: true, roots: ["天", "小时", "周", "分钟", "已删除", "已被删除", "团队", "小组", "转交", "转发", "日内", "工作日", "删除了"] },
};

// One root against one text: `anywhere` roots match inside a word (they are regular expressions, so a root may carry a
// lookbehind, as Korean "(?<!메)일 내" does to spare "이메일 내용"); the others match at a word start, any suffix.
function rootFound(anywhere: boolean, root: string, text: string): boolean {
  return anywhere
    ? new RegExp(root.toLowerCase(), "u").test(text)
    : new RegExp(`(?<![\\p{L}\\p{M}])${root.toLowerCase()}`, "u").test(text);
}

describe("page language", () => {
  const NOTICE = "[data-account-deletion-lang-notice]";

  it("tr and en pages carry no language notice; the other twelve say the verification email is tr/en only, in their language", () => {
    for (const locale of ["tr", "en"]) {
      const view = mount("lifeos", locale);
      expect(view.container.querySelector(NOTICE)).toBeNull();
      cleanup();
    }
    for (const locale of OTHER_LOCALES) {
      const view = mount("motion", locale);
      const notice = view.container.querySelector(NOTICE);
      expect(block(locale).langNotice.trim()).not.toBe("");
      expect(notice?.textContent).toBe(block(locale).langNotice);
      expect(notice?.textContent).not.toBe(block("en").langNotice);
      expect(notice?.textContent).not.toMatch(/planned/i);
      // The note still says what it must: which two languages the email exists in, in this language's own words.
      expect(notice?.textContent, locale).toContain(NOTICE_WORDS[locale].turkish);
      // "English" twice: the twelve notes carry one clause more than the English source on purpose (the English
      // source says "Turkish and English only"; these also say that the reader's own copy arrives in English), so a
      // re-sync that drops the second clause turns this red.
      expect(notice?.textContent?.split(NOTICE_WORDS[locale].english).length, locale).toBeGreaterThanOrEqual(3);
      cleanup();
    }
  });

  it("the tr and en notes are never on screen, but stay true if they were: the email exists in those two languages only", () => {
    expect(block("en").langNotice).toBe("The confirmation email is available in Turkish and English only.");
    expect(block("tr").langNotice).toBe("Doğrulama e-postası yalnız Türkçe ve İngilizce gönderilir.");
  });

  it("the form is in the page language in all fourteen languages: text from the catalogue, no forced lang or dir", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const root = mount("lifeos", locale).container.querySelector<HTMLElement>("[data-account-deletion-request]")!;
      const copy = block(locale);
      expect(root.getAttribute("lang")).toBeNull();
      expect(root.getAttribute("dir")).toBeNull();
      // Only the address field is forced left-to-right (an address reads that way even on an Arabic page).
      expect(root.querySelector('input[type="email"]')?.getAttribute("dir"), locale).toBe("ltr");
      expect(root.textContent).toContain(copy.heading);
      expect(root.textContent).toContain(copy.intro.replace("{product}", "LifeOS"));
      expect(root.textContent).toContain(copy.submit);
      expect(root.textContent).toContain(copy.email);
      cleanup();
    }
  });

  it("every language has every key of the form, none empty, and keeps {product} in the intro", () => {
    const keys = (value: unknown, prefix = ""): string[] =>
      typeof value === "string"
        ? [prefix]
        : Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
    const expectedKeys = keys(block("en")).sort();
    expect(expectedKeys).toEqual([
      "email", "errors.challenge", "errors.closed", "errors.email", "errors.generic", "errors.rateLimited", "errors.uncertain",
      "heading", "intro", "langNotice", "noscript", "sending", "sentBody", "sentExpiry", "sentHelp", "sentTitle", "submit",
    ]);
    for (const locale of SUPPORTED_LOCALES) {
      expect(keys(block(locale)).sort()).toEqual(expectedKeys);
      for (const key of expectedKeys) {
        const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], block(locale));
        expect(typeof value, `${locale} ${key}`).toBe("string");
        expect((value as string).trim(), `${locale} ${key}`).not.toBe("");
        if (key === "intro") expect(value, locale).toContain("{product}");
        else expect(value, `${locale} ${key}`).not.toMatch(/[{}]/);
      }
    }
  });

  it("no language states a number (so no day or hour count) or an English hand-off or deletion word, sent or not", async () => {
    const digits = /[0-9٠-٩۰-۹०-९０-９]/;
    const words = /\b(?:deleted|removed|erased|forwarded|passed on|team|staff)\b/i;
    for (const locale of SUPPORTED_LOCALES) {
      vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" }))));
      const view = mount("lifeos", locale);
      const before = view.container.textContent ?? "";
      fireEvent.change(view.email, { target: { value: "ada@example.com" } });
      await act(async () => { fireEvent.click(view.button()); });
      const after = view.container.textContent ?? "";
      // Error and no-script lines are not on screen until needed: check the whole block too.
      for (const copy of [before, after, JSON.stringify(block(locale))]) {
        expect(copy, locale).not.toMatch(digits);
        expect(copy, locale).not.toMatch(words);
      }
      expect(after, locale).toContain(block(locale).sentTitle);
      // WEB-231: the sent screen also says what an expired link does (the text is bound to the route in data-request-flow.test.ts).
      expect(after, locale).toContain(block(locale).sentExpiry);
      cleanup();
    }
  });

  it("no language of the twelve states a duration, says anything was deleted or promises a hand-off (root table per language)", () => {
    expect(Object.keys(FORBIDDEN_ROOTS).sort()).toEqual([...OTHER_LOCALES].sort());
    for (const locale of OTHER_LOCALES) {
      const { anywhere, roots } = FORBIDDEN_ROOTS[locale];
      const text = JSON.stringify(block(locale)).toLowerCase();
      for (const root of roots) {
        expect(rootFound(anywhere, root, text), `${locale}: ${root}`).toBe(false);
      }
    }
  });

  it("the Korean day root spares 'e-mail contents' but still catches 'within N days' and 'a few days'", () => {
    const { anywhere, roots } = FORBIDDEN_ROOTS.ko;
    const hits = (text: string) => roots.some((root) => rootFound(anywhere, root, text));
    expect(hits("확인 이메일 내용은 영어로 옵니다. 이메일 내의 링크를 누르세요.")).toBe(false);
    expect(hits("삼일 내에 처리됩니다")).toBe(true);
    expect(hits("3일 이내에 처리됩니다")).toBe(true);
    expect(hits("며칠 걸립니다")).toBe(true);
  });

  it("every language posts the same email language as before: tr for tr, en for the other thirteen", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const fetched = vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" })));
      vi.stubGlobal("fetch", fetched);
      const view = mount("motion", locale);
      fireEvent.change(view.email, { target: { value: "ada@example.com" } });
      await act(async () => { fireEvent.click(view.button()); });
      expect(posted(fetched), locale).toEqual({
        email: "ada@example.com", requestType: "delete", product: "motion", locale: locale === "tr" ? "tr" : "en", displayLocale: locale,
      });
      cleanup();
    }
  });

  it("an English-language request from a non-tr/en page is posted with locale en", async () => {
    const fetched = vi.fn<typeof fetch>(() => Promise.resolve(json(202, { status: "submitted" })));
    vi.stubGlobal("fetch", fetched);
    const view = mount("motion", "de");
    fireEvent.change(view.email, { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(view.button()); });
    expect(posted(fetched).locale).toBe("en");
  });
});

describe("submitDeletionRequest", () => {
  it("is uncertain, without a request, when already aborted", async () => {
    const fetched = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetched);
    const controller = new AbortController();
    controller.abort();
    await expect(submitDeletionRequest({}, controller.signal)).resolves.toEqual({ kind: "uncertain" });
    expect(fetched).not.toHaveBeenCalled();
  });
});
