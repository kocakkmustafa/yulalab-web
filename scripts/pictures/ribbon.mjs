/** One band of light that carries the seven products: fine threads added on top of each other, then the real app icons as tiles. */
import { hex, lerp, mix, ramp, smooth } from "./pixels.mjs";

export const width = 1600;
export const height = 900;

const TAU = Math.PI * 2;
const HUES = [
  [0, hex("#38d6ff")],
  [0.34, hex("#7a5cff")],
  [0.68, hex("#ff5cc6")],
  [1, hex("#ffb45c")],
];
const THREADS = 460;
const SAMPLES = 5200;

/** Centre line, half width and turn of the band at `t` (0 left, 1 right). */
function band(t) {
  const y = 466 + Math.sin(t * TAU * 1.02 - 0.25) * 112 + Math.sin(t * TAU * 2.1 + 0.8) * 22;
  return { x: lerp(-60, width + 60, t), y, half: 104 + 26 * Math.sin(t * TAU * 1.5 + 0.4), turn: t * Math.PI * 3.1 + 0.55 };
}

export function draw() {
  const light = new Float32Array(width * height * 3);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const d = Math.hypot((col - width / 2) / width, ((row - height / 2) / height) * 0.8);
      const c = mix(hex("#12101f"), hex("#050508"), smooth(0.05, 0.62, d));
      light.set(c, (row * width + col) * 3);
    }
  }
  const add = (x, y, c, a) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    for (const [ox, oy, w] of [[0, 0, (1 - x + xi) * (1 - y + yi)], [1, 0, (x - xi) * (1 - y + yi)], [0, 1, (1 - x + xi) * (y - yi)], [1, 1, (x - xi) * (y - yi)]]) {
      const qx = xi + ox;
      const qy = yi + oy;
      if (qx < 0 || qy < 0 || qx >= width || qy >= height) continue;
      const i = (qy * width + qx) * 3;
      for (let k = 0; k < 3; k += 1) light[i + k] += c[k] * a * w;
    }
  };
  for (let s = 0; s < THREADS; s += 1) {
    const across = (s / (THREADS - 1)) * 2 - 1;
    const edge = 0.35 + 0.65 * Math.abs(across) ** 6 * 2.4;
    for (let n = 0; n < SAMPLES; n += 1) {
      const t = n / (SAMPLES - 1);
      const b = band(t);
      const open = Math.cos(b.turn + across * 0.55);
      const bow = Math.sin(b.turn) * (1 - across * across) * 34;
      const y = b.y + across * b.half * open + bow;
      const facing = 0.3 + 0.7 * Math.abs(Math.sin(b.turn + across * 0.9)) ** 3;
      const colour = ramp(HUES, Math.min(1, Math.max(0, t * 0.86 + 0.07 + across * 0.08)));
      add(b.x + across * 16 * Math.sin(b.turn), y, mix(colour, [1, 1, 1], 0.2 * facing), 0.046 * edge * facing);
    }
  }
  const halo = soften(light, 26);
  for (let i = 0; i < light.length; i += 1) light[i] = 1 - Math.exp(-(light[i] + halo[i] * 0.55) * 1.3);
  return light;
}

/** Three box passes in both directions, close to a Gaussian: the glow around the band. */
function soften(source, radius) {
  let from = Float32Array.from(source);
  let to = new Float32Array(source.length);
  const run = (count, length, start, step) => {
    for (let line = 0; line < count; line += 1) {
      for (let k = 0; k < 3; k += 1) {
        const at = (i) => start(line) + Math.min(length - 1, Math.max(0, i)) * step + k;
        let sum = 0;
        for (let i = -radius; i <= radius; i += 1) sum += from[at(i)];
        for (let i = 0; i < length; i += 1) {
          to[at(i)] = sum / (radius * 2 + 1);
          sum += from[at(i + radius + 1)] - from[at(i - radius)];
        }
      }
    }
    [from, to] = [to, from];
  };
  for (let pass = 0; pass < 3; pass += 1) {
    run(height, width, (line) => line * width * 3, 3);
    run(width, height, (line) => line * 3, width * 3);
  }
  return from;
}

/** Tile centre, edge length and turn in degrees. Order of the page: the three products first. */
export const TILES = [
  { product: "lifeos", x: 236, y: 226, size: 206, turn: -4 },
  { product: "braavolabs", x: 770, y: 214, size: 206, turn: 2 },
  { product: "ostinato", x: 1368, y: 186, size: 206, turn: 4 },
  { product: "gravita", x: 180, y: 676, size: 150, turn: 3 },
  { product: "lissom", x: 560, y: 724, size: 150, turn: -3 },
  { product: "jablab", x: 1010, y: 716, size: 150, turn: 3 },
  { product: "choreia", x: 1420, y: 690, size: 150, turn: -3 },
];

/** Rounded tile with a thin light edge, as an SVG laid over the band. */
export function tileOverlay(icons) {
  const parts = TILES.map(({ product, x, y, size, turn }) => {
    const h = size / 2;
    const r = size * 0.235;
    return `<g transform="translate(${x} ${y}) rotate(${turn})">
      <rect x="${-h - 2}" y="${-h + 10}" width="${size + 4}" height="${size + 4}" rx="${r}" fill="#000" opacity=".55" filter="url(#s)"/>
      <clipPath id="c-${product}"><rect x="${-h}" y="${-h}" width="${size}" height="${size}" rx="${r}"/></clipPath>
      <image href="data:image/png;base64,${icons[product]}" x="${-h}" y="${-h}" width="${size}" height="${size}" clip-path="url(#c-${product})"/>
      <rect x="${-h + 0.75}" y="${-h + 0.75}" width="${size - 1.5}" height="${size - 1.5}" rx="${r - 0.75}" fill="none" stroke="#fff" stroke-opacity=".34" stroke-width="1.5"/>
    </g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><filter id="s" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="16"/></filter></defs>${parts.join("")}</svg>`;
}
