import { expect, test } from "@playwright/test";
import { defineFirstViewRequests } from "./helpers/first-view-requests";
import { defineFirstViewSuite } from "./helpers/first-view-suite";

// YL-041a slices a and b, flag-off build (project `production`). Twin: experience-first-view.spec.ts.
defineFirstViewSuite("3D off");
defineFirstViewRequests("3D off");

// YL-041d tightened the first view for phones of 360 to 479 px only. These are the values from before that change.
// YL-104: at 320 px the title is 42px instead of 56px, so that no name breaks inside (title-words.spec.ts); nothing else moved.
const UNCHANGED = [
  { width: 320, title: "42px", block: "128px 48px", nav: "40px", scene: "80px", heading: "30px", message: "16px" },
  { width: 768, title: "75.136px", block: "128px 48px", nav: "40px", scene: "112px", heading: "48px", message: "18px" },
  { width: 1280, title: "80px", block: "128px 48px", nav: "40px", scene: "112px", heading: "48px", message: "18px" },
];

for (const { width, ...before } of UNCHANGED) {
  test(`first view at ${width} px keeps its spacing and text sizes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/tr", { waitUntil: "domcontentloaded" });
    const now = await page.evaluate(() => {
      const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const block = getComputedStyle(document.querySelector("main h1")!.parentElement!);
      return {
        title: css("main h1").fontSize, block: `${block.paddingTop} ${block.paddingBottom}`,
        nav: css("[data-home-scenes] > nav").paddingTop, scene: css("#scene-1-identity").paddingTop,
        heading: css("#scene-1-identity > h2").fontSize, message: css("#scene-1-identity > h2 + p").fontSize,
      };
    });
    expect({ ...now, title: Math.round(parseFloat(now.title)) }).toEqual({ ...before, title: Math.round(parseFloat(before.title)) });
  });
}
