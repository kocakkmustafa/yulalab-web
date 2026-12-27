/**
 * A page whose own files are gone is loaded again once; if that does not help, it shows a button for it (YL-DAY6).
 *
 * While the site changes to another version, a page can come from the old one and its files from the new one, which does
 * not have them. Then React never starts: the text can be read, but no menu and no button answers, or the page stands
 * there without its styles. Next itself only says something when React has started.
 *
 * After the load event this script looks for a sign: Next has not started, or the browser noted a refused file. Safari and
 * older browsers do not say how a file was answered (`responseStatus`); there a missing file cannot be told from here, also
 * not by the style element, so they always ask. A sign is not yet a fault: public/brand/page-files.js, at a fixed address,
 * looks at the files themselves and does the rest. On every other page it ends here, without a request.
 *
 * Every byte here is in the HTML of every page, and the home page with the opening on stands close to its limit: what can
 * wait stands in the other file, the word for the button in 14 languages too.
 */
export const PAGE_FILES_ADDRESS = "/brand/page-files.js";

export const PAGE_FILES_SCRIPT = `{let d=document,s=d.createElement("script");addEventListener("input",()=>{s.typed=1},!0);addEventListener("load",()=>setTimeout(()=>{if(!window.next||performance.getEntries().some(e=>!(e.responseStatus<400)&&/_next.static/.test(e.name)))s.src="${PAGE_FILES_ADDRESS}",d.head.append(s)}))}`;
