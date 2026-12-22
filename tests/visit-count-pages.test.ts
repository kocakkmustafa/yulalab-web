// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES, localePath } from "@/i18n/locales";
import { SESSION_STORAGE_KEY, UTM_STORAGE_KEY, track } from "@/lib/analytics/client";
import { EVENT_NAMES, parseEventPayload, type EventName } from "@/lib/analytics/events";
import { COUNTED_ON, COUNTED_PRODUCTS } from "@/lib/analytics/pages";
import { projects } from "@/data/projects";
import { publicRegistry } from "@/data/public-registry";
import { URL_MATRIX } from "./fixtures/url-matrix";

/**
 * YL-079: which address may count what. Not a list by hand: every address of the URL matrix and every page of src/app
 * is tried with every event, in the browser half and in the server half. docs/operations/visit-count.md.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const PREFIX = new RegExp(`^/(?:${SUPPORTED_LOCALES.join("|")})(?=/|$)`);
const sent: string[] = [];
const go = (address: string) => window.history.replaceState({}, "", address);
const TARGET = "https://apps.apple.com/app/id6771527233";
const NEEDS_TARGET = new Set<string>(["store_outbound", "support_outbound"]);

function message(event: EventName, page: string) {
  const target = NEEDS_TARGET.has(event) ? { target: TARGET, targetCategory: "store" as const } : {};
  return { v: 1, event, locale: "tr", page, session: "a".repeat(32), ...target };
}

/** Kinds that may be counted. Anything new in the matrix or in src/app stays outside until it is added here and there. */
// "/tr" is another spelling of the Turkish home page; middleware leads it to "/".
/** Written by hand, so that a wrong line in pages.ts is seen here. */
const EVENTS_OF: Record<string, EventName[]> = {
  "": ["home_view", "home_primary_cta", "product_primary_cta"],
  "/projects": ["product_primary_cta", "store_outbound"],
  "/projects/lifeos": ["product_view", "product_primary_cta", "store_outbound"],
  "/contact": ["lead_form_started", "lead_form_submitted"],
  "/consulting": ["lead_form_started", "lead_form_submitted"],
  "/studio": ["studio_view", "studio_application_started", "studio_application_submitted"],
};
const counted = new Set(["/tr", ...SUPPORTED_LOCALES.flatMap((l) => Object.keys(EVENTS_OF).map((p) => localePath(l, p || "/")))]);

/** Every page and page-like route below src/app/[locale], with a real product or a sample name in the open places. */
const appPages = (readdirSync(path.join(ROOT, "src/app/[locale]"), { recursive: true }) as string[])
  .filter((file) => /(?:^|\/)(?:page\.tsx|route\.ts)$/.test(file))
  .map((file) => `/${path.dirname(file)}`.replace(/^\/\.$/, "/").replace("[...rest]", "yok-boyle").replace("[slug]", "lifeos"));

const addresses = [...new Set([
  ...URL_MATRIX.flatMap((entry) => [entry.path, `${entry.path.replace(/\/$/, "")}/`]),
  ...SUPPORTED_LOCALES.flatMap((locale) => appPages.map((page) => localePath(locale, page))),
])];

beforeEach(() => {
  sent.length = 0;
  window.sessionStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_ATTRIBUTION_ENABLED", "1");
  document.cookie = "yula_count_visits=yes";
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: (url: string) => (sent.push(url), true) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  go("/");
});

describe("the whole address matrix", () => {
  it("holds the pages it is about", () => {
    expect(addresses.length).toBeGreaterThan(400);
    for (const page of ["/data-request/verify", "/motion/consent", "/delete-account/lifeos", "/delete-account/motion", "/privacy", "/support"]) {
      for (const locale of SUPPORTED_LOCALES) expect(addresses, page).toContain(localePath(locale, page));
    }
  });

  it("counts on no address but the listed pages: nothing is sent, nothing is kept, the server refuses it too", () => {
    const wrong: string[] = [];
    for (const address of addresses) {
      if (counted.has(address.replace(/(.)\/$/, "$1"))) continue;
      go(`${address}?utm_source=links&token=made-up`);
      for (const event of EVENT_NAMES) {
        const { target, targetCategory } = message(event, address) as { target?: string; targetCategory?: "store" };
        track({ event, target, targetCategory });
        if (parseEventPayload(message(event, address)).ok) wrong.push(`server: ${event} on ${address}`);
      }
      if (sent.length || window.sessionStorage.length) wrong.push(`browser: ${address}`);
      sent.length = 0;
      window.sessionStorage.clear();
    }
    expect(wrong).toEqual([]);
  }, 60_000); // several thousand attempts: a busy machine needs more than five seconds

  it("counts on the listed pages exactly the events that belong there, the same in browser and server", () => {
    for (const address of counted) {
      go(address);
      const events = EVENTS_OF[address.replace(PREFIX, "").replace(/^\/$/, "")];
      for (const event of EVENT_NAMES) {
        sent.length = 0;
        const { target, targetCategory } = message(event, address) as { target?: string; targetCategory?: "store" };
        track({ event, target, targetCategory });
        const wanted = events.includes(event);
        expect(sent.length === 1, `browser: ${event} on ${address}`).toBe(wanted);
        expect(parseEventPayload(message(event, address)).ok, `server: ${event} on ${address}`).toBe(wanted);
      }
    }
  });
});

describe("events and values", () => {
  it("allows exactly the events that the site sends, and links.yulalab.com sends no other", () => {
    const files = (readdirSync(path.join(ROOT, "src"), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("lib/analytics"));
    const used = new Set<string>();
    for (const file of files) {
      const code = readFileSync(path.join(ROOT, "src", file), "utf8");
      if (!/@\/lib\/analytics\/client|common\/Track(?:View|edLink)/.test(code)) continue;
      for (const name of EVENT_NAMES) if (code.includes(`"${name}"`)) used.add(name);
    }
    expect([...used].sort()).toEqual(Object.keys(COUNTED_ON).sort());
    const hub = readFileSync(path.resolve(ROOT, "../links/index.html"), "utf8");
    const names = EVENT_NAMES.filter((name) => hub.includes(`'${name}'`));
    expect(names.sort()).toEqual(["product_primary_cta", "product_view", "store_outbound"]);
    for (const event of names) {
      for (const record of publicRegistry) {
        expect(parseEventPayload({ ...message(event, `/links/${record.slug}`), product: record.slug }).ok, `${event} ${record.slug}`).toBe(true);
      }
    }
  });

  it("has a page for every product of the registry and for no other", () => {
    expect([...COUNTED_PRODUCTS].sort()).toEqual(publicRegistry.map((record) => record.slug).sort());
  });

  it("refuses a name or number of a person in a page or a target, and stores none in a campaign tag", () => {
    for (const page of ["/projects/kaan-yilmaz", "/links/05551112233", "/en/projects/kaan.yilmaz", "/contact/kaan"]) {
      expect(parseEventPayload(message("product_view", page)).ok, page).toBe(false);
    }
    for (const target of ["https://yulalab.com/kaan-yilmaz", "https://apps.apple.com/app/id999", "https://braavolabs.com/u/kaan", `${TARGET}/kaan`]) {
      expect(parseEventPayload({ ...message("store_outbound", "/projects/lifeos"), target }), target)
        .toEqual({ ok: false, reason: "target is not an address we publish" });
    }
    const tagged = parseEventPayload({ ...message("home_view", "/"), source: "links", medium: "kaan.yilmaz", campaign: "05551112233", content: "u-1" });
    expect(tagged).toMatchObject({ ok: true, value: { source: "links", medium: "other", campaign: "other", content: "other" } });
  });

  it("knows every address a product page or a product card links to", () => {
    const links = projects.flatMap((p) => p.links.map((link) => link.href)).filter((href): href is string => Boolean(href?.startsWith("https://")));
    expect(links.length).toBeGreaterThan(2);
    for (const href of links) {
      const result = parseEventPayload({ ...message("store_outbound", "/projects/lifeos"), target: href });
      // A handle (youtube.com/@name) was refused before and still is: such a link is never counted.
      expect(result.ok, href).toBe(!href.includes("@"));
    }
  });
});

describe("who is not counted", () => {
  it.each(["", "yula_count_speed=yes", "yula_count_visits=1", "x_yula_count_visits=yes"])("without a yes for the count (%j) nothing is kept or sent", (cookie) => {
    document.cookie = "yula_count_visits=; max-age=0";
    if (cookie) document.cookie = cookie;
    go("/?utm_source=links");
    expect(track({ event: "home_view" })).toBe(false);
    expect(sent).toEqual([]);
    expect(window.sessionStorage).toHaveLength(0);
    if (cookie) document.cookie = `${cookie}; max-age=0`;
  });

  const set = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { configurable: true, value });
  const cases: [string, () => void][] = [
    ["Global Privacy Control", () => set(navigator, "globalPrivacyControl", true)],
    ["Do Not Track", () => set(navigator, "doNotTrack", "1")],
    ["Do Not Track, old Firefox", () => set(navigator, "doNotTrack", "yes")],
    ["Do Not Track, old Safari", () => set(window, "doNotTrack", "1")],
    ["the visitor said no", () => { document.cookie = "yula_count_visits=no"; }],
    ["the choice is gone, or 12 months are over", () => { document.cookie = "yula_count_visits=; max-age=0"; }],
  ];
  afterEach(() => {
    set(navigator, "globalPrivacyControl", undefined);
    set(navigator, "doNotTrack", null);
    set(window, "doNotTrack", undefined);
  });

  it.each(cases)("%s: nothing is sent, and what an earlier page kept is gone", (_name, refuse) => {
    go("/?utm_source=links");
    track({ event: "home_view" });
    expect(sent).toHaveLength(1);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).not.toBeNull();
    refuse();
    track({ event: "home_primary_cta" });
    expect(sent).toHaveLength(1);
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(UTM_STORAGE_KEY)).toBeNull();
  });

  it("a signal that says no, or another cookie, does not take anybody out", () => {
    set(navigator, "globalPrivacyControl", false);
    set(navigator, "doNotTrack", "0");
    document.cookie = "not_yula_count_visits=no";
    document.cookie = "yula_count_speed=no";
    track({ event: "home_view" });
    expect(sent).toHaveLength(1);
  });

  it("a tab that keeps nothing is still one visit until the next page load", async () => {
    const bodies: Blob[] = [];
    set(navigator, "sendBeacon", (_url: string, body: Blob) => (bodies.push(body), true));
    const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage")!;
    set(window, "sessionStorage", blocked);
    try {
      track({ event: "home_view" });
      track({ event: "home_primary_cta" });
    } finally {
      Object.defineProperty(window, "sessionStorage", original);
    }
    const read = (blob: Blob) => new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(JSON.parse(String(reader.result)).session);
      reader.readAsText(blob);
    });
    expect(bodies).toHaveLength(2);
    expect(await read(bodies[0])).toBe(await read(bodies[1]));
  });
});
