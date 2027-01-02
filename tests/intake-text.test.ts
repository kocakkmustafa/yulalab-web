import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Locale, SUPPORTED_LOCALES } from "@/i18n/locales";
import { canReceiveMail, isStorable } from "@/server/intake-text";
import { plainTextMail } from "@/server/mail-plain-text";
import { APPROVED_MAIL_IDENTITY } from "@/server/mail-identity";
import type { MailMessage } from "@/server/mail-types";

describe("texts the forms take (YL-088)", () => {
  it("every character can be stored but the one PostgreSQL refuses", () => {
    expect(isStorable("Deniz", "Merhaba\nşğü 日本語 👋🏽 مرحبا\u0007")).toBe(true);
    expect(isStorable("Deniz", "Mer\u0000haba")).toBe(false);
  });

  const GOOD = [
    "deniz@example.com", "deniz.deneme+yula@posta.example.com.tr", "o'neil@example.ie", "a@b.co", "1@example.org",
    "deniz@müller.example", "deniz@例え.テスト", "deniz@xn--mller-kva.xn--p1ai", `${"a".repeat(64)}@example.com`,
  ];
  const BAD = [
    "", "@example.com", "deniz", "deniz@example", "deniz@@example.com", "a,b@example.com", "a;b@example.com", "<deniz@example.com>",
    '"deniz"@example.com', "de\u0007niz@example.com", "de‮niz@example.com", "deniz@exam\u0000ple.com", ".deniz@example.com",
    "deniz.@example.com", "de..niz@example.com", "deniz@example..com", "deniz@-example.com", "deniz@example-.com", "deniz@example.com.",
    "deniz@10.0.0.1", "deniz@example.c", "deniz@example.com,a", "çiğdem@example.com", `${"a".repeat(65)}@example.com`, `a@${"b.".repeat(130)}com`, `a@${"ığşü".repeat(15)}.com`,
  ];

  it.each(GOOD)("a mail can go to %s, and our own sender can write it", (to) => {
    expect(canReceiveMail(to)).toBe(true);
    const message = { eventType: "lead_internal_route", to, locale: "tr", data: { receiptId: "YL-1", route: "press", intent: "press" } } as unknown as MailMessage;
    expect(plainTextMail(APPROVED_MAIL_IDENTITY, message)).toContain("\r\nTo: ");
  });
  it.each(BAD)("no mail can go to %j", (to) => expect(canReceiveMail(to)).toBe(false));

  /** No database is set here: 503 means that the entry passed the check, 400 that it did not. */
  async function ask(route: "leads" | "data-request", body: Record<string, unknown>) {
    const { resetRateLimit } = await import("@/server/rate-limit");
    resetRateLimit();
    const { POST } = route === "leads" ? await import("@/app/api/leads/route") : await import("@/app/api/data-request/route");
    const answer = await POST(new Request(`https://yulalab.com/api/${route}`, {
      method: "POST", headers: { origin: "https://yulalab.com", "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    return [answer.status, (await answer.json() as { error: string }).error];
  }
  const lead = (more: Record<string, string> = {}) =>
    ({ name: "Deniz Deneme", email: "deniz@example.org", company: "Deneme", message: "Merhaba", intent: "press", locale: "tr", consent: true, ...more });
  const request = (email: string) => ({ email, requestType: "delete", locale: "tr" });

  beforeEach(() => {
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", "");
    vi.stubEnv("ALTCHA_ENABLED", "");
    vi.stubEnv("REQUEST_GATE_ENABLED", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["name", "email", "company", "message"])("the contact form names the field with a character that cannot be stored: %s", async (field) => {
    expect(await ask("leads", lead({ [field]: field === "email" ? "de\u0000niz@example.org" : "Den\u0000iz" }))).toEqual([400, field]);
  });

  it("the data request takes the addresses a mail can go to and names the field for the others", async () => {
    for (const email of GOOD) expect(await ask("data-request", request(email)), email).toEqual([503, "temporarily_unavailable"]);
    for (const email of BAD) expect(await ask("data-request", request(email)), email).toEqual([400, "email"]);
  });

  const PEOPLE: Record<Locale, [name: string, message: string]> = {
    tr: ["Şükrü Ağaoğlu Çelikkıran", "Merhaba,\nuygulamanız için “teşekkürler”! İyi çalışmalar 🙂"],
    en: ["Anne-Marie O'Neill", "Hi there,\n\nI'd like to ask about LifeOS: does it work offline?\tThanks!"],
    de: ["Jürgen Groß von der Straße", "Guten Tag, ich hätte eine Frage zur Löschung meiner Daten."],
    fr: ["Zoë L'Hôpital", "Bonjour ! Est-ce que l’application est gratuite ? Merci d’avance…"],
    "es-419": ["María José Núñez Peña", "¡Hola! ¿Cuándo sale la próxima versión?"],
    it: ["Niccolò D'Angelò", "Buongiorno, perché non riesco ad aprire l’app?"],
    "pt-BR": ["João Conceição", "Olá, não consigo entrar. Podem ajudar?"],
    pl: ["Łukasz Żółćiński", "Dzień dobry, jak mogę usunąć konto? Dziękuję!"],
    ar: ["محمد عبد الرحمن", "مرحبًا، كيف يمكنني حذف حسابي؟ شكرًا‏."],
    hi: ["प्रिया श्रीवास्तव", "नमस्ते, क्या यह ऐप हिन्दी में उपलब्ध है?"],
    ja: ["髙橋 さくら", "こんにちは。アプリについて質問があります。"],
    ko: ["김민준", "안녕하세요, 계정을 삭제하고 싶습니다."],
    "zh-Hans": ["欧阳娜娜", "你好，请问什么时候有新版本？𠮷"],
    id: ["Siti Nurhaliza", "Halo, bagaimana cara menghapus akun saya?"],
  };
  it("names and messages of every page language pass, and the longest ones too", async () => {
    expect(Object.keys(PEOPLE).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    for (const [name, message] of [...Object.values(PEOPLE), ["Ağ".repeat(50), "👩🏽‍💻é".repeat(300)]]) {
      expect(await ask("leads", lead({ name, message, email: "deniz.deneme+yula@example.org" })), name).toEqual([503, "storage_unavailable"]);
    }
  });

  it("a long hostile text costs no time", () => {
    const start = performance.now();
    for (const text of [`a@${".".repeat(200_000)}`, "a.".repeat(100_000), `${"a.".repeat(120)}@`, "@".repeat(250)]) canReceiveMail(text);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
