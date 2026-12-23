import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { describe, expect, it } from "vitest";
import { presentationImageUrl, serviceMediaPaths } from "@/components/experience/useShowcaseTextures";
import { buildImageVariants, variantPath } from "../scripts/build/image-variants.mjs";
import { READY_WIDTHS } from "../scripts/cloudflare-answer-rules.mjs";
import { buildHeadersFile, loadConfig } from "../scripts/cloudflare-static-config.mjs";
import { cloudflareHeaders } from "./helpers/cloudflare-headers-model";

/**
 * YL-098: what the 3D opening may weigh. Every file under public/experience is named here with the most it may weigh
 * on disk and on the way to the visitor; a new or heavier file fails until somebody decides about it. The product
 * pictures the scene also loads have a common budget. A browser may keep a file for long without asking only when
 * its name carries its content; no file has such a name today, so none has such a rule.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const KB = 1024;

const LIMITS: Record<string, { disk: number; sent: number }> = {
  "yula-wordmark-sdf.bin": { disk: 3_276_800, sent: 72 * KB }, // 2560 x 1280, one byte each; packed on the way
  "stella-dawn.webp": { disk: 60 * KB, sent: 60 * KB },
  "values-band.webp": { disk: 40 * KB, sent: 40 * KB },
};
const WORDMARK = "/experience/yula-wordmark-sdf.bin";

const { headers } = await loadConfig();
const cloudflare = buildHeadersFile(headers);
const sentAs = (file: string) => cloudflareHeaders(cloudflare, file);
/** `[[headers]]` of netlify.toml: address -> header lines. */
const netlify = new Map(
  readFileSync(path.join(ROOT, "netlify.toml"), "utf8").split("[[headers]]").slice(1).map((block) => [/for = "([^"]+)"/.exec(block)![1], block]),
);
// Quality 4: a fast setting such as a provider uses while it answers, not the best that is possible.
const packed = (bytes: Buffer) => brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length;
const files = readdirSync(path.join(PUBLIC, "experience"), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.relative(path.join(PUBLIC, "experience"), path.join(e.parentPath, e.name)));

describe("files of the scene", () => {
  it("are exactly the named ones", () => {
    expect(files.sort()).toEqual(Object.keys(LIMITS).sort());
  });

  it.each(Object.entries(LIMITS))("%s keeps its limits on disk and on the way", (name, { disk, sent }) => {
    const bytes = readFileSync(path.join(PUBLIC, "experience", name));
    expect(bytes.length).toBeLessThanOrEqual(disk);
    const isPacked = sentAs(`/experience/${name}`)["content-type"] === "text/plain";
    expect(isPacked ? packed(bytes) : bytes.length).toBeLessThanOrEqual(sent);
  });

  it("the wordmark goes out as a kind that is packed on the way, on both providers, and no other file changes its kind", () => {
    expect(sentAs(WORDMARK)["content-type"]).toBe("text/plain");
    expect(netlify.get(WORDMARK)).toContain('Content-Type = "text/plain"');
    const renamed = headers.filter((rule: { headers: { key: string }[] }) => rule.headers.some((h) => h.key.toLowerCase() === "content-type"));
    expect(renamed.map((rule: { source: string }) => rule.source)).toEqual([WORDMARK]);
  });
});

describe("how long a browser may keep them", () => {
  const seconds = (value = "") => Math.max(0, ...[...value.matchAll(/(?:max-age|s-maxage)=(\d+)/g)].map((m) => Number(m[1])));
  /** At least eight characters of the file's own SHA-256 between dots or dashes in its name. */
  const namesItsContent = (name: string, bytes: Buffer) =>
    (path.basename(name).match(/[0-9a-f]{8,64}/g) ?? []).some((part) => createHash("sha256").update(bytes).digest("hex").startsWith(part));

  it("the check of the name works", () => {
    const bytes = Buffer.from("a");
    expect(namesItsContent("x.ca978112ca1b.bin", bytes)).toBe(true);
    expect(namesItsContent("x.ca978112ca1b.bin", Buffer.from("b"))).toBe(false);
    expect(namesItsContent("preview-20261016.png", bytes)).toBe(false);
  });

  it("more than a day only under a name that carries the content", () => {
    for (const name of files) {
      const address = `/experience/${name}`;
      const own = sentAs(address)["cache-control"] ?? "";
      const long = /immutable/.test(own) || seconds(own) > 86_400;
      expect(long && !namesItsContent(name, readFileSync(path.join(PUBLIC, "experience", name))), address).toBe(false);
    }
    for (const [address, block] of netlify) {
      if (/^\/(?:\*|experience)/.test(address)) expect(block, address).not.toMatch(/immutable|max-age=\d{6,}/);
    }
  });
});

describe("product pictures the scene loads", () => {
  it("the six frames of the works room weigh no more than 5.6 MB together", () => {
    const sum = serviceMediaPaths.reduce((n, file) => n + statSync(path.join(PUBLIC, file)).size, 0);
    expect(serviceMediaPaths).toHaveLength(6);
    expect(sum).toBeLessThanOrEqual(5.6 * KB * KB);
  });

  it("every app icon, at the size the scene asks for, weighs at most 60 KB", async () => {
    const icons = readdirSync(path.join(PUBLIC, "projects")).map((slug) => path.join(PUBLIC, "projects", slug, "icon.png"))
      .filter((file) => statSync(file, { throwIfNoEntry: false }));
    expect(icons.length).toBeGreaterThanOrEqual(7);
    // Written by the step of `pnpm build` itself, and looked up as the Cloudflare wrapper does.
    const dir = mkdtempSync(path.join(tmpdir(), "yl098-icons-"));
    try {
      for (const file of icons) {
        const copy = path.join(dir, path.relative(PUBLIC, file));
        mkdirSync(path.dirname(copy), { recursive: true });
        copyFileSync(file, copy);
      }
      await buildImageVariants({ publicDir: dir });
      for (const file of icons) {
        const address = `/${path.relative(PUBLIC, file)}`;
        const asked = new URL(presentationImageUrl(address), "https://yulalab.com").searchParams.get("w")!;
        const width = (READY_WIDTHS as Record<string, number>)[asked];
        expect(statSync(path.join(dir, variantPath(address, width))).size, address).toBeLessThanOrEqual(60 * KB);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
