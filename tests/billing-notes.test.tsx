// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { ProductPrice } from "@/components/projects/ProductShowcase";
import { BILLING_NOTES_LIVE, CANCEL_AND_REFUNDS, OWN_KEY_MODEL_COST } from "@/data/billing-notes";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { localized } from "@/lib/localized";

/** Cancel-and-refund block and own-key model cost: nothing of them while the switch is off, both in place when it is on. */
const controls = vi.hoisted(() => ({ live: false }));

vi.mock("@/data/billing-notes", async (original) => {
  const real = await original<typeof import("@/data/billing-notes")>();
  return { ...real, get BILLING_NOTES_LIVE() { return controls.live || real.BILLING_NOTES_LIVE; } };
});
vi.mock("@/components/common/Reveal", () => ({
  Reveal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

afterEach(() => {
  cleanup();
  controls.live = false;
});

it("is off", async () => {
  const real = await vi.importActual<typeof import("@/data/billing-notes")>("@/data/billing-notes");
  expect(real.BILLING_NOTES_LIVE).toBe(false);
  expect(BILLING_NOTES_LIVE).toBe(false);
});

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const words = [CANCEL_AND_REFUNDS.title, CANCEL_AND_REFUNDS.body, OWN_KEY_MODEL_COST].map((copy) => localized(copy, locale));

  it("has its own words", () => {
    if (locale !== "en") {
      for (const [i, copy] of [CANCEL_AND_REFUNDS.title, CANCEL_AND_REFUNDS.body, OWN_KEY_MODEL_COST].entries()) {
        expect(words[i]).not.toBe(copy.en);
      }
    }
  });

  it.each(["lifeos", "braavolabs", "ostinato"])("%s: nothing while off, in place when on", (slug) => {
    const off = render(<ProductPrice slug={slug} locale={locale} />).container.textContent;
    for (const sentence of words) expect(off).not.toContain(sentence);
    cleanup();

    controls.live = true;
    const { container, getByTestId, queryByTestId } = render(<ProductPrice slug={slug} locale={locale} />);
    const [title, body, cost] = words;
    const block = getByTestId("cancel-and-refunds");
    expect(block.querySelector("h2")!.textContent).toBe(title);
    expect(block.querySelector("p")!.textContent).toBe(body);
    // Under the price block, in the same section.
    expect(container.querySelector("section")!.lastElementChild!.contains(block)).toBe(true);
    const line = queryByTestId("own-key-model-cost");
    if (slug !== "braavolabs") return expect(line).toBeNull();
    expect(line!.textContent).toBe(cost);
    // A row of its own: nothing narrower than the card, or a wide screen puts it beside the amount.
    expect(line!.className).toBe("w-full");
    // Under the amounts, before the store's price note.
    expect(line!.nextElementSibling?.tagName).toBe("P");
    expect(line!.previousElementSibling?.textContent).toMatch(/\d/);
  });
});

it("Turkish stands word for word", () => {
  expect(CANCEL_AND_REFUNDS.title.tr).toBe("İptal ve iade");
  expect(CANCEL_AND_REFUNDS.body.tr).toContain("en az 24 saat önce iptal et");
  expect(OWN_KEY_MODEL_COST.tr).toContain("sağlayıcın ayrıca faturalar");
});
