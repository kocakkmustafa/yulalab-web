import { afterPaint } from "@/lib/after-paint";

/**
 * YL-085: a tap while the home page with the 3D opening loads is answered at once, on plain text, a link or the menu.
 *
 * React listens on the document before it has taken over the page. A press that comes in that time makes it take over the
 * page and the whole opening in one piece, inside the press, so that a handler under the finger could still answer. Under a
 * finger on a title there is none, and the visitor's next frame waits for nothing. Such a press is kept from React; React takes
 * over the page in its own small steps.
 *
 * What the browser answers by itself is kept from React too: it opens the menu without React. A plain click on a link waits for
 * the next frame; then React takes over the opening and gets the click, once, so that the link does all it does later; to
 * another page the browser goes itself, as before React is there. When
 * React draws the opening anew while a mouse button is down on a link, the browser makes no click of it: the link that stands
 * in its place gets one; so does a finger where the browser makes no click of it (a swipe or a long press is none). A click with a modifier key or the middle button is the browser's (a new tab, at once); what counts
 * the clicks hears of it afterwards. Enter on a link is such a click too: taken over inside the key, the link would be gone
 * before the browser follows it. Buttons, fields and lists keep everything they had, and so do all other keys, a link that
 * always opens elsewhere and every press outside the opening (one beside the open menu closes it).
 *
 * What waits on the window for the visitor's first gesture while the event rises (the scene on a phone, which React may have
 * before the opening) is told of the press after the next frame, so that its work is not part of the press either. What listens
 * there on the way down (after-first-view.ts, which only starts a download) hears the press itself.
 *
 * The browser's own part of a press (focus, selection, scrolling, following a link) does not depend on this. As soon as the
 * opening is taken over (`data-experience-mounted`) nothing is held any more; the next press takes the listeners away.
 *
 * Called from src/instrumentation-client.ts, before React begins: one press before the hold is there takes over everything.
 */
const LINK = 'a[href]:not([target],[download],[href^="mailto:"])';
const BY_BROWSER = `${LINK},summary`;
const CONTROLS = 'a[href],button,input,select,textarea,summary,label,audio,video,iframe,[role="button"],[contenteditable],[tabindex="0"]';
/** Every event of a finger or a mouse that React answers by taking over, and of a key (only Enter on a link is held); a swipe ends in pointercancel, a long press in contextmenu. */
const PRESSES = ["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "touchstart", "touchend", "touchcancel", "click", "auxclick", "dblclick",
  "contextmenu", "dragstart", "dragend", "keydown", "keypress"] as const;
/** The header's open menu closes with a press beside it, also with one on the opening. */
const OPEN_MENU = '[data-site-doors-trigger][aria-expanded="true"]';

const FIRST_VIEW = '[data-experience-stage="hero"],#experience-hero';
/** Which of the opening's parts a link is in; one that is gone still knows it, it was taken away together with its part. */
const part = (link: HTMLAnchorElement) => (link.closest(FIRST_VIEW) ? "first view" : link.closest("header") ? "header" : "rest");

/** The link itself, or the one that stands in its place since React has drawn the opening anew. Two can have the same address: the one in the same part, else the first view's. */
function standing(link: HTMLAnchorElement): HTMLAnchorElement | undefined {
  if (link.isConnected) return link;
  const same = [...document.querySelectorAll<HTMLAnchorElement>("[data-yula-experience] a[href]")].filter((other) => other.getAttribute("href") === link.getAttribute("href"));
  return same.find((other) => part(other) === part(link)) ?? same.find((other) => part(other) === "first view") ?? same[0];
}

/** The browser opens it elsewhere: a new tab or window, a download. */
const elsewhere = (event: MouseEvent) => event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

function click(link: HTMLAnchorElement, like: MouseEvent, detail: number): void {
  const { view, button, metaKey, ctrlKey, shiftKey, altKey, clientX, clientY, screenX, screenY } = like;
  link.dispatchEvent(new MouseEvent(button === 1 ? "auxclick" : "click", {
    bubbles: true, cancelable: true, composed: true, view, detail, button, metaKey, ctrlKey, shiftKey, altKey, clientX, clientY, screenX, screenY,
  }));
}

const leaves = ({ origin, pathname, search }: HTMLAnchorElement) => origin + pathname + search !== window.location.origin + window.location.pathname + window.location.search;

/** Gives React the opening, then the click it has not heard yet. */
function deliver(link: HTMLAnchorElement, held: MouseEvent): void {
  // An event nobody here listens for; React answers it by taking over what is under it.
  if (link.isConnected) link.dispatchEvent(new Event("pointerup", { bubbles: true }));
  const now = standing(link);
  // Within this page the click does everything itself.
  if (now && !elsewhere(held) && !leaves(now)) { click(now, held, held.detail); return; }
  // This one is only to be heard. The browser has opened the new tab already; and to another page it goes itself, below: the
  // router would wait until the scene, which starts now, leaves it time (seconds on a slow phone). A link that takes its own
  // click back could not do so here; the opening has none that leads to another page.
  const once = (event: Event) => event.preventDefault();
  for (const type of ["click", "auxclick"]) window.addEventListener(type, once, true);
  try { if (now) click(now, held, held.detail); } finally {
    for (const type of ["click", "auxclick"]) window.removeEventListener(type, once, true);
  }
  if (!elsewhere(held)) window.location.assign(link.href);
}

/**
 * The mouse button went down on a link that is gone, and up on the one in its place. The click is made inside the release, as
 * the browser's own would be: only there does the browser take it as the visitor's, and opens a new tab behind this one.
 */
function release(link: HTMLAnchorElement, up: MouseEvent): void {
  const over = standing(link);
  if (up.button > 1 || !over || !(up.target instanceof Node) || !over.contains(up.target)) return;
  window.addEventListener("mouseup", () => {
    const now = standing(over);
    if (!now) return;
    // No browser opens a tab for a made click of the middle button; for one with the key for a new tab (Mac: Command, else Control) it does.
    if (up.button === 1) click(now, new MouseEvent("click", { view: up.view, metaKey: true, ctrlKey: true, clientX: up.clientX, clientY: up.clientY, screenX: up.screenX, screenY: up.screenY }), 1);
    else click(now, up, 1);
    // Should a browser make a click of it after all, that one comes before the next frame and would be the second.
    const second = (event: Event) => {
      if (!(event.target instanceof Node) || !now.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["click", "auxclick"]) window.addEventListener(type, second, true);
    afterPaint(() => { for (const type of ["click", "auxclick"]) window.removeEventListener(type, second, true); });
  }, { capture: true, once: true });
}

/** A finger that moved further than this has swiped, not pressed. */
const SLOP = 10;
/** How long the browser's own click of a released finger is waited for. */
const OWN_CLICK_MS = 300;

/**
 * A finger went down on a link. When React has drawn the opening anew by the time it is lifted, some browsers make no click
 * of it. The release is then heard on the link itself, which gets its events also when it is gone, and on the window. The
 * browser's own click is waited for; only without one the link that stands in its place gets one. Returns what forgets the press.
 */
function tap(link: HTMLAnchorElement, down: PointerEvent): () => void {
  const listeners = new AbortController();
  let timer: number | undefined;
  const forget = () => {
    listeners.abort();
    window.clearTimeout(timer);
  };
  const lifted = (event: Event) => {
    if (timer !== undefined || (event instanceof PointerEvent && event.pointerId !== down.pointerId)) return;
    if (event.type === "pointercancel" || event.type === "touchcancel" || event.type === "contextmenu") { forget(); return; }
    // The link still stands: the press is the browser's, and nothing is done here.
    if (link.isConnected) { forget(); return; }
    const at = window.TouchEvent && event instanceof TouchEvent ? event.changedTouches[0] : (event as PointerEvent);
    const now = standing(link);
    if (!now || Math.hypot(at.clientX - down.clientX, at.clientY - down.clientY) > SLOP) { forget(); return; }
    // The release went to the link that is gone, or to what is under the finger now.
    const under = event.target === link ? document.elementFromPoint(at.clientX, at.clientY) : event.target;
    if (!(under instanceof Node) || !now.contains(under)) { forget(); return; }
    const { clientX, clientY, screenX, screenY } = at;
    timer = window.setTimeout(() => {
      forget();
      const last = standing(now);
      if (!last) return;
      click(last, new MouseEvent("click", { view: window, clientX, clientY, screenX, screenY }), 1);
      // Should the browser's click come after all, it would be the second.
      const late = (event: Event) => {
        if (!event.isTrusted || !(event.target instanceof Node) || !last.contains(event.target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      window.addEventListener("click", late, true);
      window.setTimeout(() => window.removeEventListener("click", late, true), OWN_CLICK_MS);
    }, OWN_CLICK_MS);
  };
  const options = { capture: true, passive: true, signal: listeners.signal } as const;
  for (const type of ["pointerup", "touchend", "pointercancel", "touchcancel", "contextmenu"]) {
    link.addEventListener(type, lifted, options);
    window.addEventListener(type, lifted, options);
  }
  // The browser's own click of this press: there is nothing left to do.
  window.addEventListener("click", (event) => {
    if (event.isTrusted) forget();
  }, options);
  return forget;
}

export function holdEarlyTaps(): void {
  const waiting = () => document.querySelector('[data-yula-experience][data-experience-mounted="false"]');
  // The scripts can be there before the opening is: then it is still coming.
  const coming = () => document.readyState === "loading";
  if (!waiting() && !coming()) return;
  let delivering = false;
  let pressed: HTMLAnchorElement | undefined;
  let forget: (() => void) | undefined;
  const hold = (event: Event) => {
    // Our own events: the held click, and what the window is told below.
    if (delivering || !(event.target instanceof Node)) return;
    if (event.type === "pointerdown") {
      pressed = undefined;
      forget?.();
    }
    const opening = waiting();
    if (!opening) {
      if (coming() && !document.querySelector("[data-yula-experience]")) return;
      if (event.type === "pointerup" && pressed && !pressed.isConnected) release(pressed, event as MouseEvent);
      for (const press of PRESSES) window.removeEventListener(press, hold, true);
      return;
    }
    if (!(event.target instanceof Element) || !opening.contains(event.target) || document.querySelector(OPEN_MENU)) return;
    const control = event.target.closest(CONTROLS);
    if (event instanceof KeyboardEvent && !(event.key === "Enter" && control?.matches(LINK))) return;
    // Held down, the key repeats, and each time the browser would follow the link once more.
    if (event instanceof KeyboardEvent && event.repeat) event.preventDefault();
    if (!control || control.matches(BY_BROWSER)) {
      const link = control instanceof HTMLAnchorElement && event instanceof MouseEvent;
      if (link && event.type === "pointerdown") {
        if ((event as PointerEvent).pointerType === "mouse") pressed = control;
        else forget = tap(control, event as PointerEvent);
      }
      if (link && (event.type === "click" || (event.type === "auxclick" && event.button === 1))) {
        if (!elsewhere(event)) event.preventDefault();
        afterPaint(() => {
          delivering = true;
          try { deliver(control, event); } finally { delivering = false; }
        });
      }
      event.stopPropagation();
      // Sent to the window, it does not pass the document, where React listens.
      if (event.type === "pointerdown") afterPaint(() => window.dispatchEvent(new Event("pointerdown")));
    }
  };
  // On the window, before the document's listeners.
  for (const press of PRESSES) window.addEventListener(press, hold, { capture: true, passive: press !== "click" && press !== "keydown" });
}
