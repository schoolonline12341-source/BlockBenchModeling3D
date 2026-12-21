/**
 * Opt-in plugin: brush_extras (clone_brush + clean-room smudge_brush + brush_tuna scatter).
 * Upstream smudge_brush is GPL-3.0; zero upstream code copied — 100% clean-room implementation.
 * Zero side effects on import.
 */

import { parseColor } from '../../src/core/painter.js';

function rand(seed) {
  let s = seed | 0;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return (s >>> 0) / 4294967296;
  };
}

export default {
  id: 'brush_extras',
  paint_ops: {
    clone_brush(rgba, width, height, op) {
      const sx = Math.floor(Number(op.sx)), sy = Math.floor(Number(op.sy));
      const dx = Math.floor(Number(op.dx)), dy = Math.floor(Number(op.dy));
      const r = Math.max(1, Math.min(32, Math.floor(Number(op.radius ?? 3))));
      const opacity = Math.max(0, Math.min(1, Number(op.opacity ?? 1)));
      const snap = new Uint8Array(rgba);
      let touched = 0;
      for (let oy = -r; oy <= r; oy++) {
        for (let ox = -r; ox <= r; ox++) {
          if (ox * ox + oy * oy > r * r) continue;
          const x1 = sx + ox, y1 = sy + oy;
          const x2 = dx + ox, y2 = dy + oy;
          if (x1 < 0 || y1 < 0 || x1 >= width || y1 >= height) continue;
          if (x2 < 0 || y2 < 0 || x2 >= width || y2 >= height) continue;
          const si = (y1 * width + x1) * 4;
          const di = (y2 * width + x2) * 4;
          for (let k = 0; k < 4; k++) {
            rgba[di + k] = Math.round(snap[di + k] * (1 - opacity) + snap[si + k] * opacity);
          }
          touched++;
        }
      }
      return { pixels_touched: touched, radius: r };
    },

    smudge_brush(rgba, width, height, op) {
      const x0 = Number(op.x0), y0 = Number(op.y0);
      const x1 = Number(op.x1), y1 = Number(op.y1);
      const r = Math.max(1, Math.min(16, Math.floor(Number(op.radius ?? 2))));
      const strength = Math.max(0.05, Math.min(0.95, Number(op.strength ?? 0.5)));
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      let carry = null;
      let touched = 0;
      for (let s = 0; s <= steps; s++) {
        const cx = Math.round(x0 + ((x1 - x0) * s) / steps);
        const cy = Math.round(y0 + ((y1 - y0) * s) / steps);
        if (cx < 0 || cy < 0 || cx >= width || cy >= height) continue;
        const ci = (cy * width + cx) * 4;
        const cur = [rgba[ci], rgba[ci + 1], rgba[ci + 2], rgba[ci + 3]];
        if (!carry) carry = cur.slice();
        else carry = carry.map((v, k) => v * strength + cur[k] * (1 - strength));
        for (let oy = -r; oy <= r; oy++) {
          for (let ox = -r; ox <= r; ox++) {
            if (ox * ox + oy * oy > r * r) continue;
            const px = cx + ox, py = cy + oy;
            if (px < 0 || py < 0 || px >= width || py >= height) continue;
            const pi = (py * width + px) * 4;
            const falloff = 1 - Math.hypot(ox, oy) / (r + 1);
            const w = falloff * strength;
            for (let k = 0; k < 4; k++) {
              rgba[pi + k] = Math.round(rgba[pi + k] * (1 - w) + carry[k] * w);
            }
            touched++;
          }
        }
      }
      return { steps, pixels_touched: touched, radius: r, strength };
    },

    scatter_brush(rgba, width, height, op) {
      const col = parseColor(op.color);
      const cx = Number(op.cx ?? width / 2);
      const cy = Number(op.cy ?? height / 2);
      const radius = Math.max(1, Number(op.radius ?? 6));
      const count = Math.max(1, Math.min(500, Math.floor(Number(op.count ?? 24))));
      const next = rand(Math.floor(Number(op.seed ?? 7)));
      let placed = 0;
      for (let i = 0; i < count; i++) {
        const ang = next() * Math.PI * 2;
        const dist = Math.sqrt(next()) * radius;
        const px = Math.round(cx + Math.cos(ang) * dist);
        const py = Math.round(cy + Math.sin(ang) * dist);
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const idx = (py * width + px) * 4;
        rgba[idx] = col[0]; rgba[idx + 1] = col[1]; rgba[idx + 2] = col[2]; rgba[idx + 3] = col[3];
        placed++;
      }
      return { dots_placed: placed, radius };
    },
  },
};
