/**
 * WEB-236: how Workers Static Assets applies a `_headers` file, modelled on the code that
 * wrangler 4.173.1 ships (miniflare/dist/src/index.js parseHeaders + constructHeaders, and
 * miniflare/dist/src/workers/assets/assets.worker.js generateRuleRegExp + attachCustomHeaders):
 *  - a line starting with `/` opens a rule; `Name: value` sets (name lowercased), `! Name` unsets;
 *  - rules with the same path are merged (one name's values joined with ", ", unsets concatenated);
 *  - in "workers-static-assets" mode the merged rules are ordered by the BYTES of their path, not
 *    by file order;
 *  - a path becomes `^...$` with `*` -> `.*` and `:name` -> `[^/]+`, case-sensitive, tested
 *    against the request pathname; a path with two `*` is skipped by Cloudflare (thrown here);
 *  - for each matching rule in that order: first delete its unset names, then set each name
 *    (first time) or append it (a later rule adding the same name gives two values).
 * Only asset responses (files, the copied locale pages and their html_handling redirects) get
 * these headers; Worker responses carry next.config.mjs headers() instead.
 */

type Rule = { path: string; set: Record<string, string>; unset: string[] };

export function parseCloudflareHeaders(text: string): Rule[] {
  const merged = new Map<string, Rule>();
  let current: Rule | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("/")) {
      if ((line.match(/\*/g) ?? []).length > 1) throw new Error(`Cloudflare skips a rule with two wildcards: ${line}`);
      current = merged.get(line) ?? { path: line, set: {}, unset: [] };
      merged.set(line, current);
      continue;
    }
    if (!current) throw new Error(`header line outside a rule: ${line}`);
    if (line.startsWith("! ")) {
      current.unset.push(line.slice(2).trim().toLowerCase());
      continue;
    }
    const i = line.indexOf(":");
    if (i < 0) throw new Error(`not a header line: ${line}`);
    const name = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    current.set[name] = current.set[name] ? `${current.set[name]}, ${value}` : value;
  }
  return [...merged.values()].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

export function cloudflareRuleRegExp(path: string): RegExp {
  const body = path
    .split("*")
    .map((s) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"))
    .join("(?<splat>.*)")
    .replace(/:([A-Za-z]\w*)/g, "(?<$1>[^/]+)");
  return new RegExp(`^${body}$`);
}

/** Header name -> list of values, one entry per rule that set or appended it. */
export function cloudflareHeaderValues(text: string, pathname: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const rule of parseCloudflareHeaders(text)) {
    if (!cloudflareRuleRegExp(rule.path).test(pathname)) continue;
    for (const name of rule.unset) delete out[name];
    for (const [name, value] of Object.entries(rule.set)) (out[name] ??= []).push(value);
  }
  return out;
}

/** Same as cloudflareHeaderValues, values joined the way the Headers object joins them. */
export function cloudflareHeaders(text: string, pathname: string): Record<string, string> {
  return Object.fromEntries(Object.entries(cloudflareHeaderValues(text, pathname)).map(([k, v]) => [k, v.join(", ")]));
}
