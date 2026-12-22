import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withReadyFiles } from "../scripts/cloudflare-ready-files.mjs";

/**
 * YENI-26: in the Cloudflare build nothing may delete live data on its own.
 * Already covered elsewhere (not repeated here): the switch is off by default and only
 * exactly "1" opens it (tests/purge-switch.test.ts), no or wrong bearer is 401
 * (tests/purge-route.test.ts, purge-switch), the health secret is 401
 * (tests/health-routes.test.ts), MAIL_CRON_SECRET is 401 (tests/db-role-split-mail-secret.test.ts),
 * no database binding of any kind in wrangler.jsonc (tests/cloudflare-preview-guards.test.ts).
 * Added here: wrangler.jsonc has no cron trigger and names no purge switch, secret or role, and
 * the route, run with exactly the variables wrangler.jsonc gives the Worker plus every secret an
 * operator could enter, still deletes nothing.
 */
const getPool = vi.fn(() => {
  throw new Error("getPool must not be called");
});
const isDatabaseConfigured = vi.fn(() => true);
const purges = { a: vi.fn(), l: vi.fn(), o: vi.fn(), r: vi.fn() };
vi.mock("@/server/db", () => ({ getPool, isDatabaseConfigured }));
vi.mock("@/server/attribution", () => ({ purgeExpiredAttributions: purges.a }));
vi.mock("@/server/leads", () => ({ purgeExpiredLeads: purges.l, purgeExpiredOutbox: purges.o }));
vi.mock("@/server/data-requests", () => ({ purgeDataRequestResidue: purges.r }));

const root = path.resolve(import.meta.dirname, "..");

// Same minimal JSONC reader as tests/cloudflare-preview-guards.test.ts (comments outside strings, trailing commas).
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
const blocks: [string, Record<string, unknown>][] = [
  ["$", wrangler],
  ...Object.entries((wrangler.env ?? {}) as Record<string, Record<string, unknown>>).map(
    ([n, b]) => [`env.${n}`, b] as [string, Record<string, unknown>],
  ),
];

/** Every key path and string value at any depth. */
function walk(v: unknown, at: string, out: { keys: string[]; strings: string[] }) {
  if (typeof v === "string") out.strings.push(v);
  else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.keys.push(`${at}.${k}`);
      walk(x, `${at}.${k}`, out);
    }
  }
  return out;
}

describe("wrangler.jsonc schedules nothing and carries no purge path (YENI-26)", () => {
  it("has no triggers (no crons) in any block, so the Worker never runs on a schedule", () => {
    for (const [name, block] of blocks) expect("triggers" in block, `${name}.triggers`).toBe(false);
    expect(walk(wrangler, "$", { keys: [], strings: [] }).keys.filter((k) => /\.(triggers|crons)$/.test(k))).toEqual([]);
  });

  it("names no purge switch, purge or count role, or cron secret anywhere", () => {
    const { keys, strings } = walk(wrangler, "$", { keys: [], strings: [] });
    const bad = /purge|YULA_COUNT|CRON_SECRET/i;
    expect(keys.filter((k) => bad.test(k))).toEqual([]);
    expect(strings.filter((s) => bad.test(s))).toEqual([]);
  });

  it("the Worker entry is the ready-files wrapper around the generated worker: fetch only, no scheduled handler", () => {
    expect(wrangler.main).toBe("scripts/cloudflare-worker.mjs");
    const scheduled = vi.fn();
    expect(Object.keys(withReadyFiles({ fetch: vi.fn(), scheduled }))).toEqual(["fetch"]);
    const entry = readFileSync(path.join(root, "scripts/cloudflare-worker.mjs"), "utf8");
    expect(entry).toMatch(/^const worker = withReadyFiles\(app\);\nexport default worker;$/m);
    expect(entry).not.toMatch(/scheduled/);
  });
});

// A value the process already had: the route suite overwrites it per test and must put it back.
const PRIOR_CRON_SECRET = "prior-value-y26";
process.env.CRON_SECRET = PRIOR_CRON_SECRET;

describe("/api/purge with the Worker's own variables plus every secret (YENI-26)", () => {
  const SECRETS = { CRON_SECRET: "cron-y26", MAIL_CRON_SECRET: "mail-y26", YULA_HEALTH_SECRET: "health-y26" };
  /** Values the process had before each test (undefined = unset), restored afterwards. */
  let saved: Map<string, string | undefined>;
  const remember = (k: string) => {
    if (!saved.has(k)) saved.set(k, process.env[k]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    saved = new Map();
    // Start from a process without the switch, then set exactly what wrangler.jsonc hands the
    // Worker at runtime, then every secret an operator could add (none of them is the switch).
    remember("YULA_PURGE_ENABLED");
    delete process.env.YULA_PURGE_ENABLED;
    const vars = { ...((wrangler.vars ?? {}) as Record<string, string>) };
    for (const [k, v] of Object.entries({ ...vars, ...SECRETS })) {
      remember(k);
      process.env[k] = v;
    }
  });

  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function call(auth?: string) {
    const { GET } = await import("@/app/api/purge/route");
    return GET(new Request("https://preview.example.test/api/purge", { headers: auth ? { authorization: auth } : {} }));
  }

  it("the purge secret meets the off switch: 503 purge_disabled, no pool, no delete", async () => {
    const res = await call(`Bearer ${SECRETS.CRON_SECRET}`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ purged: null, reason: "purge_disabled" });
  });

  it.each([
    ["no bearer", undefined],
    ["the mail scheduler secret", `Bearer ${SECRETS.MAIL_CRON_SECRET}`],
    ["the health secret", `Bearer ${SECRETS.YULA_HEALTH_SECRET}`],
  ])("%s is 401", async (_label, auth) => {
    const res = await call(auth);
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ purged: null, reason: "unauthorized" });
  });

  afterEach(() => {
    expect(getPool).not.toHaveBeenCalled();
    expect(isDatabaseConfigured).not.toHaveBeenCalled();
    for (const f of Object.values(purges)) expect(f).not.toHaveBeenCalled();
  });
});

describe("the route suite restores the environment it found", () => {
  it("a value set before the suite is back after it, and an unset one stays unset", () => {
    // Runs after the route suite above (vitest keeps declaration order within a file).
    expect(process.env.CRON_SECRET).toBe(PRIOR_CRON_SECRET);
    expect(process.env.MAIL_CRON_SECRET).toBeUndefined();
    expect(process.env.YULA_PURGE_ENABLED).toBeUndefined();
  });
});
