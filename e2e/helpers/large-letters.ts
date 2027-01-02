import type { Page } from "@playwright/test";

/** Every element's own letters twice as large, as a phone browser's "larger text" does it: sizes in px grow too. */
export const doubleEveryLetter = (page: Page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll("body, body *")].filter((el): el is HTMLElement => el instanceof HTMLElement);
    const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
    all.forEach((el, i) => el.style.setProperty("font-size", `${sizes[i] * 2}px`, "important"));
  });

/** Titles whose letters stand outside the window. Text for screen readers only (clipped away) is not looked at. */
export const titlesOutside = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    for (const title of document.querySelectorAll("main h1, main h2, main h3, main h4")) {
      const texts = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const node = texts.currentNode as Text;
        if (getComputedStyle(node.parentElement!).clipPath !== "none") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some((box) => box.width && (box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5)))
          found.push(node.data.trim().slice(0, 40));
      }
    }
    return found;
  });
