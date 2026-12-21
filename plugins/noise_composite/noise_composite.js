/**
 * Opt-in plugin: noise_composite (folds let_there_be_noise & colour_gradient_generator).
 * Deterministic seeded value/fBm noise, subtle pixel-art grain, and multi-stop gradients.
 * Clean-room concept reimplementation. Zero side effects on import.
 */

import { computeBoxUVRects } from '../../src/core/uv.js';
import { parseColor } from '../../src/core/painter.js';

function hash2d(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function valueNoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2d(xi, yi, seed);
  const b = hash2d(xi + 1, yi, seed);
  const c = hash2d(xi, yi + 1, seed);
  const d = hash2d(xi + 1, yi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, y, octaves, seed) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, y * freq, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / Math.max(1e-6, norm);
}

function resolveTargetRects(project, width, height, cubeName, faceName) {
  if (!cubeName || cubeName === 'all' && !project?.cubes?.length) return [[0, 0, width, height]];
  const targets = cubeName === 'all' ? project.cubes : project.cubes.filter((c) => c.name === cubeName || c.bone === cubeName);
  const out = [];
  for (const c of targets) {
    const rects = !c.box_uv && c.faces && Object.keys(c.faces).length > 0
      ? Object.fromEntries(Object.entries(c.faces).map(([k, f]) => [k, [f.uv[0], f.uv[1], f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]]]))
      : computeBoxUVRects(c, false);
    for (const [fn, r] of Object.entries(rects)) {
      if (faceName && faceName !== 'all' && fn !== faceName) continue;
      out.push([
        Math.max(0, Math.floor(Math.min(r[0], r[2]))),
        Math.max(0, Math.floor(Math.min(r[1], r[3]))),
        Math.min(width, Math.ceil(Math.max(r[0], r[2]))),
        Math.min(height, Math.ceil(Math.max(r[1], r[3]))),
      ]);
    }
  }
  return out.length > 0 ? out : [[0, 0, width, height]];
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

export default {
  id: 'noise_composite',
  paint_ops: {
    noise_composite(rgba, width, height, op, project) {
      const mode = op.mode || 'grain';
      const amount = Math.max(0, Math.min(1, Number(op.amount ?? 0.2)));
      const scale = Math.max(0.5, Number(op.scale ?? 4));
      const octaves = Math.max(1, Math.min(6, Math.floor(Number(op.octaves ?? 3))));
      const seed = Math.floor(Number(op.seed ?? 42));
      const blend = op.blend || 'add';
      const rects = resolveTargetRects(project, width, height, op.cube, op.face);
      let touched = 0;

      for (const [x0, y0, x1, y1] of rects) {
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * width + x) * 4;
            if (rgba[idx + 3] === 0) continue;
            const n = mode === 'fbm'
              ? fbm(x / scale, y / scale, octaves, seed)
              : mode === 'value'
                ? valueNoise(x / scale, y / scale, seed)
                : hash2d(x, y, seed);
            if (blend === 'multiply') {
              const mul = 1 - amount + n * amount;
              rgba[idx] = clamp255(rgba[idx] * mul);
              rgba[idx + 1] = clamp255(rgba[idx + 1] * mul);
              rgba[idx + 2] = clamp255(rgba[idx + 2] * mul);
            } else {
              const delta = (n - 0.5) * 2 * 255 * amount;
              rgba[idx] = clamp255(rgba[idx] + delta);
              rgba[idx + 1] = clamp255(rgba[idx + 1] + delta);
              rgba[idx + 2] = clamp255(rgba[idx + 2] + delta);
            }
            touched++;
          }
        }
      }
      return { mode, amount, seed, pixels_touched: touched };
    },

    multi_gradient(rgba, width, height, op, project) {
      const stops = (Array.isArray(op.stops) ? op.stops : ['#000000', '#ffffff']).map(parseColor);
      if (stops.length < 2) throw new Error('multi_gradient requires at least 2 color stops');
      const axis = op.axis || 'vertical';
      const blend = op.blend || 'mix';
      const rects = resolveTargetRects(project, width, height, op.cube, op.face);
      let touched = 0;

      const sampleStops = (t) => {
        const u = Math.max(0, Math.min(1, t)) * (stops.length - 1);
        const i = Math.min(stops.length - 2, Math.floor(u));
        const f = u - i;
        return [0, 1, 2, 3].map((k) => stops[i][k] * (1 - f) + stops[i + 1][k] * f);
      };

      for (const [x0, y0, x1, y1] of rects) {
        const rw = Math.max(1, x1 - x0 - 1);
        const rh = Math.max(1, y1 - y0 - 1);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            let t;
            if (axis === 'horizontal') t = (x - x0) / rw;
            else if (axis === 'radial') {
              const dx = ((x - x0) / rw) * 2 - 1;
              const dy = ((y - y0) / rh) * 2 - 1;
              t = Math.min(1, Math.hypot(dx, dy));
            } else t = (y - y0) / rh;
            const col = sampleStops(t);
            const idx = (y * width + x) * 4;
            if (blend === 'multiply' && rgba[idx + 3] > 0) {
              rgba[idx] = clamp255((rgba[idx] * col[0]) / 255);
              rgba[idx + 1] = clamp255((rgba[idx + 1] * col[1]) / 255);
              rgba[idx + 2] = clamp255((rgba[idx + 2] * col[2]) / 255);
            } else {
              rgba[idx] = clamp255(col[0]);
              rgba[idx + 1] = clamp255(col[1]);
              rgba[idx + 2] = clamp255(col[2]);
              rgba[idx + 3] = clamp255(col[3]);
            }
            touched++;
          }
        }
      }
      return { axis, stops: stops.length, pixels_touched: touched };
    },
  },
};
