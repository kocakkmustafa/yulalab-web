import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { withLanguageLine } from "../scripts/cloudflare-turkish-address.mjs";
import { turkishPageProblems } from "../scripts/cloudflare-turkish-pages.mjs";

/**
 * /contact lead form. The form is rendered server-side only when
 * LEADS_ENABLED=1 (default closed), so the two states are covered by
 * registering the matching describe block for the server's mode:
 *   default server          -> closed-state tests
 *   LEADS_ENABLED=1 server  -> open-state tests
 * The flag is read while /contact is prerendered, i.e. at `next build`, not at
 * `next start`: for the open-state tests run `LEADS_ENABLED=1 pnpm build` first,
 * then `LEADS_ENABLED=1 playwright test e2e/contact.spec.ts`. CI builds with the
 * default env, so it only runs the two closed-state tests (no skipped tests).
 * The network is always mocked; no database or mail is touched.
 */
const leadsOpen = process.env.LEADS_ENABLED === "1";

const MAIL = "support@yulalab.com";

type FormCopy = { name: string; email: string; message: string; submit: string; sentBody: string; errors: { email: string; closed: string } };
const messagesOf = (locale: string): { leadForm: FormCopy } =>
  JSON.parse(readFileSync(path.resolve(process.cwd(), `messages/${locale}.json`), "utf8"));

async function fillValid(page: Page) {
  await page.getByLabel("Ad", { exact: true }).fill("Ada Test");
  await page.getByLabel("E-posta", { exact: true }).fill("ada@example.com");
  await page.getByLabel("Mesaj", { exact: true }).fill("Merhaba, bir sorum var.");
  await page.getByRole("checkbox").check();
}

if (!leadsOpen) {
  test.describe("contact (lead intake closed, default)", () => {
    test("tr: no form, mail path remains", async ({ page }) => {
      await page.goto("/contact");
      await expect(page.getByRole("heading", { level: 1, name: "İletişim" })).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
      await expect(page.locator("[data-intake-language-notice]")).toHaveCount(0);
      await expect(page.locator(`a[href="mailto:${MAIL}"]`).first()).toBeVisible();
      await expect(page.getByRole("link", { name: "Projenizi konuşalım", exact: true })).toHaveAttribute("href", "/consulting#consulting-contact");
    });

    test("en: no form, mail path remains", async ({ page }) => {
      await page.goto("/en/contact");
      await expect(page.getByRole("heading", { level: 1, name: "Contact" })).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
      await expect(page.locator(`a[href="mailto:${MAIL}"]`).first()).toBeVisible();
    });
  });
}

if (leadsOpen) {
  // YL-091: on Cloudflare the Turkish page can be a file made at build (group `contact`). Its form is the empty one, and it comes alive there too.
  test("the built Turkish page may be a file, and its form works from the file", async ({ page, request }) => {
    const built = await (await request.get("/contact", { maxRedirects: 0, headers: { "accept-language": "tr" } })).text();
    expect(turkishPageProblems(built, "/contact", { formsOpen: true })).toEqual([]);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && /hydrat|react/i.test(m.text())) errors.push(m.text()); });
    await page.route((u) => u.pathname === "/contact" && !u.search, (route) => (route.request().resourceType() === "document"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: withLanguageLine(built, "/contact") }) : route.continue()));
    await page.goto("/contact");
    await expect(page.locator("nav[data-turkish-file]")).toHaveCount(1);
    await expect(page.locator('form button[type="submit"]')).toBeEnabled();
    await expect(page.locator('form [name="email"]')).toHaveValue("");
    expect(errors).toEqual([]);
  });

  test.describe("contact (lead intake open)", () => {
    // YL-066: longest words (de), right to left (ar), no spaces (ja), on the narrowest phone.
    for (const [locale, dir] of [["de", "ltr"], ["ar", "rtl"], ["ja", "ltr"]] as const) {
      for (const width of [320, 390]) {
        test(`${locale} at ${width}px: form in the page language, nothing scrolls sideways, error and receipt`, async ({ page }) => {
          const copy = messagesOf(locale).leadForm;
          await page.setViewportSize({ width, height: 800 });
          let answer = { status: 400, json: { error: "email" } as Record<string, string> };
          let body: Record<string, unknown> | null = null;
          await page.route("**/api/leads", async (route) => {
            body = route.request().postDataJSON();
            await route.fulfill(answer);
          });
          await page.goto(`/${locale}/contact`);
          await expect(page.locator("html")).toHaveAttribute("dir", dir);
          await expect(page.locator("[data-intake-language-notice]")).toHaveCount(0);
          await expect(page.locator(`a[href="mailto:${MAIL}"]`).first()).toBeVisible();
          const wide = () => page.evaluate(() => {
            const root = document.documentElement;
            // `instant`: the page scrolls smoothly, and a value read during the movement is always 0.
            window.scrollTo({ left: -10_000, behavior: "instant" });
            const back = Math.abs(window.scrollX);
            window.scrollTo({ left: 10_000, behavior: "instant" });
            const forth = Math.abs(window.scrollX);
            return { over: root.scrollWidth - root.clientWidth, moved: Math.max(back, forth) };
          });
          expect(await wide()).toEqual({ over: 0, moved: 0 });
          const email = page.getByLabel(copy.email, { exact: true });
          expect(await email.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);

          await page.getByLabel(copy.name, { exact: true }).fill("Ada Test");
          await email.fill("ada@example.com");
          await page.getByLabel(copy.message, { exact: true }).fill("Test");
          await page.getByRole("checkbox").check();
          await page.getByRole("button", { name: copy.submit, exact: true }).click();
          await expect(email).toBeFocused();
          // On the screen, not only on the page: the focus moved up to the field.
          await expect(page.locator("form [data-field-error]")).toHaveText(copy.errors.email);
          await expect(page.locator("form [data-field-error]")).toBeInViewport();
          expect(await wide()).toEqual({ over: 0, moved: 0 });
          const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
          expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

          answer = { status: 201, json: { receiptId: "rcpt-123" } };
          await page.getByRole("button", { name: copy.submit, exact: true }).click();
          await expect(page.getByText(copy.sentBody)).toBeVisible();
          await expect(page.locator("form")).toHaveCount(0);
          expect(body).toMatchObject({ locale: "en", displayLocale: locale });
        });
      }
    }

    test("light theme: the error at the field is readable and the field is marked", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("yula.appearance.v1", "light"));
      await page.route("**/api/leads", (route) => route.fulfill({ status: 400, json: { error: "email" } }));
      await page.goto("/contact");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      const sentence = page.locator("form [data-field-error]");
      await expect(sentence).toBeVisible();
      // Measured here: axe calls text under the card's gradient "incomplete", never a violation.
      const seen = await page.evaluate(() => {
        const rgb = (value: string) => {
          const pixel = document.createElement("canvas").getContext("2d")!;
          pixel.fillStyle = value;
          pixel.fillRect(0, 0, 1, 1);
          return [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const light = (value: string) => {
          const [r, g, b] = rgb(value).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const text = getComputedStyle(document.querySelector("form [data-field-error]")!).color;
        const border = getComputedStyle(document.querySelector('form [name="email"]')!).borderTopColor;
        return { contrast: (light("#f6f5f0") + 0.05) / (light(text) + 0.05), sameBorder: String(rgb(border)) === String(rgb(text)) };
      });
      expect(seen.contrast).toBeGreaterThanOrEqual(4.5);
      expect(seen.sameBorder).toBe(true);
    });

    test("exposes labelled fields by role", async ({ page }) => {
      await page.goto("/contact");
      await expect(page.locator("form")).toBeVisible();
      await expect(page.getByLabel("Ad", { exact: true })).toBeVisible();
      await expect(page.getByLabel("E-posta", { exact: true })).toHaveAttribute("type", "email");
      await expect(page.getByLabel("Şirket (isteğe bağlı)")).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Konu" })).toBeVisible();
      await expect(page.getByLabel("Mesaj", { exact: true })).toBeVisible();
      await expect(page.getByRole("checkbox")).toBeVisible();
      await expect(page.getByRole("button", { name: "Gönder", exact: true })).toBeVisible();
      // Honeypot is hidden from assistive tech and the tab order.
      await expect(page.locator('[aria-hidden="true"] input[name="website"]')).toHaveAttribute("tabindex", "-1");
    });

    test("blocks submit without consent and never calls the API", async ({ page }) => {
      let calls = 0;
      await page.route("**/api/leads", async (route) => {
        calls++;
        await route.fulfill({ status: 201, json: { receiptId: "x" } });
      });
      await page.goto("/contact");
      await page.getByLabel("Ad", { exact: true }).fill("Ada Test");
      await page.getByLabel("E-posta", { exact: true }).fill("ada@example.com");
      await page.getByLabel("Mesaj", { exact: true }).fill("Merhaba");
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.locator("form [data-field-error]")).toHaveText("Devam etmek için gizlilik metnini okuduğunuzu işaretleyin.");
      expect(calls).toBe(0);
    });

    test("invalid email: server 400 maps to the email error", async ({ page }) => {
      let body: Record<string, unknown> | null = null;
      await page.route("**/api/leads", async (route) => {
        body = route.request().postDataJSON();
        await route.fulfill({ status: 400, json: { error: "email" } });
      });
      await page.goto("/contact");
      await fillValid(page);
      await page.getByLabel("E-posta", { exact: true }).fill("not-an-email");
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.locator("form [data-field-error]")).toHaveText("E-posta adresi geçerli görünmüyor.");
      expect(body).toMatchObject({ email: "not-an-email", consent: true, locale: "tr" });
    });

    test("empty required field: server 400 maps to the field error", async ({ page }) => {
      await page.route("**/api/leads", (route) => route.fulfill({ status: 400, json: { error: "message" } }));
      await page.goto("/contact");
      await fillValid(page);
      await page.getByLabel("Mesaj", { exact: true }).fill("");
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.locator("form [data-field-error]")).toHaveText("Mesaj boş olamaz; en fazla 4000 karakter.");
    });

    test("201 shows the receipt and replaces the form", async ({ page }) => {
      let body: Record<string, unknown> | null = null;
      await page.route("**/api/leads", async (route) => {
        body = route.request().postDataJSON();
        await route.fulfill({ status: 201, json: { receiptId: "rcpt-123" } });
      });
      await page.goto("/contact");
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.getByText("Mesajınız kaydedildi.", { exact: false })).toBeVisible();
      await expect(page.getByText("Referans: rcpt-123")).toBeVisible();
      await expect(page.locator("form")).toHaveCount(0);
      expect(body).toMatchObject({ name: "Ada Test", email: "ada@example.com", message: "Merhaba, bir sorum var.", consent: true, website: "", locale: "tr" });
    });

    test("503 not_accepting_submissions shows the closed message", async ({ page }) => {
      await page.route("**/api/leads", (route) => route.fulfill({ status: 503, json: { error: "not_accepting_submissions" } }));
      await page.goto("/contact");
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      // The closed sentence is read from the messages (it ends in a colon, the address follows it as a mailto link).
      await expect(page.getByText(messagesOf("tr").leadForm.errors.closed, { exact: false })).toBeVisible();
      await expect(page.getByRole("status").locator(`a[href="mailto:${MAIL}"]`)).toBeVisible();
      await expect(page.locator("form")).toBeVisible();
    });

    test("other 503 shows the uncertain message, keeps fields and offers support mail", async ({ page }) => {
      await page.route("**/api/leads", (route) => route.fulfill({ status: 503, json: { error: "storage_unavailable" } }));
      await page.goto("/contact");
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.getByText("Gönderimin sonucunu doğrulayamadık", { exact: false })).toBeVisible();
      await expect(page.getByRole("status").locator(`a[href="mailto:${MAIL}"]`)).toBeVisible();
      await expect(page.getByLabel("Ad", { exact: true })).toHaveValue("Ada Test");
    });

    test("honeypot: UI shows success on a 201 and the website value is posted in the body", async ({ page }) => {
      let body: Record<string, unknown> | null = null;
      await page.route("**/api/leads", async (route) => {
        body = route.request().postDataJSON();
        await route.fulfill({ status: 201, json: { receiptId: "bot-1" } });
      });
      await page.goto("/contact");
      await fillValid(page);
      await page.locator('input[name="website"]').fill("http://spam.example");
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.getByText("Referans: bot-1")).toBeVisible();
      expect(body).toMatchObject({ website: "http://spam.example" });
    });

    test("keyboard-only submit with Enter", async ({ page }) => {
      await page.route("**/api/leads", (route) => route.fulfill({ status: 201, json: { receiptId: "kbd-1" } }));
      await page.goto("/contact");
      await page.getByLabel("Ad", { exact: true }).focus();
      await page.keyboard.type("Ada Test");
      await page.getByLabel("E-posta", { exact: true }).focus();
      await page.keyboard.type("ada@example.com");
      await page.getByLabel("Mesaj", { exact: true }).focus();
      await page.keyboard.type("Klavye ile gönderim");
      await page.getByRole("checkbox").focus();
      await page.keyboard.press("Space");
      await expect(page.getByRole("checkbox")).toBeChecked();
      await page.getByRole("button", { name: "Gönder", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Referans: kbd-1")).toBeVisible();
    });
  });
}

/**
 * WEB-127: the ALTCHA proof in a real browser, flag on and flag off.
 *
 * The flag is the SERVER's: /api/challenge answers 503 while ALTCHA is off and
 * a signed challenge while it is on. Both are staged here with the network
 * mocked; the signed challenge is real (altcha-lib) and the proof the browser
 * posts is verified here with the real verifier. A proof the browser solved in
 * WebCrypto that altcha-lib accepts is the whole contract.
 */
if (leadsOpen) {
  // Not a secret: exists only inside this spec.
  const SECRET = "e2e-only-altcha-secret-0123456789abcdef-0123456789";

  // Deliberately cheap (cost 1 000, 1-hex prefix: ~16 attempts) so the browser
  // solve takes milliseconds and the spec stays fast and not machine-dependent.
  // The production parameters (5 000 / "00") are pinned against the real server
  // verifier in tests/altcha-client.test.ts; this spec proves the browser path.
  const signedChallenge = (purpose: "lead" | "data_request") =>
    createChallenge({
      algorithm: "PBKDF2/SHA-256",
      cost: 1_000,
      keyLength: 32,
      keyPrefix: "0",
      deriveKey,
      expiresAt: Math.floor(Date.now() / 1000) + 300,
      data: { purpose },
      hmacSignatureSecret: SECRET,
    });

  async function accepted(proof: unknown): Promise<boolean> {
    if (typeof proof !== "string") return false;
    const { challenge, solution } = JSON.parse(Buffer.from(proof, "base64").toString("utf8"));
    const result = await verifySolution({ challenge, solution, deriveKey, hmacSignatureSecret: SECRET });
    return result.verified === true;
  }

  async function blockingViolations(page: Page) {
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    return results.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.impact}: ${v.id} (${v.nodes.length})`);
  }

  const scripts = (urls: string[]) => urls.filter((u) => /\/_next\/static\/chunks\/.*\.js/.test(u));

  test.describe("contact: proof of work", () => {
    test("flag off: nothing is asked at load, one ask on first interaction, nothing attached", async ({ page }) => {
      const urls: string[] = [];
      let challenges = 0;
      page.on("request", (request) => urls.push(request.url()));
      await page.route("**/api/challenge**", async (route) => {
        challenges++;
        await route.fulfill({ status: 503, json: { error: "challenge_unavailable" } });
      });
      let body: Record<string, unknown> | null = null;
      await page.route("**/api/leads", async (route) => {
        body = route.request().postDataJSON();
        await route.fulfill({ status: 201, json: { receiptId: "off-1" } });
      });
      await page.goto("/contact");
      await expect(page.locator("form")).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(challenges).toBe(0);
      const loaded = new Set(scripts(urls));

      await page.getByLabel("Ad", { exact: true }).focus();
      await expect.poll(() => challenges).toBe(1);
      await page.waitForLoadState("networkidle");
      // The solver is its own chunk, fetched by the first interaction, not before.
      expect(scripts(urls).filter((u) => !loaded.has(u)).length).toBeGreaterThan(0);

      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.getByText("Referans: off-1")).toBeVisible();
      expect(body).not.toBeNull();
      expect(body).not.toHaveProperty("altcha");
      expect(challenges).toBe(1);
    });

    test("flag on: the browser solves while typing and posts a proof the verifier accepts", async ({ page }) => {
      let challenges = 0;
      await page.route("**/api/challenge**", async (route) => {
        challenges++;
        expect(new URL(route.request().url()).searchParams.get("purpose")).toBe("lead");
        await route.fulfill({ status: 200, json: await signedChallenge("lead"), headers: { "cache-control": "no-store" } });
      });
      let body: Record<string, unknown> | null = null;
      await page.route("**/api/leads", async (route) => {
        body = route.request().postDataJSON();
        await route.fulfill({ status: 201, json: { receiptId: "on-1" } });
      });
      await page.goto("/contact");
      await page.getByLabel("Ad", { exact: true }).focus();
      await expect.poll(() => challenges).toBe(1);
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Referans: on-1")).toBeVisible();
      expect(await accepted((body as Record<string, unknown> | null)?.altcha)).toBe(true);
      expect(challenges).toBe(1);
    });

    test("a refusal names the address, stays reachable by keyboard, passes axe; the retry carries a new proof", async ({ page }) => {
      await page.route("**/api/challenge**", async (route) =>
        route.fulfill({ status: 200, json: await signedChallenge("lead") }),
      );
      const proofs: unknown[] = [];
      await page.route("**/api/leads", async (route) => {
        proofs.push(route.request().postDataJSON().altcha);
        if (proofs.length === 1) {
          await route.fulfill({ status: 403, json: { error: "challenge", contact: MAIL } });
        } else {
          await route.fulfill({ status: 201, json: { receiptId: "retry-1" } });
        }
      });
      await page.goto("/contact");
      await fillValid(page);
      await page.getByRole("button", { name: "Gönder", exact: true }).click();

      const status = page.getByRole("status").filter({ hasText: "doğrulanamadı" });
      await expect(status).toBeVisible();
      const mail = status.locator(`a[href="mailto:${MAIL}"]`);
      await expect(mail).toBeVisible();
      // Focus is back on the send button, not lost on <body> (YL-072).
      await expect(page.getByRole("button", { name: "Gönder", exact: true })).toBeFocused();
      await mail.focus();
      await expect(mail).toBeFocused();
      expect(await blockingViolations(page)).toEqual([]);
      await expect(page.getByLabel("Mesaj", { exact: true })).toHaveValue("Merhaba, bir sorum var.");

      await page.getByLabel("Mesaj", { exact: true }).focus();
      await page.getByRole("button", { name: "Gönder", exact: true }).click();
      await expect(page.getByText("Referans: retry-1")).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Referans: retry-1" })).toBeFocused();
      expect(proofs).toHaveLength(2);
      expect(await accepted(proofs[0])).toBe(true);
      expect(await accepted(proofs[1])).toBe(true);
      expect(proofs[1]).not.toBe(proofs[0]);
    });

    test("idle form with the proof wired in passes axe (serious/critical = 0)", async ({ page }) => {
      await page.route("**/api/challenge**", async (route) =>
        route.fulfill({ status: 200, json: await signedChallenge("lead") }),
      );
      await page.goto("/contact");
      await page.getByLabel("Ad", { exact: true }).focus();
      await page.waitForLoadState("networkidle");
      expect(await blockingViolations(page)).toEqual([]);
    });

    // axe cannot run in a context with JavaScript off (the scan itself needs a
    // script), so the no-JS markup is scanned the other way round: with scripts
    // on, the browser keeps a <noscript> body as raw text; unwrap it in place and
    // scan the real page with its real styles.
    test("the no-JavaScript notice passes axe (serious/critical = 0)", async ({ page }) => {
      await page.route("**/api/challenge**", async (route) => route.fulfill({ status: 503, json: { error: "challenge_unavailable" } }));
      await page.goto("/contact");
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => {
        const holder = document.querySelector("form noscript");
        if (!holder) throw new Error("no <noscript> in the form");
        holder.outerHTML = holder.textContent ?? "";
      });
      await expect(page.locator(`form a[href="mailto:${MAIL}"]`).last()).toBeVisible();
      expect(await blockingViolations(page)).toEqual([]);
    });

    test("without JavaScript the form points to e-mail", async ({ browser }) => {
      const context = await browser.newContext({ javaScriptEnabled: false, locale: "tr-TR" });
      try {
        const page = await context.newPage();
        await page.goto("/contact");
        await expect(page.locator("form")).toBeVisible();
        // Playwright's text engine skips <noscript> subtrees (getByText never matches
        // inside one), so address the paragraph inside it with a CSS locator.
        const notice = page.locator("form noscript p");
        await expect(notice).toBeVisible();
        await expect(notice).toContainText("Bu formu göndermek için JavaScript gerekir.");
        await expect(page.locator(`form noscript a[href="mailto:${MAIL}"]`)).toBeVisible();
      } finally {
        await context.close();
      }
    });
  });
}
