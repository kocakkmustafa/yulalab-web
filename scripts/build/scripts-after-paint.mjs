/**
 * YL-041: in every ready page of a finished build the scripts are still fetched early, but none of them runs before the
 * first paint. Last step of `pnpm build`; Netlify, `next start` and the Cloudflare build all take the pages after it.
 *
 * Next writes its files as `<script async>`. On a fast line they arrive before the browser has shown the page it already
 * holds, and React then starts in the same moments as the first paint: on a slow processor the picture waits for work it
 * does not need. Here each of these tags becomes a preload (same file, same low priority, same place), and one small
 * inline script at the end of the page adds the real tags once the browser reports its first paint.
 *
 *  - Not shown yet because the tab is in the background, no paint report in this browser, or nothing painted after
 *    START_ANYWAY_MS: the scripts start at once. They are never left out.
 *  - Where 3D cannot run, PageWithout3d.tsx opens the full page right after the first paint; that paint is waited for too,
 *    at most OPENED_PAGE_MS.
 *  - The `load` event keeps its meaning (the scripts have run): an empty frame, held open until the tags are added, keeps
 *    it back. The frame is gone before React starts.
 *
 * React finds the tags by `script[async][src="..."]`, so both attributes are written as Next writes them.
 * A tag of another form stops the build: then Next has changed and this file has to be read again.
 *
 *   node scripts/build/scripts-after-paint.mjs [.next]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const START_ANYWAY_MS = 3000;
export const OPENED_PAGE_MS = 500;

const ELEMENT = /<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/script\s*>/gi;
const NEXT_FILE = /^ src="(\/_next\/static\/[^"]+\.js(?:\?[^"]*)?)" async=""( id="[^"]*")?$/;

/** The inline script; `files` are the addresses in the order of the page. */
export function starter(files) {
  // The addresses stand in HTML attributes, so `&` is written as `&amp;` there.
  const list = JSON.stringify(files.map((f) => f.replaceAll("&amp;", "&"))).replaceAll("<", "\\u003c");
  return `(function(d,w,files){var started,frame;
function start(){if(started)return;started=1;
if(frame){try{frame.contentDocument.close()}catch(e){}frame.remove()}
files.forEach(function(f){var s=d.createElement("script");s.src=f;s.setAttribute("async","");d.head.appendChild(s)})}
function seen(type,then){new PerformanceObserver(function(l,o){if(l.getEntries().some(then))o.disconnect()}).observe({type:type,buffered:true})}
try{var types=PerformanceObserver.supportedEntryTypes;
if(d.hidden||types.indexOf("paint")<0)return start();
frame=d.createElement("iframe");frame.hidden=true;d.body.appendChild(frame);frame.contentDocument.open();
d.addEventListener("visibilitychange",start,{once:true});
setTimeout(start,${START_ANYWAY_MS});
seen("paint",function(p){if(p.name!=="first-contentful-paint")return false;
if(!d.querySelector('[data-first-view="none"]')||types.indexOf("largest-contentful-paint")<0){start();return true}
setTimeout(start,${OPENED_PAGE_MS});
seen("largest-contentful-paint",function(x){if(x.startTime<=p.startTime)return false;start();return true});
return true})
}catch(e){start()}})(document,window,${list})`;
}

/** The page with its script tags turned into preloads and the starter at the end. A second run changes nothing. */
export function withScriptsAfterPaint(html) {
  const files = [];
  const preloaded = new Set([...html.matchAll(/<link rel="preload" as="script"[^>]* href="([^"]+)"/g)].map((m) => m[1]));
  const page = html.replace(ELEMENT, (tag, attributes, text) => {
    if (!/\ssrc=/i.test(attributes.replace(/=("[^"]*"|'[^']*')/g, "=")) || /\snomodule/i.test(attributes)) return tag;
    const file = NEXT_FILE.exec(attributes)?.[1];
    if (!file || text) throw new Error(`a script tag of an unknown form: ${tag.slice(0, 200)}`);
    if (!files.includes(file)) files.push(file);
    if (preloaded.has(file)) return "";
    preloaded.add(file);
    return `<link rel="preload" as="script" fetchPriority="low" href="${file}"/>`;
  });
  if (!files.length) return html;
  const end = page.lastIndexOf("</body>");
  if (end < 0) throw new Error("the page has no </body>");
  return `${page.slice(0, end)}<script>${starter(files)}</script>${page.slice(end)}`;
}

/** Every ready page of the build; all are computed before the first is written. */
export function scriptsAfterPaint(build) {
  const folder = path.join(build, "server", "app");
  const changed = readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".html"))
    .map((name) => [path.join(folder, name), readFileSync(path.join(folder, name), "utf8")])
    .map(([file, html]) => [file, withScriptsAfterPaint(html), html])
    .filter(([, after, before]) => after !== before);
  if (!changed.length) throw new Error(`no ready page with script tags in ${folder}`);
  for (const [file, html] of changed) writeFileSync(file, html);
  return changed.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`scripts-after-paint: ${scriptsAfterPaint(process.argv[2] ?? ".next")} pages`);
}
