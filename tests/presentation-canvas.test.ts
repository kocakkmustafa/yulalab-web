import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canvasTexture,
  drawContained,
  drawLines,
  makeIdentityPresentation,
  type PresentationImage,
} from "@/components/experience/presentation-canvas";
import type { ExperienceProduct } from "@/components/experience/types";

function fakeContext(charWidth = 10) {
  return {
    drawImage: vi.fn(),
    fillText: vi.fn(),
    fillRect: vi.fn(),
    measureText: (text: string) => ({ width: text.length * charWidth }),
    fillStyle: "",
    font: "",
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("drawContained", () => {
  it("fits a wide image inside the box, centred vertically", () => {
    const ctx = fakeContext();
    const image = { width: 200, height: 100 } as PresentationImage;
    drawContained(ctx as unknown as CanvasRenderingContext2D, image, 10, 20, 100, 100);
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 10, 45, 100, 50);
  });

  it("fits a tall image inside the box, centred horizontally", () => {
    const ctx = fakeContext();
    const image = { width: 50, height: 200 } as PresentationImage;
    drawContained(ctx as unknown as CanvasRenderingContext2D, image, 0, 0, 100, 100);
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 37.5, 0, 25, 100);
  });
});

describe("drawLines", () => {
  it("wraps words at maxWidth and positions rows by lineHeight", () => {
    const ctx = fakeContext(10);
    drawLines(ctx as unknown as CanvasRenderingContext2D, "aaa bbb ccc", 5, 100, 70, 20);
    expect(ctx.fillText.mock.calls).toEqual([
      ["aaa bbb", 5, 100],
      ["ccc", 5, 120],
    ]);
  });

  it("stops after maxLines and drops the rest", () => {
    const ctx = fakeContext(10);
    drawLines(ctx as unknown as CanvasRenderingContext2D, "aa bb cc dd", 0, 0, 25, 10, 2);
    expect(ctx.fillText.mock.calls).toEqual([
      ["aa", 0, 0],
      ["bb", 0, 10],
    ]);
  });

  it("draws a single short line once", () => {
    const ctx = fakeContext(1);
    drawLines(ctx as unknown as CanvasRenderingContext2D, "hello world", 1, 2, 500, 10);
    expect(ctx.fillText.mock.calls).toEqual([["hello world", 1, 2]]);
  });
});

describe("canvasTexture / makeIdentityPresentation", () => {
  const product = {
    colors: { background: "#112233" },
    lifecycleLabel: "In development",
  } as unknown as ExperienceProduct;

  it("configures the texture for sRGB mipmapped sampling", () => {
    const texture = canvasTexture({} as HTMLCanvasElement);
    expect(texture.generateMipmaps).toBe(true);
    expect(texture.colorSpace).toBe("srgb");
  });

  it("paints background, icon and the lifecycle label on a 1280x720 canvas", () => {
    const ctx = fakeContext();
    const canvas = { width: 0, height: 0, getContext: () => ctx };
    vi.stubGlobal("document", { createElement: () => canvas });
    const icon = { width: 100, height: 100 } as PresentationImage;
    makeIdentityPresentation(product, icon);
    expect([canvas.width, canvas.height]).toEqual([1280, 720]);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.fillText).toHaveBeenCalledWith("In development", 50, 665);
  });

  it("skips the icon when absent and survives a missing 2d context", () => {
    const ctx = fakeContext();
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
    makeIdentityPresentation(product, undefined);
    expect(ctx.drawImage).not.toHaveBeenCalled();

    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
    expect(() => makeIdentityPresentation(product, undefined)).not.toThrow();
  });
});
