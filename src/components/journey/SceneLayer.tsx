"use client";

import { useEffect, useRef, type CSSProperties } from "react";

/** One line of the floor passes per this many pixels of scroll. */
const STEP = 320;
const DEPTH = 14;
const SIDE = 12;
/** Faint on purpose: text stands over these lines. */
const INK_ALPHA = 0.1;
const BRAND_ALPHA = 0.16;

/** How far a row stands in the middle of the window: 1 in the middle, 0 from one row height away. */
export const middleOf = (top: number, height: number, windowHeight: number): number =>
  height > 0 ? Math.max(0, 1 - Math.abs(top + height / 2 - windowHeight / 2) / height) : 0;

/** `contain`: whatever is drawn in here can neither move the page nor make it longer. It is no scroll box, so the canvas still sticks. */
const wrap: CSSProperties = { position: "absolute", inset: 0, contain: "layout paint", zIndex: -1, pointerEvents: "none", maskImage: "linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent)" };
const stage: CSSProperties = { position: "sticky", top: 0, display: "block", width: "100%", height: "100vh", color: "rgb(var(--yula-ink-300))", maskImage: "linear-gradient(#000, transparent 42%, transparent 58%, #000)" };

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, scrolled: number) {
  const shift = (((scrolled / STEP) % 1) + 1) % 1;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (let i = -SIDE; i <= SIDE; i++) {
      const x = (i * w) / 10;
      ctx.moveTo(w / 2 + x / DEPTH, h / 2 + (side * h) / 2 / DEPTH);
      ctx.lineTo(w / 2 + x, h / 2 + (side * h) / 2);
    }
    for (let n = 2; n <= DEPTH; n++) {
      const y = h / 2 + (side * h) / 2 / (n - shift);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
  }
  ctx.stroke();
}

/**
 * YL-106: a room of thin lines behind the list; it moves only while the visitor scrolls and takes the colour of the
 * product in the middle. Drawn on scroll, never in a loop of its own. It has no words, no targets and no height, so the
 * way to a product is the same with it and without it.
 */
export function SceneLayer() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-journey-row]")];
    let frame = 0;
    const draw = () => {
      frame = 0;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.round(w * scale);
      const height = Math.round(h * scale);
      // A new size takes new memory, so only when it has changed.
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;
      const passes: [string, number][] = [[getComputedStyle(canvas).color, INK_ALPHA]];
      for (const row of rows) {
        const box = row.getBoundingClientRect();
        const near = middleOf(box.top, box.height, window.innerHeight);
        if (near > 0) passes.push([getComputedStyle(row).getPropertyValue("--brand-fg").trim(), near * BRAND_ALPHA]);
      }
      for (const [colour, alpha] of passes) {
        ctx.strokeStyle = colour;
        ctx.globalAlpha = alpha;
        drawGrid(ctx, w, h, window.scrollY);
      }
    };
    const ask = () => { frame ||= requestAnimationFrame(draw); };
    const theme = new MutationObserver(ask);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    ask();
    return () => {
      cancelAnimationFrame(frame);
      theme.disconnect();
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
    };
  }, []);
  return (
    <div aria-hidden="true" data-journey-scene="" style={wrap}>
      <canvas ref={ref} style={stage} />
    </div>
  );
}
