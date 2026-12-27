/*
 * Second half of src/lib/page-files.ts: asked for only by a page that shows a sign of missing files, and by every page in a
 * browser that does not say how its files were answered (Safari); there the files are read again, from its cache. At a fixed address,
 * so that every version of the site has it, also the one that does not have the files of the page. Pages of the version
 * before and of the version after run it: `typed` on its element keeps its name, and nothing here may lean on another
 * file. If this file is missing too, the page stays as it came.
 *
 * Only an answer of the server counts: without a connection, behind a blocker, or in a browser too old for the scripts,
 * nothing happens. A file that is gone (404, 410): the page is loaded again once. Never in a loop: a page that is itself the
 * result of a reload only shows a button. Nothing is stored for that, the browser says it (`navigation.type`). Never while
 * somebody has entered something: then, too, only the button; and also when a script or a style was refused for another
 * reason (429, 5xx), because then the next page may not come at all. The word of the button is one the site already uses
 * (`labDemos.retry`).
 *
 * Never while somebody is on the way to another page. This script often comes when the page has already begun to leave and
 * cannot know it; Safari refuses what is asked for then and reports each file as an error. So a page that shows nothing
 * missing is looked at only once it has stood for a while, and leaving ends the look. Whoever is still here later (the
 * leaving was called off), or comes Back to the page as it was, gets it from the start.
 */
(function () {
  var own = document.currentScript;
  var words = {
    tr: "Yeniden dene",
    en: "Try again",
    "es-419": "Reintentar",
    "pt-BR": "Tentar de novo",
    de: "Erneut versuchen",
    fr: "Réessayer",
    ja: "もう一度試す",
    ar: "أعد المحاولة",
    it: "Riprova",
    ko: "다시 시도",
    id: "Coba lagi",
    pl: "Spróbuj ponownie",
    hi: "फिर कोशिश करें",
    "zh-Hans": "重试",
  };
  // What the page names, not what an old browser alone would load.
  var files = [].slice.call(document.querySelectorAll('script[src^="/_next/static/"]:not([nomodule]),link[href^="/_next/static/"]'));
  var REST = 2000, STILL_HERE = 10000;
  var timer, reading, done = false;
  function reload() { location.reload(); }
  /** What the server said to the page itself, 0 if the browser does not tell. */
  function seen(address) {
    var entry = performance.getEntriesByName(address)[0];
    return entry && entry.responseStatus || 0;
  }
  /** Something is missing for all to see: Next has not started, a file was refused, a style is empty. */
  function shown() {
    return !window.next || files.some(function (file) {
      try { return seen(file.src || file.href) > 399 || file.sheet && !file.sheet.cssRules.length; } catch { return true; }
    });
  }
  function entered() {
    return own.typed || [].some.call(document.querySelectorAll("input,textarea,form select"), function (field) {
      if (field.options) return field.selectedOptions[0] !== (field.querySelector("[selected]") || field.options[0]);
      if (/^(checkbox|radio)$/.test(field.type)) return field.checked !== field.defaultChecked;
      return field.type !== "hidden" && field.value !== field.defaultValue;
    });
  }
  function look() {
    var mine = reading = new AbortController();
    Promise.all(files.map(function (file) {
      var address = file.src || file.href, before = seen(address);
      return before > 399 ? before : fetch(address, { signal: mine.signal }).then(function (answer) { return answer.status; }, function () { return 0; });
    })).then(function (answers) {
      if (mine.signal.aborted) return;
      done = answers.every(Boolean);
      decide(answers);
    });
  }
  function later(wait) {
    clearTimeout(timer);
    if (!done) timer = setTimeout(look, wait);
  }
  function leave() {
    if (reading) reading.abort();
    later(STILL_HERE);
  }
  function decide(answers) {
    var gone = answers.some(function (status) { return status === 404 || status === 410; });
    var needed = files.some(function (file, i) { return answers[i] > 399 && (file.src || file.rel === "stylesheet"); });
    if (!gone && !needed) return;
    done = true; // one answer to it, however long the next page takes
    var visit = performance.getEntriesByType("navigation")[0];
    if (gone && visit && visit.type !== "reload" && !entered()) return reload();
    if (document.documentElement.id === "__next_error__") return; // the page of Next says it, with a button of its own
    var line = document.createElement("div"), button = document.createElement("button");
    line.id = "page-files";
    line.setAttribute("role", "alert");
    line.style.cssText = "position:fixed;z-index:2147483647;bottom:0;left:0;right:0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#fff;border-top:2px solid #111;text-align:center";
    button.type = "button";
    button.textContent = words[document.documentElement.lang] || words.en;
    button.onclick = reload;
    button.style.cssText = "min-height:44px;padding:8px 20px;border:0;border-radius:22px;background:#111;color:#fff;font:16px/1.5 system-ui,sans-serif;cursor:pointer";
    line.append(button);
    document.body.append(line);
  }
  addEventListener("beforeunload", leave);
  addEventListener("pagehide", leave); // an iPhone knows only this one
  addEventListener("pageshow", function (event) { if (event.persisted) later(REST); });
  if (shown()) look();
  else later(REST);
})();
