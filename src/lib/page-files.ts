/**
 * A page whose own files are gone is loaded again once; if that does not help, it says so (YL-DAY6).
 *
 * While the site changes to another version, a page can come from the old one and its files from the new one, which does
 * not have them. Then React never starts: the text can be read, but no menu and no button answers, or the page stands
 * there without its styles. Next itself only says something when React has started.
 *
 * After the load event the script looks for a sign: Next has not started, a style file is not there, the browser noted a
 * refused file, or Next shows its own error page. On every other page it ends there, without a request. With a sign it asks
 * for the files the page names. Only a refusal by the server counts (4xx, 5xx): without a connection, behind a blocker, or in
 * a browser too old for the scripts, nothing happens.
 *
 * Never in a loop: a page that is itself the result of a reload only shows the line. Nothing is stored for that, the
 * browser says it (`navigation.type`). Never while somebody has entered something: then, too, only the line.
 *
 * Fixed text, runs in <head>, in a script of its own; the words stand on its element (src/data/page-files-texts.ts).
 */
export const PAGE_FILES_ID = "page-files";

export const PAGE_FILES_SCRIPT = `(function(){try{
var d=document,p=performance,words=d.currentScript.dataset,typed=false,at='="/_next/static/"]',
files=[].slice.call(d.querySelectorAll("script[src^"+at+":not([nomodule]),link[href^"+at)).map(function(f){return{f:f,u:f.src||f.href}});
addEventListener("input",function(){typed=true},true);
function reload(){location.reload()}
function refused(x){var seen=p.getEntriesByName(x.u)[0];return !!seen&&seen.responseStatus>399}
function failed(){return d.documentElement.id==="__next_error__"}
function entered(){return typed||[].some.call(d.querySelectorAll("input,textarea"),function(f){return /^(checkbox|radio)$/.test(f.type)?f.checked!==f.defaultChecked:f.type!=="hidden"&&f.value!==f.defaultValue})}
addEventListener("load",function(){setTimeout(function(){
if(window.next&&!failed()&&!files.some(function(x){return x.f.rel==="stylesheet"&&!x.f.sheet||refused(x)}))return;
Promise.all(files.map(function(x){return refused(x)||fetch(x.u).then(function(r){return !r.ok},function(){return false})})).then(function(gone){
if(gone.indexOf(true)<0)return;
var visit=p.getEntriesByType("navigation")[0];
if(visit&&visit.type!=="reload"&&!entered())return reload();
if(failed())return;
var line=d.createElement("div"),button=d.createElement("button");
line.id="${PAGE_FILES_ID}";line.setAttribute("role","alert");
line.style.cssText="position:fixed;z-index:2147483647;bottom:0;left:0;right:0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#fff;color:#111;border-top:2px solid #111;font:16px/1.5 system-ui,sans-serif;text-align:center";
button.type="button";button.textContent=words.reload;button.onclick=reload;
button.style.cssText="margin:4px 12px;min-height:44px;padding:8px 20px;border:0;border-radius:22px;background:#111;color:#fff;font:inherit;cursor:pointer";
line.append(words.text+" ",button);d.body.append(line)
})},0)})
}catch(e){}})()`;
