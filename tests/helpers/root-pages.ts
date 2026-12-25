import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { rootAddresses } from "../../scripts/cloudflare-root-address.mjs";
import { ROOT_STATIC_PAGES } from "../../scripts/cloudflare-root-pages.mjs";

const PLAIN_META = JSON.stringify({ headers: { "x-nextjs-prerender": "1" } });

/** A page that passes every rule of rootPageProblems, with the shapes a real build has around it. */
export const goodRootPage = (url: string) =>
  '<!DOCTYPE html><html lang="en" dir="ltr"><head><title>Privacy · Yula Lab</title>' +
  `<link rel="canonical" href="https://yulalab.com${url}"/><script>self.x=1</script></head><body>` +
  '<header><select class="opacity-0"><option>English</option></select></header>' +
  `<main id="main"><h1>Respect for <span>your data</span></h1><p>${"Text is here. ".repeat(60)}</p>` +
  '<a href="mailto:support@yulalab.com?subject=Privacy">support@yulalab.com</a></main>' +
  '<footer><a href="mailto:support@yulalab.com">Support</a></footer></body></html>';

/** Write one built page without a language in its address (`/privacy` -> `en/privacy.html` + `.meta`) into a fake app folder. */
export function writeRootPage(appDir: string, url: string, html = goodRootPage(url), meta = PLAIN_META) {
  const file = path.join(appDir, `en${url}.html`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, html);
  writeFileSync(file.replace(/\.html$/, ".meta"), meta);
}

/** Every such page the build needs: the ready files of YL-032 and the pages switched on at their own address (YL-039). */
export function writeRootPages(appDir: string, urls: Iterable<string> = new Set([...Object.keys(ROOT_STATIC_PAGES), ...rootAddresses()])) {
  for (const url of urls) writeRootPage(appDir, url);
  return appDir;
}
