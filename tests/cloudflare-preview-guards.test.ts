import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import openNextConfig from "../open-next.config";
import { addPreviewNoindex, PREVIEW_ROBOTS_VALUE } from "../scripts/cloudflare-static-config.mjs";

// YENI-17 guards: the Workers Builds preview must stay account-free, must not
// reach the live address, and must not be indexable.

const root = path.resolve(__dirname, "..");
const openNextSource = readFileSync(path.join(root, "open-next.config.ts"), "utf8");

// Minimal JSONC parser: strips comments outside strings and trailing commas.
function parseJsonc(text: string): Record<string, unknown> {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) throw new Error("parseJsonc: unclosed /* comment");
      i = end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const wrangler = parseJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };

// Top-level config plus every named environment block.
const blocks: [string, Record<string, unknown>][] = [
  ["$", wrangler],
  ...Object.entries((wrangler.env ?? {}) as Record<string, Record<string, unknown>>).map(
    ([n, b]) => [`env.${n}`, b] as [string, Record<string, unknown>],
  ),
];

describe("parseJsonc self-test", () => {
  it("keeps `//` and `/*` inside strings, and does not let a `//` line open a block comment", () => {
    const src = '{\n  // note /* not a block\n  "url": "https://x.test/a", "s": "/* kept */",\n  "k": 1, /* gone */ "z": [1, 2,],\n}\n// tail */\n';
    expect(parseJsonc(src)).toEqual({ url: "https://x.test/a", s: "/* kept */", k: 1, z: [1, 2] });
  });

  it("throws on an unclosed block comment instead of looping", () => {
    expect(() => parseJsonc('{"a": 1 /* never closed')).toThrow(/unclosed/);
  });
});

describe("wrangler.jsonc preview guards", () => {
  it("has no account, route, zone or custom-domain key at any depth", () => {
    const banned = new Set(["account_id", "routes", "route", "zone_id", "zone_name", "custom_domain", "pattern"]);
    const found: string[] = [];
    const walk = (v: unknown, p: string) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (banned.has(k)) found.push(`${p}.${k}`);
          walk(x, `${p}.${k}`);
        }
      }
    };
    walk(wrangler, "$");
    expect(found).toEqual([]);
  });

  it("names no live host in any string value", () => {
    const strings: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(wrangler);
    expect(strings.filter((s) => /yulalab\.com/i.test(s))).toEqual([]);
  });

  it("has no binding that needs a paid or account resource", () => {
    const banned = [
      "r2_buckets", "kv_namespaces", "d1_databases", "hyperdrive", "queues", "durable_objects",
      "vectorize", "ai", "services", "analytics_engine_datasets", "dispatch_namespaces", "browser",
      "send_email", "mtls_certificates", "pipelines", "containers", "workflows", "migrations",
    ];
    // Top level and every env.* block (`wrangler deploy --env x` would pick them up).
    for (const [name, block] of blocks) {
      expect(banned.filter((k) => k in block).map((k) => `${name}.${k}`)).toEqual([]);
    }
    // Only the static-assets binding is allowed.
    expect((wrangler.assets as { binding?: string }).binding).toBe("ASSETS");
  });

  it("keeps secret-looking values out of vars", () => {
    const vars: Record<string, unknown> = {};
    for (const [, block] of blocks) Object.assign(vars, (block.vars ?? {}) as Record<string, unknown>);
    for (const [k, v] of Object.entries(vars)) {
      expect(k).not.toMatch(/SECRET|TOKEN|PASSWORD|KEY|DATABASE_URL|API/i);
      expect(typeof v).toBe("string");
      expect(String(v)).not.toMatch(/:\/\/|^sk-|^ghp_|Bearer|[A-Za-z0-9+/_-]{32,}/);
    }
    expect(Object.keys(vars).sort()).toEqual(["BRAAVOLABS_DEMO_ENABLED", "LIFEOS_DEMO_ENABLED", "OSTINATO_DEMO_ENABLED"]);
  });

  it("sets workers_dev and preview_urls explicitly", () => {
    expect(wrangler.workers_dev).toBe(true);
    expect(wrangler.preview_urls).toBe(false);
  });

  it("serves assets first with HTML aliases, so copied locale pages skip the Worker (YENI-17 static locales)", () => {
    const assets = wrangler.assets as Record<string, unknown>;
    expect(assets.directory).toBe(".open-next/assets");
    expect(assets.html_handling).toBe("auto-trailing-slash");
    expect(assets.not_found_handling).toBe("none");
    // OpenNext refuses html_handling other than "none" while run_worker_first has a positive rule.
    expect("run_worker_first" in assets).toBe(false);
  });

  it("no public file gains an HTML alias or shadows a Worker route", () => {
    const files: string[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(dir, e.name), r);
        else files.push(r);
      }
    };
    walk(path.join(root, "public"), "");
    expect(files.filter((f) => /\.html?$/i.test(f))).toEqual([]);
    expect(files.filter((f) => /^(api|data-request|motion|links|tr)(\/|$)/.test(f))).toEqual([]);
    // the same Worker-only routes under a locale prefix (e.g. public/en/data-request/verify)
    expect(files.filter((f) => /(^|\/)(data-request|motion\/consent|links)(\.|\/|$)/.test(f))).toEqual([]);
    // cf:build re-checks the whole built asset folder (assertAssetFolder, tests/cloudflare-static-pages.test.ts)
    expect(pkg.scripts["cf:build"]).toMatch(/--static-pages/);
  });
});

describe("cf:* scripts", () => {
  it("cf:build runs all three steps, fails if one fails, and turns noindex on", () => {
    const s = pkg.scripts["cf:build"];
    expect(s).toBeTruthy();
    const steps = s.split("&&").map((x) => x.trim());
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatch(/^YULA_PREVIEW_NOINDEX=1 NEXT_PUBLIC_JOURNEY_PAGES=1 opennextjs-cloudflare build$/); // YL-104: the look that goes out
    expect(steps[1]).toMatch(/cloudflare-static-config\.mjs/);
    expect(steps[1]).toMatch(/--out \.open-next\/assets/);
    expect(steps[1]).toMatch(/--preview/);
    expect(steps[1]).toMatch(/--static-pages \.next\/server\/app(\s|$)/);
    expect(steps[1]).toMatch(/--turkish-pages(\s|$)/);
    expect(steps[2]).toBe("node scripts/cloudflare-late-server.mjs split preview"); // YL-093
    expect(s).not.toMatch(/;|\|\||\|/);
  });

  it("no other script copies prerendered pages into an asset folder", () => {
    const withPages = Object.entries(pkg.scripts).filter(([, v]) => v.includes("--static-pages")).map(([k]) => k);
    expect(withPages).toEqual(["cf:build"]);
  });

  it("no other script turns the preview switch on", () => {
    const withSwitch = Object.entries(pkg.scripts).filter(([, v]) => v.includes("--preview")).map(([k]) => k);
    expect(withSwitch).toEqual(["cf:build"]);
    const withEnv = Object.entries(pkg.scripts).filter(([, v]) => v.includes("YULA_PREVIEW_NOINDEX")).map(([k]) => k);
    expect(withEnv).toEqual(["cf:build"]);
    expect(pkg.scripts.build).not.toMatch(/cloudflare|open-next|opennext/);
  });

  it("cf:preview is local mode only", () => {
    // `opennextjs-cloudflare preview` populates the static-assets cache, then runs `wrangler dev`.
    expect(pkg.scripts["cf:preview"]).toMatch(/^opennextjs-cloudflare preview -- .*--local\b/);
    expect(pkg.scripts["cf:preview"]).not.toMatch(/--remote|deploy/);
  });
});

describe("next.config noindex for Worker-rendered pages", () => {
  const robots = async (flag: string | undefined, netlify?: string) => {
    const before = process.env.YULA_PREVIEW_NOINDEX;
    const beforeNetlify = process.env.NETLIFY;
    if (flag === undefined) delete process.env.YULA_PREVIEW_NOINDEX;
    else process.env.YULA_PREVIEW_NOINDEX = flag;
    if (netlify === undefined) delete process.env.NETLIFY;
    else process.env.NETLIFY = netlify;
    try {
      const config = (await import("../next.config.mjs")).default;
      const entries = ((await config.headers?.()) ?? []) as { source: string; headers: { key: string; value: string }[] }[];
      return entries.flatMap((e) => e.headers.filter((h) => h.key === "X-Robots-Tag").map((h) => `${e.source} ${h.value}`));
    } finally {
      if (before === undefined) delete process.env.YULA_PREVIEW_NOINDEX;
      else process.env.YULA_PREVIEW_NOINDEX = before;
      if (beforeNetlify === undefined) delete process.env.NETLIFY;
      else process.env.NETLIFY = beforeNetlify;
    }
  };

  it("flag 1 adds a catch-all noindex header", async () => {
    expect(await robots("1")).toEqual(["/:path* noindex, nofollow"]);
  });

  it("a Netlify build ignores the flag, so a panel mistake cannot de-index the live site", async () => {
    expect(await robots("1", "true")).toEqual([]);
  });

  it("flag unset or not exactly 1 adds nothing (Netlify and pnpm build)", async () => {
    expect(await robots(undefined)).toEqual([]);
    expect(await robots("0")).toEqual([]);
    expect(await robots("true")).toEqual([]);
  });
});

describe("open-next.config.ts serves prerendered pages from the static-assets cache", () => {
  // Checked on the evaluated config object, not on the source text, so comments and strings cannot hide or fake anything.
  type Loader = () => Promise<{ name: string }>;
  type Override = { incrementalCache?: Loader | { name: string }; tagCache?: unknown; queue?: unknown };
  const cfg = openNextConfig as unknown as {
    default: { override: Override };
    middleware?: { override?: Override };
    dangerous?: { enableCacheInterception?: unknown };
  };
  const cacheName = async (o: Override) => {
    const c = o.incrementalCache;
    return typeof c === "function" ? (await c()).name : c?.name;
  };

  it("uses the read-only static-assets incremental cache with interception", async () => {
    expect(await cacheName(cfg.default.override)).toBe("cf-static-assets-incremental-cache");
    expect(cfg.dangerous?.enableCacheInterception).toBe(true);
    // The cache name above is the pin; a commented-out import cannot satisfy it.
  });

  it("binds no paid cache (R2, KV, D1) anywhere: source, main, middleware and split-function overrides", async () => {
    // Raw source text, comments NOT stripped: strictly stronger than the old stripped check (stripping only removes
    // text), and it needs no comment parser. A comment that merely mentions such a module name must be reworded.
    expect(openNextSource).not.toMatch(/r2-incremental-cache|kv-incremental-cache|d1-|regional-cache/);
    expect(cfg.default.override.tagCache).toBe("dummy");
    expect(cfg.default.override.queue).toBe("dummy");
    if (cfg.middleware?.override?.incrementalCache) {
      expect(await cacheName(cfg.middleware.override)).toBe("cf-static-assets-incremental-cache");
    }
    // Walk the evaluated object (functions.*.override included) for every cache/queue override.
    const found: string[] = [];
    const walk = async (v: unknown, at: string): Promise<void> => {
      if (!v || typeof v !== "object") return;
      for (const [k, x] of Object.entries(v)) {
        if (k === "incrementalCache" || k === "tagCache" || k === "queue") {
          const name = typeof x === "string" ? x : typeof x === "function" ? (await x()).name : (x as { name?: string })?.name;
          found.push(`${at}.${k}=${name}`);
        } else await walk(x, `${at}.${k}`);
      }
    };
    await walk(cfg, "$");
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((f) => /r2-|kv-|d1-|regional-cache/.test(f))).toEqual([]);
    expect(found.filter((f) => /incrementalCache/.test(f) && !/cf-static-assets-incremental-cache$/.test(f))).toEqual([]);
    expect(found.filter((f) => /\.(tagCache|queue)=/.test(f) && !/=dummy$/.test(f))).toEqual([]);
  });
});

describe("preview noindex switch", () => {
  const script = path.join(root, "scripts", "cloudflare-static-config.mjs");
  const run = (args: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "cf-preview-"));
    const r = spawnSync(process.execPath, [script, "--out", dir, ...args], { encoding: "utf8" });
    expect(r.status).toBe(0);
    return readFileSync(path.join(dir, "_headers"), "utf8");
  };

  it("--preview appends a catch-all noindex rule", () => {
    const h = run(["--preview"]);
    expect(h.trimEnd().endsWith(`/*\n  X-Robots-Tag: ${PREVIEW_ROBOTS_VALUE}`)).toBe(true);
    expect(PREVIEW_ROBOTS_VALUE).toBe("noindex, nofollow");
    expect(h).not.toMatch(/! X-Robots-Tag/);
  });

  it("the default output has no X-Robots-Tag", () => {
    expect(run([])).not.toMatch(/X-Robots-Tag/i);
  });

  it("addPreviewNoindex keeps the original rules", () => {
    expect(addPreviewNoindex("/a\n  X-A: 1\n")).toBe("/a\n  X-A: 1\n/*\n  X-Robots-Tag: noindex, nofollow\n");
  });
});
