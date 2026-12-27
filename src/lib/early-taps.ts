import { afterPaint } from "@/lib/after-paint";

/**
 * YL-085: a tap on plain text or picture while the home page with the 3D opening loads is answered at once.
 *
 * React listens on the document before it has taken over the page. A press that comes in that time makes it take over the
 * page and the whole opening in one piece, inside the press, so that a handler under the finger could still answer. Under a
 * finger on a title there is none, and the visitor's next frame waits for nothing. Such a press is kept from React; React takes
 * over the page in its own small steps. Links, buttons and fields keep everything they had, and so does
 * every press outside the opening (one beside the open menu closes it).
 *
 * What waits on the window for the visitor's first gesture while the event rises (the scene on a phone, which React may have
 * before the opening) is told of the press after the next frame, so that its work is not part of the press either. What listens
 * there on the way down (after-first-view.ts, which only starts a download) hears the press itself.
 *
 * The browser's own part of a press (focus, selection, scrolling, following a link) does not depend on this. It ends by
 * itself as soon as the opening is taken over (`data-experience-mounted`).
 *
 * Called from src/instrumentation-client.ts, before React begins: one press before the hold is there takes over everything.
 */
const CONTROLS = 'a[href],button,input,select,textarea,summary,label,audio,video,iframe,[role="button"],[contenteditable],[tabindex="0"]';
/** Every event of a finger or a mouse that React answers by taking over; a swipe ends in pointercancel, a long press in contextmenu. */
const PRESSES = ["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "touchstart", "touchend", "touchcancel", "click", "auxclick", "dblclick",
  "contextmenu", "dragstart", "dragend"] as const;
/** The header's open menu closes with a press beside it, also with one on the opening. */
const OPEN_MENU = '[data-site-doors-trigger][aria-expanded="true"]';

export function holdEarlyTaps(): void {
  const waiting = () => document.querySelector('[data-yula-experience][data-experience-mounted="false"]');
  // The scripts can be there before the opening is: then it is still coming.
  const coming = () => document.readyState === "loading";
  if (!waiting() && !coming()) return;
  const hold = (event: Event) => {
    const opening = waiting();
    if (!opening) {
      if (coming()) return;
      for (const press of PRESSES) window.removeEventListener(press, hold, true);
      return;
    }
    if (event.target instanceof Element && opening.contains(event.target) && !event.target.closest(CONTROLS) && !document.querySelector(OPEN_MENU)) {
      event.stopPropagation();
      // Sent to the window, it does not pass the document, where React listens.
      if (event.type === "pointerdown") afterPaint(() => window.dispatchEvent(new Event("pointerdown")));
    }
  };
  // On the window, before the document's listeners.
  for (const press of PRESSES) window.addEventListener(press, hold, { capture: true, passive: true });
}
