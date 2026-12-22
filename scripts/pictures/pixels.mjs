/** Small drawing helpers for the pictures that are computed point by point: no texture, no random source, same result on every machine. */
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** "#rrggbb" to linear light. */
export const hex = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2);
export const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** Colour at `t` along a list of [position, colour]. */
export function ramp(stops, t) {
  for (let i = 1; i < stops.length; i += 1) {
    if (t <= stops[i][0]) return mix(stops[i - 1][1], stops[i][1], smooth(stops[i - 1][0], stops[i][0], t));
  }
  return stops[stops.length - 1][1];
}

const lattice = (x, y, seed) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
export function noise(x, y, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = (x - xi) ** 2 * (3 - 2 * (x - xi));
  const v = (y - yi) ** 2 * (3 - 2 * (y - yi));
  return lerp(
    lerp(lattice(xi, yi, seed), lattice(xi + 1, yi, seed), u),
    lerp(lattice(xi, yi + 1, seed), lattice(xi + 1, yi + 1, seed), u),
    v,
  );
}
/** Layered noise, about 0..1 with its middle near 0.5. */
export function fbm(x, y, seed, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o += 1) {
    sum += amp * noise(x, y, seed + o * 17);
    total += amp;
    amp *= 0.5;
    x = x * 2.03 + 11.3;
    y = y * 2.03 + 7.1;
  }
  return sum / total;
}

/** Linear light buffer to 8-bit RGB with a 4x4 ordered dither against banding. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);
export function toBytes(light, width, height) {
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    const d = BAYER[((i / width) | 0) % 4 * 4 + (i % width) % 4];
    for (let c = 0; c < 3; c += 1) out[i * 3 + c] = clamp(Math.round(clamp(light[i * 3 + c]) ** (1 / 2.2) * 255 + d), 0, 255);
  }
  return out;
}
