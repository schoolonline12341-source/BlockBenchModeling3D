/**
 * Opt-in plugin: texture_downscaler.
 * Integer nearest-neighbor or box-average texture downscaler with synchronized UV scaling.
 * Clean-room reimplementation (upstream MIT). Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { decodePNG, encodePNG } from '../../src/core/png.js';

function rescaleProjectUVs(project, sx, sy, newW, newH) {
  for (const c of project.cubes || []) {
    if (Array.isArray(c.uv_offset)) c.uv_offset = [roundNum(c.uv_offset[0] * sx, 3), roundNum(c.uv_offset[1] * sy, 3)];
    for (const f of Object.values(c.faces || {})) {
      if (Array.isArray(f.uv)) f.uv = [roundNum(f.uv[0] * sx, 3), roundNum(f.uv[1] * sy, 3)];
      if (Array.isArray(f.uv_size)) f.uv_size = [roundNum(f.uv_size[0] * sx, 3), roundNum(f.uv_size[1] * sy, 3)];
    }
  }
  project.texture_width = newW;
  project.texture_height = newH;
}

export default {
  id: 'texture_downscaler',
  geometry_ops: {
    scale_uv_space(project, op) {
      const oldW = Number(project.texture_width || 64);
      const oldH = Number(project.texture_height || 64);
      const factor = Number(op.factor ?? (op.target_width ? op.target_width / oldW : 0.5));
      const newW = Math.max(1, Math.round(Number(op.target_width ?? oldW * factor)));
      const newH = Math.max(1, Math.round(Number(op.target_height ?? oldH * factor)));
      rescaleProjectUVs(project, newW / oldW, newH / oldH, newW, newH);
      return { old_size: [oldW, oldH], new_size: [newW, newH], cubes_updated: (project.cubes || []).length };
    },
  },
  actions: {
    downscale_texture(input = {}) {
      const buf = Buffer.from(String(input.texture_base64 || ''), 'base64');
      const png = decodePNG(buf);
      const factor = Math.max(2, Math.min(16, Math.floor(Number(input.factor ?? 2))));
      const method = input.method === 'nearest' ? 'nearest' : 'box';
      const nw = Math.max(1, Math.floor(png.width / factor));
      const nh = Math.max(1, Math.floor(png.height / factor));
      const out = new Uint8Array(nw * nh * 4);
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const di = (y * nw + x) * 4;
          if (method === 'nearest') {
            const si = (y * factor * png.width + x * factor) * 4;
            out[di] = png.rgba[si]; out[di + 1] = png.rgba[si + 1]; out[di + 2] = png.rgba[si + 2]; out[di + 3] = png.rgba[si + 3];
          } else {
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let ky = 0; ky < factor; ky++) {
              for (let kx = 0; kx < factor; kx++) {
                const si = ((y * factor + ky) * png.width + (x * factor + kx)) * 4;
                r += png.rgba[si]; g += png.rgba[si + 1]; b += png.rgba[si + 2]; a += png.rgba[si + 3];
                n++;
              }
            }
            out[di] = Math.round(r / n); out[di + 1] = Math.round(g / n); out[di + 2] = Math.round(b / n); out[di + 3] = Math.round(a / n);
          }
        }
      }
      const outPng = encodePNG(nw, nh, out);
      let projectOut;
      if (input.project) {
        projectOut = structuredClone(input.project);
        rescaleProjectUVs(projectOut, nw / png.width, nh / png.height, nw, nh);
      }
      return {
        old_size: [png.width, png.height],
        new_size: [nw, nh],
        factor,
        method,
        bytes: outPng.length,
        texture_base64: outPng.toString('base64'),
        ...(projectOut ? { project: projectOut } : {}),
      };
    },
  },
};
