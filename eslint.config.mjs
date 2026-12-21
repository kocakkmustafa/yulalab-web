import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// Same preset pair the former .eslintrc.json named: next/core-web-vitals + next/typescript.
// `next lint` is gone in Next 16; `pnpm lint` runs the ESLint CLI over the directories
// `next lint` scanned by default (src is the only one present here).
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTypescript,
  {
    // eslint-plugin-react-hooks 7 (shipped by eslint-config-next 16) adds React Compiler rules the
    // old preset never had (it enabled only rules-of-hooks and exhaustive-deps). These three flag
    // 57 existing, working patterns (effect-set "mounted" flags, ref reads, module-level mutation);
    // they are not part of the rule set this repo linted with, so they stay off to keep the same rules.
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
    },
  },
  // `next lint` never reported unused disable directives; the ESLint CLI warns by default.
  { linterOptions: { reportUnusedDisableDirectives: "off" } },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);

export default eslintConfig;
