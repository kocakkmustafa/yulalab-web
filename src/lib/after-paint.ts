/**
 * YL-085: runs `task` once in a task of its own after the next frame. For questions about sizes and positions that nobody waits
 * for: after the frame the browser has the answer, before it the page is laid out for the question alone. Several of them do not
 * add up to one long piece. A page in the background gets its frame when it is looked at. Returns a cancel function.
 */
export function afterPaint(task: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => { timer = setTimeout(task); });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}
