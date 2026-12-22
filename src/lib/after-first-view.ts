/** Longest wait for a quiet moment once the page has loaded. */
export const IDLE_TIMEOUT_MS = 2_000;

const INPUTS = ["pointerdown", "pointermove", "touchstart", "wheel", "keydown"] as const;

/**
 * YL-041b: runs `task` once, when the first view is done: the page has loaded and the browser is idle, or the
 * visitor acts first (then at once, so what an action needs is on its way). Returns a cancel function.
 */
export function afterFirstView(task: () => void, win: Window = window): () => void {
  let idle: number | undefined;
  let timer: number | undefined;

  const stop = () => {
    for (const type of INPUTS) win.removeEventListener(type, run, true);
    win.removeEventListener("load", wait);
    if (idle !== undefined) win.cancelIdleCallback(idle);
    if (timer !== undefined) win.clearTimeout(timer);
    idle = timer = undefined;
  };
  function run() {
    stop();
    task();
  }
  function wait() {
    // Safari has no requestIdleCallback.
    if (typeof win.requestIdleCallback === "function") idle = win.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    else timer = win.setTimeout(run, 200);
  }

  for (const type of INPUTS) win.addEventListener(type, run, { capture: true, passive: true });
  if (win.document.readyState === "complete") wait();
  else win.addEventListener("load", wait, { once: true });
  return stop;
}
