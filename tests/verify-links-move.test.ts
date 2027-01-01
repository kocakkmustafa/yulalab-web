// @vitest-environment node
// YL-110: scripts/verify-links-move.mjs against made-up hosts; no network.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_FILES, EXIT, REMOVED, SHORT, addresses, compareMove, differences, listProblems, notOld, parseArgs, planned, readAll } from "../scripts/verify-links-move.mjs";

const HOST = "https://links.yulalab.com";
const HTML = "text/html; charset=UTF-8";
const SAFE = { "x-frame-options": "DENY", "strict-transport-security": "max-age=63072000" };
const FRESH = "public, max-age=0, must-revalidate";
type Answer = { status: number; headers: Record<string, string>; body: string };

const page = (body: string, status = 200, type = HTML): Answer => ({ status, headers: { ...SAFE, "content-type": type, "cache-control": FRESH }, body });
/** The site itself. `version` old: the removed addresses still lead somewhere and the page is another one. */
function answer(url: URL, version: "old" | "new"): Answer {
  const at = url.pathname;
  if (url.protocol === "http:") return { status: 301, headers: { location: url.href.replace("http:", "https:") }, body: "" };
  const part = SHORT[at.replace(/(.)\/$/, "$1") as keyof typeof SHORT];
  if (part) return { status: 302, headers: { ...SAFE, location: `/${url.search}#${part}` }, body: "" };
  if (at === "/" || at === "/index.html") return page(`<h1>${version}</h1>`);
  if (at === "/robots.txt") return page("User-agent: *\n", 200, "text/plain; charset=UTF-8");
  if (at === "/sitemap.xml") return page("<urlset/>", 200, "application/xml");
  if (version === "old" && ["/burunfarki", "/burunfark", "/bf"].includes(at)) return { status: 302, headers: { ...SAFE, location: "/#x" }, body: "" };
  return page("<h1>404</h1>", 404);
}
function host(version: "old" | "new", change: (url: URL, a: Answer) => Answer = (_u, a) => a) {
  const asked: { method: string; redirect: string; url: string }[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    asked.push({ method: String(init.method), redirect: String(init.redirect), url: url.href });
    const a = change(url, answer(url, version));
    const headers = version === "old" ? { ...a.headers, server: "Netlify", "x-nf-request-id": "1" } : { ...a.headers, server: "cloudflare" };
    return new Response(init.method === "HEAD" || !a.body ? null : a.body, { status: a.status, headers });
  }) as unknown as typeof fetch;
  return { fetchImpl, asked };
}
const read = (version: "old" | "new", change?: (url: URL, a: Answer) => Answer) => readAll(HOST, { fetchImpl: host(version, change).fetchImpl });

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "links-release-"));
  const files = { "index.html": "<h1>new</h1>", "404.html": "<h1>404</h1>", "robots.txt": "User-agent: *\n", "sitemap.xml": "<urlset/>", _headers: `/*\n  X-Frame-Options: DENY\n  Strict-Transport-Security: max-age=63072000\n\n/\n  Cache-Control: ${FRESH}\n` };
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("the list", () => {
  it("asks each address once, only GET and HEAD, no redirect followed, http included", async () => {
    const { fetchImpl, asked } = host("old");
    const answers = await readAll(HOST, { fetchImpl });
    expect(asked).toHaveLength(addresses(HOST).length);
    expect(Object.keys(answers)).toHaveLength(asked.length);
    expect(new Set(asked.map((a) => a.method))).toEqual(new Set(["GET", "HEAD"]));
    expect(asked.every((a) => a.redirect === "manual")).toBe(true);
    expect(asked.filter((a) => a.url.startsWith("http:"))).toHaveLength(3);
    expect(Object.keys(SHORT)).toHaveLength(16);
    for (const p of [...Object.keys(SHORT), ...APP_FILES, ...REMOVED]) expect(answers[`GET ${p}`], p).toBeTruthy();
    expect(addresses("https://preview.example.test").some((a) => a.http)).toBe(false);
  });

  it("is only a list when every answer comes from the old host; what differs from the plan is a note", async () => {
    const old = await read("old");
    expect(notOld(HOST, old)).toEqual([]);
    expect(listProblems(HOST, old)).toEqual(["GET /burunfarki: status 302 != 404", "GET /burunfark: status 302 != 404", "GET /bf: status 302 != 404", "HEAD /bf: status 302 != 404"]);
    expect(notOld(HOST, await read("new"))).toHaveLength(addresses(HOST).length);
    const silent = await readAll(HOST, { fetchImpl: (async () => { throw new TypeError("x"); }) as unknown as typeof fetch });
    expect(notOld(HOST, silent)[0]).toBe("GET /: no answer");
  });
});

describe("after the move", () => {
  it("the same version on the new host is the same; a full address of the host itself is the same Location", async () => {
    const before = planned(HOST, await read("old", (u, a) => answer(u, "new") && (a.body.includes("old") ? { ...a, body: "<h1>new</h1>" } : a)), undefined).answers;
    const now = await read("new", (u, a) => (a.headers.location?.startsWith("/") ? { ...a, headers: { ...a.headers, location: HOST + a.headers.location } } : a));
    // Without the folder of the new version only the pages behind removed addresses are not known.
    expect(differences(HOST, before, now).filter((d) => !/\/(burunfarki|burunfark|bf): /.test(d))).toEqual([]);
  });

  it("a newer version: its folder says what is planned, and only that may differ", async () => {
    const { answers, changes } = planned(HOST, await read("old"), folder);
    expect(changes).toEqual([
      "GET /: new content (12 -> 12 bytes)", "GET /?lang=ar: new content (12 -> 12 bytes)", "GET /index.html: new content (12 -> 12 bytes)",
      "GET /burunfarki: status 302 -> 404", "GET /burunfark: status 302 -> 404", "GET /bf: status 302 -> 404", "HEAD /bf: status 302 -> 404",
    ]);
    expect(differences(HOST, answers, await read("new"))).toEqual([]);
    expect(() => planned(HOST, {}, tmpdir())).toThrow("not a checkout");
  });

  it("an app file that the new version brings is wanted byte for byte with its own type", async () => {
    const at = "/lifeos/auth/confirm";
    const more = mkdtempSync(path.join(tmpdir(), "links-release-"));
    try {
      const { mkdirSync } = await import("node:fs");
      for (const [name, text] of Object.entries({ "index.html": "<h1>new</h1>", "404.html": "<h1>404</h1>", "robots.txt": "User-agent: *\n", "sitemap.xml": "<urlset/>", _headers: `/*\n  X-Frame-Options: DENY\n  Strict-Transport-Security: max-age=63072000\n/.well-known/assetlinks.json\n  Content-Type: application/json\n  Cache-Control: public, max-age=3600\n/lifeos/auth/*\n  Cache-Control: no-store\n` })) writeFileSync(path.join(more, name), text);
      mkdirSync(path.join(more, ".well-known"));
      mkdirSync(path.join(more, "lifeos/auth"), { recursive: true });
      writeFileSync(path.join(more, ".well-known/assetlinks.json"), "[1]");
      writeFileSync(path.join(more, "lifeos/auth/confirm.html"), "confirm");
      const { answers } = planned(HOST, await read("old"), more);
      const served = (body: string, type = "application/json") => read("new", (u, a) => (u.pathname === APP_FILES[1] ? { ...page(body, 200, type), headers: { ...SAFE, "content-type": type, "cache-control": "public, max-age=3600" } } : u.pathname === at ? { ...page("confirm"), headers: { ...SAFE, "content-type": HTML, "cache-control": "no-store" } } : a));
      expect(differences(HOST, answers, await served("[1]"))).toEqual([]);
      expect(differences(HOST, answers, await served("[2]"))).toEqual([`GET ${APP_FILES[1]}: other content (3 -> 3 bytes)`]);
      expect(differences(HOST, answers, await served("[1]", "text/plain"))).toEqual([`GET ${APP_FILES[1]}: content-type: application/json -> text/plain`]);
    } finally {
      rmSync(more, { recursive: true, force: true });
    }
  });

  const only = (at: string, to: Partial<Answer>) => (u: URL, a: Answer): Answer => (u.pathname === at && u.protocol === "https:" ? { ...a, ...to } : a);
  it.each<[string, (u: URL, a: Answer) => Answer, string]>([
    ["a short link leads elsewhere", only("/li", { headers: { ...SAFE, location: "/#gravita" } }), "GET /li: location: /#lissom -> /#gravita"],
    ["a short link leads to another host", only("/li", { headers: { ...SAFE, location: "https://other.example/#lissom" } }), "GET /li: location: /#lissom -> https://other.example/#lissom"],
    ["the query is lost", (u, a) => (u.pathname === "/lo" && u.search ? { ...a, headers: { ...SAFE, location: "/#lifeos" } } : a), "GET /lo?lang=en&utm_source=a%20b: location: /?lang=en&utm_source=a%20b#lifeos -> /#lifeos"],
    ["a short link is gone", only("/ch", { status: 404 }), "GET /ch: status 302 -> 404"],
    ["another status", only("/ch", { status: 301 }), "GET /ch: status 302 -> 301"],
    ["a removed address answers", only("/bf", { status: 200 }), "GET /bf: status 404 -> 200"],
    ["one byte more", only("/sitemap.xml", { body: "<urlset/>\n" }), "GET /sitemap.xml: other content (9 -> 10 bytes)"],
    ["lines before robots.txt", only("/robots.txt", { body: "# managed\nUser-agent: *\n" }), "GET /robots.txt: other content (14 -> 24 bytes)"],
    ["a header is missing", only("/os", { headers: { location: "/#ostinato", "strict-transport-security": SAFE["strict-transport-security"] } }), "GET /os: x-frame-options: DENY -> (none)"],
    ["a cookie", only("/robots.txt", { headers: { ...page("").headers, "content-type": "text/plain; charset=utf-8", "set-cookie": "a=secret" } }), "GET /robots.txt: set-cookie: (none) -> (a cookie)"],
    ["http is not sent on", (u, a) => (u.protocol === "http:" && u.pathname === "/" ? page("x") : a), "GET http:/: status 200 != 301 or 308"],
    ["http loses the query", (u, a) => (u.protocol === "http:" && u.search ? { ...a, headers: { location: `${HOST}/lifeos` } } : a), `GET http:/lifeos?lang=en: Location ${HOST}/lifeos != ${HOST}/lifeos?lang=en`],
  ])("red: %s", async (_name, change, said) => {
    const { answers } = planned(HOST, await read("old"), folder);
    expect(differences(HOST, answers, await read("new", change))).toContain(said);
  });

  it("308 instead of 301 over http is as good", async () => {
    const { answers } = planned(HOST, await read("old"), folder);
    expect(differences(HOST, answers, await read("new", (u, a) => (u.protocol === "http:" ? { ...a, status: 308 } : a)))).toEqual([]);
  });

  it("an address that the list does not have is a difference, not a pass", async () => {
    const { answers } = planned(HOST, await read("old"), folder);
    delete answers["GET /li"];
    expect(differences(HOST, answers, await read("new"))).toEqual(["GET /li: not in the list"]);
  });
});

describe("waiting", () => {
  async function run(state: (at: number) => "old" | "new" | "bad" | "worse" | "ENOTFOUND" | "ECONNRESET", waitSeconds = 0) {
    let at = 0;
    const said: string[] = [];
    const { answers } = planned(HOST, await read("old"), folder);
    const { result, problems } = await compareMove(HOST, answers, {
      fetchImpl: (async (url: URL, init: RequestInit) => {
        const now = state(at);
        if (now === "ENOTFOUND" || now === "ECONNRESET") throw new TypeError("fetch failed", { cause: { code: now } });
        return host(now === "old" ? "old" : "new", (u, a) => ((now === "bad" && u.pathname === "/li") || (now === "worse" && u.pathname === "/os") ? { ...a, status: 500 } : a)).fetchImpl(url, init);
      }) as unknown as typeof fetch,
      waitSeconds, now: () => at, sleep: async (s) => void (at += s), say: (line) => said.push(line),
    });
    return { result, at, said, problems };
  }

  it("different and the same in turns: decided, not read for ever; two single faults in two runs are not one difference", async () => {
    expect(await run((s) => (s % 40 ? "new" : "bad"))).toMatchObject({ result: "different", at: 40 });
    expect(await run((s) => (s === 0 ? "bad" : s === 20 ? "worse" : "new"))).toMatchObject({ result: "same", at: 60 });
  });

  it("with a wait, runs count from the third minute", async () => {
    expect(await run((s) => (s < 60 ? "ECONNRESET" : "new"), 600)).toMatchObject({ result: "same", at: 140 });
    expect(await run(() => "bad", 600)).toMatchObject({ result: "different", at: 140 });
    expect((await run(() => "bad", 600)).said[0]).toBe("0 s: different, not counted yet: GET /li");
  });

  it("two runs in a row decide, also after one that was broken", async () => {
    expect(await run(() => "new")).toMatchObject({ result: "same", at: 20 });
    expect(await run(() => "bad")).toMatchObject({ result: "different", at: 20 });
    expect(await run((s) => (s === 0 ? "ECONNRESET" : "new"))).toMatchObject({ result: "same", at: 40 });
  });

  it("the old host and a missing name are waited out, said in words; at the end the one is not decided, the other is red", async () => {
    const good = await run((s) => (s < 300 ? "old" : s < 900 ? "ENOTFOUND" : "new"), 35 * 60);
    expect(good).toMatchObject({ result: "same", at: 880 + 120 + 20 });
    expect(good.said[0]).toMatch(/^0 s: wait, \d+ of \d+ answers come from the old host; asked for up to 35 minutes$/);
    expect(good.said[20]).toBe("400 s: wait, the name has no answer yet; asked for up to 35 minutes");
    expect(await run(() => "old", 600)).toMatchObject({ result: "old host", at: 600 });
    const lost = await run(() => "ENOTFOUND", 600);
    expect(lost).toMatchObject({ result: "different", at: 620 });
    expect(lost.problems[0]).toBe("GET /: the name has no answer");
    expect(EXIT).toEqual({ same: 0, different: 1, "old host": 3 });
  });
});

it("arguments", () => {
  expect(parseArgs(["read", `${HOST}/`, "a.json"])).toEqual({ mode: "read", base: HOST, file: "a.json", waitSeconds: 0, release: undefined });
  expect(parseArgs(["compare", HOST, "a.json", "--release", "../links", "--wait-minutes", "35"])).toMatchObject({ waitSeconds: 2_100, release: "../links" });
  for (const wrong of [[], ["read", HOST], ["read", "http://links.yulalab.com", "a"], ["read", `${HOST}/x`, "a"], ["write", HOST, "a"], ["read", HOST, "a", "--wait-minutes", "3"], ["compare", HOST, "a", "--wait-minutes", "0"], ["compare", HOST, "a", "--release"], ["compare", HOST, "--release", "x"]]) expect(parseArgs(wrong).error, wrong.join(" ")).toBeTruthy();
});

it("started through a linked folder it runs, and a wrong argument ends with 64", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "links-link-"));
  try {
    symlinkSync(path.resolve(import.meta.dirname, "../scripts"), path.join(dir, "linked"));
    const got = spawnSync(process.execPath, [path.join(dir, "linked/verify-links-move.mjs")], { encoding: "utf8" });
    expect(got.status).toBe(64);
    expect(got.stderr).toContain("usage");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
