import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import tr from "../messages/tr.json";
import { rootPageProblems } from "../scripts/cloudflare-root-pages.mjs";
import { MAIL_PROVIDER } from "../src/data/mail-provider-switch";
import { localePath } from "../src/i18n/locales";

/**
 * YL-072: the deletion form of /delete-account/{lifeos,motion} in a real browser: keyboard, names, live region, narrow
 * screen, right to left, reduced motion and every refusal. Like contact.spec.ts the form exists only in a build with
 * LEADS_ENABLED=1 (CI job leads-open-e2e); the default build proves that there is no form and that the mail path stays.
 * The network is always mocked; no database or mail is touched. The same states without a browser, for all three
 * forms: tests/intake-abuse-states.test.tsx.
 */
const leadsOpen = process.env.LEADS_ENABLED === "1";
const MAIL = "support@yulalab.com";
const PRODUCTS = ["lifeos", "motion"] as const;
const T = { tr: tr.accountDeletion, en: en.accountDeletion, ar: ar.accountDeletion };
type Lang = keyof typeof T;

const pathOf = (locale: string, product: string) => localePath(locale, `/delete-account/${product}`);

if (!leadsOpen) {
  test.describe("deletion form (intake closed, default)", () => {
    for (const product of PRODUCTS) {
      test(`${product}: no form, the mail path remains`, async ({ page }) => {
        await page.goto(pathOf("tr", product));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("[data-account-deletion-request]")).toHaveCount(0);
        await expect(page.locator("form")).toHaveCount(0);
        await expect(page.locator(`a[href^="mailto:${MAIL}"]`).first()).toBeVisible();
      });
    }
  });
}

if (leadsOpen) {
  const box = (page: Page) => page.locator("[data-account-deletion-request]");
  const field = (page: Page, lang: Lang = "tr") => box(page).getByRole("textbox", { name: T[lang].email, exact: true });
  const button = (page: Page, lang: Lang = "tr") => box(page).getByRole("button", { name: T[lang].submit, exact: true });
  const status = (page: Page) => box(page).locator('form [role="status"]');

  /** Opens the page and waits until React has taken over (the button is disabled before that). */
  async function open(page: Page, lang: Lang = "tr", product: string = "lifeos") {
    await page.goto(pathOf(lang, product));
    await expect(button(page, lang)).toBeEnabled();
  }

  // YL-039: on Cloudflare the English page is a file made at build. Its form is the empty one, and it comes alive there too.
  for (const product of PRODUCTS) {
    test(`${product}: the built page may be a file, and its form works from the file`, async ({ page, request }) => {
      const url = pathOf("en", product);
      const built = await (await request.get(url, { maxRedirects: 0 })).text();
      expect(rootPageProblems(built, url, { formsOpen: true })).toEqual([]);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => { if (m.type() === "error" && /hydrat|react/i.test(m.text())) errors.push(m.text()); });
      await page.route((u) => u.pathname === url && !u.search, (route) => (route.request().resourceType() === "document"
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: built }) : route.continue()));
      await open(page, "en", product);
      await expect(page.locator("#read-here")).toHaveCount(1);
      await expect(field(page, "en")).toHaveValue("");
      expect(errors).toEqual([]);
    });
  }

  /** The check is off on the server unless a test says otherwise. */
  const checkOff = (page: Page) =>
    page.route("**/api/challenge**", (route) => route.fulfill({ status: 503, json: { error: "challenge_unavailable" } }));

  const violations = async (page: Page) =>
    (
      await new AxeBuilder({ page })
        .include("[data-account-deletion-request]")
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze()
    ).violations.map((v) => `${v.impact}: ${v.id} (${v.nodes.length})`);

  const sideways = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  test.describe("deletion form (intake open)", () => {
    test.beforeEach(({ page }) => checkOff(page));

    for (const product of PRODUCTS) {
      test(`${product}: keyboard only, from the field to the confirmation`, async ({ page }) => {
        const bodies: Record<string, unknown>[] = [];
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route("**/api/data-request", async (route) => {
          bodies.push(route.request().postDataJSON());
          await held;
          await route.fulfill({ status: 202, json: { ok: true } });
        });
        await open(page, "tr", product);
        await field(page).focus();
        await page.keyboard.type("ada@example.com");
        await page.keyboard.press("Tab");
        await expect(button(page)).toBeFocused();
        // The ring in the theme's focus colour (#d7ff00 on the dark page), not the button's own black text colour.
        expect(await button(page).evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el).outlineColor])).toEqual([
          "solid",
          "rgb(215, 255, 0)",
        ]);
        await page.keyboard.press("Enter");

        // While it runs: said in the live region, focus stays on the busy button, a second Enter sends nothing.
        await expect(status(page)).toHaveText(T.tr.sending);
        const busy = box(page).locator("form button[type=submit]");
        await expect(busy).toHaveAttribute("aria-busy", "true");
        await expect(busy).toBeFocused();
        await page.keyboard.press("Enter");
        release();

        const heading = box(page).getByRole("heading", { name: T.tr.sentTitle, exact: true });
        await expect(heading).toBeFocused();
        await expect(box(page).locator('[data-account-deletion-outcome][role="status"]')).toContainText(T.tr.sentTitle);
        await expect(box(page).locator("form")).toHaveCount(0);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toMatchObject({ email: "ada@example.com", requestType: "delete", product, locale: "tr" });
        expect(bodies[0]).not.toHaveProperty("altcha");
        expect(await violations(page)).toEqual([]);
      });
    }

    test("the same mistake twice is put into the live region twice, and the field says it is wrong", async ({ page }) => {
      let calls = 0;
      await page.route("**/api/data-request", (route) => {
        calls++;
        return route.fulfill({ status: 202, json: { ok: true } });
      });
      await open(page);
      await status(page).evaluate((region) => {
        const seen: string[] = [];
        Object.assign(window, { heard: seen });
        new MutationObserver((changes) => {
          for (const change of changes) for (const node of change.addedNodes) seen.push(node.textContent ?? "");
        }).observe(region, { childList: true });
      });
      const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
      await field(page).fill("not-an-address");
      for (const times of [1, 2]) {
        await field(page).press("Enter");
        await expect.poll(heard).toEqual(Array(times).fill(T.tr.errors.email));
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveAttribute("aria-invalid", "true");
        await expect(field(page)).toHaveAccessibleDescription(T.tr.errors.email);
      }
      expect(calls).toBe(0);
    });

    const REFUSALS = [
      ["too large", 413, { error: "too_large" }, "generic"],
      ["too slow", 408, { error: "timeout" }, "generic"],
      ["too many", 429, { error: "rate_limited", contact: MAIL }, "rateLimited"],
      ["check refused", 403, { error: "challenge", contact: MAIL }, "challenge"],
      ["not available", 503, { error: "temporarily_unavailable", contact: MAIL }, "closed"],
      ["server fault", 500, {}, "uncertain"],
      ["server away", 0, null, "uncertain"],
    ] as const;
    for (const [name, code, json, key] of REFUSALS) {
      test(`${name}: said in the page's language, address kept, mail link reached by Tab`, async ({ page }) => {
        await page.route("**/api/data-request", (route) =>
          json === null ? route.abort("connectionrefused") : route.fulfill({ status: code, json }),
        );
        await open(page);
        await field(page).fill("ada@example.com");
        await field(page).press("Enter");
        await expect(status(page)).toContainText(T.tr.errors[key]);
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveValue("ada@example.com");
        await expect(field(page)).not.toHaveAttribute("aria-invalid", "true");
        await page.keyboard.press("Tab");
        await expect(status(page).getByRole("link", { name: MAIL, exact: true })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(button(page)).toBeFocused();
        expect(await violations(page)).toEqual([]);
      });
    }

    test("Arabic: right to left, the address left to right, texts in Arabic, nothing for axe", async ({ page }) => {
      await page.route("**/api/data-request", (route) =>
        route.fulfill({ status: 429, json: { error: "rate_limited", contact: MAIL } }),
      );
      await open(page, "ar");
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      expect(await box(page).evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
      expect(await field(page, "ar").evaluate((el) => getComputedStyle(el).direction)).toBe("ltr");
      // With Google the mail comes in the reader's language, so the form has no "two languages only" line.
      const notice = box(page).locator("[data-account-deletion-lang-notice]");
      if (MAIL_PROVIDER === "google") await expect(notice).toHaveCount(0);
      else await expect(notice).toHaveText(T.ar.langNotice);
      // The button starts at the right edge of the field, where Arabic starts.
      const right = (el: Element) => el.getBoundingClientRect().right;
      expect(Math.abs((await field(page, "ar").evaluate(right)) - (await button(page, "ar").evaluate(right)))).toBeLessThanOrEqual(1);
      await field(page, "ar").fill("ada@example.com");
      await field(page, "ar").press("Enter");
      await expect(status(page)).toContainText(T.ar.errors.rateLimited);
      expect(await violations(page)).toEqual([]);
    });

    for (const lang of ["tr", "en", "ar"] as const) {
      test(`320 px, ${lang}: no sideways scroll in the idle, refused and sent state, no zoom on focus`, async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 700 });
        let answers = 0;
        await page.route("**/api/data-request", (route) =>
          ++answers === 1
            ? route.fulfill({ status: 503, json: { error: "temporarily_unavailable", contact: MAIL } })
            : route.fulfill({ status: 202, json: { ok: true } }),
        );
        await open(page, lang);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        // iOS zooms into a field whose text is smaller than 16 px.
        expect(await field(page, lang).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
        await field(page, lang).fill("a-rather-long-address-for-a-narrow-screen@example.com");
        await field(page, lang).press("Enter");
        await expect(status(page)).toContainText(T[lang].errors.closed);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        await field(page, lang).press("Enter");
        await expect(box(page).getByRole("heading", { name: T[lang].sentTitle, exact: true })).toBeVisible();
        expect(await sideways(page)).toBeLessThanOrEqual(0);
      });
    }

    test("the error text is readable in both themes", async ({ page }) => {
      await open(page);
      await field(page).fill("not-an-address");
      await field(page).press("Enter");
      const text = status(page).getByText(T.tr.errors.email, { exact: true });
      // --yula-danger: light pink on the dark page, dark red on the light one (both above 4.5:1). axe cannot judge
      // contrast over the page's gradient and reports it as "incomplete", so the colour itself is pinned.
      for (const [theme, colour] of [["dark", "rgb(232, 157, 178)"], ["light", "rgb(154, 39, 71)"]] as const) {
        await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
        await expect(text).toHaveCSS("color", colour);
      }
    });

    // The form has no motion of its own today; this keeps it so. The page's own motion: globals.css and its specs.
    test("reduced motion: nothing in the form or around it moves while it sends", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/data-request", async (route) => {
        await held;
        await route.fulfill({ status: 202, json: { ok: true } });
      });
      await open(page);
      await field(page).fill("ada@example.com");
      await field(page).press("Enter");
      await expect(status(page)).toHaveText(T.tr.sending);
      const moving = await box(page).evaluate((el) =>
        document
          .getAnimations()
          .filter((a) => a.playState === "running")
          .map((a) => (a.effect as KeyframeEffect | null)?.target)
          .filter((target) => target && (el.contains(target) || target.contains(el)))
          .map((target) => target!.className.toString()),
      );
      expect(moving).toEqual([]);
      release();
      await expect(box(page).getByRole("heading", { name: T.tr.sentTitle, exact: true })).toBeFocused();
    });
  });

  test.describe("deletion form with the check on", () => {
    // Not a secret: exists only inside this spec. Cheap on purpose, see contact.spec.ts.
    const SECRET = "e2e-only-altcha-secret-0123456789abcdef-0123456789";

    test("solves by itself for this purpose; after a refusal the next try carries a new proof", async ({ page }) => {
      const purposes: (string | null)[] = [];
      await page.route("**/api/challenge**", async (route) => {
        purposes.push(new URL(route.request().url()).searchParams.get("purpose"));
        const json = await createChallenge({
          algorithm: "PBKDF2/SHA-256",
          cost: 1_000,
          keyLength: 32,
          keyPrefix: "0",
          deriveKey,
          expiresAt: Math.floor(Date.now() / 1000) + 300,
          data: { purpose: "data_request" },
          hmacSignatureSecret: SECRET,
        });
        await route.fulfill({ status: 200, json });
      });
      const proofs: string[] = [];
      await page.route("**/api/data-request", (route) => {
        proofs.push(route.request().postDataJSON().altcha);
        return proofs.length === 1
          ? route.fulfill({ status: 403, json: { error: "challenge", contact: MAIL } })
          : route.fulfill({ status: 202, json: { ok: true } });
      });
      await open(page);
      await page.waitForLoadState("networkidle");
      expect(purposes).toEqual([]); // nothing is asked before the first interaction
      await field(page).fill("ada@example.com");
      await field(page).press("Enter");
      await expect(status(page)).toContainText(T.tr.errors.challenge);
      await field(page).press("Enter");
      await expect(box(page).getByRole("heading", { name: T.tr.sentTitle, exact: true })).toBeFocused();

      expect(proofs).toHaveLength(2);
      expect(proofs[1]).not.toBe(proofs[0]);
      for (const proof of proofs) {
        const { challenge, solution } = JSON.parse(Buffer.from(proof, "base64").toString("utf8"));
        expect((await verifySolution({ challenge, solution, deriveKey, hmacSignatureSecret: SECRET })).verified).toBe(true);
      }
      expect(new Set(purposes)).toEqual(new Set(["data_request"]));
    });
  });
}
