import { expect, type Page, type Response } from "@playwright/test";

/** Collects everything the content security rule stops, from the page itself and from the browser console. */
export async function watchPolicy(page: Page): Promise<() => Promise<string[]>> {
  const seen: string[] = [];
  await page.exposeFunction("__policyStopped", (line: string) => void seen.push(line));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const report = (window as unknown as { __policyStopped: (line: string) => void }).__policyStopped;
      report(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber} ${e.sample}`);
    });
  });
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) seen.push(message.text());
  });
  return async () => {
    // Events and console lines arrive after the call that caused them.
    await page.waitForTimeout(250);
    return [...seen];
  };
}

/** Scrolls to the end in steps, so that everything loaded on the way is asked for. */
export async function scrollThrough(page: Page) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= height; y += 700) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(60);
  }
}

/** Exactly one rule arrives, and it is the site-wide one. */
export async function expectSiteRule(response: Response | null, policy: string) {
  const rules = (await response!.headersArray()).filter((h) => /^content-security-policy/i.test(h.name));
  expect(rules.map((h) => [h.name.toLowerCase(), h.value])).toEqual([["content-security-policy", policy]]);
}

/** Tries what an attacker would add to the page; returns which of it ran or loaded. */
export function tryForbidden(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const ran: string[] = [];
    const w = window as unknown as { __ran: string[] };
    w.__ran = ran;
    const box = document.createElement("div");
    document.body.append(box);
    // Event-handler attribute, as in injected markup.
    box.innerHTML = `<img src="data:image/png;base64,AAAA" onerror="window.__ran.push('handler attribute')">`;
    const style = document.createElement("style");
    style.textContent = "#policy-probe{position:fixed;left:7px}";
    const probe = document.createElement("p");
    probe.id = "policy-probe";
    box.append(style, probe);
    const base = document.createElement("base");
    base.href = "https://example.invalid/";
    document.head.append(base);
    try {
      new Worker(URL.createObjectURL(new Blob(["postMessage(1)"]))).onmessage = () => ran.push("worker");
    } catch {
      // Some browsers throw instead of reporting.
    }
    const picture = new Image();
    picture.onload = () => ran.push("blob picture");
    picture.src = URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>`], { type: "image/svg+xml" }));
    await new Promise((r) => setTimeout(r, 500));
    if (getComputedStyle(probe).position === "fixed") ran.push("style element");
    if (document.baseURI.startsWith("https://example.invalid")) ran.push("base address");
    base.remove();
    box.remove();
    return ran;
  });
}
