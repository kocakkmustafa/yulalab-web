import type { Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

export type BlockingViolation = {
  id: string;
  impact: string;
  help: string;
  nodes: number;
  targets: string;
};

/**
 * Same settle-then-scan logic as `expectNoBlockingViolations` in
 * `e2e/accessibility.spec.ts` (page entrance fade and scroll reveals are settled
 * before sampling, so contrast is read from the final state), but it returns the
 * serious/critical violations instead of asserting, so a whole route table can be
 * collected before the test fails. The original is left untouched.
 */
export async function collectBlockingViolations(page: Page): Promise<BlockingViolation[]> {
  const pageEntrance = page.locator(".page-enter").first();
  if ((await pageEntrance.count()) > 0) {
    await pageEntrance.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    });
  }

  await page.evaluate(async () => {
    document.querySelectorAll(".reveal").forEach((node) => node.classList.add("is-in"));
    document.querySelectorAll<HTMLElement>("[data-reveal]").forEach((node) => {
      node.dataset.revealState = "in";
    });
    await new Promise((resolve) => setTimeout(resolve, 900));
  });

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact ?? "",
      help: violation.help,
      nodes: violation.nodes.length,
      targets: violation.nodes
        .slice(0, 3)
        .map((node) => node.target.join(" "))
        .join(", "),
    }));
}
