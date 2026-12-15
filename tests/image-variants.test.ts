import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import config from "../next.config.mjs";
import { LADDER as LOADER_LADDER, createImageLoader } from "@/lib/image-loader";
import { LADDER, variantPath, variantWidthsFor } from "../scripts/build/image-variants.mjs";

// WEB-180-E: build-time image variants (public/_img) and the custom loader that points at them.
const script = path.resolve(import.meta.dirname, "../scripts/build/image-variants.mjs");
const requireNext = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
type Sharp = {
  (input: string | Buffer | { create: object }): { png(): { toBuffer(): Promise<Buffer> }; metadata(): Promise<{ format?: string; width?: number }> };
};
const sharp = requireNext("sharp") as Sharp;

let tmp: string;
let pub: string;

async function png(file: string, width: number, height: number) {
  mkdirSync(path.dirname(file), { recursive: true });
  const buf = await sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } } }).png().toBuffer();
  writeFileSync(file, buf);
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "img-variants-"));
  pub = path.join(tmp, "public");
  await png(path.join(pub, "projects/a/icon.png"), 1024, 1024);
  await png(path.join(pub, "projects/a/small.png"), 300, 150);
  await png(path.join(pub, "projects/a/tiny.png"), 16, 16);
  await png(path.join(pub, "projects/a/shot-480w.webp"), 480, 960); // committed twin name: skipped
  await png(path.join(pub, "og/projects/a.png"), 1200, 630); // build output of the card script: skipped
  await png(path.join(pub, "brand/og/og-ar.png"), 1200, 630); // card script input: skipped
  writeFileSync(path.join(pub, "icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("image variants plan", () => {
  it("shares one width ladder with the loader and never upscales", () => {
    expect([...LADDER]).toEqual([...LOADER_LADDER]);
    expect(variantWidthsFor(1024)).toEqual([64, 128, 256, 384, 640, 828, 1024]);
    expect(variantWidthsFor(300)).toEqual([64, 128, 256, 300]);
    expect(variantWidthsFor(2200).at(-1)).toBe(1920);
    expect(Math.max(...variantWidthsFor(5000))).toBe(Math.max(...LADDER));
    expect(variantPath("/projects/lifeos/icon.png", 640)).toBe("/_img/projects/lifeos/icon-640w.webp");
  });
});

describe("image-variants.mjs", () => {
  it("writes one webp per planned width and a manifest, skipping twins, cards, svg and tiny files", async () => {
    const res = spawnSync("node", [script, "--public", pub], { encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(path.join(pub, "_img/manifest.json"), "utf8"));
    expect(manifest).toEqual({ "/projects/a/icon.png": 1024, "/projects/a/small.png": 300 });
    for (const w of variantWidthsFor(1024)) {
      const file = path.join(pub, variantPath("/projects/a/icon.png", w));
      expect(existsSync(file), file).toBe(true);
      const meta = await sharp(file).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(w);
    }
    expect(existsSync(path.join(pub, variantPath("/projects/a/icon.png", 828 + 1)))).toBe(false);
    expect(existsSync(path.join(pub, "_img/projects/a/tiny-64w.webp"))).toBe(false);
    expect(existsSync(path.join(pub, "_img/og"))).toBe(false);
    expect(existsSync(path.join(pub, "_img/brand"))).toBe(false);
  });

  it("is idempotent and leaves the sources untouched", () => {
    const before = readFileSync(path.join(pub, "projects/a/icon.png"));
    const res = spawnSync("node", [script, "--public", pub], { encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(path.join(pub, "projects/a/icon.png")).equals(before)).toBe(true);
  });

  it("refuses two sources that would write the same variant", async () => {
    await png(path.join(pub, "projects/b/x.png"), 400, 400);
    await png(path.join(pub, "projects/b/x.jpg"), 400, 400);
    const res = spawnSync("node", [script, "--public", pub], { encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("projects/b/x");
  });
});

describe("custom image loader", () => {
  const manifest = { "/projects/a/icon.png": 1024, "/projects/a/small.png": 300 };
  const loader = createImageLoader(manifest);

  it("picks the smallest variant that covers the width, capped at the master width", () => {
    expect(loader({ src: "/projects/a/icon.png", width: 640 })).toBe("/_img/projects/a/icon-640w.webp");
    expect(loader({ src: "/projects/a/icon.png", width: 700 })).toBe("/_img/projects/a/icon-828w.webp");
    expect(loader({ src: "/projects/a/icon.png", width: 1920 })).toBe("/_img/projects/a/icon-1024w.webp");
    expect(loader({ src: "/projects/a/small.png", width: 384 })).toBe("/_img/projects/a/small-300w.webp");
  });

  it("returns every other address unchanged and never produces /_next/image", () => {
    for (const src of ["/projects/a/unknown.png", "/icon.svg", "https://www.braavolabs.com/x.png", "/projects/a/icon.png?v=2"]) {
      expect(loader({ src, width: 640 })).toBe(src);
    }
    expect(createImageLoader({})({ src: "/projects/a/icon.png", width: 640 })).toBe("/projects/a/icon.png");
  });
});

describe("next.config images", () => {
  it("serves images through the custom loader and keeps the srcset ladder inside the variant ladder", () => {
    const images = config.images!;
    expect(images.loader).toBe("custom");
    expect(images.loaderFile).toBe("./src/lib/image-loader.ts");
    const sizes = [...images.deviceSizes!, ...images.imageSizes!];
    for (const w of sizes) expect(LADDER).toContain(w);
  });

  it("keeps the default /_next/image loader when the W8 build flag is on (W8 files hard-code that address)", async () => {
    vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
    vi.resetModules();
    try {
      const on = (await import("../next.config.mjs")).default.images!;
      expect(on.loader ?? "default").toBe("default");
      expect(on.loaderFile).toBeUndefined();
      expect(on.deviceSizes).toBeUndefined();
      expect(on.imageSizes).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
