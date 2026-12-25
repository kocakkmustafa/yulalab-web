// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LINE_ID, LINE_SCRIPT, READ_HERE, SAVED_LANGUAGE_SCRIPT } from "@/i18n/language-line";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { MEASUREMENT_TEXTS } from "@/data/measurement-choice-texts";

const OTHERS = SUPPORTED_LOCALES.filter((l) => l !== "en");

/** Runs the script text with a made-up address, cookie and browser language; the document is a real one. */
function visit(script: string, path: string, { cookie = "", languages = [] as string[] } = {}) {
  const at = new URL(path, "https://yulalab.com");
  const moves: string[] = [];
  const cookies: string[] = [];
  const jar = { cookie };
  const fake = new Proxy(document, {
    get: (d, key) => {
      if (key === "cookie") return jar.cookie;
      const value = Reflect.get(d, key, d);
      return typeof value === "function" ? value.bind(d) : value;
    },
    set: (_d, key, value) => (key === "cookie" ? cookies.push(value) > 0 : false),
  });
  const location = { origin: at.origin, protocol: at.protocol, pathname: at.pathname, search: at.search, hash: at.hash, replace: (to: string) => void moves.push(to) };
  new Function("document", "location", "navigator", script)(fake, location, { languages });
  return { moves, cookies, location, jar };
}

const root = document.documentElement;
beforeEach(() => {
  vi.useFakeTimers();
  root.removeAttribute("style");
  document.body.innerHTML = `<nav id="${LINE_ID}" hidden><a></a><button type="button">×</button></nav><main></main>`;
});
const line = () => document.getElementById(LINE_ID)!;
const link = () => line().querySelector("a")!;

describe("a chosen language, on a page without a language in the address", () => {
  const go = (path: string, cookie: string) => visit(SAVED_LANGUAGE_SCRIPT, path, { cookie }).moves;

  it("leads to the same address in it, with query and what stands behind #", () => {
    for (const l of OTHERS) expect(go("/privacy/lifeos?a=1#x", `NEXT_LOCALE=${l}`)).toEqual([`https://yulalab.com/${l}/privacy/lifeos?a=1#x`]);
    expect(go("/", "a=b; NEXT_LOCALE=tr")).toEqual(["https://yulalab.com/tr"]);
    expect(go("/motion/consent#token=ab", "NEXT_LOCALE=de")).toEqual(["https://yulalab.com/de/motion/consent#token=ab"]);
  });

  it("stays for English, for no choice and for a value that is not one of our languages", () => {
    for (const cookie of ["", "NEXT_LOCALE=en", "NEXT_LOCALE=", "NEXT_LOCALE=zz", "NEXT_LOCALE=//evil.example", "NEXT_LOCALE=tr%2F..", "XNEXT_LOCALE=tr", "NEXT_LOCALE=TR"]) {
      expect(go("/terms", cookie), cookie).toEqual([]);
      expect(root.style.visibility).toBe("");
    }
  });

  it("never leaves our site and never moves twice", () => {
    for (const path of ["//evil.example", "/\\evil.example", "/.//evil.example"]) {
      for (const to of go(`https://yulalab.com${path}`, "NEXT_LOCALE=de")) expect(new URL(to).origin, path).toBe("https://yulalab.com");
    }
    // An English page shown under an address with a language (an unknown page): no second move.
    for (const path of ["/de/unknown", "/DE/unknown", "/tr", "/en/x", "/zh-Hans/x"]) expect(go(path, "NEXT_LOCALE=de"), path).toEqual([]);
  });

  it("hides the English page meanwhile and shows it again when nothing happens or the visitor comes back", () => {
    go("/terms", "NEXT_LOCALE=de");
    expect(root.style.visibility).toBe("hidden");
    vi.advanceTimersByTime(3000);
    expect(root.style.visibility).toBe("");
    go("/terms", "NEXT_LOCALE=de");
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    expect(root.style.visibility).toBe("hidden");
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(root.style.visibility).toBe("");
  });
});

describe("the quiet line", () => {
  const see = (languages: string[], cookie = "", path = "/terms?a=1#b") => visit(LINE_SCRIPT, path, { cookie, languages });

  it.each(OTHERS)("%s: text, language, direction, link and close button", (l) => {
    see([l]);
    expect(line().hidden).toBe(false);
    expect(link().textContent).toBe(READ_HERE[l]);
    expect(link().getAttribute("href")).toBe(`/${l}/terms?a=1#b`);
    expect([line().lang, link().lang, link().hreflang, line().dir]).toEqual([l, l, l, l === "ar" ? "rtl" : "ltr"]);
    expect(line().getAttribute("aria-label")).toBe(READ_HERE[l]);
    expect(line().querySelector("button")!.getAttribute("aria-label")).toBe(MEASUREMENT_TEXTS[l].close);
  });

  it("the first language of the browser that we have decides; Traditional Chinese is not Simplified", () => {
    const cases: [string[], string | null][] = [
      [["tr-TR", "en"], "tr"], [["nl", "de-AT"], "de"], [["es-ES"], "es-419"], [["pt-PT"], "pt-BR"], [["zh-CN"], "zh-Hans"], [["zh-Hans-SG"], "zh-Hans"],
      [["zh-TW", "ja"], "ja"], [["zh-Hant-CN"], null], [["zh"], null], [["yue-Hant-HK"], null], [["zh-HK", "en", "de"], null],
      // From locale-contract.test.ts, where the server still read these lists.
      [["zh-TW", "zh-Hant", "en-GB", "tr"], null], [["zh-HK", "zh-MO", "zh"], null], [["zh-CN", "zh-Hans", "zh-SG", "en"], "zh-Hans"], [["tr-TR", "en-US", "fr-FR"], "tr"],
      [["en-US", "tr"], null], [["nl-NL"], null], [["*"], null], [[], null],
    ];
    for (const [languages, l] of cases) {
      line().hidden = true;
      see(languages);
      expect(line().hidden ? null : line().lang, languages.join()).toBe(l);
    }
  });

  it("does not come once a language is chosen, nor on a page of that language; nobody is moved", () => {
    for (const cookie of ["NEXT_LOCALE=en", "a=b; NEXT_LOCALE=de"]) {
      expect(see(["de"], cookie).moves).toEqual([]);
      expect(line().hidden, cookie).toBe(true);
    }
    see(["de"], "", "/de/unknown");
    expect(line().hidden).toBe(true);
    const { moves, cookies } = see(["de"]);
    expect([moves, cookies]).toEqual([[], []]);
    expect(document.activeElement).toBe(document.body);
  });

  it("following it keeps that language, closing it keeps English; both as the language menu keeps it", () => {
    const { cookies } = see(["tr"]);
    link().addEventListener("click", (e) => e.preventDefault());
    link().click();
    expect(cookies).toEqual(["NEXT_LOCALE=tr; Path=/; SameSite=Lax; Max-Age=31536000; Secure"]);
    line().querySelector("button")!.click();
    expect(cookies[1]).toBe("NEXT_LOCALE=en; Path=/; SameSite=Lax; Max-Age=31536000; Secure");
    expect(line().hidden).toBe(true);
    expect(document.activeElement).toBe(document.querySelector("main"));
  });

  it("is gone when 'back' brings the page as it was left and a language was chosen meanwhile", () => {
    const { jar } = see(["de"]);
    const back = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    back(true);
    expect(line().hidden).toBe(false);
    jar.cookie = "NEXT_LOCALE=de";
    back(false);
    expect(line().hidden).toBe(false);
    back(true);
    expect(line().hidden).toBe(true);
  });

  it("the link follows a move inside the site", () => {
    const { location } = see(["de"]);
    Object.assign(location, { pathname: "/support", search: "", hash: "#lifeos" });
    line().dispatchEvent(new Event("focusin"));
    expect(link().getAttribute("href")).toBe("/de/support#lifeos");
    Object.assign(location, { pathname: "/", hash: "" });
    line().dispatchEvent(new Event("pointerover"));
    expect(link().getAttribute("href")).toBe("/de");
  });

  it("the link follows a jump inside the page, and keeps what the page took out of its own address", () => {
    const { location } = see(["de"]);
    const now = (hash: string) => {
      Object.assign(location, { hash });
      line().dispatchEvent(new Event("focusin"));
      return link().getAttribute("href");
    };
    expect(now("#contact")).toBe("/de/terms?a=1#contact");
    expect(now("")).toBe("/de/terms?a=1#b");
  });
});
