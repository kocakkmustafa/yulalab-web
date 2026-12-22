// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/middleware", () => ({ default: () => () => undefined }));

import * as own from "@/middleware";

// YL-101: `src/middleware.ts` stays in the old form on purpose. These are the facts the decision rests on, read
// from the installed packages. A red test here is a question, not a defect: answer it in
// docs/operations/middleware-form.md ("When a test sends you here"), then change the value below.
const REVIEWED_NEXT = "16.5";

const root = path.resolve(__dirname, "..");
const pkg = (name: string) => path.join(root, "node_modules", name);
const read = (...parts: string[]) => readFileSync(path.join(...parts), "utf8");
const ASK = "decide again: docs/operations/middleware-form.md";

describe("the old middleware form is still the right one", () => {
  it("Next is the reviewed minor version", () => {
    const { version } = JSON.parse(read(pkg("next"), "package.json"));
    expect(version.split(".").slice(0, 2).join("."), ASK).toBe(REVIEWED_NEXT);
  });

  it("Next still builds middleware.ts, with a deprecation warning only", () => {
    const build = read(pkg("next"), "dist/build/index.js");
    expect(build, ASK).toMatch(/warnOnce\(`The "\$\{_constants\.MIDDLEWARE_FILENAME\}" file convention is deprecated\./);
  });

  it("Next still runs proxy.ts on Node.js only and sends edge users to middleware.ts", () => {
    const guide = read(pkg("next"), "dist/docs/messages/middleware-to-proxy.md");
    expect(guide, ASK).toContain("Proxy always runs on the Node.js runtime");
    expect(guide, ASK).toContain("keep using `middleware` instead of migrating to `proxy`");
  });

  it("the Cloudflare adapter still does not maintain the Node.js form", () => {
    const build = read(pkg("@opennextjs/cloudflare"), "dist/cli/build/build.js");
    expect(build, ASK).toContain("Node.js middleware support is experimental in cloudflare, and not officially maintained");
  });

  it("the site has one middleware file, in the old form, on the edge runtime", () => {
    const found = ["", "src/"].flatMap((dir) =>
      ["middleware", "proxy"].flatMap((name) =>
        ["ts", "tsx", "js", "jsx", "mjs", "go"].map((ext) => `${dir}${name}.${ext}`)))
      .filter((file) => existsSync(path.join(root, file)));
    expect(found, ASK).toEqual(["src/middleware.ts"]);
    // `runtime: "nodejs"` here would be the unmaintained path on Cloudflare too.
    expect(Object.keys(own).sort(), ASK).toEqual(["config", "default"]);
    expect(Object.keys(own.config), ASK).toEqual(["matcher"]);
  });
});
