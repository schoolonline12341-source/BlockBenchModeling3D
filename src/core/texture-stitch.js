/**
 * Clean-room multi-texture atlas stitcher with linear per-face UV remapping.
 * Converts targeted `box_uv: true` cubes to per-face via `bakeBoxUVIntoFaces`
 * and leaves negative `uv_size` flips and `rotation` untouched.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { roundNum } from './math.js';
import { FACE_NAMES } from './model.js';
import { decodePNG, encodePNG } from './png.js';
import { bakeBoxUVIntoFaces } from './uv.js';

function nextPow2(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/**
 * Stitch multiple PNG sources into one atlas and linearly remap targeted cube UV rects.
 */
export function stitchTextures(project, sources, opts = {}) {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new Error('stitchTextures: sources must be a non-empty array');
  }

  // Validate all inputs and cube assignments BEFORE mutating project
  const validated = [];
  const claimedUuids = new Set();
  const projectCubes = project.cubes || [];

  for (const src of sources) {
    const rawSource = src.source ?? src.path;
    let img;
    if (typeof rawSource === 'string') {
      img = decodePNG(readFileSync(rawSource));
    } else if (rawSource && typeof rawSource === 'object') {
      img = rawSource;
    } else {
      throw new Error(`stitchTextures: source '${src.id || '?'}' missing image buffer or path`);
    }
    const srcW = Math.floor(Number(img.width));
    const srcH = Math.floor(Number(img.height));
    if (!(srcW > 0 && srcH > 0) || !img.rgba || img.rgba.length < srcW * srcH * 4) {
      throw new Error(`stitchTextures: source '${src.id || '?'}' has invalid RGBA dimensions`);
    }

    const u0 = Number(src.uv_region?.uv?.[0] ?? 0);
    const v0 = Number(src.uv_region?.uv?.[1] ?? 0);
    const inW = Number(src.uv_region?.uv_size?.[0] ?? srcW);
    const inH = Number(src.uv_region?.uv_size?.[1] ?? srcH);
    if (!Number.isFinite(inW) || !Number.isFinite(inH) || inW === 0 || inH === 0) {
      throw new Error('stitchTextures: uv_region size must be non-zero');
    }

    const tokens = Array.isArray(src.cubes) ? src.cubes : [];
    const targetMode = src.target === 'bone' ? 'bone' : 'cubes';
    const matched = [];
    const unmatched = [];
    const seenInSrc = new Set();

    for (const tok of tokens) {
      let hits;
      if (targetMode === 'bone') {
        const tl = String(tok).toLowerCase();
        hits = projectCubes.filter((c) => String(c.bone || '').toLowerCase() === tl);
      } else {
        hits = projectCubes.filter((c) => c.name === tok || c.uuid === tok);
      }
      if (hits.length === 0) {
        unmatched.push(String(tok));
      } else {
        for (const c of hits) {
          if (seenInSrc.has(c.uuid)) continue;
          if (claimedUuids.has(c.uuid)) {
            throw new Error(`Cube '${c.name}' assigned to two stitch sources`);
          }
          seenInSrc.add(c.uuid);
          claimedUuids.add(c.uuid);
          matched.push(c);
        }
      }
    }
    if (unmatched.length > 0) {
      throw new Error(`stitchTextures: source '${src.id || '?'}' matched no cube for: ${unmatched.join(', ')}`);
    }

    validated.push({
      id: String(src.id || `src_${validated.length}`),
      srcW,
      srcH,
      srcRgba: img.rgba,
      u0,
      v0,
      inW,
      inH,
      scale: Math.max(1, Math.floor(Number(src.scale || 1))),
      cubes: matched,
    });
  }

  // Shelf-pack placements
  const pad = Math.max(0, Math.min(8, Math.round(Number(opts.padding ?? 2))));
  const maxWidth = Math.max(16, Math.round(Number(opts.maxWidth || 256)));
  const placements = [];
  let x = 0;
  let y = 0;
  let shelfH = 0;
  for (const item of validated) {
    const wOut = item.srcW * item.scale;
    const hOut = item.srcH * item.scale;
    if (x > 0 && x + wOut > maxWidth) {
      y += shelfH + pad;
      x = 0;
      shelfH = 0;
    }
    placements.push({ ...item, dx: x, dy: y, w: wOut, h: hOut });
    x += wOut + pad;
    shelfH = Math.max(shelfH, hOut);
  }

  const usedW = Math.max(0, ...placements.map((p) => p.dx + p.w));
  const usedH = Math.max(0, ...placements.map((p) => p.dy + p.h));
  const baseW = Math.max(16, usedW + pad);
  const baseH = Math.max(16, usedH + pad);
  const atlasW = opts.powerOfTwo !== false ? nextPow2(baseW) : baseW;
  const atlasH = opts.powerOfTwo !== false ? nextPow2(baseH) : baseH;
  const atlasRgba = new Uint8Array(atlasW * atlasH * 4);

  // Paste pixels with nearest-neighbor scaling
  for (const pl of placements) {
    for (let py = 0; py < pl.h; py++) {
      const sy = Math.max(0, Math.min(pl.srcH - 1, Math.floor(pl.v0 + (py * pl.inH) / pl.h)));
      for (let px = 0; px < pl.w; px++) {
        const sx = Math.max(0, Math.min(pl.srcW - 1, Math.floor(pl.u0 + (px * pl.inW) / pl.w)));
        const so = (sy * pl.srcW + sx) * 4;
        const doff = ((pl.dy + py) * atlasW + (pl.dx + px)) * 4;
        atlasRgba[doff] = pl.srcRgba[so];
        atlasRgba[doff + 1] = pl.srcRgba[so + 1];
        atlasRgba[doff + 2] = pl.srcRgba[so + 2];
        atlasRgba[doff + 3] = pl.srcRgba[so + 3];
      }
    }
  }

  // Convert targeted Box UV cubes and linearly remap all face UV rects
  for (const pl of placements) {
    const { dx, dy, w: wOut, h: hOut, u0, v0, inW, inH } = pl;
    for (const cube of pl.cubes) {
      if (cube.box_uv === true) bakeBoxUVIntoFaces(cube);
      cube.box_uv = false;
      for (const fn of FACE_NAMES) {
        const f = cube.faces?.[fn];
        if (!f) continue;
        f.uv = [
          roundNum(dx + ((f.uv[0] - u0) / inW) * wOut, 6),
          roundNum(dy + ((f.uv[1] - v0) / inH) * hOut, 6),
        ];
        f.uv_size = [
          roundNum(f.uv_size[0] * (wOut / inW), 6),
          roundNum(f.uv_size[1] * (hOut / inH), 6),
        ];
      }
    }
  }

  project.texture_width = atlasW;
  project.texture_height = atlasH;
  project.box_uv = projectCubes.length > 0 && projectCubes.every((c) => c.box_uv);

  if (typeof opts.save_texture === 'string' && opts.save_texture.length > 0) {
    mkdirSync(dirname(opts.save_texture), { recursive: true });
    writeFileSync(opts.save_texture, encodePNG(atlasW, atlasH, atlasRgba));
  }

  return {
    atlasWidth: atlasW,
    atlasHeight: atlasH,
    placements: placements.map((p) => ({
      id: p.id,
      dx: p.dx,
      dy: p.dy,
      w: p.w,
      h: p.h,
      cubeCount: p.cubes.length,
    })),
    texture: { width: atlasW, height: atlasH, rgba: atlasRgba },
  };
}
