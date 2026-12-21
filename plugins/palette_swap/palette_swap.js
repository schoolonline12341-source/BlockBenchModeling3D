/**
 * Opt-in plugin: palette_swap (clean-room HSL hue-family recolor tool).
 * Upstream concept credit: Cmetanochka Creations (palette_swap 2.2.0).
 * Zero upstream code copied. Zero side effects on import.
 */

import { decodePNG } from '../../src/core/png.js';

function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(h, s, l) {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sc = Math.max(0, Math.min(1, s));
  const lc = Math.max(0, Math.min(1, l));
  if (sc === 0) {
    const v = Math.round(lc * 255);
    return [v, v, v];
  }
  const q = lc < 0.5 ? lc * (1 + sc) : lc + sc - lc * sc;
  const p = 2 * lc - q;
  const f = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [Math.round(f(hn + 1 / 3) * 255), Math.round(f(hn) * 255), Math.round(f(hn - 1 / 3) * 255)];
}

const toHex = (r, g, b) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
const parseHex = (s) => {
  const m = String(s).replace(/^#/, '');
  return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
};
const hueDist = (a, b) => {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
};

export default {
  id: 'palette_swap',
  paint_ops: {
    palette_swap(rgba, width, height, op) {
      const exactMap = new Map();
      if (op.map && typeof op.map === 'object') {
        for (const [k, v] of Object.entries(op.map)) exactMap.set(k.toLowerCase(), parseHex(v));
      }
      const hueShift = Number(op.hue_shift ?? 0);
      const satScale = Number(op.saturation_scale ?? 1);
      const lightScale = Number(op.lightness_scale ?? 1);
      const families = Array.isArray(op.hue_families) ? op.hue_families : [];
      let changed = 0;

      for (let i = 0; i < width * height * 4; i += 4) {
        if (rgba[i + 3] === 0) continue;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const hex = toHex(r, g, b);
        if (exactMap.has(hex)) {
          const [nr, ng, nb] = exactMap.get(hex);
          rgba[i] = nr; rgba[i + 1] = ng; rgba[i + 2] = nb;
          changed++;
          continue;
        }
        let [h, s, l] = rgbToHsl(r, g, b);
        let matched = false;
        for (const fam of families) {
          if (s > 0.05 && hueDist(h, Number(fam.hue)) <= Number(fam.range ?? 30)) {
            h = Number(fam.target_hue ?? h);
            s *= Number(fam.sat_scale ?? 1);
            l *= Number(fam.light_scale ?? 1);
            matched = true;
            break;
          }
        }
        if (!matched && (hueShift !== 0 || satScale !== 1 || lightScale !== 1)) {
          h += hueShift;
          s *= satScale;
          l *= lightScale;
        }
        const [nr, ng, nb] = hslToRgb(h, s, l);
        if (nr !== r || ng !== g || nb !== b) {
          rgba[i] = nr; rgba[i + 1] = ng; rgba[i + 2] = nb;
          changed++;
        }
      }
      return { pixels_changed: changed };
    },
  },
  actions: {
    analyze_palette(input = {}) {
      const buf = Buffer.from(String(input.texture_base64 || ''), 'base64');
      const png = decodePNG(buf);
      const buckets = new Array(12).fill(0);
      const samples = new Array(12).fill(null);
      let opaque = 0;
      for (let i = 0; i < png.width * png.height * 4; i += 4) {
        if (png.rgba[i + 3] < 16) continue;
        opaque++;
        const [h, s] = rgbToHsl(png.rgba[i], png.rgba[i + 1], png.rgba[i + 2]);
        if (s < 0.08) continue;
        const bi = Math.floor(((h % 360) + 360) % 360 / 30) % 12;
        buckets[bi]++;
        if (!samples[bi]) samples[bi] = toHex(png.rgba[i], png.rgba[i + 1], png.rgba[i + 2]);
      }
      const families = buckets
        .map((count, idx) => ({ center_hue: idx * 30 + 15, pixel_count: count, sample: samples[idx] }))
        .filter((f) => f.pixel_count > 0)
        .sort((a, b) => b.pixel_count - a.pixel_count)
        .slice(0, Number(input.max_families ?? 6));
      return { width: png.width, height: png.height, opaque_pixels: opaque, hue_families: families };
    },
  },
};
