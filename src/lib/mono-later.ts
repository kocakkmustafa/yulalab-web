/**
 * YL-041: IBM Plex Mono is asked for only after the first text is on the screen.
 *
 * It is not preloaded (WEB-008), but the first layout asked for it all the same, so 11 KB (two files in Turkish) shared
 * the slow line with what the first view needs. While `<html>` carries the attribute, globals.css names only the
 * fallback faces, which are what a visitor saw until the file arrived anyway. Where the device has one of the fonts they
 * are matched to (Courier New, Liberation Mono), nothing moves when it is taken away. A browser that cannot report the paint never gets the attribute, and without scripts nothing changes.
 *
 * Fixed text, runs in <head> before the first paint, in a script of its own. Cost: on a further full page load the
 * labels can stand in the fallback face for a moment although the file is already in the cache.
 */
export const MONO_LATER_ATTRIBUTE = "data-mono-later";
/** If no paint is reported (a page opened in the background), this long after the load event. */
export const MONO_LATER_WAIT_MS = 3_000;

export const MONO_LATER_SCRIPT = `(function(){var r=document.documentElement,a="${MONO_LATER_ATTRIBUTE}",o;function go(){r.removeAttribute(a);if(o)o.disconnect()}try{if((PerformanceObserver.supportedEntryTypes||[]).indexOf("paint")<0)return;o=new PerformanceObserver(function(l){l.getEntries().forEach(function(e){if(e.name==="first-contentful-paint")go()})});r.setAttribute(a,"");o.observe({type:"paint",buffered:true});addEventListener("load",function(){setTimeout(go,${MONO_LATER_WAIT_MS})})}catch(e){go()}})()`;
