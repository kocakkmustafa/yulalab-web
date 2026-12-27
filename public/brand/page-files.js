/*
 * Second half of src/lib/page-files.ts: asked for only by a page that shows a sign of missing files. At a fixed address,
 * so that every version of the site has it, also the one that does not have the files of the page. Pages of the version
 * before and of the version after run it: `files`, `word` and `typed` on its element keep their names, and nothing here
 * may lean on another file. If this file is missing too, the page stays as it came.
 *
 * Only a refusal by the server counts (4xx, 5xx): without a connection, behind a blocker, or in a browser too old for the
 * scripts, nothing happens. Then the page is loaded again once. Never in a loop: a page that is itself the result of a
 * reload only shows a button. Nothing is stored for that, the browser says it (`navigation.type`). Never while somebody
 * has entered something: then, too, only the button. Its word is one the site already uses (`labDemos.retry`).
 */
(function () {
  var own = document.currentScript;
  function reload() { location.reload(); }
  function refused(address) {
    var seen = performance.getEntriesByName(address)[0];
    return !!seen && seen.responseStatus > 399;
  }
  function entered() {
    return own.typed || [].some.call(document.querySelectorAll("input,textarea"), function (field) {
      if (/^(checkbox|radio)$/.test(field.type)) return field.checked !== field.defaultChecked;
      return field.type !== "hidden" && field.value !== field.defaultValue;
    });
  }
  Promise.all(own.files.map(function (file) {
    var address = file.src || file.href;
    return refused(address) || fetch(address).then(function (answer) { return !answer.ok; }, function () { return false; });
  })).then(function (gone) {
    if (gone.indexOf(true) < 0) return;
    var visit = performance.getEntriesByType("navigation")[0];
    if (visit && visit.type !== "reload" && !entered()) return reload();
    if (document.documentElement.id === "__next_error__") return; // the page of Next says it, with a button of its own
    var line = document.createElement("div"), button = document.createElement("button");
    line.id = "page-files";
    line.setAttribute("role", "alert");
    line.style.cssText = "position:fixed;z-index:2147483647;bottom:0;left:0;right:0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#fff;border-top:2px solid #111;text-align:center";
    button.type = "button";
    button.textContent = own.word;
    button.onclick = reload;
    button.style.cssText = "min-height:44px;padding:8px 20px;border:0;border-radius:22px;background:#111;color:#fff;font:16px/1.5 system-ui,sans-serif;cursor:pointer";
    line.append(button);
    document.body.append(line);
  });
})();
