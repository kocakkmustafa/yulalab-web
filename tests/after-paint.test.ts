// @vitest-environment jsdom
// YL-085: nothing is asked of the page before its next frame, and nothing after the asker has gone.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { afterPaint } from "@/lib/after-paint";

let frame: FrameRequestCallback | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("runs once, in a task of its own after the frame", () => {
  const task = vi.fn();
  afterPaint(task);
  vi.runAllTimers();
  expect(task).not.toHaveBeenCalled();
  frame!(0);
  expect(task).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(task).toHaveBeenCalledTimes(1);
});

it("does not run once cancelled, before the frame or after it", () => {
  const task = vi.fn();
  afterPaint(task)();
  expect(frame).toBeUndefined();
  const cancel = afterPaint(task);
  frame!(0);
  cancel();
  vi.runAllTimers();
  expect(task).not.toHaveBeenCalled();
});
