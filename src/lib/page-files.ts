/**
 * A page whose own files are gone is loaded again once; if that does not help, it shows a button for it (YL-DAY6).
 *
 * While the site changes to another version, a page can come from the old one and its files from the new one, which does
 * not have them. Then React never starts: the text can be read, but no menu and no button answers, or the page stands
 * there without its styles. Next itself only says something when React has started.
 *
 * After the load event this script looks for a sign: Next has not started, a style file is not there, the browser noted a
 * refused file, or Next shows its own error page. On every other page it ends there, without a request. A sign is not yet
 * a fault (a blocker, an old browser): then nothing is loaded again as long as the files are there. With a sign it
 * asks for public/brand/page-files.js, which does the rest: that half stands at a fixed address, so every page stays small.
 *
 * Every byte here is in the HTML of every page, and the home page with the opening on stands close to its limit: what can
 * wait stands in the other file, the word for the button in 14 languages too.
 */
export const PAGE_FILES_ADDRESS = "/brand/page-files.js";

export const PAGE_FILES_SCRIPT = `(function(d,s){try{s=d.createElement("script");
addEventListener("input",function(){s.typed=1},true);
addEventListener("load",function(){setTimeout(function(){
if(!window.next||d.documentElement.id||[].some.call(d.querySelectorAll("link[rel=stylesheet]"),function(f){return !f.sheet})||performance.getEntriesByType("resource").some(function(r){return r.responseStatus>399&&/_next.static/.test(r.name)})){s.src="${PAGE_FILES_ADDRESS}";d.head.append(s)}
})})}catch(e){}})(document)`;
