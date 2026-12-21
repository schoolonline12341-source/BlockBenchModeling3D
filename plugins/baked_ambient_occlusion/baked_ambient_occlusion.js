/**
 * Opt-in plugin: baked_ambient_occlusion.
 * Ray-free cube-proximity & ground-contact ambient occlusion baker onto the UV atlas.
 * Clean-room reimplementation (upstream MIT). Zero side effects on import.
 */

import { computeBoxUVRects } from '../../src/core/uv.js';

function getFaceRects(cube) {
  if (!cube.box_uv && cube.faces && Object.keys(cube.faces).length > 0) {
    const out = {};
    for (const [fn, f] of Object.entries(cube.faces)) {
      if (!f || f.enabled === false) continue;
      const [u, v] = f.uv;
      const [w, h] = f.uv_size;
      out[fn] = [Math.min(u, u + w), Math.min(v, v + h), Math.max(u, u + w), Math.max(v, v + h)];
    }
    return out;
  }
  return computeBoxUVRects(cube, false);
}

function minCubeGap(a, b) {
  let d2 = 0;
  for (let i = 0; i < 3; i++) {
    const gap = Math.max(0, Math.max(a.from[i] - b.to[i], b.from[i] - a.to[i]));
    d2 += gap * gap;
  }
  return Math.sqrt(d2);
}

export default {
  id: 'baked_ambient_occlusion',
  paint_ops: {
    bake_ao(rgba, width, height, op, project) {
      const strength = Math.max(0, Math.min(1, Number(op.strength ?? 0.35)));
      const radius = Math.max(0.5, Number(op.radius ?? 3.0));
      const groundAO = Math.max(0, Math.min(1, Number(op.ground_ao ?? 0.25)));
      const cubes = project?.cubes || [];
      let pixelsTouched = 0;

      for (const cube of cubes) {
        let proximity = 0;
        for (const other of cubes) {
          if (other === cube) continue;
          const gap = minCubeGap(cube, other);
          if (gap < radius) proximity += (1 - gap / radius) * 0.45;
        }
        proximity = Math.min(1, proximity);
        const minY = Math.min(cube.from[1], cube.to[1]);
        const groundFactor = minY <= radius ? (1 - Math.max(0, minY) / radius) * groundAO : 0;
        const rects = getFaceRects(cube);
        for (const [fn, r] of Object.entries(rects)) {
          const x0 = Math.max(0, Math.floor(r[0]));
          const y0 = Math.max(0, Math.floor(r[1]));
          const x1 = Math.min(width, Math.ceil(r[2]));
          const y1 = Math.min(height, Math.ceil(r[3]));
          const fw = Math.max(1, x1 - x0);
          const fh = Math.max(1, y1 - y0);
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const idx = (y * width + x) * 4;
              if (rgba[idx + 3] === 0) continue;
              const ex = Math.min(x - x0, x1 - 1 - x) / Math.max(1, fw / 2);
              const ey = Math.min(y - y0, y1 - 1 - y) / Math.max(1, fh / 2);
              const edge = 1 - Math.min(1, Math.min(ex, ey));
              const vertGround = fn === 'down' ? groundFactor : groundFactor * ((y - y0) / fh);
              const occ = Math.min(0.65, (edge * 0.45 + proximity * 0.55) * strength + vertGround);
              const mul = 1 - occ;
              rgba[idx] = Math.round(rgba[idx] * mul);
              rgba[idx + 1] = Math.round(rgba[idx + 1] * mul);
              rgba[idx + 2] = Math.round(rgba[idx + 2] * mul);
              pixelsTouched++;
            }
          }
        }
      }
      return { cubes_baked: cubes.length, pixels_touched: pixelsTouched, strength, radius };
    },
  },
};
