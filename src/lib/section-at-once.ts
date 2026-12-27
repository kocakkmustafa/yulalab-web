/**
 * An address with a #name opens at its section at once.
 *
 * globals.css asks for gliding (`scroll-behavior: smooth`), and that also holds for the browser's own way to the #name of
 * a page that is just loading. In Safari's engine such a glide is cut off when the page is busy at that moment, and nothing
 * starts it again: the page then stays near its top. While the page loads the way is therefore made in one step. Two
 * frames after the load event gliding is back for the links of the page.
 *
 * Fixed text, runs in <head> before the browser looks for the section. Every byte is in the HTML of every page. Without
 * scripts nothing changes.
 */
export const SECTION_AT_ONCE_SCRIPT = `if(location.hash[1]){let s=document.documentElement.style,f=requestAnimationFrame;s.scrollBehavior="auto";addEventListener("load",()=>f(()=>f(()=>{s.scrollBehavior=""})))}`;
