import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { TEST_KEY } from "./candidate.playwright.config";

/**
 * YL-045: 3D opening, forms and the check against robots together, as on the day. The challenge comes from the real
 * server and the browser really solves it; only the last step, writing to a database, is answered by the test.
 */
const JOURNEY = '[data-yula-experience="true"]';
const FORMS = ["contact", "consulting", "studio", "delete-account/lifeos", "delete-account/motion"];
const TEXT = "Bir sorum var; bu yalnızca bir denemedir ve hiçbir yere kaydedilmez. ".repeat(3);

test.beforeEach(({ page }) =>
  page.route("**/*", (route) => (new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort())));

/** Answers one route with `status` and keeps the bodies sent to it. */
async function answered(page: Page, route: string, status: number, json: object) {
  const bodies: Record<string, unknown>[] = [];
  await page.route(`**${route}`, async (r) => {
    bodies.push(r.request().postDataJSON());
    await r.fulfill({ status, json });
  });
  return bodies;
}

/** The proof the browser sent, checked with the server's own key, and what it was made for. */
async function purposeOf(proof: unknown): Promise<unknown> {
  const { challenge, solution } = JSON.parse(Buffer.from(String(proof), "base64").toString("utf8"));
  const secret = createHmac("sha256", TEST_KEY).update("yulalab:altcha:challenge:v1").digest("hex");
  expect((await verifySolution({ challenge, solution, deriveKey, hmacSignatureSecret: secret })).verified).toBe(true);
  return challenge.parameters.data.purpose;
}

test("one build holds the opening and every form, in three languages", async ({ request }) => {
  for (const prefix of ["", "/tr", "/ar"]) {
    expect(await (await request.get(prefix || "/")).text(), `home ${prefix}`).toContain('data-yula-experience="true"');
    for (const page of FORMS) {
      const answer = await request.get(`${prefix}/${page}`);
      expect(answer.status(), `${prefix}/${page}`).toBe(200);
      expect(await answer.text(), `${prefix}/${page}`).toMatch(/<form[\s>]/);
    }
  }
});

test("from the opening to the contact form in one visit, sent with a real proof", async ({ page }) => {
  test.setTimeout(180_000); // the waits below may take 45, 45, 60 and 60 seconds on a runner without a graphics card
  const sent = await answered(page, "/api/leads", 201, { receiptId: "both-1" });
  await page.goto("/");
  await expect(page.locator(JOURNEY)).toHaveAttribute("data-experience-mounted", "true", { timeout: 45_000 });
  const skip = page.locator("[data-yula-loader-skip]");
  if (await skip.isVisible()) await page.keyboard.press("Escape");
  await expect(page.locator(JOURNEY)).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });

  const link = page.locator('[data-site-footer="true"] a[href="/contact"]:visible').first();
  await link.scrollIntoViewIfNeeded();
  await Promise.all([page.waitForURL(/\/contact$/, { waitUntil: "commit", timeout: 60_000 }), link.click({ noWaitAfter: true })]);

  const form = page.locator("form");
  await expect(form.locator("button[type=submit]")).toBeEnabled();
  await form.locator('[name="name"]').fill("Ada Test");
  await form.locator('[name="email"]').fill("ada@example.com");
  await form.locator('[name="message"]').fill(TEXT);
  await form.locator('[name="consent"]').check();
  await form.locator("button[type=submit]").click();
  await expect(page.getByText("both-1")).toBeVisible({ timeout: 60_000 });
  expect(sent).toHaveLength(1);
  expect(await purposeOf(sent[0].altcha)).toBe("lead");
});

test("the same way by keyboard alone: opening, footer, form, answer", async ({ page }) => {
  test.setTimeout(240_000);
  const sent = await answered(page, "/api/leads", 201, { receiptId: "both-keys" });
  await page.goto("/");
  await expect(page.locator(JOURNEY)).toHaveAttribute("data-experience-mounted", "true", { timeout: 45_000 });
  await page.keyboard.press("Escape");
  await expect(page.locator(JOURNEY)).toHaveAttribute("data-loader-visible", "false", { timeout: 45_000 });

  /** Tab until the focus is on `selector`; the page has no place where it is held. */
  const tabTo = async (selector: string) => {
    for (let step = 0; step < 150; step += 1) {
      if (await page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector)) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Tab never reached ${selector}`);
  };
  await tabTo('[data-site-footer="true"] a[href="/contact"]');
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/contact$/, { waitUntil: "commit", timeout: 60_000 });
  await expect(page.locator("main form button[type=submit]")).toBeEnabled();
  for (const [name, text] of [["name", "Ada Test"], ["email", "ada@example.com"], ["message", TEXT]]) {
    await tabTo(`main form [name="${name}"]`);
    await page.keyboard.insertText(text);
  }
  await tabTo('main form [name="consent"]');
  await page.keyboard.press("Space");
  await tabTo("main form button[type=submit]");
  await page.keyboard.press("Enter");
  await expect(page.locator('main [role="status"]', { hasText: "both-keys" })).toBeFocused({ timeout: 60_000 });
  expect(sent).toHaveLength(1);
  expect(await purposeOf(sent[0].altcha)).toBe("lead");
});

test("the studio form is sent with a real proof", async ({ page }) => {
  const sent = await answered(page, "/api/leads", 201, { receiptId: "both-2" });
  await page.goto("/studio");
  const form = page.locator("form");
  await expect(form.locator("button[type=submit]")).toBeEnabled();
  await form.locator('[name="name"]').fill("Ada Test");
  await form.locator('[name="email"]').fill("ada@example.com");
  await form.locator('[name="company"]').fill("Example");
  await form.locator('[name="problem"]').fill(TEXT);
  for (const select of await form.locator("select").all()) await select.selectOption({ index: 1 });
  await form.locator('[name="consent"]').check();
  await form.locator("button[type=submit]").click();
  await expect(page.getByText("both-2")).toBeVisible({ timeout: 60_000 });
  expect(sent).toHaveLength(1);
  expect(sent[0].intent).toBe("studio");
  expect(await purposeOf(sent[0].altcha)).toBe("lead");
});

test("the deletion form is sent with a proof made for it", async ({ page }) => {
  const sent = await answered(page, "/api/data-request", 202, { ok: true });
  await page.goto("/delete-account/lifeos");
  const box = page.locator("[data-account-deletion-request]");
  await expect(box.locator("form button[type=submit]")).toBeEnabled();
  await box.getByRole("textbox").first().fill("ada@example.com");
  await box.locator("form button[type=submit]").click();
  await expect(box.locator("form")).toHaveCount(0, { timeout: 60_000 });
  expect(sent).toHaveLength(1);
  expect(await purposeOf(sent[0].altcha)).toBe("data_request");
});

test("without a database the real route says so and never thanks anybody", async ({ request }) => {
  const lead = await request.post("/api/leads", {
    headers: { "sec-fetch-site": "same-origin" },
    data: { name: "Ada Test", email: "ada@example.com", intent: "press", message: TEXT, locale: "tr", consent: true, website: "" },
  });
  // 400 would mean the body was refused before the question was asked.
  expect([lead.status(), await lead.json()]).toEqual([503, { error: "storage_unavailable" }]);
});
