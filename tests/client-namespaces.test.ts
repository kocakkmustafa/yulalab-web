import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { HOME_DOORS } from "@/components/landing/home-doors";
import { HEADER_CTA, HEADER_NAV, MOBILE_EXTRA_NAV } from "@/components/layout/nav-config";
import { CLIENT_MESSAGE_PATHS, pickMessages, SEGMENT_MESSAGE_PATHS, SHELL_MESSAGE_PATHS } from "@/i18n/client-namespaces";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const catalogue = (locale: string) => JSON.parse(readFileSync(path.join(ROOT, `messages/${locale}.json`), "utf8"));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/** Files reachable from any "use client" file through static imports. */
function clientReachable(): Set<string> {
  const files = walk(SRC);
  const seen = new Set<string>();
  const queue = files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const target = resolveImport(file, m[1]);
      if (target) queue.push(target);
    }
  }
  return seen;
}

// "home" is only a broad handle in the byte-pinned Header (guarded by the Header test below).
const covered = (ns: string) => CLIENT_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`) || (ns === "home" && p === "home.doors"));

describe("client message subset", () => {
  it("covers every useTranslations namespace reachable from a client file", () => {
    const missing: string[] = [];
    for (const file of clientReachable()) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/useTranslations\(\s*(?:["']([^"']+)["'])?\s*\)/g)) {
        if (!m[1] || !covered(m[1])) missing.push(`${path.relative(ROOT, file)}: ${m[1] ?? "(no namespace)"}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("Header (byte-pinned) reads only home.doors.* through its broad `home` handle", () => {
    const text = readFileSync(path.join(SRC, "components/layout/Header.tsx"), "utf8");
    const uses = [...text.matchAll(/tHome\(([^)]*)\)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.every((u) => u.startsWith("`doors."))).toBe(true);
  });

  it("keeps the experience namespace needed by the W8 loader", () => {
    expect(CLIENT_MESSAGE_PATHS).toContain("experience");
  });

  it.each(SUPPORTED_LOCALES)("%s: subset has every required path and nothing else", (locale) => {
    const full = catalogue(locale);
    const subset = pickMessages(full);
    for (const p of CLIENT_MESSAGE_PATHS) {
      const [top, ...rest] = p.split(".");
      expect(Object.keys(subset)).toContain(top);
      let a: any = full[top];
      let b: any = subset[top];
      for (const part of rest) { a = a[part]; b = b[part]; }
      expect(b).toEqual(a);
    }
    const allowedTop = new Set(CLIENT_MESSAGE_PATHS.map((p) => p.split(".")[0]));
    expect(Object.keys(subset).every((k) => allowedTop.has(k))).toBe(true);
    // partial paths keep only their subtree
    expect(Object.keys(subset.home as object)).toEqual(["doors"]);
    expect(Object.keys(subset.studio as object)).toEqual(["form"]);
    expect(JSON.stringify(subset).length).toBeLessThan(JSON.stringify(full).length / 2);
  });
});

// YL-041: every page used to carry the texts of every form and demo. Now the root layout hands out the shell's
// texts and a section's layout those of its own client components.
describe("client messages per page", () => {
  const APP = path.join(SRC, "app/[locale]");
  const typeOnly = /import\s+type\s[^;]*?from\s*["'][^"']+["']/g;

  /** Namespaces read by files that run in the browser when `entry` is rendered: everything below a "use client" file. */
  function clientNamespaces(entry: string): string[] {
    const seen = new Set<string>();
    const found = new Set<string>();
    const queue: Array<[string, boolean]> = [[entry, false]];
    while (queue.length) {
      const [file, below] = queue.pop()!;
      const text = readFileSync(file, "utf8").replace(typeOnly, "");
      const client = below || /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*["']use client["']/.test(text); // comments may stand above it
      if (seen.has(`${client} ${file}`)) continue;
      seen.add(`${client} ${file}`);
      if (client) for (const m of text.matchAll(/useTranslations\(\s*(?:["']([^"']+)["'])?/g)) found.add(m[1] ?? "(no namespace)");
      if (client && /\buseMessages\(/.test(text)) found.add("(all messages)");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const target = resolveImport(file, m[1]);
        if (target && /\.tsx?$/.test(target)) queue.push([target, client]);
      }
    }
    return [...found].sort();
  }
  // Three broad handles read some texts only; the shell's list names these one by one (tests below compare text by text).
  const IN_PARTS = ["experience", "header", "home"];
  const has = (paths: readonly string[], ns: string) =>
    paths.some((p) => ns === p || ns.startsWith(`${p}.`) || (IN_PARTS.includes(ns) && p.startsWith(`${ns}.`)));
  const segments = Object.keys(SEGMENT_MESSAGE_PATHS) as Array<keyof typeof SEGMENT_MESSAGE_PATHS>;
  const routeFiles = walk(APP).filter((f) => /[\\/](page|layout|template|loading|error|not-found)\.tsx$/.test(f));
  const segmentOf = (file: string) => segments.find((s) => path.relative(APP, file).split(path.sep)[0] === s && path.dirname(file) !== APP);

  it("every page finds the texts its own client components read", () => {
    expect(routeFiles.length).toBeGreaterThan(20);
    const missing: string[] = [];
    for (const file of routeFiles) {
      const segment = segmentOf(file);
      const paths = segment ? SEGMENT_MESSAGE_PATHS[segment] : SHELL_MESSAGE_PATHS;
      for (const ns of clientNamespaces(file)) if (!has(paths, ns)) missing.push(`${path.relative(APP, file)}: ${ns}`);
    }
    expect(missing).toEqual([]);
  });

  it("the opening's loader is the only client file on `experience`, and reads only its skip button's text", () => {
    const readersOf = (ns: string) => walk(SRC).filter((f) => new RegExp(`useTranslations\\(\\s*["']${ns}["']`).test(readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f));
    expect(readersOf("home")).toEqual([path.join("components", "layout", "Header.tsx")]); // the other broad handle
    expect(readersOf("experience")).toEqual([path.join("components", "experience", "ExperienceLoader.tsx")]);
    const text = readFileSync(path.join(SRC, readersOf("experience")[0]), "utf8");
    expect([...text.matchAll(/\bt(?:\.\w+)?\(([^)]*)\)/g)].map((m) => m[1])).toEqual(['"loaderSkip"']);
    expect(SHELL_MESSAGE_PATHS.filter((p) => p.startsWith("experience"))).toEqual(["experience.loaderSkip"]);
  });

  it("of `header` and `home` the shell sends exactly the texts the browser reads", () => {
    const handles = (f: string) => [...readFileSync(f, "utf8").matchAll(/(?:(\w+) = )?useTranslations\(\s*["']header["']/g)].map((m) => m[1]);
    const readers = [...clientReachable()].filter((f) => handles(f).length > 0);
    expect(readers.map((f) => path.basename(f)).sort()).toEqual(["ExperienceOverlay.tsx", "Header.tsx", "LocaleSwitcher.tsx", "StaticExperience.tsx"]);
    expect(new Set(readers.flatMap(handles)), "the search below follows the name `t` only").toEqual(new Set(["t"]));
    const calls = readers.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bt(?:\.\w+)?\(([^)]*)\)/g)].map((m) => m[1]));
    const named = calls.filter((c) => /^"\w+"$/.test(c)).map((c) => JSON.parse(c) as string);
    // Any other way to name a text has to be added here by hand, with its texts.
    expect([...new Set(calls.filter((c) => !/^"\w+"$/.test(c)))].sort()).toEqual(["HEADER_CTA.key", "n.key"]);
    const read = new Set([...named, HEADER_CTA.key, ...HEADER_NAV.map((n) => n.key), ...MOBILE_EXTRA_NAV.map((n) => n.key)].map((key) => `header.${key}`));
    const sent = (top: string) => SHELL_MESSAGE_PATHS.filter((p) => p.startsWith(`${top}.`)).sort();
    expect(sent("header")).toEqual([...read].sort());

    const header = readFileSync(path.join(SRC, "components/layout/Header.tsx"), "utf8");
    expect(new Set([...header.matchAll(/tHome\(([^)]*)\)/g)].map((m) => m[1]))).toEqual(new Set(["`doors.${door.key}.title`"]));
    expect(sent("home")).toEqual(HOME_DOORS.map((door) => `home.doors.${door.key}.title`).sort());
  });

  it.each(SUPPORTED_LOCALES)("%s: every text the shell names exists", (locale) => {
    const full = catalogue(locale);
    for (const p of SHELL_MESSAGE_PATHS) {
      const text = p.split(".").reduce<unknown>((tree, part) => (tree as Record<string, unknown> | undefined)?.[part], full);
      expect(typeof text === "string" && text.length > 0, p).toBe(true);
    }
  });

  it("no list carries a text nobody below it reads", () => {
    const read = (files: string[]) => files.flatMap(clientNamespaces);
    const unused = (paths: readonly string[], files: string[]) => paths.filter((p) => !read(files).some((ns) => has([p], ns)));
    expect(unused(SHELL_MESSAGE_PATHS, routeFiles.filter((f) => !segmentOf(f)))).toEqual([]);
    for (const s of segments) expect(unused(SEGMENT_MESSAGE_PATHS[s], routeFiles.filter((f) => segmentOf(f) === s)), s).toEqual([]);
  });

  it("each section's layout hands out its own list, and the root layout only the shell's", () => {
    for (const s of segments) {
      expect(readFileSync(path.join(APP, s, "layout.tsx"), "utf8"), s).toContain(`<SegmentMessages segment="${s}" params={params}>{children}</SegmentMessages>`);
      for (const p of SEGMENT_MESSAGE_PATHS[s]) expect(CLIENT_MESSAGE_PATHS).toContain(p);
    }
    expect(readFileSync(path.join(APP, "layout.tsx"), "utf8")).toContain("pickMessages(await getMessages({ locale }), SHELL_MESSAGE_PATHS)");
  });

  it.each(SUPPORTED_LOCALES)("%s: the texts on every page are less than half of all client texts", (locale) => {
    const full = catalogue(locale);
    expect(JSON.stringify(pickMessages(full, SHELL_MESSAGE_PATHS)).length).toBeLessThan(JSON.stringify(pickMessages(full)).length / 2);
  });
});
