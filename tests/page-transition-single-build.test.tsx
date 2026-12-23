// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { PageTransition } from "@/components/layout/PageTransition";

const route = vi.hoisted(() => ({ pathname: "/projects" }));
vi.mock("@/i18n/navigation", () => ({ usePathname: () => route.pathname }));

describe("page transition keeps one wrapper", () => {
  it("does not rebuild the page it has been given when the path changes", () => {
    let mounts = 0;
    function Page() {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <input aria-label="name" />;
    }
    const view = render(<PageTransition><Page /></PageTransition>);
    const field = screen.getByRole<HTMLInputElement>("textbox");
    field.value = "Ada";

    route.pathname = "/contact";
    view.rerender(<PageTransition><Page /></PageTransition>);

    expect(screen.getByRole("textbox")).toBe(field);
    expect(field.value).toBe("Ada");
    expect(mounts).toBe(1);
    expect(field.parentElement?.dataset.routeEntry).toBe("nav");
  });
});
