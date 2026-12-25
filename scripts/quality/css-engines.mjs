/**
 * YL-088: what the built stylesheets give to one engine only. A property that stands in a rule with the spelling of one
 * engine and without the general one reaches the visitors of that engine alone: the panels were blurred in Safari and in
 * no other browser. The usual reason: written by hand in both spellings with `-webkit-` last, the build keeps
 * the last one. Write the general spelling alone; the build adds the other. Used by js-budget.mjs.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Meant for one engine: there is no general spelling, or the rule itself addresses a part only that engine has. */
export const MEANT = new Set([
  "-moz-osx-font-smoothing",
  "-webkit-appearance", // the search field's own buttons, from Tailwind's base rules
  "-webkit-font-smoothing",
  "-webkit-hyphenate-limit-after",
  "-webkit-hyphenate-limit-before",
  "-webkit-tap-highlight-color",
  "-webkit-text-size-adjust",
  "-webkit-text-stroke",
]);

/** `selector: property` for every declaration that reaches one engine only. */
export function oneEngineOnly(css) {
  const found = [];
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]*)\{(?=([^{}]*))/g)) {
    const names = new Set([...body.matchAll(/(?:^|;)\s*(-?[a-z][a-z-]*)\s*:/g)].map((m) => m[1]));
    for (const name of names) {
      const general = /^-(?:webkit|moz|ms)-(.+)$/.exec(name)?.[1];
      if (general && !names.has(general) && !MEANT.has(name)) found.push(`${selector.trim().slice(0, 80)}: ${name}`);
    }
  }
  return found;
}

/** All stylesheets under `<root>/static`, as [name, text]. */
export function builtStylesheets(root) {
  const dir = path.join(root, "static");
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".css"))
    .map((file) => [file, readFileSync(path.join(dir, file), "utf8")]);
}
