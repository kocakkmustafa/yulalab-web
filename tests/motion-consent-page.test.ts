import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The existing jsdom runtime has no installed declarations; keep this Node-only harness without adding a dependency.
import { JSDOM } from "jsdom";
import { SUPPORTED_LOCALES, localePath } from "@/i18n/locales";
import { LINE_SCRIPT, SAVED_LANGUAGE_SCRIPT } from "@/i18n/language-line";
import { THEME_BOOTSTRAP } from "@/lib/theme";
import { formatDate } from "@/lib/locale-format";
import { MOTION_CONSENT_COPY } from "@/data/motion-consent-copy";
import { MOTION_CONSENT_ENDPOINT, motionConsentEndpoint } from "@/data/motion-consent-config";

const LIVE_ENDPOINT = "https://aljdbngmeqwmsqhvfeau.supabase.co/functions/v1/motion-parental-consent";

const ENDPOINT = "https://e2eyulamotionconsent.supabase.co/functions/v1/motion-parental-consent";
const TOKEN = "Abc-_".repeat(8) + "xyz"; // 43 base64url characters, the Core link-token shape
const windows: JSDOM[] = [];
type Reply = { status: number; body?: unknown } | Error;

afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function consentPage(locale: string) {
  const { GET } = await import("@/app/[locale]/motion/consent/route");
  return GET(new Request(`https://consent.example.invalid${localePath(locale, "/motion/consent")}`), {
    params: Promise.resolve({ locale }),
  });
}

async function settle() {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The page without a language in its address, English, holds the two scripts of the language line around its own two. */
const lineScripts = (locale: string) => locale === "en" ? [SAVED_LANGUAGE_SCRIPT, LINE_SCRIPT] : [];

// Evaluates all shipped scripts against a scripted Motion Core function. This is
// a correctness simulation, not browser CORS, provider, or live-function acceptance.
async function mount(locale: string, replies: Reply[], fragment = `#token=${TOKEN}`) {
  const html = await (await consentPage(locale)).text();
  const dom = new JSDOM(html, {
    url: `https://consent.example.invalid${localePath(locale, "/motion/consent")}${fragment}`,
    runScripts: "outside-only",
  });
  windows.push(dom);
  dom.window.setTimeout = globalThis.setTimeout as unknown as typeof dom.window.setTimeout;
  dom.window.clearTimeout = globalThis.clearTimeout as unknown as typeof dom.window.clearTimeout;
  const calls: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    const next = replies.shift();
    if (!next) throw new Error("unexpected call");
    if (next instanceof Error) throw next;
    return { status: next.status, json: async () => next.body ?? {} } as unknown as Response;
  });
  Object.defineProperty(dom.window, "fetch", { value: fetchImpl, configurable: true });
  Object.defineProperty(dom.window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener() {} }) });
  const all = [...dom.window.document.querySelectorAll("script")];
  expect(all.filter((_, index) => index % 2 === 0).map((one) => one.textContent).slice(0, locale === "en" ? 2 : 0)).toEqual(lineScripts(locale));
  const inline = locale === "en" ? [all[1], ...all.slice(3)] : all;
  expect(inline).toHaveLength(2);
  expect(inline[0].textContent).toBe(THEME_BOOTSTRAP);
  for (const one of all) dom.window.eval(one.textContent!);
  await settle();
  const doc = dom.window.document;
  const $ = (id: string) => doc.getElementById(id)!;
  return { dom, doc, $, calls, click: async (id: string) => { ($(id) as HTMLButtonElement).click(); await settle(); } };
}

const pending = (locale = "tr") => ({ status: 200, body: { status: "pending", teenEmail: "t***@example.com", expiresAt: "2026-10-30T12:00:00.000Z", locale } });

describe("Motion parental-consent capability route", () => {
  it("keeps the same copy keys in all fourteen locales", () => {
    expect(Object.keys(MOTION_CONSENT_COPY).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    const keys = Object.keys(MOTION_CONSENT_COPY.en).sort();
    for (const locale of SUPPORTED_LOCALES) {
      const copy = MOTION_CONSENT_COPY[locale];
      expect(Object.keys(copy).sort(), locale).toEqual(keys);
      for (const value of Object.values(copy)) expect(value.trim(), locale).not.toBe("");
      expect(copy.pending, locale).toContain("{email}");
      expect(copy.expires, locale).toContain("{date}");
      expect(copy.approvedAccount, locale).toContain("{email}");
      for (const key of ["approvedOn", "withdrawnOn"] as const) expect(copy[key], locale).toContain("{date}");
      // The two kinds of refusal must never share a sentence.
      for (const key of ["intro", "denyWarning", "denyConfirm", "denied", "expired"] as const) expect(copy[`${key}Kept`], locale).not.toBe(copy[key]);
    }
  });

  it("accepts only the exact Supabase function shape for the endpoint", () => {
    expect(MOTION_CONSENT_ENDPOINT).toBe(LIVE_ENDPOINT);
    expect(motionConsentEndpoint({})).toBe(LIVE_ENDPOINT);
    expect(motionConsentEndpoint({ YULA_MOTION_CONSENT_ENDPOINT: ENDPOINT })).toBe(ENDPOINT);
    for (const value of [
      "http://e2eyulamotionconsent.supabase.co/functions/v1/motion-parental-consent",
      "https://e2eyulamotionconsent.supabase.co.evil.example/functions/v1/motion-parental-consent",
      "https://evil.example/functions/v1/motion-parental-consent",
      `${ENDPOINT}?x=1`,
      "https://short.supabase.co/functions/v1/motion-parental-consent",
    ]) {
      expect(motionConsentEndpoint({ YULA_MOTION_CONSENT_ENDPOINT: value }), value).toBeNull();
    }
  });

  it.each(SUPPORTED_LOCALES)("%s serves an independent no-store, no-referrer, noindex document", async (locale) => {
    const response = await consentPage(locale);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toMatch(/no-store/);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toMatch(/noindex.*noarchive/);
    const csp = response.headers.get("content-security-policy")!;
    const nonces = [...html.matchAll(/<script nonce="([^"]+)"/g)].map((match) => match[1]);
    expect(nonces).toHaveLength(2 + lineScripts(locale).length);
    expect(html.match(/<script/g)).toHaveLength(nonces.length);
    expect(new Set(nonces).size).toBe(1);
    expect(csp).toContain(`script-src 'nonce-${nonces[0]}'`);
    expect(csp).toContain(`style-src 'nonce-${nonces[0]}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp.match(/img-src[^;]*/g)).toEqual(["img-src 'self'"]); // the tab icon and nothing from elsewhere
    expect(csp).toContain(`connect-src ${LIVE_ENDPOINT}`);
    expect(csp.replace(LIVE_ENDPOINT, "")).not.toMatch(/unsafe-inline|unsafe-eval|https?:\/\//);
    // The visible copy names "Apple or Google" accounts (Ek D), so match Google hosts, not the word.
    expect(html).not.toMatch(/vercel|analytics|google(?:apis|tagmanager|usercontent|-analytics)|gstatic|<link\b|<iframe\b|<img\b|@import|url\(/i);
    expect(html).toContain(`<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}">`);
    expect(html).toContain('<meta name="robots" content="noindex,nofollow,noarchive">');
    expect(html).toContain(MOTION_CONSENT_COPY[locale].heading.replaceAll("'", "&#39;"));
  });

  it("allows exactly the configured function in connect-src", async () => {
    vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
    const csp = (await consentPage("en")).headers.get("content-security-policy")!;
    expect(csp).toContain(`connect-src ${ENDPOINT}`);
    expect(csp.match(/https:\/\//g)).toHaveLength(1);
  });

  it("returns 404 for a non-canonical locale segment", async () => {
    expect((await consentPage("zh")).status).toBe(404);
    expect((await consentPage("tr.test")).status).toBe(404);
  });

  it("shows the unavailable state without any request while no function is configured", async () => {
    // A value outside the function shape disables the page (no fallback to the live constant).
    vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", "disabled");
    const page = await mount("tr", []);
    expect(page.calls).toHaveLength(0);
    expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.tr.unavailable);
    expect(page.$("actions").hidden).toBe(true);
    expect(page.dom.window.location.hash).toBe("");
  });

  describe("with the function configured", () => {
    it("removes the fragment, then views and approves with a text/plain, no-referrer, credential-free POST", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("tr", [pending("tr"), { status: 200, body: { status: "approved" } }]);
      expect(page.dom.window.location.href).toBe(`https://consent.example.invalid${localePath("tr", "/motion/consent")}`);
      expect(page.calls[0].url).toBe(ENDPOINT);
      expect(page.calls[0].body).toEqual({ action: "view", token: TOKEN });
      const headers = page.calls[0].init.headers as Record<string, string>;
      expect(headers["content-type"]).toMatch(/^text\/plain/);
      expect(page.calls[0].init.referrerPolicy).toBe("no-referrer");
      expect(page.calls[0].init.credentials).toBe("omit");
      expect(page.$("teen").textContent).toBe("Onay bekleyen hesap: t***@example.com");
      expect(page.$("actions").hidden).toBe(false);
      await page.click("approve");
      expect(page.calls[1].body).toEqual({ action: "decide", token: TOKEN, decision: "approve" });
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.tr.approved);
      expect(page.$("actions").hidden).toBe(true);
    });

    it("needs a second, explicit confirmation before declining and deleting", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [pending("en"), { status: 200, body: { status: "denied" } }]);
      await page.click("deny");
      expect(page.calls).toHaveLength(1);
      expect(page.$("confirm").hidden).toBe(false);
      expect(page.$("warning").textContent).toBe(MOTION_CONSENT_COPY.en.denyWarning);
      await page.click("cancel");
      expect(page.$("confirm").hidden).toBe(true);
      expect(page.$("actions").hidden).toBe(false);
      await page.click("deny");
      await page.click("deny-confirm");
      expect(page.calls[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny" });
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.denied);
    });

    it("switches to the language stored with the request", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      for (const [stored, expected] of [["de", "de"], ["pt-br", "pt-BR"], ["es", "es-419"], ["zh", "zh-Hans"], ["ar", "ar"]] as const) {
        const page = await mount("tr", [pending(stored)]);
        expect(page.doc.documentElement.lang, stored).toBe(expected);
        expect(page.doc.documentElement.dir, stored).toBe(expected === "ar" ? "rtl" : "ltr");
        expect(page.$("heading").textContent, stored).toBe(MOTION_CONSENT_COPY[expected].heading);
        expect(page.$("approve").textContent, stored).toBe(MOTION_CONSENT_COPY[expected].approve);
      }
      const unknown = await mount("en", [pending("xx")]);
      expect(unknown.doc.documentElement.lang).toBe("en");
    });

    it.each([
      [404, "invalid"],
      [410, "expired"],
    ] as const)("maps a %s view to the %s state without actions", async (status, key) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [{ status, body: status === 410 ? { status: "expired" } : { error: "invalid_link" } }]);
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en[key]);
      expect(page.$("actions").hidden).toBe(true);
      expect(page.$("retry").hidden).toBe(true);
    });

    it("offers a retry after a 503 or network failure on view", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [{ status: 503, body: { error: "server_unavailable" } }, new Error("offline"), pending("en")]);
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.serverError);
      expect(page.$("retry").hidden).toBe(false);
      await page.click("retry");
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.serverError);
      await page.click("retry");
      expect(page.$("actions").hidden).toBe(false);
      expect(page.calls.map((call) => call.body.action)).toEqual(["view", "view", "view"]);
    });

    it("keeps decision buttons after a 503 and reports uncertainty when the decision response is lost", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [pending("en"), { status: 503, body: { error: "server_unavailable" } }, new Error("lost")]);
      await page.click("approve");
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.serverError);
      expect(page.$("actions").hidden).toBe(false);
      await page.click("approve");
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.uncertain);
      expect(page.$("actions").hidden).toBe(true);
    });

    it("treats a malformed fragment as invalid without contacting the function", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      for (const fragment of ["", "#token=short", "#token=" + "a".repeat(31), `#token=${TOKEN}%3Cscript`]) {
        const page = await mount("en", [], fragment);
        expect(page.calls, fragment).toHaveLength(0);
        expect(page.$("status").textContent, fragment).toBe(MOTION_CONSENT_COPY.en.invalid);
      }
    });

    // What a person sees: the text of every element that is not hidden.
    const seen = (page: Awaited<ReturnType<typeof mount>>) => {
      const main = page.doc.querySelector("main")!.cloneNode(true) as Element;
      for (const node of [...main.querySelectorAll("[hidden], noscript")]) node.remove();
      return [...main.querySelectorAll("h1, p, button, a")].map((node) => node.textContent!.trim()).filter(Boolean);
    };
    const DAY = "2026-12-20T12:00:00.000Z";
    const approved = (locale = "en") => ({ status: 200, body: { status: "approved", teenEmail: "t***@example.com", decidedAt: DAY, locale } });
    const approvedDevice = (locale = "en") => ({ status: 200, body: { status: "approved", subject: "device", decidedAt: DAY, locale } });
    const withKept = (locale = "en") => ({ status: 200, body: { ...pending(locale).body, refusal: "kept" } });
    const BRAND = "Yula Lab · MOTION";

    it.each(SUPPORTED_LOCALES)("%s: an answer without the new fields gives the page as it was, word for word", async (locale) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY[locale];
      const page = await mount(locale, [pending(locale), { status: 200, body: { status: "denied" } }]);
      const day = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }).format(new Date("2026-10-30T12:00:00.000Z"));
      const request = [copy.pending.replace("{email}", "t***@example.com"), copy.expires.replace("{date}", day)];
      expect(seen(page)).toEqual([BRAND, copy.heading, copy.intro, ...request, copy.approve, copy.deny, copy.email]);
      await page.click("deny");
      expect(seen(page)).toEqual([BRAND, copy.heading, copy.intro, ...request, copy.denyWarning, copy.denyConfirm, copy.cancel, copy.email]);
      await page.click("deny-confirm");
      expect(page.calls[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny" });
      expect(seen(page)).toEqual([BRAND, copy.heading, copy.intro, ...request, copy.denied, copy.email]);
    });

    it.each(SUPPORTED_LOCALES)("%s: a refusal that keeps the account is said so and goes back with the decision", async (locale) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY[locale];
      const page = await mount(locale, [withKept(locale), { status: 200, body: { status: "denied", refusal: "kept" } }]);
      expect(seen(page)).toContain(copy.introKept);
      await page.click("deny");
      expect(seen(page)).toEqual(expect.arrayContaining([copy.denyWarningKept, copy.denyConfirmKept]));
      await page.click("deny-confirm");
      expect(page.calls[1].body).toEqual({ action: "decide", token: TOKEN, decision: "deny", refusal: "kept" });
      expect(page.$("status").textContent).toBe(copy.deniedKept);
      for (const old of [copy.intro, copy.denyWarning, copy.denyConfirm, copy.denied]) expect(seen(page)).not.toContain(old);
    });

    it("sends back only a refusal it knows, and reports what the function did", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY.en;
      const answer = (refusal: unknown) => ({ status: 200, body: { ...pending("en").body, refusal } });
      const cases = [
        // [refusal of view, what decide answers, sent back, result]
        ["deleted", { status: "denied" }, "deleted", copy.denied],
        ["deleted", { status: "denied", refusal: "kept" }, "deleted", copy.deniedKept],
        ["kept", { status: "denied" }, "kept", copy.denied],
        ["something", { status: "denied" }, undefined, copy.denied],
      ] as const;
      for (const [refusal, body, sent, result] of cases) {
        const page = await mount("en", [answer(refusal), { status: 200, body }]);
        expect(page.$("intro").textContent, refusal).toBe(refusal === "kept" ? copy.introKept : copy.intro);
        await page.click("deny");
        await page.click("deny-confirm");
        expect(page.calls[1].body.refusal, refusal).toBe(sent);
        expect(page.$("status").textContent, refusal).toBe(result);
      }
      const page = await mount("en", [withKept(), { status: 410, body: { status: "expired" } }]);
      await page.click("approve");
      expect(page.calls[1].body).toEqual({ action: "decide", token: TOKEN, decision: "approve", refusal: "kept" });
      expect(page.$("status").textContent).toBe(copy.expiredKept);
    });

    it("promises no new request when a link that keeps the account is opened again", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const used = () => [{ status: 410, body: { status: "expired" } }];
      const kept = await mount("en", used(), `#token=kept-${TOKEN}`);
      expect(kept.calls[0].body.token).toBe(`kept-${TOKEN}`);
      expect(kept.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.expiredKept);
      expect((await mount("en", used())).$("status").textContent).toBe(MOTION_CONSENT_COPY.en.expired);
    });

    it.each(SUPPORTED_LOCALES)("%s: an approval shows its day and is taken back after one confirmation", async (locale) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY[locale];
      const day = formatDate(new Date(DAY), locale);
      const page = await mount("en", [approved(locale), { status: 200, body: { status: "withdrawn" } }]);
      expect(page.doc.documentElement.dir).toBe(locale === "ar" ? "rtl" : "ltr");
      const head = [BRAND, copy.heading, copy.approvedOn.replace("{date}", day), copy.approvedAccount.replace("{email}", "t***@example.com")];
      expect(seen(page)).toEqual([...head, copy.withdraw, copy.email]);
      expect(page.doc.activeElement!.id).toBe("decided");
      await page.click("withdraw");
      expect(seen(page)).toEqual([...head, copy.withdrawWarning, copy.withdrawConfirm, copy.cancel, copy.email]);
      expect(page.doc.activeElement!.id).toBe("withdraw-warning");
      await page.click("withdraw-cancel");
      expect(seen(page)).toEqual([...head, copy.withdraw, copy.email]);
      expect(page.doc.activeElement!.id).toBe("withdraw");
      // Nothing was sent by the load, the question or the way back.
      expect(page.calls.map((call) => call.body)).toEqual([{ action: "view", token: TOKEN }]);
      await page.click("withdraw");
      await page.click("withdraw-confirm");
      expect(page.calls).toHaveLength(2);
      expect(page.calls[1].url).toBe(ENDPOINT);
      expect(page.calls[1].body).toEqual({ action: "withdraw", token: TOKEN });
      expect(seen(page)).toEqual([BRAND, copy.heading, copy.withdrawn, copy.email]);
      expect(page.doc.activeElement!.id).toBe("status");
    });

    it("speaks of no account for a device approval", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY.en;
      const page = await mount("en", [approvedDevice(), { status: 200, body: { status: "withdrawn" } }]);
      expect(page.$("decided-account").textContent).toBe(copy.approvedDevice);
      await page.click("withdraw");
      expect(page.$("withdraw-warning").textContent).toBe(copy.withdrawWarningDevice);
      await page.click("withdraw-confirm");
      expect(page.$("status").textContent).toBe(copy.withdrawnDevice);
    });

    it.each(SUPPORTED_LOCALES)("%s: a withdrawn approval shows its day and no button", async (locale) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY[locale];
      for (const subject of [undefined, "device"]) {
        const page = await mount("en", [{ status: 200, body: { status: "withdrawn", subject, decidedAt: DAY, locale } }]);
        const text = subject ? copy.withdrawnDevice : copy.withdrawn;
        expect(seen(page)).toEqual([BRAND, copy.heading, copy.withdrawnOn.replace("{date}", formatDate(new Date(DAY), locale)), text, copy.email]);
        expect(page.$("status").getAttribute("role")).toBe("status");
      }
    });

    it.each([
      [409, { error: "not_approved" }, "withdrawConflict"],
      [404, { error: "invalid_link" }, "withdrawGone"],
      [new Error("lost"), {}, "uncertain"],
    ] as const)("a withdrawal answered with %s never claims success", async (status, body, key) => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [approved(), typeof status === "number" ? { status, body } : status]);
      await page.click("withdraw");
      await page.click("withdraw-confirm");
      expect(page.$("status").textContent).toBe(MOTION_CONSENT_COPY.en[key]);
      expect(page.$("status").getAttribute("role")).toBe("alert");
      expect(page.$("withdraw-actions").hidden && page.$("withdraw-ask").hidden).toBe(true);
    });

    it("lets the person press again after a 503, and an odd 200 is no success", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const copy = MOTION_CONSENT_COPY.en;
      const page = await mount("en", [approved(), { status: 503, body: { error: "server_unavailable" } }, { status: 200, body: { status: "approved" } }, { status: 200, body: { status: "withdrawn" } }]);
      await page.click("withdraw");
      for (let press = 0; press < 2; press += 1) {
        await page.click("withdraw-confirm");
        expect(page.$("status").textContent).toBe(copy.serverError);
        expect(page.$("withdraw-ask").hidden).toBe(false);
        expect(page.doc.activeElement!.id).toBe("withdraw-confirm");
      }
      await page.click("withdraw-confirm");
      expect(page.$("status").textContent).toBe(copy.withdrawn);
    });

    it("shows no day when it is missing or unreadable, and keeps the button", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      for (const decidedAt of [undefined, null, "soon", 5]) {
        const page = await mount("en", [{ status: 200, body: { ...approved().body, decidedAt } }]);
        expect(page.$("decided-day").hidden, String(decidedAt)).toBe(true);
        expect(page.$("withdraw-actions").hidden, String(decidedAt)).toBe(false);
      }
      const odd = await mount("en", [{ status: 200, body: { status: "approved", decidedAt: DAY, locale: "en" } }]);
      expect(odd.$("status").textContent).toBe(MOTION_CONSENT_COPY.en.serverError);
      expect(odd.$("withdraw-actions").hidden).toBe(true);
    });

    it("renders the masked address as text, never as markup", async () => {
      vi.stubEnv("YULA_MOTION_CONSENT_ENDPOINT", ENDPOINT);
      const page = await mount("en", [{ status: 200, body: { status: "pending", teenEmail: "<img src=x onerror=alert(1)>", expiresAt: "2026-10-30T12:00:00Z", locale: "en" } }]);
      expect(page.$("teen").querySelector("img")).toBeNull();
      expect(page.$("teen").textContent).toContain("<img src=x onerror=alert(1)>");
    });
  });
});
