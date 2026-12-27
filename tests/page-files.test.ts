// @vitest-environment jsdom
// A page whose own files are gone loads itself again once, and says so when that did not help. e2e/page-files.spec.ts shows it in a browser.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { PAGE_FILES_ADDRESS, PAGE_FILES_SCRIPT } from "@/lib/page-files";

const word = (locale: string): string => JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")).labDemos.retry;
const SECOND_HALF = readFileSync(`public${PAGE_FILES_ADDRESS}`, "utf8");
const reload = vi.fn();
const asked = vi.fn<(address: string, given?: { signal: AbortSignal }) => Promise<{ status: number }>>();
const line = () => document.getElementById("page-files");
/** The page asked for the second half of the script. */
const second = () => document.querySelector<HTMLScriptElement>(`script[src="${PAGE_FILES_ADDRESS}"]`);

/** What the second half put off: `atRest` for a page that has stood for a while, `stillHere` for one that was left and is still there. */
let putOff: { wait: number; act: () => void }[] = [];
const later = (act: () => void, wait: number) => { const one = { wait, act }; putOff.push(one); return one; };
const never = (one: (typeof putOff)[number]) => { putOff = putOff.filter((other) => other !== one); };
const passed = (wait: number) => async () => {
  const due = putOff.filter((one) => one.wait === wait);
  putOff = putOff.filter((one) => one.wait !== wait);
  due.forEach((one) => one.act());
  await new Promise((done) => setTimeout(done, 20));
};
const atRest = passed(2_000);
const stillHere = passed(10_000);
const leaves = (name = "beforeunload") => window.dispatchEvent(new Event(name));
const comesBack = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
/** Takes the page away with everything it listens to. */
let away = () => {};

type Case = { stands?: boolean; next?: boolean; visit?: string | null; seen?: number | null; body?: string; act?: () => void };
/** The page as it is when the load event has passed. `seen`: the answer the browser noted for a file; null: a browser that does not tell. */
async function visit({ stands = true, next = false, visit: type = "navigate", seen, body = "", act }: Case = {}) {
  document.head.innerHTML = `<link rel="stylesheet" href="/_next/static/a.css"><script src="/_next/static/b.js"></script>
    <script nomodule src="/_next/static/old.js"></script><link rel="icon" href="/icon.svg">`;
  document.body.innerHTML = body;
  vi.stubGlobal("next", next ? {} : undefined);
  vi.stubGlobal("fetch", asked);
  const load: (() => void)[] = [];
  const listen = (name: string, heard: () => void, early?: boolean) => (name === "load" ? load.push(heard) : window.addEventListener(name, heard, early));
  const file = { name: new URL("/_next/static/b.js", document.baseURI).href, ...(seen === null ? {} : { responseStatus: seen ?? 200 }) };
  const performance = {
    getEntriesByName: (name: string) => (name === file.name && seen !== undefined ? [file] : []),
    getEntries: () => [{ name: "http://localhost/gone", responseStatus: 404 }, file],
    getEntriesByType: () => (type === null ? [] : [{ type }]),
  };
  new Function("location", "addEventListener", "performance", PAGE_FILES_SCRIPT)({ reload }, listen, performance);
  act?.();
  load.forEach((heard) => heard());
  await new Promise((done) => setTimeout(done, 20));
  if (!second()) return;
  Object.defineProperty(document, "currentScript", { value: second(), configurable: true });
  away();
  const heard: [string, () => void][] = [];
  const hear = (name: string, act: () => void) => { heard.push([name, act]); window.addEventListener(name, act); };
  away = () => { putOff = []; heard.forEach(([name, act]) => window.removeEventListener(name, act)); };
  new Function("location", "performance", "addEventListener", "setTimeout", "clearTimeout", SECOND_HALF)({ reload }, performance, hear, later, never);
  await new Promise((done) => setTimeout(done, 20));
  if (stands) await atRest();
}

beforeEach(() => { asked.mockResolvedValue({ status: 404 }); });
afterEach(() => {
  away();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.removeAttribute("id");
  document.documentElement.removeAttribute("lang");
});

describe("a page and its own files", () => {
  it("a page that has started asks for nothing and says nothing", async () => {
    await visit({ next: true });
    expect([second(), asked.mock.calls.length, reload.mock.calls.length, line()]).toEqual([null, 0, 0, null]);
  });

  it.each<[string, Case]>([["the scripts are gone", {}], ["a file is gone and the browser does not say so (Safari)", { next: true, seen: null }]])("%s: loaded again once, without a word", async (_, given) => {
    await visit(given);
    expect(asked.mock.calls.map(([address]) => new URL(address).pathname)).toEqual(["/_next/static/a.css", "/_next/static/b.js"]);
    expect(reload).toHaveBeenCalledOnce();
    expect(line()).toBeNull();
  });

  it("Next shows its own error page because a file is gone: loaded again once; after that the page of Next stays alone", async () => {
    document.documentElement.id = "__next_error__";
    await visit({ next: true, seen: 404 });
    expect(reload).toHaveBeenCalledOnce();
    await visit({ next: true, seen: 404, visit: "reload" });
    expect(reload).toHaveBeenCalledOnce();
    expect(line()).toBeNull();
  });

  it("the browser saw the file refused, although it is there now: loaded again", async () => {
    asked.mockResolvedValue({ status: 200 });
    await visit({ seen: 404 });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("Next has started, but one file was refused: loaded again", async () => {
    asked.mockResolvedValue({ status: 200 });
    await visit({ next: true, seen: 404 });
    expect(reload).toHaveBeenCalledOnce();
    expect(asked).toHaveBeenCalledOnce(); // only for the file nothing is known about
  });

  it("a whole page in a browser that does not say how files were answered: looked at, nothing done", async () => {
    asked.mockResolvedValue({ status: 200 });
    await visit({ next: true, seen: null });
    expect(asked).toHaveBeenCalledTimes(2);
    expect([reload.mock.calls.length, line()]).toEqual([0, null]);
  });

  it.each([429, 500, 503])("refused with %i: the file is not gone, so nothing by itself, only the button", async (seen) => {
    asked.mockResolvedValue({ status: 200 });
    await visit({ next: true, seen });
    expect(reload).not.toHaveBeenCalled();
    expect(line()).not.toBeNull();
  });

  const SAFARI: Case = { next: true, seen: null };
  it("nothing is missing for all to see: the files are read only once the page has stood for a while", async () => {
    await visit({ ...SAFARI, stands: false });
    expect(asked).not.toHaveBeenCalled();
    await atRest();
    expect(asked).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each(["beforeunload", "pagehide"])("left before that (%s): not one file is read, nothing is said", async (name) => {
    await visit({ ...SAFARI, stands: false });
    leaves(name);
    await atRest();
    expect([asked.mock.calls.length, reload.mock.calls.length, line()]).toEqual([0, 0, null]);
  });

  it.each(["beforeunload", "pagehide"])("left while the files are read (%s): the readings end, the visitor is not called back", async (name) => {
    const ends: (AbortSignal | undefined)[] = [];
    asked.mockImplementation(async (_, given) => { ends.push(given?.signal); if (ends.length === 2) leaves(name); return { status: 404 }; });
    await visit();
    expect(ends.map((end) => end?.aborted)).toEqual([true, true]);
    expect([reload.mock.calls.length, line()]).toEqual([0, null]);
  });

  it.each<[string, () => Promise<void>]>([
    ["the leaving was called off", () => stillHere()],
    ["Back brings the page as it was", async () => { leaves("pagehide"); comesBack(true); await atRest(); }],
  ])("%s: looked at from the start and loaded again, once", async (_, then) => {
    asked.mockImplementationOnce(async () => { leaves(); return { status: 404 }; });
    await visit();
    expect(reload).not.toHaveBeenCalled();
    await then();
    expect(reload).toHaveBeenCalledOnce();
    leaves(); // loading again is a leaving too, and may be slow
    await stillHere();
    comesBack(true);
    await atRest();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("a whole page is read once, however often it is left and comes back", async () => {
    asked.mockResolvedValue({ status: 200 });
    await visit(SAFARI);
    for (let i = 0; i < 3; i += 1) { leaves(); leaves("pagehide"); comesBack(true); await atRest(); await stillHere(); }
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("no connection at first: looked at again after Back, and never two buttons", async () => {
    asked.mockRejectedValue(new TypeError("no network"));
    await visit({ visit: "reload" });
    expect(line()).toBeNull();
    asked.mockImplementation(async (address) => (address.endsWith(".js") ? { status: 404 } : Promise.reject(new TypeError("no network"))));
    for (let i = 0; i < 2; i += 1) { leaves("pagehide"); comesBack(true); await atRest(); }
    expect(document.querySelectorAll("#page-files")).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["every file is there (a browser too old for them)", () => asked.mockResolvedValue({ status: 200 })],
    ["no answer (no connection, or a blocker)", () => asked.mockRejectedValue(new TypeError("no network"))],
  ])("%s: nothing", async (_, given) => {
    given();
    await visit();
    expect([reload.mock.calls.length, line()]).toEqual([0, null]);
  });

  it.each([["reload"], [null]])("still gone after a reload, or the browser does not say how the page was opened (%s): never by itself, one button", async (type) => {
    await visit({ visit: type });
    expect(reload).not.toHaveBeenCalled();
    expect(line()!.getAttribute("role")).toBe("alert");
    expect(line()!.textContent).toBe(word("en"));
    line()!.querySelector("button")!.click();
    expect(reload).toHaveBeenCalledOnce();
  });

  const form = '<input type="hidden" id="token"><input id="name"><input type="checkbox" id="yes"><textarea id="text"></textarea><select id="kind"><option>a</option><option>b</option></select>'
    + '<form><select id="plan"><option>a</option><option selected>b</option></select><select id="when"><option>a</option><option>b</option></select></form>';
  const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  it.each<[string, () => void]>([
    ["a word in a field", () => { field<HTMLInputElement>("name").value = "x"; }],
    ["a word in the message", () => { field<HTMLTextAreaElement>("text").value = "x"; }],
    ["a tick", () => { field<HTMLInputElement>("yes").checked = true; }],
    ["a choice in a list", () => { field("kind").dispatchEvent(new Event("input", { bubbles: true })); }],
    ["a choice the browser put back into a form", () => { field<HTMLSelectElement>("when").selectedIndex = 1; }],
  ])("%s: the page is not loaded again by itself, the button stands there", async (_, act) => {
    await visit({ body: form, act });
    expect(reload).not.toHaveBeenCalled();
    expect(line()).not.toBeNull();
  });

  it("an untouched form holds nothing up", async () => {
    await visit({ body: form, act: () => { field<HTMLInputElement>("token").value = "written by a script"; } });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("the script can stand in a page, and neither half stores anything", () => {
    expect(PAGE_FILES_SCRIPT).not.toMatch(/<\/|<!--/);
    expect(PAGE_FILES_SCRIPT + SECOND_HALF).not.toMatch(/localStorage|sessionStorage|cookie/);
  });

  it.each(SUPPORTED_LOCALES)("%s: the button uses the word the site already has", async (locale) => {
    document.documentElement.lang = locale;
    await visit({ visit: "reload" });
    expect(line()!.textContent).toBe(word(locale));
  });

  it("the half in the head stays small", () => {
    expect(PAGE_FILES_SCRIPT.length).toBeLessThanOrEqual(300); // it was 610 when the home page went over its limit by 54 bytes
  });

  // Pages of the version before and after share the second half: what they agree on may grow, never change.
  it("the second half fits the pages of every version: a fixed address, no other file, the same name", () => {
    expect(PAGE_FILES_ADDRESS).toBe("/brand/page-files.js");
    expect(SECOND_HALF).not.toMatch(/\bimport\b|\brequire\b|_next\/static\/\w|TURBOPACK/);
    expect([...new Set(SECOND_HALF.match(/\bown\.\w+/g))].sort()).toEqual(["own.typed"]);
    expect(PAGE_FILES_SCRIPT).toContain("s.typed=");
  });
});
