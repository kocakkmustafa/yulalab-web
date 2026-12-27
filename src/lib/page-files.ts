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
 * Fixed text, runs in <head>, in a script of its own; the word for the button stands on its element.
 */
export const PAGE_FILES_ADDRESS = "/brand/page-files.js";

export const PAGE_FILES_SCRIPT = `(function(){try{
var d=document,s=d.createElement("script"),at='^="/_next/static/"]';
s.word=d.currentScript.dataset.word;
s.files=[].slice.call(d.querySelectorAll("script[src"+at+":not([nomodule]),link[href"+at));
addEventListener("input",function(){s.typed=true},true);
addEventListener("load",function(){setTimeout(function(){
if(!window.next||d.documentElement.id==="__next_error__"||s.files.some(function(f){var seen=performance.getEntriesByName(f.src||f.href)[0];return f.rel==="stylesheet"&&!f.sheet||seen&&seen.responseStatus>399})){s.src="${PAGE_FILES_ADDRESS}";d.head.append(s)}
},0)})
}catch(e){}})()`;
