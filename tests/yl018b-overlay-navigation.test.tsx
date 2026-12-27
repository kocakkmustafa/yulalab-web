// @vitest-environment jsdom
// YL-018b: stage-to-stage hand-over of the journey overlay, the development
// preview reader (history entry, Back, Escape, focus return) and the header's
// linear-view / sound controls. Real copy and a real timeline frame; the
// router, the analytics client and the dialog primitive are mocked at the
// boundary. The mobile-menu fragment-link focus is deliberately NOT asserted
// (it differs between main and the Next 16 branch).
import { createElement, type AnchorHTMLAttributes, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import LandingPage from "@/app/[locale]/page";
import { ExperienceOverlay } from "@/components/experience/ExperienceOverlay";
import { evaluateTimeline } from "@/components/experience/timeline";
import { ThemeProvider } from "@/components/theme/ThemeProvider";
import type { ExperienceCopy, ExperienceProduct, ExperienceStage, TimelineFrame } from "@/components/experience/types";
import en from "../messages/en.json";

const nav = vi.hoisted(() => ({ track: vi.fn() }));
type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children) }));
vi.mock("@/i18n/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ replace: vi.fn() }),
  Link: ({ href, children, ...props }: AnchorProps) => createElement("a", { ...props, href }, children),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));
vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ locale, namespace = "experience" }: { locale: string; namespace?: string }) =>
    createTranslator({ locale, messages: en, namespace } as Parameters<typeof createTranslator>[0]),
}));
vi.mock("@/components/experience/YulaExperience", () => ({ YulaExperience: () => null }));
vi.mock("@/lib/analytics/client", () => ({ track: nav.track }));

vi.setConfig({ testTimeout: 30_000 });

async function loadContent() {
  vi.stubEnv("NEXT_PUBLIC_W8_EXPERIENCE", "1");
  const page = await LandingPage({ params: Promise.resolve({ locale: "en" }) });
  vi.unstubAllEnvs();
  // The opening stands in a part of its own for React (Activity), so its element is that part's child.
  type Part = ReactElement<{ copy?: ExperienceCopy; children?: Part }>;
  const parts = (page as ReactElement<{ children: Part[] }>).props.children.map((part) => part.props.children ?? part);
  return parts.find((part) => part.props.copy)!.props as unknown as { copy: ExperienceCopy; products: ExperienceProduct[] };
}

/** First progress whose timeline frame is in `stage` and shows it most strongly. */
function frameIn(stage: ExperienceStage): TimelineFrame {
  let best: TimelineFrame | null = null;
  for (let step = 0; step <= 2000; step += 1) {
    const frame = evaluateTimeline(step / 2000, "desktop");
    if (frame.stage !== stage) continue;
    if (!best || frame.overlay[stage] > best.overlay[stage]) best = frame;
  }
  return best!;
}

const noNavigation = (event: Event) => { if ((event.target as Element | null)?.closest?.("a")) event.preventDefault(); };
const dialogs = { showModal: vi.fn(), close: vi.fn() };
let content: Awaited<ReturnType<typeof loadContent>>;

beforeEach(async () => {
  content = await loadContent();
  // jsdom has no <dialog> modality: model open state only.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { dialogs.showModal(); this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { dialogs.close(); this.removeAttribute("open"); };
  window.scrollTo = vi.fn() as never;
  // Links are clicked to prove their analytics; the browser must not navigate (it would leave history entries behind).
  document.addEventListener("click", noNavigation, true);
  // jsdom has no scroll restoration policy; the reader only trusts entries that record one.
  Object.defineProperty(window.history, "scrollRestoration", { value: "auto", writable: true, configurable: true });
  // A fresh entry on "/": Back from the reader must land on this page, not on a hash left by an earlier test.
  window.history.pushState(null, "", "/");
  document.body.style.overflow = "";
});
afterEach(() => {
  document.removeEventListener("click", noNavigation, true);
  cleanup();
  vi.clearAllMocks();
});

function overlay(frame: TimelineFrame, over: Partial<{ products: ExperienceProduct[]; onLinearView: () => void; onSoundToggle: () => void; soundEnabled: boolean }> = {}) {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><ThemeProvider>
      <ExperienceOverlay
        copy={content.copy}
        products={over.products ?? content.products}
        frame={frame}
        tier="high"
        soundEnabled={over.soundEnabled ?? false}
        onSoundToggle={over.onSoundToggle ?? vi.fn()}
        onLinearView={over.onLinearView ?? vi.fn()}
      />
    </ThemeProvider></NextIntlClientProvider>
  );
}

const stageEl = (c: HTMLElement, stage: string) => c.querySelector<HTMLElement>(`[data-experience-stage="${stage}"]`)!;

describe("overlay stage hand-over", () => {
  it.each(["hero", "portfolio", "proof", "vision", "values", "stella"] as const)(
    "makes only the %s copy reachable when the camera is in that scene",
    (stage) => {
      const { container } = render(overlay(frameIn(stage)));
      const active = [...container.querySelectorAll<HTMLElement>("[data-experience-stage]")].filter((s) => s.dataset.active === "true");
      expect(active.map((s) => s.dataset.experienceStage)).toContain(stage);
      for (const section of active) {
        expect(section.hasAttribute("inert")).toBe(false);
        expect(section.getAttribute("aria-hidden")).toBe("false");
      }
      // a scene that is not shown is hidden from the accessibility tree and the tab order
      for (const section of container.querySelectorAll<HTMLElement>("[data-experience-stage]")) {
        if (section.dataset.active === "true") continue;
        expect(section.hasAttribute("inert")).toBe(true);
        expect(section.getAttribute("aria-hidden")).toBe("true");
      }
    },
  );

  it("hands the active product over as the camera moves through the works", () => {
    const frame = frameIn("portfolio");
    const { container, rerender } = render(overlay(frame));
    const activeSlug = () => [...container.querySelectorAll<HTMLElement>("article[data-product]")]
      .filter((a) => a.dataset.active === "true").map((a) => a.dataset.product);
    expect(activeSlug()).toEqual([content.products[frame.productIndex].slug]);
    // only the active product's link is in the tab order
    const links = container.querySelectorAll<HTMLAnchorElement>("article[data-product] a[data-pill]");
    expect([...links].filter((a) => a.tabIndex === 0)).toHaveLength(1);

    rerender(overlay(frameIn("hero")));
    expect(activeSlug()).toEqual([]);
  });

  it("points the hero scroll cue at the portfolio anchor and records the click", () => {
    const { container } = render(overlay(frameIn("hero")));
    const cue = stageEl(container, "hero").querySelector<HTMLAnchorElement>('a[href="#experience-portfolio"]');
    expect(cue).toBeTruthy();
    fireEvent.click(cue!);
    expect(nav.track).toHaveBeenCalledWith({ event: "home_primary_cta" });
  });

  it("records a product call-to-action by click and by middle click only", () => {
    const frame = frameIn("portfolio");
    const slug = content.products[frame.productIndex].slug;
    const { container } = render(overlay(frame));
    const link = container.querySelector<HTMLAnchorElement>(`article[data-product="${slug}"] a[data-pill]`)!;
    fireEvent.click(link);
    expect(nav.track).toHaveBeenLastCalledWith({ event: "product_primary_cta", product: slug });
    nav.track.mockClear();
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(nav.track).not.toHaveBeenCalled();
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(nav.track).toHaveBeenCalledWith({ event: "product_primary_cta", product: slug });
  });

  it("switches to the linear view and toggles sound from the header", () => {
    const onLinearView = vi.fn();
    const onSoundToggle = vi.fn();
    const { container } = render(overlay(frameIn("hero"), { onLinearView, onSoundToggle }));
    const header = container.querySelector("header")!;
    const linear = header.querySelector<HTMLButtonElement>("button[aria-label^='2D']");
    expect(linear, "linear view button").toBeTruthy();
    expect(linear!.getAttribute("aria-label")).toContain(content.copy.ui.plainPage); // YL-043: it says what it does
    fireEvent.click(linear!);
    expect(onLinearView).toHaveBeenCalledTimes(1);
    const sound = header.querySelector<HTMLButtonElement>("button[data-sound-control]");
    expect(sound, "sound button").toBeTruthy();
    fireEvent.click(sound!);
    expect(onSoundToggle).toHaveBeenCalledTimes(1);
  });
});

describe("development preview reader", () => {
  function withPreview(): { products: ExperienceProduct[]; slug: string } {
    const frame = frameIn("portfolio");
    const products = content.products.map((p, i) => i !== frame.productIndex ? { ...p, developmentPreviews: [] } as ExperienceProduct : {
      ...p,
      developmentPreviews: [{ path: "/shot.png", alt: "Screen alt", capturedAt: "2026-12-01", sourceBuild: "b1", captureKind: "onboarding" }],
    } as ExperienceProduct);
    return { products, slug: products[frame.productIndex].slug };
  }

  it("opens a modal reader with its own history entry and returns focus to the opener on Back", async () => {
    const { products, slug } = withPreview();
    const { container } = render(overlay(frameIn("portfolio"), { products }));
    const opener = container.querySelector<HTMLButtonElement>(`#development-preview-open-${slug}`)!;
    expect(opener.tabIndex).toBe(0);
    const before = window.history.length;
    opener.focus();
    fireEvent.click(opener);
    // a real modal moves focus into itself; model that so the return is observable
    opener.blur();

    const dialog = container.querySelector("dialog")!;
    expect(dialogs.showModal).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("Screen alt");
    expect(dialog.querySelector("[role=region]")?.getAttribute("tabindex")).toBe("0");
    expect(document.body.style.overflow).toBe("hidden");
    expect(window.history.length).toBe(before + 1);
    expect(Object.keys(window.history.state ?? {})).toContain("__yulaDevelopmentPreviewV1");

    // the close button walks Back; the popstate then closes the reader
    fireEvent.click(dialog.querySelector("header button")!);
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
    expect(document.body.style.overflow).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("closes on Escape through the same history entry instead of leaving it behind", async () => {
    const { products, slug } = withPreview();
    const { container } = render(overlay(frameIn("portfolio"), { products }));
    fireEvent.click(container.querySelector(`#development-preview-open-${slug}`)!);
    const dialog = container.querySelector("dialog")!;
    expect(dialog.hasAttribute("open")).toBe(true);
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    // the native close is prevented; history decides
    expect(cancel.defaultPrevented).toBe(true);
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
    expect(window.history.state?.__yulaDevelopmentPreviewV1).toBeUndefined();
  });

  it("restores an open reader from history (reload or Forward) and ignores a stale or foreign entry", () => {
    const { products, slug } = withPreview();
    const state = {
      __yulaDevelopmentPreviewV1: {
        slug, scrollY: 0, href: window.location.href, pathname: window.location.pathname,
        documentStartedAt: performance.timeOrigin, scrollRestoration: "auto",
      },
    };
    window.history.replaceState(state, "");
    const open = render(overlay(frameIn("portfolio"), { products }));
    expect(open.container.querySelector("dialog")!.hasAttribute("open")).toBe(true);
    open.unmount();

    // another document session: the entry is not ours to reopen
    window.history.replaceState({ __yulaDevelopmentPreviewV1: { ...state.__yulaDevelopmentPreviewV1, documentStartedAt: -1 } }, "");
    const stale = render(overlay(frameIn("portfolio"), { products }));
    expect(stale.container.querySelector("dialog")!.hasAttribute("open")).toBe(false);
    stale.unmount();

    // an entry recorded for another page is not ours either
    window.history.replaceState({ __yulaDevelopmentPreviewV1: { ...state.__yulaDevelopmentPreviewV1, pathname: "/elsewhere" } }, "");
    const foreign = render(overlay(frameIn("portfolio"), { products }));
    expect(foreign.container.querySelector("dialog")!.hasAttribute("open")).toBe(false);
  });

  it("closes without history when no entry exists, and does not offer a reader without a capture", () => {
    const { products, slug } = withPreview();
    const { container } = render(overlay(frameIn("portfolio"), { products }));
    const others = content.products.filter((p) => p.slug !== slug);
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) expect(container.querySelector(`#development-preview-open-${other.slug}`)).toBeNull();

    fireEvent.click(container.querySelector(`#development-preview-open-${slug}`)!);
    // drop the entry as a foreign navigation would, then close
    window.history.replaceState(null, "");
    const dialog = container.querySelector("dialog")!;
    fireEvent.click(dialog.querySelector("header button")!);
    expect(dialog.hasAttribute("open")).toBe(false);
  });
});
