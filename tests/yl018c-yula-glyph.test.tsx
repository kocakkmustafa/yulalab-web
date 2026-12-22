// @vitest-environment jsdom
// YL-018c: YulaGlyph (the Y emblem). The emblem is hidden where the story has
// moved on, switches between the glass and the plain body, tilts with the pointer
// and the scroll and settles back, only exists on touch-size screens without the
// pointer listener, and frees its geometry when it leaves. Real R3F root.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BufferGeometry, Quaternion, type Group, type Mesh } from "three";
import { YulaGlyph } from "@/components/experience/YulaGlyph";
import { evaluateTimeline } from "@/components/experience/timeline";
import type { QualityTier } from "@/components/experience/types";
import { mountR3f } from "./helpers/r3f-root";

function mockMedia(matching: string[]) {
  window.matchMedia = ((query: string) => ({
    matches: matching.includes(query), media: query, addEventListener() {}, removeEventListener() {},
  })) as never;
}

beforeEach(() => {
  mockMedia([]);
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { __yulaRigLog?: unknown }).__yulaRigLog;
});

const glyph = (progress: number, tier: QualityTier = "high", extra: Record<string, unknown> = {}) => (
  <YulaGlyph frame={evaluateTimeline(progress, "desktop")} tier={tier} {...extra} />
);
const group = (scene: { children: unknown[] }) => scene.children[0] as Group;
const vertexCount = (g: Group) => ((g.children[0] as Mesh).geometry as BufferGeometry).attributes.position.count;

describe("YulaGlyph visibility", () => {
  it("shows the glass Y in the hero and the works, the plain body once the glass has gone, and hides it when the services take over", async () => {
    const hero = await mountR3f(glyph(0.2));
    const g = group(hero.scene());
    expect(g.visible).toBe(true);
    expect(g.children[0].visible).toBe(false);
    expect(g.children[1].visible).toBe(true);
    await hero.unmount();

    const plain = await mountR3f(glyph(0.7));
    expect(group(plain.scene()).visible).toBe(true);
    expect(group(plain.scene()).children[0].visible).toBe(true);
    expect(group(plain.scene()).children[1].visible).toBe(false);
    await plain.unmount();

    const gone = await mountR3f(glyph(0.9));
    expect(group(gone.scene()).visible).toBe(false);
    await gone.unmount();
  });

  it("builds a finer mesh on the high tier than on the low tier, and frees the old one on a tier change", async () => {
    const high = await mountR3f(glyph(0.2, "high"));
    const low = await mountR3f(glyph(0.2, "low"));
    expect(vertexCount(group(high.scene()))).toBeGreaterThan(vertexCount(group(low.scene())));
    await low.unmount();

    const old = (group(high.scene()).children[0] as Mesh).geometry;
    const freed = vi.fn();
    old.addEventListener("dispose", freed);
    await high.rerender(glyph(0.2, "medium"));
    expect(freed).toHaveBeenCalled();
    const unmountFreed = vi.fn();
    (group(high.scene()).children[0] as Mesh).geometry.addEventListener("dispose", unmountFreed);
    await high.unmount();
    expect(unmountFreed).toHaveBeenCalled();
  });

  it("adds the service portal layer only while a portal texture is given and the portal is open", async () => {
    const count = async (progress: number, withTexture: boolean) => {
      const m = await mountR3f(glyph(progress, "high", { portalTexture: withTexture ? ({ isTexture: true } as never) : null }));
      const n = group(m.scene()).children.length;
      await m.unmount();
      return n;
    };
    const base = await count(0.2, true);
    expect(await count(0.825, false)).toBe(base);
    expect(await count(0.825, true)).toBe(base + 1);
  });
});

// Progress 0 is the first hero frame: before the works start, the emblem has no constant turn of its own.
describe("YulaGlyph motion", () => {
  const angleFromRest = (g: Group, rest: Quaternion) => g.quaternion.angleTo(rest);

  it("tilts with the pointer on desktop and settles back to its rest pose", async () => {
    const m = await mountR3f(glyph(0));
    const g = group(m.scene());
    await m.frames(5);
    const rest = g.quaternion.clone();
    await m.frames(5);
    expect(angleFromRest(g, rest)).toBeLessThan(1e-6);
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 700, clientY: 384 }));
    await m.frames(6);
    expect(angleFromRest(g, rest)).toBeGreaterThan(0.001);
    await m.frames(600);
    expect(angleFromRest(g, rest)).toBeLessThan(0.01);
    await m.unmount();
  });

  it("ignores the pointer on a phone-size screen and removes its listener when it leaves", async () => {
    mockMedia(["(max-width: 767px)"]);
    const add = vi.spyOn(window, "addEventListener");
    const phone = await mountR3f(glyph(0.2));
    expect(add.mock.calls.filter(([type]) => type === "mousemove")).toHaveLength(0);
    await phone.unmount();

    mockMedia([]);
    const remove = vi.spyOn(window, "removeEventListener");
    const desk = await mountR3f(glyph(0.2));
    await desk.unmount();
    expect(remove.mock.calls.some(([type]) => type === "mousemove")).toBe(true);
  });

  it("turns with scroll speed", async () => {
    const m = await mountR3f(glyph(0));
    const g = group(m.scene());
    await m.frames(3);
    const rest = g.quaternion.clone();
    (window as unknown as { scrollY: number }).scrollY = 200;
    await m.frames(2);
    expect(angleFromRest(g, rest)).toBeGreaterThan(0.001);
    await m.unmount();
  });

  it("writes the measurement log only when a test page installs it", async () => {
    const m = await mountR3f(glyph(0.2));
    await m.frames(2);
    const log: number[][] = [];
    (window as unknown as { __yulaRigLog: number[][] }).__yulaRigLog = log;
    await m.frames(3);
    expect(log).toHaveLength(3);
    expect(log[0]).toHaveLength(7);
    await m.unmount();
  });
});
