// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanPicker } from "@/components/projects/PlanPicker";
import { ProductScreens, readyScreens } from "@/components/projects/ProductScreens";
import { PLAN_INTENTS, buildPlanCard } from "@/components/projects/braavolabs-plan-demo-data";
import en from "../messages/en.json";

/**
 * YL-024: the plan demo promises to send nothing (`e2e/braavolabs-plan-demo.spec.ts`). The app screens beside it must
 * have been asked for before the demo can be used, whatever part of the page is on the screen.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const cards = PLAN_INTENTS.map((i) => buildPlanCard(i, (key) => key));
const labels = { intent: "i", example: "e", note: "n", steps: "s", approvals: "a", risk: "r", output: "o" };
const pageWith = (beforeDemo: boolean, picturesFirst = true) => {
  const pictures = <ProductScreens key="pictures" slug="braavolabs" beforeDemo={beforeDemo} />;
  const demo = <PlanPicker key="demo" cards={cards} labels={labels} pickerLabel="Pick" announcePrefix="Showing" fallback={<p>server html</p>} />;
  return (
    <NextIntlClientProvider locale="en" messages={{ productScreens: en.productScreens }}>
      {picturesFirst ? [pictures, demo] : [demo, pictures]}
    </NextIntlClientProvider>
  );
};

describe("the app screens beside the plan demo", () => {
  it("the server sends them lazy and with low priority: they do not compete with the first view", () => {
    const html = renderToStaticMarkup(pageWith(true));
    const images = html.match(/<img [^>]*>/g) ?? [];
    expect(images).toHaveLength(readyScreens("braavolabs").length);
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img).toContain('loading="lazy"');
      expect(img).toMatch(/fetchpriority="low"/i);
      expect(img).toMatch(/width="\d+" height="\d+"/);
    }
  });

  it.each([true, false])("every picture is asked for while the demo has no button yet (pictures first: %s)", (picturesFirst) => {
    const buttonsThen: number[] = [];
    const set = Element.prototype.setAttribute;
    vi.spyOn(Element.prototype, "setAttribute").mockImplementation(function (this: Element, name: string, value: string) {
      if (name === "loading" && value === "eager") buttonsThen.push(document.querySelectorAll('[role="radio"]').length);
      return set.call(this, name, value);
    });
    // As in the browser: the server's HTML first, then hydration.
    const server = document.createElement("div");
    server.innerHTML = renderToString(pageWith(true, picturesFirst));
    document.body.append(server);
    expect(server.querySelectorAll('[role="radio"]')).toHaveLength(0);
    const { container } = render(pageWith(true, picturesFirst), { container: server, hydrate: true });
    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(3);
    expect(buttonsThen).toEqual(readyScreens("braavolabs").map(() => 0));
    for (const img of container.querySelectorAll("img")) expect(img.getAttribute("loading")).toBe("eager");
  });

  it("a page without such a demo keeps its pictures lazy", () => {
    const { container } = render(pageWith(false));
    for (const img of container.querySelectorAll("img")) expect(img.getAttribute("loading")).toBe("lazy");
  });

  it("the Braavolabs page is the one that asks for it", () => {
    const page = readFileSync(path.resolve(import.meta.dirname, "../src/components/projects/ProductPage.tsx"), "utf8");
    expect(page).toContain('<ProductScreens slug={project.slug} beforeDemo={project.slug === "braavolabs"} />');
  });
});
