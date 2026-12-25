import { test, expect, type Page } from "@playwright/test";

/**
 * WEB-130: without JavaScript, and before the page has hydrated, the lead and
 * studio forms must not submit. Their `<form>` had no method, so the browser's
 * own submit was a GET that wrote the name, email and message into the URL
 * (history, server log, Referer).
 *
 * The forms render only when the server flags are on (LEADS_ENABLED is read at
 * `next build`; the studio form also needs STUDIO_ENABLED=true), exactly like
 * contact.spec.ts:
 *   default build          -> one closed-state test (no form at all)
 *   LEADS_ENABLED=1 build  -> lead form checked (the CI job "Açık kip e2e")
 *   + STUDIO_ENABLED=true  -> studio form checked as well
 * The network is never needed: nothing may be sent, which is what is asserted.
 * tests/form-no-js.test.tsx covers both forms in every CI run.
 */
const leadsOpen = process.env.LEADS_ENABLED === "1";
const studioOpen = leadsOpen && process.env.STUDIO_ENABLED === "true";
const MAIL = "support@yulalab.com";

const SECRETS = { name: "Ada-Marker-Name", email: "ada-marker@example.com", text: "Marker-message-must-stay-out-of-the-url" };

/** Name, email and the free-text field by their `name` attribute (same on both forms). */
async function fillAll(page: Page, textField: "message" | "problem") {
  const form = page.locator("form");
  await form.locator('[name="name"]').fill(SECRETS.name);
  await form.locator('[name="email"]').fill(SECRETS.email);
  await form.locator(`[name="${textField}"]`).fill(SECRETS.text);
  // Keyboard, not `check()`: with `javaScriptEnabled: false` Playwright's actionability
  // check never reports the box "stable" (CI run 47181441994, open-mode job: "element is
  // not stable" until the 30 s timeout; the DOM itself did not change: one navigation,
  // identical frames; trace in the job artifact leads-open-e2e-results). A focus and a
  // Space press is what a person does and needs no stability check; the box must end checked.
  const consent = page.getByRole("checkbox");
  await consent.focus();
  await page.keyboard.press("Space");
  await expect(consent).toBeChecked();
}

/** True when pressing triggers any navigation within 1.5 s. */
async function navigatesAfter(page: Page, action: () => Promise<void>): Promise<boolean> {
  const navigated = page.waitForEvent("framenavigated", { timeout: 1500 }).then(
    () => true,
    () => false,
  );
  await action();
  return navigated;
}

async function expectInert(page: Page, textField: "message" | "problem") {
  const form = page.locator("form");
  await expect(form).toHaveAttribute("method", "post");
  const submit = form.locator("button[type=submit]");
  await expect(submit).toBeDisabled();
  await fillAll(page, textField);
  const before = page.url();
  // Implicit submission (Enter in a field), then an attempted click on the disabled button.
  const byEnter = await navigatesAfter(page, async () => {
    await form.locator('[name="name"]').press("Enter");
    await form.locator('[name="email"]').press("Enter");
  });
  const byClick = await navigatesAfter(page, async () => {
    await submit.click({ force: true });
  });
  expect(byEnter, "Enter submitted the form").toBe(false);
  expect(byClick, "the disabled button submitted the form").toBe(false);
  expect(page.url()).toBe(before);
  expect(new URL(page.url()).search).toBe("");
  for (const value of Object.values(SECRETS)) expect(page.url()).not.toContain(encodeURIComponent(value));
  expect(page.url()).not.toMatch(/name=|email=|message=|problem=|marker/i);
}

if (!leadsOpen) {
  test.describe("form without JavaScript (lead intake closed, default)", () => {
    test.use({ javaScriptEnabled: false });
    test("no form is rendered, the mail path remains", async ({ page }) => {
      await page.goto("/tr/contact");
      await expect(page.locator("form")).toHaveCount(0);
      await expect(page.locator(`a[href="mailto:${MAIL}"]`).first()).toBeVisible();
    });
  });
}

if (leadsOpen) {
  test.describe("lead form without JavaScript", () => {
    test.use({ javaScriptEnabled: false });
    test("cannot submit: no GET to the URL, not by Enter and not by the disabled button; the mail path is shown", async ({ page }) => {
      await page.goto("/tr/contact");
      await expectInert(page, "message");
      await expect(page.locator(`a[href="mailto:${MAIL}"]`).first()).toBeVisible();
    });
  });

  test.describe("lead form before hydration (JavaScript on, scripts held back)", () => {
    test("Enter and the button do nothing until React has taken over", async ({ page }) => {
      // The page's own bundles never arrive, so the form stays exactly as the server sent it.
      await page.route("**/_next/static/**/*.js", (route) => route.abort());
      await page.goto("/tr/contact");
      await expectInert(page, "message");
    });
  });
}

if (studioOpen) {
  test.describe("studio application form without JavaScript", () => {
    test.use({ javaScriptEnabled: false });
    test("cannot submit: no GET to the URL, not by Enter and not by the disabled button", async ({ page }) => {
      await page.goto("/tr/studio");
      await expectInert(page, "problem");
    });
  });

  test.describe("studio application form before hydration (JavaScript on, scripts held back)", () => {
    test("Enter and the button do nothing until React has taken over", async ({ page }) => {
      await page.route("**/_next/static/**/*.js", (route) => route.abort());
      await page.goto("/tr/studio");
      await expectInert(page, "problem");
    });
  });
}
