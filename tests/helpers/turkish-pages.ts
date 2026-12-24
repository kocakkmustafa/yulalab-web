import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { turkishAddresses } from "../../scripts/cloudflare-turkish-address.mjs";
import { TURKISH_STATIC_PAGES } from "../../scripts/cloudflare-turkish-pages.mjs";

const PLAIN_META = JSON.stringify({ headers: { "x-nextjs-prerender": "1" } });

/** A page that passes every rule of turkishPageProblems, with the shapes a real build has around it. */
export const goodTurkishPage = (url: string) =>
  '<!DOCTYPE html><html lang="tr" dir="ltr"><head><title>Gizlilik · Yula Lab</title>' +
  `<link rel="canonical" href="https://yulalab.com${url}"/><script>self.x=1</script></head><body>` +
  '<header><select class="opacity-0"><option>Türkçe</option></select></header>' +
  `<main id="main"><h1>Verinize <span>saygı</span></h1><p>${"Metin burada. ".repeat(60)}</p>` +
  '<a href="mailto:support@yulalab.com?subject=KVKK">support@yulalab.com</a></main>' +
  '<footer><a href="mailto:support@yulalab.com">Destek</a></footer></body></html>';

/** Write one built Turkish page (`/privacy` -> `tr/privacy.html` + `.meta`) into a fake app folder. */
export function writeTurkishPage(appDir: string, url: string, html = goodTurkishPage(url), meta = PLAIN_META) {
  const file = path.join(appDir, `tr${url}.html`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, html);
  writeFileSync(file.replace(/\.html$/, ".meta"), meta);
}

/** Every Turkish page the build needs: the ready files of YL-032 and the pages switched on at their own address (YL-039). */
export function writeTurkishPages(appDir: string, urls: Iterable<string> = new Set([...Object.keys(TURKISH_STATIC_PAGES), ...turkishAddresses()])) {
  for (const url of urls) writeTurkishPage(appDir, url);
  return appDir;
}
