import { describe, expect, it } from "vitest";
import { gizmoBalls } from "@/components/experience/ExperienceInstruments";

describe("gizmoBalls", () => {
  it("returns six balls: three lettered positive axes and three negatives", () => {
    const balls = gizmoBalls([0, 0, 0]);
    expect(balls).toHaveLength(6);
    expect(balls.filter((b) => b.positive).map((b) => b.label).sort()).toEqual(["X", "Y", "Z"]);
    expect(balls.filter((b) => !b.positive).map((b) => b.label).sort()).toEqual(["-X", "-Y", "-Z"]);
    expect(balls.filter((b) => !b.positive).every((b) => b.color === null)).toBe(true);
    expect(balls.find((b) => b.key === "x")?.color).toBe("#ff4d6d");
  });

  it("mirrors each negative ball through the origin of its positive", () => {
    const balls = gizmoBalls([0.2, 0.4, 0]);
    for (const axis of ["x", "y", "z"]) {
      const pos = balls.find((b) => b.key === axis)!;
      const neg = balls.find((b) => b.key === `-${axis}`)!;
      expect(neg.x).toBeCloseTo(-pos.x);
      expect(neg.y).toBeCloseTo(-pos.y);
      expect(neg.depth).toBeCloseTo(-pos.depth);
    }
  });

  it("sorts far balls first", () => {
    const depths = gizmoBalls([0.3, 0.5, 0.1]).map((b) => b.depth);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
  });
});
