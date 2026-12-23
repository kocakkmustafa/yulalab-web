// @vitest-environment jsdom
// YL-041: what the home page carries only once, or not at all, in its HTML.
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStructuredData, serializeJsonLd } from "@/components/common/JsonLd";
import { publicRegistry } from "@/data/public-registry";
import { toExperienceClaims } from "@/lib/experience-claims";
import { SUPPORTED_LOCALES } from "@/i18n/locales";

const load = async () => {
  vi.resetModules();
  return (await import("@/components/common/StructuredData")).StructuredData;
};

/** The HTML as the build writes it: the module is loaded where there is no `window`. */
async function serverHtml() {
  vi.stubGlobal("window", undefined);
  try {
    const StructuredData = await load();
    const { renderToReadableStream } = await import("react-dom/server.edge");
    const stream = await renderToReadableStream(createElement(StructuredData));
    await stream.allReady;
    return await new Response(stream).text();
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("structured data of the site", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
  });

  it("stands in the HTML in full", async () => {
    const html = await serverHtml();
    const text = /<script id="structured-data" type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(text).toBe(serializeJsonLd(buildStructuredData()));
  });

  it("is taken over from the HTML by the browser, also by a layout mounted anew", async () => {
    const html = await serverHtml();
    const host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = html;
    const text = host.querySelector("#structured-data")!.textContent;
    const StructuredData = await load();
    const errors = vi.fn();
    const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      root = hydrateRoot(host, createElement(StructuredData, { key: "tr" }), { onRecoverableError: errors });
    });
    expect(errors).not.toHaveBeenCalled();
    expect(complaints).not.toHaveBeenCalled();
    expect(host.querySelector("#structured-data")!.textContent).toBe(text);

    await act(async () => root!.render(createElement(StructuredData, { key: "en" })));
    expect(host.querySelectorAll("#structured-data")).toHaveLength(1);
    expect(host.querySelector("#structured-data")!.textContent).toBe(text);
    complaints.mockRestore();
  });
});

describe("named classes of the scenes", () => {
  it("are all defined in the style sheet, and none is left over", () => {
    const dir = "src/components/landing";
    const files = readdirSync(dir).filter((f) => /^(HomeScenes|Scene\d\w+)\.tsx$/.test(f));
    const scenes = files.map((f) => readFileSync(`${dir}/${f}`, "utf8")).join("\n");
    const used = new Set(scenes.match(/(?<=["`\s])home-[a-z-]+(?=["`\s])/g));
    used.delete("home-closing-ground"); // a rule of its own in the style sheet
    const css = readFileSync("src/app/globals.css", "utf8");
    const named = new Set([...css.matchAll(/^@utility (home-[a-z-]+) \{/gm)].map((m) => m[1]));
    expect(named.size).toBeGreaterThan(10);
    expect([...used].sort()).toEqual([...named].sort());
  });
});

describe("claims sent to the opening", () => {
  it("carry a source only when it is a public address", () => {
    const now = new Date("2026-12-22T12:00:00Z");
    let named = 0;
    for (const record of publicRegistry) {
      for (const locale of SUPPORTED_LOCALES) {
        for (const claim of toExperienceClaims(record, locale, now)) {
          const own = record.claims.find((c) => c.id === claim.id)!;
          const isPublic = /^https?:\/\//.test(own.source);
          if (!claim.withheld && !isPublic) named += 1;
          expect(claim.source).toBe(!claim.withheld && isPublic ? own.source : "");
        }
      }
    }
    // The registry holds such claims on this day; without them the test would prove nothing.
    expect(named).toBeGreaterThan(0);
  });
});
