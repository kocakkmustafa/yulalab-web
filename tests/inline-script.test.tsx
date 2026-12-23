// @vitest-environment jsdom
// YL-041: our inline scripts stand in the HTML in full and once; React takes them over as they are.
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineScript } from "@/components/common/InlineScript";
import { fieldSpeedScript } from "@/lib/field-speed";
import { MONO_LATER_SCRIPT } from "@/lib/mono-later";
import { PAGE_WITHOUT_3D_SCRIPT } from "@/lib/page-without-3d";
import { THEME_BOOTSTRAP } from "@/lib/theme";

const SCRIPTS = [
  ["theme", () => THEME_BOOTSTRAP + fieldSpeedScript()],
  ["monoLater", () => MONO_LATER_SCRIPT],
  ["without3d", () => PAGE_WITHOUT_3D_SCRIPT],
] as const;

/** As the build writes it: where there is no `window`. */
function serverHtml(name: (typeof SCRIPTS)[number][0]) {
  vi.stubGlobal("window", undefined);
  try {
    return renderToString(<InlineScript name={name} />);
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("inline scripts", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    vi.unstubAllEnvs();
  });

  it.each(SCRIPTS)("%s: in full in the HTML, nothing around it, with the speed measurement off and on", (name, text) => {
    for (const speed of ["", "1"]) {
      vi.stubEnv("NEXT_PUBLIC_FIELD_SPEED_ENABLED", speed);
      expect(serverHtml(name)).toBe(`<script>${text()}</script>`);
    }
  });

  it.each(SCRIPTS)("%s: React leaves the script it finds alone and says nothing", async (name, text) => {
    const host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = serverHtml(name);
    const script = host.querySelector("script")!;
    const errors = vi.fn();
    const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { root = hydrateRoot(host, <InlineScript name={name} />, { onRecoverableError: errors }); });
    await act(async () => root!.render(<InlineScript name={name} />));
    expect(host.querySelector("script")).toBe(script);
    expect(script.textContent).toBe(text());
    expect(errors).not.toHaveBeenCalled();
    expect(complaints).not.toHaveBeenCalled();
    complaints.mockRestore();
  });
});
