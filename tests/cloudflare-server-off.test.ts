import { describe, expect, it } from "vitest";
import { checkServerOff, oldAddresses } from "../scripts/cloudflare-server-off.mjs";
import { generate } from "../scripts/cloudflare-static-config.mjs";
import { TURKISH_GROUPS, turkishAddresses, withLanguageLine } from "../scripts/cloudflare-turkish-address.mjs";
import { goodTurkishPage } from "./helpers/turkish-pages";

// YL-032 / YL-039: the check that cloudflare-ready-check.mjs runs on a real build with a dead Worker. Here it gets
// answers made by hand: it must pass on right ones and name every wrong one.

type Answer = { status: number; headers: Record<string, string>; body: string };
type Ask = (url: string, headers?: Record<string, string>, method?: string) => Promise<Answer>;

const own = turkishAddresses();
/** As cloudflare-ready-check.mjs asks: the pages that are no file, so they must fail here. */
const stillWorker = ["/", "/consulting", ...turkishAddresses(Object.keys(TURKISH_GROUPS)).filter((url) => !own.includes(url))];
const { redirectsFile } = await generate();
const old: { from: string; to: string; status: number }[] = oldAddresses(redirectsFile, own);
const FILE = { "cf-cache-status": "HIT", "cache-control": "public, max-age=0, must-revalidate" };

/** The asset layer of the switched-on build, with nothing behind it. */
const good: Ask = async (url): Promise<Answer> => {
  const { pathname } = new URL(url, "https://x");
  const moved = old.find((o) => o.from === pathname);
  if (moved) return { status: moved.status, headers: { location: moved.to }, body: "" };
  if (own.includes(pathname)) return { status: 200, headers: FILE, body: withLanguageLine(goodTurkishPage(pathname), pathname) };
  if (own.includes(pathname.replace(/\/$/, ""))) return { status: 307, headers: { location: pathname.replace(/\/$/, "") }, body: "" };
  const [, locale, page] = /^\/([^/]+)(\/.+)$/.exec(pathname) ?? [];
  if (page && own.includes(page)) return { status: 200, headers: FILE, body: `<html lang="${locale}">` };
  return { status: 500, headers: {}, body: "" };
};

async function problems(ask: Ask) {
  const out: string[] = [];
  await checkServerOff(ask, (ok, text) => { if (!ok) out.push(text); }, {
    own, stillWorker, redirects: redirectsFile, visitors: { "no cookie": {}, "cookie de": { cookie: "NEXT_LOCALE=de" } },
  });
  return out;
}

/** The right answers, with some of them changed. */
const but = (when: (url: string, headers: Record<string, string>) => boolean, change: (a: Answer) => Partial<Answer>): Ask => async (url, headers = {}, method) => {
  const answer = await good(url, headers, method);
  return when(url, headers) ? { ...answer, ...change(answer) } : answer;
};

describe("the pages that open while the Worker is dead", () => {
  it("passes when these pages, their languages and the old addresses answer and nothing else does", async () => {
    expect(await problems(good)).toEqual([]);
  });

  it("knows the old addresses of the real redirect rules", () => {
    expect(old).toContainEqual({ from: "/privacy/ostinato", to: "/privacy/motion", status: 308 });
    // The old store link of Burun Farki: a way through while the Worker is dead, because its target is a file as well.
    expect(old).toContainEqual({ from: "/projects/burunfarki", to: "/projects", status: 308 });
    // If the target asked the Worker, the old address would not count as open.
    expect(oldAddresses(redirectsFile, own.filter((url) => url !== "/projects")).map((o: { from: string }) => o.from)).not.toContain("/projects/burunfarki");
    expect(oldAddresses("/a/* /privacy 308\n/b /consulting 308\n# x\n/c /privacy", own)).toEqual([{ from: "/c", to: "/privacy", status: 302 }]);
  });

  it.each<[string, Ask, RegExp]>([
    ["a page fails", but((u) => u === "/terms", () => ({ status: 500 })), /\/terms answers 500/],
    ["parameters reach the Worker", but((u) => u.startsWith("/terms?"), () => ({ status: 500 })), /\/terms\?utm_source=x&lang=en answers 500/],
    ["a saved language is sent on", but((u, h) => u === "/privacy" && Boolean(h.cookie), () => ({ status: 307, headers: { location: "/de/privacy" } })), /cookie de \/privacy answers 307/],
    ["the Worker's own ready file answers", but((u) => u === "/support", (a) => ({ headers: { ...a.headers, "x-yula-ready-file": "1" } })), /\/support answers 200, not the Turkish file/],
    ["the way to another language is missing", but((u) => u.split("?")[0] === "/support", (a) => ({ body: a.body.replace(/<a href="\/ja\/support".*?<\/a>/, "") })), /\/support lacks a way/],
    ["a page with a language fails", but((u) => u === "/ar/privacy", () => ({ status: 500 })), /\/ar\/privacy answers 500/],
    ["an old address fails", but((u) => u === "/privacy/ostinato", () => ({ status: 500, headers: {} })), /old address \/privacy\/ostinato answers 500/],
    ["the project list fails", but((u) => u === "/projects", () => ({ status: 500 })), /\/projects answers 500/],
    ["a product page fails", but((u) => u === "/projects/lifeos", () => ({ status: 500 })), /\/projects\/lifeos answers 500/],
    ["the old store link fails", but((u) => u === "/projects/burunfarki", () => ({ status: 500, headers: {} })), /old address \/projects\/burunfarki answers 500/],
    ["a page that chooses by language is a file as well", but((u) => u === "/consulting", () => ({ status: 200, headers: FILE })), /\/consulting answers 200; it should still ask the Worker/],
    ["the home page is a file as well", but((u) => u === "/", () => ({ status: 200, headers: FILE })), /\/ answers 200; it should still ask the Worker/],
  ])("names it when %s", async (_name, ask, text) => {
    const said = await problems(ask);
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line).toMatch(text);
  });
});
