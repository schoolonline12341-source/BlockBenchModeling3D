/**
 * Headless pixel-art & procedural texturing engine for Bedrock models.
 * Allows AI agents to paint directly onto named cubes and faces (Box UV or per-face UV),
 * stamp ASCII pixel-art sprites, generate procedural materials (noise, wood, stone, metal,
 * rivets, scales, bricks, bevel, emissive glow), apply gradients and Minecraft-style
 * directional/AO shading, and inspect texture palettes & coverage.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { clamp } from './math.js';
import { FACE_NAMES, getCubeSize } from './model.js';
import { decodePNG, encodePNG } from './png.js';
import { computeBoxUVRects } from './uv.js';

const NAMED_COLORS = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
  red: [220, 60, 60, 255],
  green: [70, 195, 95, 255],
  blue: [65, 130, 240, 255],
  yellow: [245, 210, 65, 255],
  cyan: [65, 215, 230, 255],
  magenta: [220, 80, 215, 255],
  orange: [240, 140, 45, 255],
  purple: [150, 85, 220, 255],
  gray: [130, 136, 148, 255],
  grey: [130, 136, 148, 255],
  brown: [135, 86, 52, 255],
  gold: [245, 196, 56, 255],
  iron: [196, 202, 210, 255],
  diamond: [75, 225, 218, 255],
  emerald: [35, 205, 110, 255],
};

/**
 * Parse hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), named color, or `[r,g,b(,a)]` into `[r,g,b,a]`.
 */
export function parseColor(input, fallback = [255, 255, 255, 255]) {
  if (input === undefined || input === null) return fallback.slice();
  if (Array.isArray(input)) {
    return [
      clamp(Math.round(Number(input[0]) || 0), 0, 255),
      clamp(Math.round(Number(input[1]) || 0), 0, 255),
      clamp(Math.round(Number(input[2]) || 0), 0, 255),
      input.length >= 4 ? clamp(Math.round(Number(input[3])), 0, 255) : 255,
    ];
  }
  const s = String(input).trim().toLowerCase();
  if (NAMED_COLORS[s]) return NAMED_COLORS[s].slice();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 255];
    }
    if (h.length === 4) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        parseInt(h[3] + h[3], 16),
      ];
    }
    if (h.length === 6) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255];
    }
    if (h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        parseInt(h.slice(6, 8), 16),
      ];
    }
  }
  throw new Error(`Invalid color specification: '${input}'`);
}

function hash2D(x, y, seed = 1) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function scaleColor(col, factor) {
  return [
    clamp(Math.round(col[0] * factor), 0, 255),
    clamp(Math.round(col[1] * factor), 0, 255),
    clamp(Math.round(col[2] * factor), 0, 255),
    col[3],
  ];
}

function lerpColor(a, b, t) {
  const u = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
    Math.round(a[3] + (b[3] - a[3]) * u),
  ];
}

function blendPixel(tex, x, y, col, overwrite = false) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  if (xi < 0 || yi < 0 || xi >= tex.width || yi >= tex.height) return;
  const idx = (yi * tex.width + xi) * 4;
  if (overwrite || col[3] >= 255) {
    tex.rgba[idx] = col[0];
    tex.rgba[idx + 1] = col[1];
    tex.rgba[idx + 2] = col[2];
    tex.rgba[idx + 3] = col[3];
    return;
  }
  const sa = col[3] / 255;
  if (sa <= 0) return;
  const da = tex.rgba[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  tex.rgba[idx] = Math.round((col[0] * sa + tex.rgba[idx] * da * (1 - sa)) / outA);
  tex.rgba[idx + 1] = Math.round((col[1] * sa + tex.rgba[idx + 1] * da * (1 - sa)) / outA);
  tex.rgba[idx + 2] = Math.round((col[2] * sa + tex.rgba[idx + 2] * da * (1 - sa)) / outA);
  tex.rgba[idx + 3] = Math.round(outA * 255);
}

function readPixel(tex, x, y) {
  const xi = clamp(Math.floor(x), 0, tex.width - 1);
  const yi = clamp(Math.floor(y), 0, tex.height - 1);
  const idx = (yi * tex.width + xi) * 4;
  return [tex.rgba[idx], tex.rgba[idx + 1], tex.rgba[idx + 2], tex.rgba[idx + 3]];
}

export function createTexture(width, height, fill = null) {
  const w = clamp(Math.round(Number(width) || 16), 1, 2048);
  const h = clamp(Math.round(Number(height) || 16), 1, 2048);
  const rgba = new Uint8Array(w * h * 4);
  if (fill !== null) {
    const col = parseColor(fill);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = col[0];
      rgba[i * 4 + 1] = col[1];
      rgba[i * 4 + 2] = col[2];
      rgba[i * 4 + 3] = col[3];
    }
  }
  return { width: w, height: h, rgba };
}

export function loadTextureFromFile(path) {
  return decodePNG(readFileSync(path));
}

export function saveTextureToFile(tex, path) {
  const png = encodePNG(tex.width, tex.height, tex.rgba);
  writeFileSync(path, png);
  return { width: tex.width, height: tex.height, bytes: png.length };
}

/**
 * Resolve oriented face mapping for a cube face so local (0..w-1, 0..h-1) maps cleanly
 * onto the actual texture pixels (handling Box UV mirror flips & negative uv_size on up/down).
 */
export function resolveFaceMapping(cube, faceName) {
  let rect;
  if (cube.box_uv) {
    const rects = computeBoxUVRects(cube, false);
    rect = rects[faceName];
  } else {
    const f = cube.faces?.[faceName];
    if (!f || f.enabled === false) return null;
    rect = [f.uv[0], f.uv[1], f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]];
  }
  if (!rect) return null;
  const [u0, v0, u1, v1] = rect;
  const w = Math.round(Math.abs(u1 - u0));
  const h = Math.round(Math.abs(v1 - v0));
  const flipX = u1 < u0;
  const flipY = v1 < v0;
  const minX = Math.round(Math.min(u0, u1));
  const minY = Math.round(Math.min(v0, v1));
  return {
    minX,
    minY,
    w,
    h,
    flipX,
    flipY,
    toCanvas(lx, ly) {
      const cx = flipX ? (minX + w - 1 - lx) : (minX + lx);
      const cy = flipY ? (minY + h - 1 - ly) : (minY + ly);
      return [cx, cy];
    },
  };
}

function matchesCubeToken(cube, token) {
  if (token.startsWith('bone:')) return cube.bone === token.slice(5);
  if (token.includes('*')) {
    const re = new RegExp('^' + token.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return re.test(cube.name) || re.test(cube.bone || '');
  }
  return cube.name === token || cube.uuid === token;
}

function selectCubes(project, target) {
  if (!target || target === 'all' || target === '*') {
    return project.cubes.filter((c) => c.export !== false);
  }
  if (Array.isArray(target)) {
    return project.cubes.filter((c) => target.some((tok) => matchesCubeToken(c, String(tok))));
  }
  const str = String(target);
  const exact = project.cubes.filter((c) => matchesCubeToken(c, str));
  if (exact.length > 0) return exact;
  // Fall back to bone name match
  return project.cubes.filter((c) => c.bone === str);
}

function selectFaces(faceSpec) {
  if (!faceSpec || faceSpec === 'all' || faceSpec === '*') return FACE_NAMES;
  if (faceSpec === 'sides') return ['north', 'east', 'south', 'west'];
  if (Array.isArray(faceSpec)) return faceSpec.filter((f) => FACE_NAMES.includes(f));
  return FACE_NAMES.includes(faceSpec) ? [faceSpec] : [];
}

function getFaceShadeFactor(faceName) {
  switch (faceName) {
    case 'up': return 1.08;
    case 'north': return 0.98;
    case 'south': return 0.93;
    case 'east': return 0.89;
    case 'west': return 0.89;
    case 'down': return 0.72;
    default: return 1.0;
  }
}

function drawRectOn(putPixel, x0, y0, w, h, col, filled = true) {
  const xi = Math.floor(x0);
  const yi = Math.floor(y0);
  const wi = Math.max(0, Math.floor(w));
  const hi = Math.max(0, Math.floor(h));
  for (let y = yi; y < yi + hi; y++) {
    for (let x = xi; x < xi + wi; x++) {
      if (filled || x === xi || x === xi + wi - 1 || y === yi || y === yi + hi - 1) {
        putPixel(x, y, col);
      }
    }
  }
}

function drawLineOn(putPixel, x0, y0, x1, y1, col) {
  let dx = Math.abs(Math.round(x1) - Math.round(x0));
  let dy = Math.abs(Math.round(y1) - Math.round(y0));
  let sx = x0 < x1 ? 1 : -1;
  let sy = y0 < y1 ? 1 : -1;
  let x = Math.round(x0);
  let y = Math.round(y0);
  let err = dx - dy;
  for (let guard = 0; guard < 4096; guard++) {
    putPixel(x, y, col);
    if (x === Math.round(x1) && y === Math.round(y1)) break;
    const e2 = err * 2;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

function drawEllipseOn(putPixel, cx, cy, rx, ry, col, filled = true) {
  const rxSafe = Math.max(0.5, rx);
  const rySafe = Math.max(0.5, ry);
  for (let y = Math.floor(cy - rySafe); y <= Math.ceil(cy + rySafe); y++) {
    for (let x = Math.floor(cx - rxSafe); x <= Math.ceil(cx + rxSafe); x++) {
      const dx = (x - cx) / rxSafe;
      const dy = (y - cy) / rySafe;
      const d = dx * dx + dy * dy;
      if (filled ? d <= 1.0 : (d <= 1.05 && d >= 0.62)) {
        putPixel(x, y, col);
      }
    }
  }
}

function applyProceduralMaterial(tex, map, op) {
  const base = parseColor(op.color ?? op.base, [140, 145, 155, 255]);
  const secondary = (op.color2 ?? op.secondary) ? parseColor(op.color2 ?? op.secondary) : scaleColor(base, 0.72);
  const accent = op.accent ? parseColor(op.accent) : scaleColor(base, 1.25);
  const seed = Number(op.seed ?? 1);
  const rawAmt = Number(op.amount ?? 0.14);
  const amount = clamp(rawAmt > 1 ? rawAmt / 100 : rawAmt, 0, 0.9);
  const style = op.material || op.style || 'noise';

  for (let ly = 0; ly < map.h; ly++) {
    for (let lx = 0; lx < map.w; lx++) {
      const [cx, cy] = map.toCanvas(lx, ly);
      const n = hash2D(lx, ly, seed);
      const isEdge = lx === 0 || ly === 0 || lx === map.w - 1 || ly === map.h - 1;
      const isCorner = (lx === 0 || lx === map.w - 1) && (ly === 0 || ly === map.h - 1);
      let col = base;

      if (style === 'noise' || style === 'speckle') {
        const f = 1 + (n * 2 - 1) * amount;
        col = scaleColor(base, f);
      } else if (style === 'wood') {
        const plankRow = Math.floor(ly / Math.max(2, op.band || 3));
        const plankSeam = (ly % Math.max(2, op.band || 3)) === 0;
        const grain = hash2D(Math.floor(lx / 2), plankRow * 7 + ly, seed);
        const f = plankSeam ? 0.72 : (0.9 + grain * 0.22 + (n - 0.5) * 0.08);
        col = scaleColor(lerpColor(base, secondary, (plankRow & 1) * 0.25), f);
      } else if (style === 'stone' || style === 'cobble') {
        const block = hash2D(Math.floor(lx / 2), Math.floor(ly / 2), seed);
        const crack = n < 0.09 ? 0.78 : (n > 0.92 ? 1.12 : 1.0);
        col = scaleColor(lerpColor(base, secondary, block * 0.55), crack);
      } else if (style === 'bricks') {
        const bh = Math.max(2, Math.floor(op.brick_h || 3));
        const bw = Math.max(3, Math.floor(op.brick_w || 6));
        const row = Math.floor(ly / bh);
        const offsetX = (row & 1) ? Math.floor(bw / 2) : 0;
        const mortar = (ly % bh === 0) || ((lx + offsetX) % bw === 0);
        if (mortar) {
          col = secondary;
        } else {
          const brickNoise = hash2D(Math.floor((lx + offsetX) / bw), row, seed);
          col = scaleColor(base, 0.88 + brickNoise * 0.22 + (n - 0.5) * 0.08);
        }
      } else if (style === 'metal' || style === 'armor_plate') {
        const brushed = 0.94 + hash2D(lx, Math.floor(ly / 1) * 3, seed) * 0.1;
        const streak = ((lx + ly) % 7 === 0) ? 1.1 : 1.0;
        col = scaleColor(base, brushed * streak);
        if (isEdge) col = scaleColor(secondary, 0.86);
        if (style === 'armor_plate' && isEdge && (lx === 0 || ly === 0)) col = scaleColor(accent, 0.92);
        if (op.rivets && ((lx === 1 || lx === map.w - 2) && (ly === 1 || ly === map.h - 2)) && map.w >= 4 && map.h >= 4) {
          col = accent;
        }
      } else if (style === 'scales') {
        const sx = lx % 3;
        const sy = (ly + (Math.floor(lx / 3) & 1)) % 3;
        const isRim = sy === 2 || (sx === 0 && sy === 1);
        col = isRim ? scaleColor(secondary, 0.88 + n * 0.1) : scaleColor(base, 0.95 + n * 0.14);
      } else if (style === 'stripes') {
        const period = Math.max(2, Math.floor(op.period || 2));
        const vertical = op.axis === 'x';
        const on = ((vertical ? lx : ly) % (period * 2)) < period;
        col = scaleColor(on ? base : secondary, 0.95 + n * 0.08);
      } else if (style === 'checker') {
        const s = Math.max(1, Math.floor(op.size || 2));
        const on = ((Math.floor(lx / s) + Math.floor(ly / s)) & 1) === 0;
        col = on ? base : secondary;
      } else if (style === 'glow' || style === 'emissive') {
        const cxMid = (map.w - 1) / 2;
        const cyMid = (map.h - 1) / 2;
        const maxD = Math.max(1, Math.hypot(cxMid, cyMid));
        const d = Math.hypot(lx - cxMid, ly - cyMid) / maxD;
        col = lerpColor(accent, base, d);
      } else if (style === 'bevel') {
        if (lx === 0 || ly === 0) col = accent;
        else if (lx === map.w - 1 || ly === map.h - 1) col = secondary;
        else col = scaleColor(base, 0.96 + (n - 0.5) * amount);
      } else if (style === 'fabric' || style === 'fur') {
        const strand = ((lx + Math.floor(hash2D(lx, 0, seed) * 2)) & 1) === 0 ? 1.06 : 0.92;
        col = scaleColor(base, strand + (n - 0.5) * amount);
      }
      if (isCorner && op.round_corners) {
        col = secondary;
      }
      blendPixel(tex, cx, cy, col, Boolean(op.overwrite));
    }
  }
}

/**
 * Apply a single declarative paint operation to a texture buffer (mutates tex.rgba).
 */
export function applyPaintOp(project, tex, op) {
  if (!op || typeof op !== 'object') throw new Error('Paint operation must be an object');
  const overwrite = Boolean(op.overwrite);

  switch (op.type) {
    case 'fill_canvas': {
      const col = parseColor(op.color, [0, 0, 0, 0]);
      for (let y = 0; y < tex.height; y++) {
        for (let x = 0; x < tex.width; x++) {
          blendPixel(tex, x, y, col, true);
        }
      }
      return { op: 'fill_canvas' };
    }

    case 'fill_cube':
    case 'fill_face': {
      const cubes = selectCubes(project, op.cube ?? op.target ?? 'all');
      const faces = op.type === 'fill_face' ? selectFaces(op.face || op.faces || 'north') : selectFaces(op.faces || op.face || 'all');
      const base = parseColor(op.color, [160, 165, 175, 255]);
      const directional = op.directional_shade !== false;
      let painted = 0;
      for (const cube of cubes) {
        for (const fn of faces) {
          const map = resolveFaceMapping(cube, fn);
          if (!map || map.w <= 0 || map.h <= 0) continue;
          const custom = op.face_colors?.[fn];
          let col = custom ? parseColor(custom) : base;
          if (!custom && directional) col = scaleColor(col, getFaceShadeFactor(fn));
          for (let ly = 0; ly < map.h; ly++) {
            for (let lx = 0; lx < map.w; lx++) {
              const [cx, cy] = map.toCanvas(lx, ly);
              blendPixel(tex, cx, cy, col, overwrite);
            }
          }
          painted++;
        }
      }
      return { op: op.type, faces_painted: painted };
    }

    case 'set_pixel': {
      const col = parseColor(op.color);
      if (op.cube) {
        const cubes = selectCubes(project, op.cube);
        const fn = op.face || 'north';
        for (const cube of cubes) {
          const map = resolveFaceMapping(cube, fn);
          if (!map) continue;
          const [cx, cy] = map.toCanvas(op.x || 0, op.y || 0);
          blendPixel(tex, cx, cy, col, overwrite);
        }
      } else {
        blendPixel(tex, op.x || 0, op.y || 0, col, overwrite);
      }
      return { op: 'set_pixel' };
    }

    case 'draw_rect': {
      const col = parseColor(op.color);
      const filled = op.filled !== false;
      if (op.cube) {
        const cubes = selectCubes(project, op.cube);
        for (const cube of cubes) {
          for (const fn of selectFaces(op.face || 'north')) {
            const map = resolveFaceMapping(cube, fn);
            if (!map) continue;
            drawRectOn(
              (lx, ly, c) => {
                if (lx < 0 || ly < 0 || lx >= map.w || ly >= map.h) return;
                const [cx, cy] = map.toCanvas(lx, ly);
                blendPixel(tex, cx, cy, c, overwrite);
              },
              op.x ?? 0,
              op.y ?? 0,
              op.w ?? map.w,
              op.h ?? map.h,
              col,
              filled,
            );
          }
        }
      } else {
        drawRectOn((x, y, c) => blendPixel(tex, x, y, c, overwrite), op.x ?? 0, op.y ?? 0, op.w ?? 1, op.h ?? 1, col, filled);
      }
      return { op: 'draw_rect' };
    }

    case 'draw_line': {
      const col = parseColor(op.color);
      if (op.cube) {
        const cubes = selectCubes(project, op.cube);
        for (const cube of cubes) {
          const map = resolveFaceMapping(cube, op.face || 'north');
          if (!map) continue;
          drawLineOn((lx, ly, c) => {
            if (lx < 0 || ly < 0 || lx >= map.w || ly >= map.h) return;
            const [cx, cy] = map.toCanvas(lx, ly);
            blendPixel(tex, cx, cy, c, overwrite);
          }, op.x0 ?? 0, op.y0 ?? 0, op.x1 ?? (map.w - 1), op.y1 ?? (map.h - 1), col);
        }
      } else {
        drawLineOn((x, y, c) => blendPixel(tex, x, y, c, overwrite), op.x0 ?? 0, op.y0 ?? 0, op.x1 ?? 0, op.y1 ?? 0, col);
      }
      return { op: 'draw_line' };
    }

    case 'draw_circle':
    case 'draw_ellipse': {
      const col = parseColor(op.color);
      const filled = op.filled !== false;
      const rx = Number(op.rx ?? op.r ?? 2);
      const ry = Number(op.ry ?? op.r ?? 2);
      if (op.cube) {
        for (const cube of selectCubes(project, op.cube)) {
          const map = resolveFaceMapping(cube, op.face || 'north');
          if (!map) continue;
          drawEllipseOn((lx, ly, c) => {
            if (lx < 0 || ly < 0 || lx >= map.w || ly >= map.h) return;
            const [cx, cy] = map.toCanvas(lx, ly);
            blendPixel(tex, cx, cy, c, overwrite);
          }, op.cx ?? (map.w - 1) / 2, op.cy ?? (map.h - 1) / 2, rx, ry, col, filled);
        }
      } else {
        drawEllipseOn((x, y, c) => blendPixel(tex, x, y, c, overwrite), op.cx ?? 0, op.cy ?? 0, rx, ry, col, filled);
      }
      return { op: op.type };
    }

    case 'draw_pattern': {
      // Stamp an ASCII pixel-art matrix onto a cube face or canvas position!
      const rows = Array.isArray(op.rows) ? op.rows : [];
      const palette = op.palette || {};
      const scale = Math.max(1, Math.floor(Number(op.scale ?? 1)));
      const ox = Math.floor(Number(op.x ?? 0));
      const oy = Math.floor(Number(op.y ?? 0));

      const stampOn = (put) => {
        for (let r = 0; r < rows.length; r++) {
          const line = String(rows[r]);
          for (let c = 0; c < line.length; c++) {
            const sym = line[c];
            if (sym === ' ' || (sym === '.' && !palette['.'])) continue;
            if (!(sym in palette)) continue;
            const col = parseColor(palette[sym]);
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                put(ox + c * scale + sx, oy + r * scale + sy, col);
              }
            }
          }
        }
      };

      if (op.cube) {
        for (const cube of selectCubes(project, op.cube)) {
          for (const fn of selectFaces(op.face || 'north')) {
            const map = resolveFaceMapping(cube, fn);
            if (!map) continue;
            stampOn((lx, ly, col) => {
              if (lx < 0 || ly < 0 || lx >= map.w || ly >= map.h) return;
              const [cx, cy] = map.toCanvas(lx, ly);
              blendPixel(tex, cx, cy, col, overwrite);
            });
          }
        }
      } else {
        stampOn((x, y, col) => blendPixel(tex, x, y, col, overwrite));
      }
      return { op: 'draw_pattern', rows: rows.length };
    }

    case 'gradient': {
      const fromCol = parseColor(op.from || op.color, [200, 200, 210, 255]);
      const toCol = parseColor(op.to || op.color2, [60, 65, 80, 255]);
      const dir = op.direction || 'vertical'; // vertical | horizontal | diagonal | radial
      const applyRect = (map) => {
        const w = Math.max(1, map.w);
        const h = Math.max(1, map.h);
        for (let ly = 0; ly < h; ly++) {
          for (let lx = 0; lx < w; lx++) {
            let t = 0;
            if (dir === 'horizontal') t = w > 1 ? lx / (w - 1) : 0.5;
            else if (dir === 'diagonal') t = (lx / Math.max(1, w - 1) + ly / Math.max(1, h - 1)) * 0.5;
            else if (dir === 'radial') {
              const dx = lx - (w - 1) / 2;
              const dy = ly - (h - 1) / 2;
              t = Math.hypot(dx, dy) / Math.max(1, Math.hypot((w - 1) / 2, (h - 1) / 2));
            } else {
              t = h > 1 ? ly / (h - 1) : 0.5;
            }
            const [cx, cy] = map.toCanvas(lx, ly);
            blendPixel(tex, cx, cy, lerpColor(fromCol, toCol, t), overwrite);
          }
        }
      };

      if (op.cube || op.target) {
        for (const cube of selectCubes(project, op.cube ?? op.target)) {
          for (const fn of selectFaces(op.faces || op.face || 'all')) {
            const map = resolveFaceMapping(cube, fn);
            if (map && map.w > 0 && map.h > 0) applyRect(map);
          }
        }
      } else {
        applyRect({ w: tex.width, h: tex.height, toCanvas: (x, y) => [x, y] });
      }
      return { op: 'gradient', direction: dir };
    }

    case 'material': {
      const cubes = selectCubes(project, op.cube ?? op.target ?? 'all');
      const faces = selectFaces(op.faces || op.face || 'all');
      let count = 0;
      for (const cube of cubes) {
        for (const fn of faces) {
          const map = resolveFaceMapping(cube, fn);
          if (!map || map.w <= 0 || map.h <= 0) continue;
          applyProceduralMaterial(tex, map, op);
          count++;
        }
      }
      return { op: 'material', style: op.material || op.style || 'noise', faces_painted: count };
    }

    case 'border': {
      const col = parseColor(op.color, [20, 22, 28, 120]);
      const thickness = Math.max(1, Math.floor(Number(op.thickness ?? 1)));
      for (const cube of selectCubes(project, op.cube ?? op.target ?? 'all')) {
        for (const fn of selectFaces(op.faces || op.face || 'all')) {
          const map = resolveFaceMapping(cube, fn);
          if (!map || map.w <= 0 || map.h <= 0) continue;
          for (let ly = 0; ly < map.h; ly++) {
            for (let lx = 0; lx < map.w; lx++) {
              if (lx < thickness || ly < thickness || lx >= map.w - thickness || ly >= map.h - thickness) {
                const [cx, cy] = map.toCanvas(lx, ly);
                blendPixel(tex, cx, cy, col, overwrite);
              }
            }
          }
        }
      }
      return { op: 'border' };
    }

    case 'auto_shade': {
      // Minecraft-style directional lighting + subtle vertical AO + crease border darkening
      const strength = clamp(Number(op.strength ?? 0.22), 0, 0.8);
      const borderDarken = clamp(Number(op.edge_ao ?? 0.14), 0, 0.6);
      let shaded = 0;
      for (const cube of selectCubes(project, op.cube ?? op.target ?? 'all')) {
        for (const fn of selectFaces(op.faces || op.face || 'all')) {
          const map = resolveFaceMapping(cube, fn);
          if (!map || map.w <= 0 || map.h <= 0) continue;
          const dirFactor = 1 + (getFaceShadeFactor(fn) - 1) * (strength / 0.22);
          for (let ly = 0; ly < map.h; ly++) {
            const vGrad = (fn === 'up' || fn === 'down') ? 1 : (1.04 - 0.12 * (ly / Math.max(1, map.h - 1)));
            for (let lx = 0; lx < map.w; lx++) {
              const [cx, cy] = map.toCanvas(lx, ly);
              const px = readPixel(tex, cx, cy);
              if (px[3] === 0) continue;
              const isEdge = lx === 0 || ly === 0 || lx === map.w - 1 || ly === map.h - 1;
              const ao = isEdge ? (1 - borderDarken) : 1.0;
              const total = dirFactor * (1 + (vGrad - 1) * (strength / 0.22)) * ao;
              blendPixel(tex, cx, cy, scaleColor(px, total), true);
            }
          }
          shaded++;
        }
      }
      return { op: 'auto_shade', faces_shaded: shaded };
    }

    case 'copy_rect': {
      const sx = Math.floor(Number(op.sx ?? op.src_x ?? 0));
      const sy = Math.floor(Number(op.sy ?? op.src_y ?? 0));
      const w = Math.floor(Number(op.w ?? 0));
      const h = Math.floor(Number(op.h ?? 0));
      const dx = Math.floor(Number(op.dx ?? op.dst_x ?? 0));
      const dy = Math.floor(Number(op.dy ?? op.dst_y ?? 0));
      const flipX = Boolean(op.flip_x);
      const flipY = Boolean(op.flip_y);
      const snap = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = readPixel(tex, sx + x, sy + y);
          const idx = (y * w + x) * 4;
          snap.set(p, idx);
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const srcX = flipX ? (w - 1 - x) : x;
          const srcY = flipY ? (h - 1 - y) : y;
          const idx = (srcY * w + srcX) * 4;
          blendPixel(tex, dx + x, dy + y, [snap[idx], snap[idx + 1], snap[idx + 2], snap[idx + 3]], overwrite);
        }
      }
      return { op: 'copy_rect' };
    }

    case 'flood_fill': {
      const startX = clamp(Math.floor(Number(op.x ?? 0)), 0, tex.width - 1);
      const startY = clamp(Math.floor(Number(op.y ?? 0)), 0, tex.height - 1);
      const replacement = parseColor(op.color);
      const targetCol = readPixel(tex, startX, startY);
      const tol = Math.max(0, Number(op.tolerance ?? 0));
      const matches = (c) => Math.abs(c[0] - targetCol[0]) <= tol
        && Math.abs(c[1] - targetCol[1]) <= tol
        && Math.abs(c[2] - targetCol[2]) <= tol
        && Math.abs(c[3] - targetCol[3]) <= tol;
      if (matches(replacement) && tol === 0) return { op: 'flood_fill', filled: 0 };
      const visited = new Uint8Array(tex.width * tex.height);
      const stack = [[startX, startY]];
      let filled = 0;
      while (stack.length > 0 && filled < tex.width * tex.height) {
        const [x, y] = stack.pop();
        if (x < 0 || y < 0 || x >= tex.width || y >= tex.height) continue;
        const vIdx = y * tex.width + x;
        if (visited[vIdx]) continue;
        visited[vIdx] = 1;
        if (!matches(readPixel(tex, x, y))) continue;
        blendPixel(tex, x, y, replacement, true);
        filled++;
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
      return { op: 'flood_fill', filled };
    }

    case 'adjust_brightness': {
      const factor = Number(op.factor ?? 1.0);
      for (let i = 0; i < tex.rgba.length; i += 4) {
        if (tex.rgba[i + 3] === 0) continue;
        tex.rgba[i] = clamp(Math.round(tex.rgba[i] * factor), 0, 255);
        tex.rgba[i + 1] = clamp(Math.round(tex.rgba[i + 1] * factor), 0, 255);
        tex.rgba[i + 2] = clamp(Math.round(tex.rgba[i + 2] * factor), 0, 255);
      }
      return { op: 'adjust_brightness', factor };
    }

    default:
      throw new Error(`Unknown paint op type '${op.type}'`);
  }
}

export function runPaintPipeline(project, ops, baseTexture = null) {
  const tex = baseTexture
    ? { width: baseTexture.width, height: baseTexture.height, rgba: new Uint8Array(baseTexture.rgba) }
    : createTexture(project.texture_width || 16, project.texture_height || 16, null);
  const results = [];
  for (const op of ops || []) {
    results.push(applyPaintOp(project, tex, op));
  }
  return { texture: tex, png: encodePNG(tex.width, tex.height, tex.rgba), results };
}

/**
 * Inspect a PNG texture buffer for dimensions, transparency, color palette, and UV island coverage.
 */
export function inspectTexture(tex, project = null) {
  const total = tex.width * tex.height;
  let opaque = 0;
  let transparent = 0;
  const counts = new Map();
  for (let i = 0; i < tex.rgba.length; i += 4) {
    const a = tex.rgba[i + 3];
    if (a < 16) {
      transparent++;
      continue;
    }
    opaque++;
    const hex = '#'
      + tex.rgba[i].toString(16).padStart(2, '0')
      + tex.rgba[i + 1].toString(16).padStart(2, '0')
      + tex.rgba[i + 2].toString(16).padStart(2, '0');
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  const topColors = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([hex, pixels]) => ({ hex, pixels }));

  let uvCoverage = null;
  if (project) {
    let expected = 0;
    let painted = 0;
    const seen = new Set();
    for (const cube of project.cubes) {
      if (cube.export === false) continue;
      for (const fn of FACE_NAMES) {
        const map = resolveFaceMapping(cube, fn);
        if (!map || map.w <= 0 || map.h <= 0) continue;
        for (let ly = 0; ly < map.h; ly++) {
          for (let lx = 0; lx < map.w; lx++) {
            const [cx, cy] = map.toCanvas(lx, ly);
            if (cx < 0 || cy < 0 || cx >= tex.width || cy >= tex.height) continue;
            const key = cy * tex.width + cx;
            if (seen.has(key)) continue;
            seen.add(key);
            expected++;
            if (tex.rgba[key * 4 + 3] >= 16) painted++;
          }
        }
      }
    }
    uvCoverage = {
      expected_pixels: expected,
      painted_pixels: painted,
      coverage_ratio: expected > 0 ? Math.round((painted / expected) * 10000) / 10000 : 1,
    };
  }

  return {
    width: tex.width,
    height: tex.height,
    total_pixels: total,
    opaque_pixels: opaque,
    transparent_pixels: transparent,
    unique_colors: counts.size,
    top_colors: topColors,
    uv_coverage: uvCoverage,
  };
}

export function describeCubeUVMap(project) {
  return project.cubes
    .filter((c) => c.export !== false)
    .map((c) => {
      const size = getCubeSize(c, false);
      const faces = {};
      for (const fn of FACE_NAMES) {
        const m = resolveFaceMapping(c, fn);
        if (m) faces[fn] = { x: m.minX, y: m.minY, w: m.w, h: m.h, flip_x: m.flipX, flip_y: m.flipY };
      }
      return { name: c.name, bone: c.bone, box_uv: c.box_uv, size, faces };
    });
}
