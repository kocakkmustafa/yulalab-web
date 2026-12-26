/**
 * YL-085: a tap on plain text or picture while the home page with the 3D opening loads is answered at once.
 *
 * React listens on the document before it has taken over the page. A press that comes in that time makes it take over the
 * whole opening in one piece, inside the press (150 to 300 ms on a slowed phone processor), so that a handler under the finger
 * could still answer. Under a finger on a title there is none, and the visitor's next frame waits for nothing. Such a press is
 * kept from React; React takes over the page in its own small steps. Links, buttons and fields keep everything they had, and
 * so does every press outside the opening (one beside the open menu closes it).
 *
 * What listens on the window itself for the visitor's first gesture (the scene on a phone, which React may have before the
 * opening) is told of the press after the next frame, so that its work is not part of the press either.
 *
 * The browser's own part of a press (focus, selection, scrolling, following a link) does not depend on this. It ends by
 * itself as soon as the opening is taken over (`data-experience-mounted`).
 *
 * Called while the browser file is read, not in an effect: the page cannot be taken over before that file is there.
 */
const CONTROLS = 'a[href],button,input,select,textarea,summary,label,audio,video,iframe,[role="button"],[contenteditable],[tabindex="0"]';
const PRESSES = ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click"] as const;

export function holdEarlyTaps(): void {
  const waiting = () => document.querySelector('[data-yula-experience][data-experience-mounted="false"]');
  // Not the first page of the visit: React has the page already.
  if (!waiting()) return;
  const hold = (event: Event) => {
    const opening = waiting();
    if (!opening) {
      for (const press of PRESSES) window.removeEventListener(press, hold, true);
      return;
    }
    if (event.target instanceof Element && opening.contains(event.target) && !event.target.closest(CONTROLS)) {
      event.stopPropagation();
      // Sent to the window, it does not pass the document, where React listens.
      if (event.type === "pointerdown") requestAnimationFrame(() => setTimeout(() => window.dispatchEvent(new Event("pointerdown"))));
    }
  };
  // On the window, before the document's listeners.
  for (const press of PRESSES) window.addEventListener(press, hold, { capture: true, passive: true });
}
