import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

/**
 * YL-024b5 (YL-072 TEXT REQUEST 3): the form error texts that the forms follow
 * with a bare e-mail address end in a colon, in all 14 languages.
 */
type Messages = {
  leadForm: { errors: Record<string, string> };
  studio: { form: { errors: Record<string, string> } };
};
const load = (locale: string) =>
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, "..", "messages", `${locale}.json`), "utf8")) as Messages;
const COLON = /[:：]$/;

describe("form error texts that end in an address", () => {
  it.each(SUPPORTED_LOCALES)("%s: five texts, each ending in a colon, same meaning pairs identical", (locale) => {
    const m = load(locale);
    const s = m.studio.form.errors;
    const l = m.leadForm.errors;
    for (const text of [s.closed, s.server, s.rate, l.generic, l.rateLimited]) {
      expect(text.trim().length).toBeGreaterThan(10);
      expect(text, locale).toMatch(COLON);
      expect(text, locale).not.toMatch(/[{}]/);
      expect(text, locale).toBe(text.trim());
    }
    expect(l.generic).toBe(s.server);
    expect(l.rateLimited).toBe(s.rate);
    expect(new Set([s.closed, s.server, s.rate]).size).toBe(3);
  });

  it("tr and en are the written words", () => {
    const tr = load("tr");
    const en = load("en");
    expect(tr.studio.form.errors.closed).toBe("Başvurular şu an kapalı. Bize e-postayla yazın:");
    expect(tr.studio.form.errors.server).toBe("Gönderilemedi. Yeniden deneyin ya da e-postayla yazın:");
    expect(tr.studio.form.errors.rate).toBe("Gönderim sınırına ulaşıldı. Daha sonra yeniden deneyin ya da e-postayla yazın:");
    expect(en.studio.form.errors.closed).toBe("Applications are closed right now. Email us:");
    expect(en.studio.form.errors.server).toBe("Could not send. Try again or email us:");
    expect(en.studio.form.errors.rate).toBe("The submission limit has been reached. Try again later or email us:");
  });

  it("Arabic: Arabic letters only, colon right after the last word (it stays with the Arabic part before the Latin address)", () => {
    const m = load("ar");
    for (const text of [m.studio.form.errors.closed, m.studio.form.errors.server, m.studio.form.errors.rate]) {
      expect(text).not.toMatch(/[A-Za-z]/);
      expect(text).toMatch(/[؀-ۿ]:$/);
    }
  });

  it("the address is appended by the forms after a space, so no text ends in a space", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const m = load(locale);
      for (const text of [m.studio.form.errors.closed, m.leadForm.errors.generic]) expect(text.endsWith(" ")).toBe(false);
    }
  });
});
