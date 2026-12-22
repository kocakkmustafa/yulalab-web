/** First light above a sea of clouds: the background of the product section of the opening. The left side stays calm and dark for the text. */
import { clamp, fbm, hex, lerp, mix, noise, ramp, smooth } from "./pixels.mjs";

export const width = 2200;
export const height = 1238;

const SKY = [
  [0, hex("#0d0b2b")],
  [0.28, hex("#251d63")],
  [0.5, hex("#5a43a8")],
  [0.63, hex("#a56cc4")],
  [0.72, hex("#ee9fb4")],
  [1, hex("#ffc9a8")],
];
const SUN = { x: 0.775, y: 0.585 };
const ROSE = hex("#ff9fb0");
const GOLD = hex("#ffd9b8");
const LILAC = hex("#cdb2ff");
/** Shadow colour of the clouds from the horizon to the front. */
const SHADE = [
  [0, hex("#b77fbe")],
  [0.35, hex("#6a50ae")],
  [0.7, hex("#352a78")],
  [1, hex("#181543")],
];
const LAYERS = 9;

/** Round tops with soft creases, 0..1. */
function puffs(x, y, seed, octaves) {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o += 1) {
    sum += amp * Math.abs(2 * noise(x, y, seed + o * 13) - 1);
    total += amp;
    amp *= 0.52;
    x = x * 2.07 + 5.3;
    y = y * 2.07 + 9.7;
  }
  return sum / total;
}

const add = (c, light, a) => [c[0] + light[0] * a, c[1] + light[1] * a, c[2] + light[2] * a];

export function draw() {
  const light = new Float32Array(width * height * 3);
  const aspect = width / height;
  const layers = Array.from({ length: LAYERS }, (_, i) => {
    const depth = i / (LAYERS - 1);
    const top = new Float32Array(width);
    for (let px = 0; px < width; px += 1) {
      const x = (px / width) * aspect;
      const wide = fbm(x * lerp(1.7, 0.8, depth) + i * 5.7, i * 3.1, 40 + i, 3) - 0.5;
      const round = puffs(x * lerp(9, 2.6, depth) + i * 3.3, i * 1.7, 140 + i, 5);
      const sides = 0.1 * depth * (Math.abs(px / width - 0.46) * 2) ** 2;
      top[px] = 0.622 + depth ** 1.25 * 0.36 + wide * lerp(0.03, 0.2, depth) - round * lerp(0.022, 0.2, depth) - sides;
    }
    return { depth, top, seed: 300 + i * 29, shade: ramp(SHADE, depth), size: lerp(13, 3.4, depth) };
  });
  for (let py = 0; py < height; py += 1) {
    const y = py / height;
    for (let px = 0; px < width; px += 1) {
      const u = px / width;
      const x = u * aspect;
      const dx = x - SUN.x * aspect;
      const dy = y - SUN.y;
      let c = [0, 0, 0];
      let open = 1;
      for (let i = LAYERS - 1; i >= 0 && open > 0.004; i -= 1) {
        const { depth, top, seed, shade, size } = layers[i];
        const below = y - top[px];
        const cover = smooth(0, lerp(0.003, 0.012, depth), below);
        if (cover <= 0) continue;
        const near = Math.exp(-Math.abs(dx) * lerp(1.6, 1.05, depth));
        const sx = x * size + i * 2.1;
        const sy = (below * 0.35 + y * 0.65) * size * 1.7;
        const step = 0.09;
        const here = puffs(sx, sy, seed, 4);
        const toward = puffs(sx - Math.sign(dx) * step * Math.min(1, Math.abs(dx) * 4), sy - step, seed, 4);
        const relief = clamp(0.5 + (here - toward) * 1.9);
        const crest = Math.exp(-below * lerp(48, 9.5, depth));
        const lit = clamp(crest * (0.35 + relief * 0.9) + relief * 0.16 * (1 - depth * 0.4));
        const glow = mix(LILAC, mix(ROSE, GOLD, near * (1 - depth) ** 1.5), smooth(0.12, 0.75, near));
        let tone = mix(shade, glow, clamp(lit * lerp(0.95, 0.42, depth) * (0.4 + near * 0.75)));
        tone = mix(tone, mix(hex("#a878c8"), ROSE, near), smooth(0.02, lerp(0.05, 0.3, depth), below) * lerp(0.4, 0.06, depth));
        c = add(c, tone, open * cover);
        open *= 1 - cover;
      }
      if (open > 0.004) {
        const far = Math.hypot(dx, dy * 1.2);
        let s = ramp(SKY, clamp(y + 0.085 - 0.13 * Math.min(1, Math.abs(dx) / 1.4)));
        s = add(s, ROSE, Math.exp(-far * 3.1) * 0.3);
        s = add(s, GOLD, Math.exp(-far * 9) * 0.34);
        const bend = fbm(x * 1.1, y * 2.4, 11, 3) * 0.9;
        const high = fbm(x * 1.25 + y * 2.6 + bend, y * 11 - x * 1.9 + bend * 2.4, 7, 6);
        const wisps = smooth(0.5, 0.82, high) * smooth(0.02, 0.2, y) * smooth(0.62, 0.42, y) * lerp(0.1, 0.62, smooth(0.32, 0.85, u));
        s = mix(s, mix(LILAC, ROSE, Math.exp(-far * 1.8)), wisps);
        s = mix(s, [2.2, 1.02, 1.04], smooth(0.0375, 0.031, Math.hypot(dx, dy)));
        c = add(c, s, open);
      }
      const at = (py * width + px) * 3;
      for (let k = 0; k < 3; k += 1) light[at + k] = c[k] < 0.7 ? c[k] : 0.7 + 0.3 * (1 - Math.exp(-(c[k] - 0.7) / 0.3));
    }
  }
  return light;
}
