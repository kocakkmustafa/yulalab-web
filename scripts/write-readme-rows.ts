#!/usr/bin/env -S npx tsx
// Writes the product rows of README.md from the one record. `--check` writes nothing and exits 1 when they differ.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { withRows } from "./lib/readme-rows";

const path = join(fileURLToPath(new URL("..", import.meta.url)), "README.md");
const current = readFileSync(path, "utf8");
const next = withRows(current);
if (process.argv.includes("--check")) {
  if (next !== current) {
    console.error("write-readme-rows: README.md product rows differ from the registry; run `pnpm exec tsx scripts/write-readme-rows.ts`");
    process.exit(1);
  }
  console.log("write-readme-rows: README.md product rows match the registry");
} else {
  writeFileSync(path, next);
  console.log(next === current ? "write-readme-rows: no change" : "write-readme-rows: README.md rows written");
}
