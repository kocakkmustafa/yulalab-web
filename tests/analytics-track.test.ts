// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { parseEventPayload } from "@/lib/analytics/events";
import { SESSION_STORAGE_KEY, UTM_STORAGE_KEY, rememberUtm, track } from "@/lib/analytics/client";

/**
 * Real DOM coverage for the browser half.
 *
 * The suite previously ran only in the node environment, where `window` is
 * undefined and track() returns on its first line — so the session store,
 * the UTM carry-over and the "never blocks" contract were asserted nowhere
 * but in comments. The old storage test asserted
 * `expect(SESSION_STORAGE_KEY).toBeTypeOf("string")`, which would have
 * passed unchanged had readSession() used localStorage or a two-year cookie.
 */
const beacons: Array<{ url: string; body: unknown }> = [];

/** sendBeacon receives a Blob; read it back as the JSON that was sent. */
async function payloadOf(index: number): Promise<Record<string, unknown>> {
  const body = beacons[index].body;
  const text = body instanceof Blob ? await body.text() : String(body);
  return JSON.parse(text) as Record<string, unknown>;
}

beforeEach(() => {
  beacons.length = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
  Object.defineProperty(window.navigator, "sendBeacon", {
    configurable: true,
    value: (url: string, body: unknown) => {
      beacons.push({ url, body });
      return true;
    },
  });
  process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED = "1";
  document.cookie = "yula_count_visits=yes; path=/";
  window.history.replaceState({}, "", "/tr/projects/lifeos");
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED;
});

describe("track()", () => {
  it.each(SUPPORTED_LOCALES)("records the page locale %s as itself, never as Turkish", async (locale) => {
    window.history.replaceState({}, "", `/${locale}/projects/lifeos`);
    track({ event: "product_view", product: "lifeos" });
    expect(beacons).toHaveLength(1);
    expect((await payloadOf(0)).locale).toBe(locale);
  });

  it("counts a page opened in advance only when it is shown, and then once", () => {
    Object.defineProperty(document, "prerendering", { configurable: true, value: true });
    expect(track({ event: "product_view", product: "lifeos" })).toBe(false); // so the view is asked for again
    expect(beacons).toHaveLength(0);
    expect(window.sessionStorage).toHaveLength(0);
    Reflect.deleteProperty(document, "prerendering");
    document.dispatchEvent(new Event("prerenderingchange"));
    expect(beacons).toHaveLength(0); // it left nothing waiting: the caller asks again, once
    expect(track({ event: "product_view", product: "lifeos" })).toBe(true);
    expect(beacons).toHaveLength(1);
  });

  it("sends and keeps nothing for somebody with the old refusal, also beside a yes", () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "a1".repeat(16));
    document.cookie = "yula_uncounted=1; path=/";
    try {
      expect(track({ event: "product_view", product: "lifeos" })).toBe(false);
      expect(beacons).toHaveLength(0);
      expect(window.sessionStorage).toHaveLength(0);
    } finally {
      document.cookie = "yula_uncounted=; path=/; max-age=0";
    }
  });

  it("looks at nothing but the browser's signals and the stored answer before it knows of a yes", () => {
    const read: string[] = [];
    let cookie = "";
    const watch = (target: object, key: string, value: () => unknown) =>
      Object.defineProperty(target, key, { configurable: true, get: () => (read.push(key), value()) });
    watch(document, "prerendering", () => false);
    watch(document, "cookie", () => cookie);
    watch(navigator, "webdriver", () => false);
    watch(navigator, "globalPrivacyControl", () => false);
    try {
      expect(track({ event: "product_view", product: "lifeos" })).toBe(false);
      expect(read).toEqual(["globalPrivacyControl", "cookie"]);
      cookie = "yula_count_visits=yes";
      read.length = 0;
      expect(track({ event: "product_view", product: "lifeos" })).toBe(true);
      expect(read).toEqual(["globalPrivacyControl", "cookie", "prerendering", "webdriver"]);
    } finally {
      for (const key of ["prerendering", "cookie"]) Reflect.deleteProperty(document, key);
      for (const key of ["webdriver", "globalPrivacyControl"]) Reflect.deleteProperty(navigator, key);
    }
  });

  it("does not count a browser that says it is driven by a program", () => {
    Object.defineProperty(navigator, "webdriver", { configurable: true, value: true });
    track({ event: "product_view", product: "lifeos" });
    Reflect.deleteProperty(navigator, "webdriver");
    expect(beacons).toHaveLength(0);
  });

  it("fires the closed-vocabulary funnel events with no target and no free text", async () => {
    for (const [event, page] of [["home_view", "/de"], ["lead_form_started", "/de/contact"], ["lead_form_submitted", "/de/consulting"]] as const) {
      window.history.replaceState({}, "", page);
      track({ event });
    }
    expect(beacons).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const body = await payloadOf(i);
      expect(parseEventPayload(body).ok).toBe(true);
      expect(Object.keys(body).sort()).toEqual(["event", "locale", "page", "session", "v"]);
    }
  });

  it.each([["/en/projects/lifeos", "en"], ["/projects/lifeos", "tr"]])("infers only exact locale segments for %s", async (path, expectedLocale) => {
    window.history.replaceState({}, "", path);
    track({ event: "product_view", product: "lifeos" });
    expect((await payloadOf(0)).locale).toBe(expectedLocale);
    window.history.replaceState({}, "", "/enough/projects/lifeos");
    track({ event: "product_view", product: "lifeos" });
    expect(beacons).toHaveLength(1);
  });
  it("sends one beacon and returns synchronously", () => {
    const result = track({ event: "product_view", product: "lifeos" });
    expect(result).toBe(true); // a plain value, nothing to wait for
    expect(beacons).toHaveLength(1);
    expect(beacons[0].url).toBe("/api/events");
  });

  it("mints the session token in sessionStorage and NOT in localStorage", () => {
    track({ event: "product_view", product: "lifeos" });
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toMatch(/^[a-f0-9]{32}$/);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.length).toBe(0);
    expect(document.cookie).toBe("yula_count_visits=yes"); // the choice, and nothing else
  });

  it("reuses one token across events so a session is groupable", async () => {
    track({ event: "product_view", product: "lifeos" });
    track({ event: "product_primary_cta", product: "lifeos" });
    const [first, second] = await Promise.all([payloadOf(0), payloadOf(1)]);
    expect(first.session).toBe(second.session);
  });

  it("emits nothing at all when attribution is disabled", () => {
    delete process.env.NEXT_PUBLIC_ATTRIBUTION_ENABLED;
    track({ event: "product_view", product: "lifeos" });
    expect(beacons).toHaveLength(0);
    // Not even an identifier is created — "off" means off, not "sent and dropped".
    expect(window.sessionStorage.length).toBe(0);
  });

  it("never throws when sendBeacon is hostile", () => {
    Object.defineProperty(window.navigator, "sendBeacon", {
      configurable: true,
      value: () => {
        throw new Error("beacon exploded");
      },
    });
    // A funnel that can throw is a funnel that can break a visitor's click.
    expect(() => track({ event: "product_view", product: "lifeos" })).not.toThrow();
  });

  it("never throws when storage itself is hostile", () => {
    // Safari in Lockdown/private mode throws on sessionStorage access rather
    // than returning null. The previous version of this test claimed to
    // cover "storage and sendBeacon" but only ever broke the beacon.
    const throwing = {
      getItem() {
        throw new Error("storage blocked");
      },
      setItem() {
        throw new Error("storage blocked");
      },
      get length(): number {
        throw new Error("storage blocked");
      },
    };
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, value: throwing });
    expect(() => track({ event: "product_view", product: "lifeos" })).not.toThrow();
    // Still reports: a visitor with storage disabled is ungrouped, not invisible.
    expect(beacons).toHaveLength(1);
    if (original) Object.defineProperty(window, "sessionStorage", original);
  });

  it("carries UTM from the landing URL through later events", async () => {
    window.history.replaceState({}, "", "/tr?utm_source=links&utm_campaign=launch-2026");
    rememberUtm();
    window.history.replaceState({}, "", "/tr/projects/lifeos");
    track({ event: "product_view", product: "lifeos" });
    const payload = await payloadOf(0);
    expect(payload.source).toBe("links");
    expect(payload.campaign).toBe("other");
    expect(JSON.stringify(window.sessionStorage)).not.toContain("launch-2026");
    expect(window.sessionStorage.getItem(UTM_STORAGE_KEY)).toContain("links");
  });

  it("sends the path only, never the query string", async () => {
    window.history.replaceState({}, "", "/tr/contact?email=someone@example.com");
    track({ event: "lead_form_started" });
    const payload = await payloadOf(0);
    expect(payload.page).toBe("/tr/contact");
    expect(JSON.stringify(payload)).not.toContain("someone@example.com");
  });

  // YL-079: this was a second way out by fetch. Every supported browser has sendBeacon, so a browser without it is one
  // where somebody switched it off, and a refusal is not worked around.
  it.each([["absent", undefined], ["refusing", () => false]])("tries no other way when sendBeacon is %s", (_name, sendBeacon) => {
    Object.defineProperty(window.navigator, "sendBeacon", { configurable: true, value: sendBeacon });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(() => track({ event: "product_view", product: "lifeos" })).not.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
