// @vitest-environment jsdom
// YL-085: on a phone the scene waits for the first gesture of the visitor. React may have the scene host before it has the
// opening; a press on the title in that time is kept from React, but the scene must hear of it, or it waits for a second one.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdEarlyTaps } from "@/lib/early-taps";

const detect = vi.fn(() => ({ available: true, software: false, tier: "high" as const }));
vi.mock("@/components/experience/quality", () => ({ detectExperienceCapabilities: () => detect() }));
vi.mock("@/components/experience/loader", () => ({ scheduleAfterLoad: () => () => {} }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/components/theme/ThemeProvider", () => ({ useTheme: () => ({ ready: true }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

import { SceneHost } from "@/components/experience/SceneHost";

const title = () => document.querySelector("h1")!;
/** What a tap without scrolling sends, in the order of the browser. */
const TAP = ["pointerdown", "touchstart", "pointerup", "touchend", "mousedown", "mouseup", "click"];
const tap = () => act(async () => {
  for (const type of TAP) title().dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
});

beforeEach(() => {
  detect.mockClear();
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width"), media: query, addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  render(<SceneHost><div data-yula-experience="true" data-experience-mounted="false"><h1>Title</h1></div></SceneHost>);
});
afterEach(async () => {
  document.querySelector<HTMLElement>("[data-yula-experience]")!.dataset.experienceMounted = "true";
  await tap();
  cleanup();
});

it("the first tap on the title reaches the scene while the opening still loads, and only once", async () => {
  holdEarlyTaps();
  expect(detect).not.toHaveBeenCalled();
  await tap();
  expect(detect).toHaveBeenCalledTimes(1);
  await tap();
  expect(detect).toHaveBeenCalledTimes(1);
});

it("the document, where React listens, still does not hear of it", async () => {
  const heard = vi.fn();
  for (const type of TAP) document.addEventListener(type, heard, true);
  holdEarlyTaps();
  await tap();
  for (const type of TAP) document.removeEventListener(type, heard, true);
  expect(heard).not.toHaveBeenCalled();
});
