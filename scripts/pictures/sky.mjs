/**
 * First light between towers of cloud: the background of the product section of the opening.
 * The clouds are a small volume, walked through point by point from one camera and lit by one light that stands
 * between them, so the edges towards it shine and the far sides stay violet. The light itself is never drawn as a
 * disc: the page lays a dark veil over the picture, and a white disc would turn grey under it.
 * The left middle stays calm and dark for the white title.
 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { clamp, fbm, hex, lerp, mix, ramp, smooth } from "./pixels.mjs";

export const width = 2200;
export const height = 1238;

/** Sky from the top to the horizon, on the side away from the light and on the side of the light. */
const SKY_FAR = [
  [0, hex("#120a3a")],
  [0.3, hex("#2a1a86")],
  [0.52, hex("#4238b8")],
  [0.68, hex("#7f62dc")],
  [0.78, hex("#dc92dc")],
  [1, hex("#f7a9c4")],
];
const SKY_NEAR = [
  [0, hex("#1a1160")],
  [0.26, hex("#2546b4")],
  [0.46, hex("#3a7be0")],
  [0.6, hex("#8a78ee")],
  [0.7, hex("#f57fc0")],
  [0.78, hex("#ff9a92")],
  [1, hex("#ffa27c")],
];
const GLOW = hex("#ff5f92");
/** Coral, not white: white turns grey under the veil of the page. */
const CORE = hex("#ff8c86");
const HEART = hex("#ffc4b6");
const LIGHT = [2.9, 1.5, 1.22];
const ABOVE = hex("#6a68ea");
const BELOW = hex("#3a22a0");
/** Light that has bounced inside the cloud: rose, never brown. */
const INSIDE = hex("#d24fc4");
const HAZE = hex("#e58fc8");

const EYE = [0, 1.25, 0];
/** Half the picture width at distance 1, and the height of the horizon in the picture. */
const SPREAD = 0.62;
const HORIZON = 0.735;
const SUN = [3.3, 1.5, 17];

/** Hand-placed cloud heads: centre x, y, z and radius x, y, z. */
const HEADS = [
  [8.4, 1.0, 15.5, 3.4, 2.5, 2.6],
  [7.2, 3.0, 15.6, 2.0, 1.7, 1.8],
  [7.9, 4.5, 15.4, 1.15, 1.05, 1.1],
  [9.6, 5.0, 16.0, 1.35, 1.5, 1.3],
  [9.2, 3.5, 14.6, 1.3, 1.1, 1.1],
  [10.6, 2.6, 15.0, 2.6, 2.4, 2.2],
  [4.6, 0.7, 14.6, 1.9, 1.15, 1.5],
  [2.4, 0.5, 15.2, 1.5, 0.85, 1.2],
  [-9.2, 0.6, 15.5, 3.2, 1.7, 2.2],
  [-6.2, 0.2, 15.0, 2.2, 1.0, 1.7],
  [-1.6, 0.3, 21, 2.6, 0.9, 1.8],
  [-3.4, -0.35, 6.4, 1.7, 0.75, 1.1],
  [3.9, -0.3, 6.2, 1.9, 0.95, 1.1],
  [0.3, -0.75, 5.0, 1.6, 0.55, 0.9],
];

const lattice = (x, y, z, seed) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 1911520717);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967295;
};

/** Round cells that repeat after `cells`: 1 in the middle of a cell, 0 at its border. */
function cellNoise(n, cells, seed) {
  const points = new Float32Array(cells ** 3 * 3);
  for (let i = 0; i < cells ** 3; i += 1) {
    const x = i % cells;
    const y = ((i / cells) | 0) % cells;
    const z = (i / (cells * cells)) | 0;
    for (let k = 0; k < 3; k += 1) points[i * 3 + k] = lattice(x, y, z, seed + k);
  }
  const out = new Float32Array(n ** 3);
  let at = 0;
  for (let k = 0; k < n; k += 1) {
    for (let j = 0; j < n; j += 1) {
      for (let i = 0; i < n; i += 1) {
        const x = (i / n) * cells;
        const y = (j / n) * cells;
        const z = (k / n) * cells;
        const cx = x | 0;
        const cy = y | 0;
        const cz = z | 0;
        let best = 9;
        for (let c = 0; c < 27; c += 1) {
          const gx = cx + (c % 3) - 1;
          const gy = cy + (((c / 3) | 0) % 3) - 1;
          const gz = cz + ((c / 9) | 0) - 1;
          const p = (((gz + cells) % cells) * cells * cells + ((gy + cells) % cells) * cells + ((gx + cells) % cells)) * 3;
          const d = (gx + points[p] - x) ** 2 + (gy + points[p + 1] - y) ** 2 + (gz + points[p + 2] - z) ** 2;
          if (d < best) best = d;
        }
        out[at] = clamp(1 - Math.sqrt(best));
        at += 1;
      }
    }
  }
  return out;
}

/** Several sizes of round cells in one repeating block. */
function billow(n, cells, seed) {
  const sum = new Float32Array(n ** 3);
  let total = 0;
  cells.forEach((count, o) => {
    const amp = 0.55 ** o;
    total += amp;
    const layer = cellNoise(n, count, seed + o * 31);
    for (let i = 0; i < sum.length; i += 1) sum[i] += layer[i] * amp;
  });
  for (let i = 0; i < sum.length; i += 1) sum[i] /= total;
  return { n, data: sum };
}

/** Value of a repeating block at a point; one block length is 1. */
function sample({ n, data }, x, y, z) {
  x = (x - Math.floor(x)) * n;
  y = (y - Math.floor(y)) * n;
  z = (z - Math.floor(z)) * n;
  const x0 = x | 0;
  const y0 = y | 0;
  const z0 = z | 0;
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const xa = x0 % n;
  const xb = (x0 + 1) % n;
  const ya = (y0 % n) * n;
  const yb = ((y0 + 1) % n) * n;
  const za = (z0 % n) * n * n;
  const zb = ((z0 + 1) % n) * n * n;
  const a = data[za + ya + xa] + (data[za + ya + xb] - data[za + ya + xa]) * fx;
  const b = data[za + yb + xa] + (data[za + yb + xb] - data[za + yb + xa]) * fx;
  const c = data[zb + ya + xa] + (data[zb + ya + xb] - data[zb + ya + xa]) * fx;
  const d = data[zb + yb + xa] + (data[zb + yb + xb] - data[zb + yb + xa]) * fx;
  const e = a + (b - a) * fy;
  return e + (c + (d - c) * fy - e) * fz;
}

/** Every `lanes`-th row from `lane` on; each point depends only on its own place, so the split changes nothing. */
function drawRows(scale, lane, lanes) {
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const aspect = width / height;
  const coarse = billow(96, [4, 8, 16], 5);
  const fine = billow(64, [4, 8, 16], 91);

  /** How far inside the rough cloud body a point lies; below 0 it is outside. */
  const body = (x, y, z) => {
    const ground = -0.75 + (sample(coarse, x * 0.043, 0.37, z * 0.043) - 0.45) * 2.6 + Math.max(0, z - 20) * 0.012;
    let s = (ground - y) * 0.9;
    for (const [cx, cy, cz, rx, ry, rz] of HEADS) {
      const qx = (x - cx) / rx;
      const qy = (y - cy) / (y < cy ? ry * 1.7 : ry);
      const qz = (z - cz) / rz;
      const q = qx * qx + qy * qy + qz * qz;
      if (q < 3) s = Math.max(s, (1 - Math.sqrt(q)) * ry * 0.9);
    }
    return s;
  };
  const REACH = 0.62;
  const density = (x, y, z, s, detail, close = 0) => {
    let d = s + (sample(coarse, x * 0.115, y * 0.125, z * 0.115) - 0.5) * 2.1;
    if (d <= 0) return 0;
    if (detail) d -= (1 - sample(fine, x * 0.52, y * 0.52, z * 0.52)) * 0.5 * (1 - smooth(0.35, 1.5, d));
    if (close > 0) d -= (1 - sample(fine, x * 1.9 + 0.3, y * 1.9, z * 1.9)) * 0.17 * close * (1 - smooth(0.1, 0.6, d));
    return d <= 0 ? 0 : Math.min(1, d * 4.2);
  };
  const shadow = (x, y, z) => {
    const lx = SUN[0] - x;
    const ly = SUN[1] - y;
    const lz = SUN[2] - z;
    const far = Math.hypot(lx, ly, lz) || 1;
    let sum = 0;
    let t = 0.05;
    let step = 0.1;
    for (let i = 0; i < 7 && t < far; i += 1) {
      const sx = x + (lx / far) * t;
      const sy = y + (ly / far) * t;
      const sz = z + (lz / far) * t;
      const s = body(sx, sy, sz);
      if (s > -REACH) sum += density(sx, sy, sz, s, i < 3) * step;
      t += step;
      step *= 1.55;
    }
    return sum;
  };

  const light = new Float32Array(Math.ceil((h - lane) / lanes) * w * 3);
  const sunU = 0.5 + SUN[0] / SUN[2] / (2 * SPREAD);
  const sunV = HORIZON - ((SUN[1] - EYE[1]) / SUN[2] / (2 * SPREAD)) * aspect;
  for (let row = lane; row < h; row += lanes) {
    const v = (row + 0.5) / h;
    for (let col = 0; col < w; col += 1) {
      const u = (col + 0.5) / w;
      const du = (u - sunU) * aspect;
      const dv = v - sunV;
      const off = Math.hypot(du * 0.72, dv * 1.15);
      const side = smooth(0.1, 0.78, u + (v - 0.4) * 0.12);
      let sky = mix(ramp(SKY_FAR, clamp(v)), ramp(SKY_NEAR, clamp(v)), side);
      const bend = fbm(u * 2.1, v * 3.2, 11, 3);
      const streak = fbm(u * 3.1 + v * 3.4 + bend * 1.6, v * 13 - u * 4.2 + bend * 3.4, 7, 6);
      const wisps = smooth(0.52, 0.86, streak) * smooth(0.02, 0.16, v) * smooth(0.4, 0.2, v) * lerp(0.12, 0.6, side);
      sky = mix(sky, mix(hex("#c9b4ff"), hex("#ffd0e2"), Math.exp(-off * 2)), wisps);
      const wide = Math.exp(-off * 3.4);
            for (let k = 0; k < 3; k += 1) sky[k] += GLOW[k] * wide * 0.22;
      sky = mix(mix(sky, CORE, clamp(Math.exp(-off * 6.5) * 1.05)), HEART, Math.exp(-off * 13));

      const rx = (u - 0.5) * 2 * SPREAD;
      const ry = ((HORIZON - v) * 2 * SPREAD) / aspect;
      const norm = Math.hypot(rx, ry, 1);
      const dx = rx / norm;
      const dy = ry / norm;
      const dz = 1 / norm;
      const c = [0, 0, 0];
      let open = 1;
      let t = 3.2;
      let outside = true;
      while (t < 46 && open > 0.01) {
        const x = EYE[0] + dx * t;
        const y = EYE[1] + dy * t;
        const z = EYE[2] + dz * t;
        if (y > 7 && dy > 0) break;
        const s = body(x, y, z);
        const near = 0.022 + t * 0.0042;
        if (s < -REACH) {
          t += Math.max(near, (-REACH - s) * 0.7);
          outside = true;
          continue;
        }
        const d = density(x, y, z, s, true, smooth(20, 9, t));
        if (d <= 0.004) {
          t += near;
          outside = true;
          continue;
        }
        if (outside) {
          outside = false;
          let a = t - near;
          let b = t;
          for (let i = 0; i < 4; i += 1) {
            const m = (a + b) / 2;
            const mx = EYE[0] + dx * m;
            const my = EYE[1] + dy * m;
            const mz = EYE[2] + dz * m;
            if (density(mx, my, mz, body(mx, my, mz), true, smooth(20, 9, m)) > 0.004) b = m;
            else a = m;
          }
          if (t - b > near * 0.1) {
            t = b;
            continue;
          }
        }
        const thick = shadow(x, y, z);
        const lx = SUN[0] - x;
        const ly = SUN[1] - y;
        const lz = SUN[2] - z;
        const far = Math.hypot(lx, ly, lz);
        const facing = (lx * dx + ly * dy + lz * dz) / far;
        const forward = 0.75 + 1.5 * Math.max(0, facing) ** 6;
        const reach = 1 / (1 + (far / 13) ** 2);
        const direct = Math.exp(-thick * 6.5) * forward * reach * 1.6;
        const inside = Math.exp(-thick * 1.5) * reach * 0.62;
        let roof = 0;
        for (const rise of [0.16, 0.42, 0.9]) roof += density(x - rise * 0.3, y + rise, z - rise * 0.55, body(x - rise * 0.3, y + rise, z - rise * 0.55), rise < 0.5) * rise;
        const crease = sample(coarse, x * 0.21 + 0.4, y * 0.23, z * 0.21) * 0.62 + sample(fine, x * 0.31, y * 0.31, z * 0.31) * 0.38;
        const up = clamp((Math.exp(-roof * 1.75) * 1.02 + y * 0.03) * lerp(0.2, 1.25, smooth(0.28, 0.72, crease)));
        const hazy = 1 - Math.exp(-((Math.max(0, t - 9) / 24) ** 1.5));
        const part = 1 - Math.exp(-d * near * 15);
        for (let k = 0; k < 3; k += 1) {
          const own = lerp(BELOW[k], ABOVE[k], up) * 0.74 + LIGHT[k] * direct * 0.5 + INSIDE[k] * inside * (0.35 + up * 0.65);
          c[k] += open * part * lerp(own, HAZE[k] + GLOW[k] * wide * 0.5, hazy);
        }
        open *= 1 - part;
        t += near;
      }
      const at = (((row - lane) / lanes) * w + col) * 3;
      for (let k = 0; k < 3; k += 1) c[k] += sky[k] * open;
      const top = Math.max(c[0], c[1], c[2]);
      const press = top <= 0.9 ? 1 : (0.9 + 0.1 * (1 - Math.exp(-(top - 0.9) / 0.1))) / top;
      for (let k = 0; k < 3; k += 1) light[at + k] = lerp(c[k], c[k] * press, 0.75);
    }
  }
  return light;
}

/** The whole picture as linear light, drawn by a few threads. */
export async function draw(scale = 1, lanes = 4) {
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const light = new Float32Array(w * h * 3);
  await Promise.all(Array.from({ length: lanes }, (_, lane) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { sky: true, scale, lane, lanes } });
    worker.once("error", reject);
    worker.once("message", (rows) => {
      for (let i = 0; i * lanes + lane < h; i += 1) light.set(rows.subarray(i * w * 3, (i + 1) * w * 3), (i * lanes + lane) * w * 3);
      resolve();
    });
  })));
  return light;
}

if (!isMainThread && workerData?.sky) {
  const rows = drawRows(workerData.scale, workerData.lane, workerData.lanes);
  parentPort.postMessage(rows, [rows.buffer]);
}
