// @vitest-environment jsdom
// One document, one language (src/i18n/navigation.ts). A new way from one language into another inside the page is red here.
import { readdirSync, readFileSync } from "node:fs";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ locale: "tr", router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() } }));
vi.mock("next-intl", async (original) => ({ ...(await original<object>()), useLocale: () => page.locale }));
vi.mock("next-intl/navigation", () => ({
  createNavigation: () => ({
    useRouter: () => page.router,
    getPathname: ({ href, locale }: { href: string; locale: string }) => (locale === "en" ? href : `/${locale}${href === "/" ? "" : href}`),
  }),
}));

describe("a change of language", () => {
  const opened = { assign: vi.fn(), replace: vi.fn() };
  let cookie = "";
  beforeEach(() => {
    vi.stubGlobal("location", opened);
    vi.spyOn(document, "cookie", "set").mockImplementation((value) => { cookie = value; });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const call of [...Object.values(page.router), ...Object.values(opened)]) call.mockClear();
    cookie = "";
  });
  const ownRouter = async () => renderHook((await import("@/i18n/navigation")).useRouter).result.current;

  it("is an ordinary page load, straight to the address of that language, and is remembered", async () => {
    const router = await ownRouter();
    router.replace("/privacy/motion#data", { locale: "en" });
    expect(opened.replace).toHaveBeenLastCalledWith("/privacy/motion#data");
    expect(cookie).toMatch(/^NEXT_LOCALE=en; Path=\/; SameSite=Lax/);
    router.replace("/", { locale: "de" });
    expect(opened.replace).toHaveBeenLastCalledWith("/de");
    router.replace("/#products", { locale: "de" });
    expect(opened.replace).toHaveBeenLastCalledWith("/de#products");
    router.replace("/privacy/motion#one#two", { locale: "de" }); // a name that holds a second mark stays whole
    expect(opened.replace).toHaveBeenLastCalledWith("/de/privacy/motion#one#two");
    router.push("/contact", { locale: "ar" });
    expect(opened.assign).toHaveBeenLastCalledWith("/ar/contact");
    router.prefetch("/contact", { locale: "ar" });
    for (const own of Object.values(page.router)) expect(own).not.toHaveBeenCalled();
  });

  it("the same language stays with the router", async () => {
    const router = await ownRouter();
    router.push("/contact");
    router.replace("/contact", { locale: "tr" });
    router.prefetch("/contact");
    for (const own of Object.values(page.router)) expect(own).toHaveBeenCalledOnce();
    for (const load of Object.values(opened)) expect(load).not.toHaveBeenCalled();
    expect(cookie).toBe("");
  });
});

describe("the ways through the site", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => ({ name, text: readFileSync(`src/${name}`, "utf8") }));
  const using = (what: RegExp) => files.filter(({ text }) => what.test(text)).map(({ name }) => name).sort();

  it("next/link, which puts no language in front, stands only where the address has been looked at", () => {
    expect(using(/["']next\/(?:link|form)["']/)).toEqual([
      "app/global-not-found.tsx", // localePath(locale)
      "components/common/SectionLink.tsx", // only a #name
      "components/experience/ExperienceOverlay.tsx", // product.href, localized by the page
      "components/experience/StellaContent.tsx", // the same
    ]);
  });
  it("nobody goes past the site's own router", () => {
    expect(using(/\buseRouter\b[^;]*from ["']next\/navigation["']/)).toEqual([]);
    expect(using(/\bcreateNavigation\(/)).toEqual(["i18n/navigation.ts"]);
    expect(using(/\bnext\??\.router\b/)).toEqual([]);
    expect(using(/\b(?:redirect|permanentRedirect)\b[^;]*from ["']next\/navigation["']/)).toEqual([
      "app/[locale]/studio/page.tsx", // localePath(locale, …)
    ]);
  });
  it("no link of the router names a language of its own, and nobody leads on to another one from a component", () => {
    expect(using(/\b(?:redirect|permanentRedirect)\b[^;]*from ["']@\/i18n\/navigation["']/)).toEqual([]);
    expect(using(/<(?:Link|NextLink)\b(?:[^<>]|=>)*?\slocale=/)).toEqual([]);
  });
});
