import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// YL-090: an iPhone does not use an SVG as the picture on its home screen, and some browsers, readers and search engines
// ask for /favicon.ico whatever the page names. Both files are drawn by scripts/pictures/icons.mjs from our own mark.
vi.mock("next-intl/server", () => ({ setRequestLocale: vi.fn(), getTranslations: async () => (key: string) => key }));
vi.mock("next/font/google", () => ({ IBM_Plex_Mono: () => ({ variable: "" }) }));
vi.mock("@/i18n/navigation", () => ({ Link: () => null }));
import { generateMetadata } from "@/app/[locale]/layout";

const file = (url: string) => path.resolve(__dirname, "../public", url.slice(1));
/** Width, height and colour type of a PNG, from its first chunk. */
const png = (bytes: Buffer) => {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colour: bytes[25], clear: bytes.includes("tRNS") };
};

describe("icons of the site", () => {
  it("names only files that exist, and a PNG of 180 px without see-through corners for the home screen", async () => {
    const { icons } = (await generateMetadata({ params: Promise.resolve({ locale: "en" }) })) as { icons: Record<"icon" | "apple", { url: string; type: string; sizes?: string }[]> };
    for (const { url } of [...icons.icon, ...icons.apple]) expect(existsSync(file(url)), url).toBe(true);
    const [apple] = icons.apple;
    expect(apple.type).toBe("image/png");
    const { width, height, colour, clear } = png(readFileSync(file(apple.url)));
    expect([width, height, apple.sizes]).toEqual([180, 180, "180x180"]);
    expect([0, 2, 3]).toContain(colour); // no alpha channel: iOS paints clear corners black
    expect(clear).toBe(false);
  });

  it("answers /favicon.ico with an icon file that holds one picture of 32 px", () => {
    const ico = readFileSync(file("/favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 1]);
    const [size, offset] = [ico.readUInt32LE(14), ico.readUInt32LE(18)];
    expect(offset + size).toBe(ico.length);
    expect(png(ico.subarray(offset))).toMatchObject({ width: 32, height: 32 });
  });
});
