/**
 * The menu button of the header, pressed while the page loads (home page without the 3D opening, and every page of that build).
 *
 * A press that comes before React has taken over the page makes it do so in one piece, inside the press, and the menu opens only
 * after that. The browser can open the drawer by itself: until the header says it is ready, the press is kept from React, the
 * dialog is opened here, as the header would draw it, and React takes over the page in its own small steps. The header then finds
 * the drawer open and carries on from there (src/components/layout/Header.tsx).
 *
 * Called from src/instrumentation-client.ts, before React begins.
 */
export const MENU_CLASSES = {
  dialog: { open: "pointer-events-auto opacity-100", closed: "pointer-events-none opacity-0" },
  panel: { open: "translate-x-0", closed: "translate-x-full" },
};
/** On the menu button once React answers it. */
export const MENU_READY = "data-menu-ready";

const BUTTON = "button[data-menu-button]";
const DRAWER = "dialog[data-site-mobile-drawer]";
/** What closes the drawer by a press: its button and the shade beside it (Escape too). React would not hear an early one. */
const OPEN_DRAWER = `${DRAWER}[open]`;
const CLOSERS = `${OPEN_DRAWER} :is(.mm-close, .mm-overlay)`;
/** Each of these, heard by React before it has the page, makes it take over at once; a focus is one too. */
const EVENTS = ["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "touchstart", "touchend", "touchcancel", "click", "dblclick",
  "contextmenu", "keydown", "keypress", "keyup", "focusin", "focusout", "cancel"] as const;

function draw(button: Element, dialog: HTMLDialogElement, open: boolean): void {
  const panel = dialog.querySelector("[data-site-mobile-panel]");
  const swap = (element: Element, classes: { open: string; closed: string }) => {
    element.classList.remove(...(open ? classes.closed : classes.open).split(" "));
    element.classList.add(...(open ? classes.open : classes.closed).split(" "));
  };
  swap(dialog, MENU_CLASSES.dialog);
  if (panel) swap(panel, MENU_CLASSES.panel);
  panel?.setAttribute("data-open", String(open));
  dialog.toggleAttribute("inert", !open);
  dialog.setAttribute("aria-hidden", String(!open));
  button.setAttribute("aria-expanded", String(open));
}

export function holdEarlyMenu(): void {
  let busy = false;
  // What opening or closing the drawer itself sets off, the focus moving, React must not hear either.
  const quietly = (act: () => void) => {
    busy = true;
    try {
      act();
    } finally {
      busy = false;
    }
  };
  const hold = (event: Event) => {
    if (busy) { event.stopPropagation(); return; }
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(BUTTON) : null;
    if (document.querySelector(`${BUTTON}[${MENU_READY}]`)) {
      for (const type of EVENTS) window.removeEventListener(type, hold, true);
      return;
    }
    // The browser asks the drawer to close by itself, as a phone's back gesture does. React may have the drawer before the header is
    // ready: it would refuse the request and then have nothing to close. Kept from it, the drawer closes.
    if (event.type === "cancel") {
      if (event.target instanceof Element && event.target.matches(DRAWER)) event.stopPropagation();
      return;
    }
    const closer = event.target instanceof Element ? event.target.closest(CLOSERS) : null;
    const escape = event.type === "keydown" && (event as KeyboardEvent).key === "Escape";
    const drawer = closer ? closer.closest("dialog") : escape ? document.querySelector<HTMLDialogElement>(OPEN_DRAWER) : null;
    if (drawer) {
      event.stopPropagation();
      if (escape) event.preventDefault();
      if (escape || event.type === "click") quietly(() => drawer.close());
      return;
    }
    if (!button) return;
    const dialog = document.getElementById(button.getAttribute("aria-controls") ?? "");
    if (!(dialog instanceof HTMLDialogElement) || typeof dialog.showModal !== "function") return;
    event.stopPropagation();
    if (event.type !== "click" || dialog.open) return;
    quietly(() => {
      // Safari does not focus a button that is tapped; the closing menu gives the focus back to what had it.
      button.focus();
      draw(button, dialog, true);
      dialog.showModal();
      dialog.querySelector<HTMLElement>(".mm-close")?.focus();
    });
    // Closed (here, or by the browser alone) before React is there: draw it closed again. The event itself can bring React in first,
    // and React does not rewrite what already stands in the page.
    dialog.addEventListener("close", () => {
      if (!dialog.open) draw(button, dialog, false);
    }, { once: true });
  };
  for (const type of EVENTS) window.addEventListener(type, hold, true);
}
