// @vitest-environment jsdom
// The speed script is in the HTML once and React leaves it alone (src/components/common/SpeedScript.tsx).
import { act } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpeedScript } from "@/components/common/SpeedScript";
import { fieldSpeedScript } from "@/lib/field-speed";

function serverHtml() {
  vi.stubGlobal("window", undefined);
  try {
    return renderToString(<SpeedScript />);
  } finally {
    vi.stubGlobal("window", globalThis);
  }
}

describe("the speed script in the page", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is written in full with the HTML, and React keeps the script it finds and says nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", "1");
    vi.stubEnv("YULA_BUILD_SHA", "a".repeat(40));
    const text = fieldSpeedScript();
    expect(text).toContain("/api/field-speed");
    const html = serverHtml();
    vi.unstubAllGlobals();
    expect(html).toBe(`<script>${text}</script>`);
    const host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = html;
    const script = host.querySelector("script")!;
    const errors = vi.fn();
    const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { root = hydrateRoot(host, <SpeedScript />, { onRecoverableError: errors }); });
    await act(async () => root!.render(<SpeedScript />));
    expect(host.querySelector("script")).toBe(script);
    expect(script.textContent).toBe(text);
    expect(errors).not.toHaveBeenCalled();
    expect(complaints).not.toHaveBeenCalled();
    complaints.mockRestore();
  });
});
