/**
 * YL-103: anonymous speed measurement, off by default. docs/operations/field-speed.md.
 *
 * What may be measured, and the small script that measures it in the browser. The script is a fixed text like
 * THEME_BOOTSTRAP and stands right after it in an inline script of its own, written by the locale layout, so with the
 * switch off nothing of it is in the page, and no JavaScript file changes in either state. Server half: src/server/field-speed.ts.
 */
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { CHOICE_COOKIES } from "@/lib/measurement-choice";

export const FIELD_DEVICES = ["phone", "tablet", "desktop"] as const;

/**
 * The only pages that are measured, by kind. A page that is not here sends nothing, so a new page starts unmeasured.
 * Left out on purpose: every form (contact, consulting, studio, start), data request, consent, deletion, privacy,
 * terms and support. Tests compare the list with src/app.
 */
const PAGES = {
  home: "",
  products: "/projects",
  product: "/projects/[^/]+",
  lab: "/lab",
  notes: "/notes",
  note: "/notes/[^/]+",
  about: "/(?:accessibility|manifesto|operating-system|transparency|why-yula)",
} as const;
export type FieldPage = keyof typeof PAGES;
export const FIELD_PAGES = Object.keys(PAGES) as FieldPage[];

/**
 * Values are rounded UP to a coarse step in the browser and end at `max` (which then means "this or more").
 * LCP and INP in milliseconds, CLS in hundredths. The steps meet the usual limits (2500, 200, 10) exactly.
 */
export const FIELD_METRICS = {
  cls: { scale: 100, step: 1, max: 100 },
  inp: { scale: 1, step: 10, max: 2_000 },
  lcp: { scale: 1, step: 100, max: 10_000 },
} as const;
export type FieldMetric = keyof typeof FIELD_METRICS;

export function fieldSpeedEnabled(value = process.env.NEXT_PUBLIC_FIELD_SPEED_ENABLED): boolean {
  return value === "1";
}

const CONFIG = {
  choice: CHOICE_COOKIES.speed,
  metrics: FIELD_METRICS,
  prefix: `^/(?:${SUPPORTED_LOCALES.join("|")})(?=/|$)`,
  pages: Object.fromEntries(Object.entries(PAGES).map(([kind, path]) => [kind, `^${path}/?$`])),
};

/**
 * Only with the visitor's yes: asked for before anything else is read, and again before sending. A yes given on a page
 * starts with the next page load, so nothing from before it is read. The script itself stores nothing in the browser.
 * One message per page load, when the page is first hidden or left. Sent without the page address; the cookies go along,
 * because the server asks for the yes as well. A page opened in the background or prerendered is not measured. After a change
 * of page inside the site the values stay as they were, and nothing is sent from a page that is not on the list.
 * CLS counts only with an LCP: a page left before it showed anything has not been stable, it was empty.
 */
const SCRIPT = `(function(c){try{
var w=window,n=navigator,d=document;if(off())return;
var O=w.PerformanceObserver,can=O&&O.supportedEntryTypes||[],start=location.pathname,
left,done,lcp,cls,sum,first,last,count=0,slow={},seen=[];
function off(){var a=d.cookie.split(/; */);return n.globalPrivacyControl||/^(1|yes)$/.test(n.doNotTrack||w.doNotTrack||"")||a.indexOf(c.choice+"=no")>=0||a.indexOf(c.choice+"=yes")===-1}
function kind(p){p=p.replace(new RegExp(c.prefix),"");for(var k in c.pages)if(new RegExp(c.pages[k]).test(p))return k}
function tap(e){var i=e.interactionId;if(i)slow[i]=Math.max(slow[i]||0,e.duration)}
var read={"largest-contentful-paint":function(e){lcp=e.startTime},"layout-shift":function(e){var t=e.startTime;if(e.hadRecentInput)return;
if(!(t-last<1000&&t-first<5000)){sum=0;first=t}last=t;sum+=e.value;cls=Math.max(cls,sum)},event:tap,"first-input":tap};
function take(k,list){if(location.pathname!==start)left=1;if(left)return;list.forEach(read[k]);count=w.performance.interactionCount||0}
function end(){if(done)return;done=1;seen.forEach(function(s){take(s.k,s.o.takeRecords());s.o.disconnect()});
if(off()||!kind(location.pathname))return;
var v=Object.keys(slow).map(function(i){return slow[i]}).sort(function(a,b){return b-a}),any,
b={v:1,release:c.release,page:page,device:w.matchMedia("(pointer:coarse)").matches?Math.min(screen.width,screen.height)<600?"phone":"tablet":"desktop"},
got={lcp:lcp,cls:lcp>=0?cls:void 0,inp:v[Math.min(v.length-1,Math.floor(count/50))]};
for(var m in got)if(got[m]>=0){var g=c.metrics[m];any=1;b[m]=Math.min(g.max,Math.ceil(got[m]*g.scale/g.step-1e-6)*g.step)}
if(any)fetch("/api/field-speed",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b),keepalive:true,credentials:"same-origin",referrerPolicy:"origin",cache:"no-store"}).catch(function(){})}
var page=kind(start);if(!page||d.prerendering||d.visibilityState!=="visible")return;
if(can.indexOf("layout-shift")>=0)cls=0;
Object.keys(read).forEach(function(k){if(can.indexOf(k)<0)return;var o=new O(function(l){take(k,l.getEntries())});
o.observe({type:k,buffered:true,durationThreshold:40});seen.push({k:k,o:o})});
d.addEventListener("visibilitychange",function(){if(d.visibilityState==="hidden")end()});w.addEventListener("pagehide",end)
}catch(e){}})`;

/** "" unless the switch is exactly "1" and the build knows its version: a value without a version says nothing. */
export function fieldSpeedScript(
  enabled = process.env.NEXT_PUBLIC_FIELD_SPEED_ENABLED,
  release = process.env.YULA_BUILD_SHA ?? "",
): string {
  if (!fieldSpeedEnabled(enabled) || !/^[0-9a-f]{40}$/.test(release)) return "";
  return `;${SCRIPT}(${JSON.stringify({ ...CONFIG, release })});`;
}
