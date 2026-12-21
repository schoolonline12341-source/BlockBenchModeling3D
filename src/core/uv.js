/**
 * Bedrock Box UV layout, per-face UV conversion, shelf atlas packer, and PNG template sheet generator.
 */

import { FACE_NAMES, getCubeSize } from './model.js';
import { decodePNG, encodePNG } from './png.js';

export const FACE_COLORS = {
  north: [70, 145, 255, 255],
  east: [255, 95, 95, 255],
  south: [90, 210, 130, 255],
  west: [255, 195, 70, 255],
  up: [175, 115, 255, 255],
  down: [110, 215, 230, 255],
};

/**
 * Compute Box UV pixel rectangles for all 6 faces of a cube, matching Blockbench's exact layout.
 * Returns { north, east, south, west, up, down }, each with [u1, v1, u2, v2].
 */
export function computeBoxUVRects(cube, allowFloat = false) {
  const [w, h, d] = getCubeSize(cube, !allowFloat).map((v) => Math.max(0, v));
  const [ox, oy] = cube.uv_offset || [0, 0];

  const list = [
    { face: 'east', from: [0, d], size: [d, h] },
    { face: 'west', from: [d + w, d], size: [d, h] },
    { face: 'up', from: [d + w, d], size: [-w, -d] },
    { face: 'down', from: [d + w * 2, 0], size: [-w, d] },
    { face: 'south', from: [d * 2 + w, d], size: [w, h] },
    { face: 'north', from: [d, d], size: [w, h] },
  ];

  if (cube.mirror_uv) {
    for (const f of list) {
      f.from[0] += f.size[0];
      f.size[0] *= -1;
    }
    // Swap east and west rectangles when mirrored
    const tmpFrom = list[0].from;
    const tmpSize = list[0].size;
    list[0].from = list[1].from;
    list[0].size = list[1].size;
    list[1].from = tmpFrom;
    list[1].size = tmpSize;
  }

  const out = {};
  for (const f of list) {
    out[f.face] = [
      ox + f.from[0],
      oy + f.from[1],
      ox + f.from[0] + f.size[0],
      oy + f.from[1] + f.size[1],
    ];
  }
  return out;
}

/**
 * Bake a cube's current Box UV layout into its 6 per-face UV entries and set `cube.box_uv = false`.
 * Preserves existing `material_instance` values and does not pre-flip `up`/`down` UV signs.
 */
export function bakeBoxUVIntoFaces(cube) {
  const r = computeBoxUVRects(cube, false);
  const faces = {};
  for (const fn of FACE_NAMES) {
    faces[fn] = {
      uv: [r[fn][0], r[fn][1]],
      uv_size: [r[fn][2] - r[fn][0], r[fn][3] - r[fn][1]],
      rotation: 0,
      material_instance: cube.faces?.[fn]?.material_instance ?? null,
      enabled: true,
    };
  }
  cube.faces = faces;
  cube.box_uv = false;
  return cube;
}

/**
 * Spread RGB from nearby UV island texels (alpha >= 16) into transparent gutter texels (alpha === 0)
 * without modifying alpha on any pixel or chain-donating beyond `radius`.
 */
export function dilateTextureGutters(texObj, islandMask = null, radius = 4) {
  const w = Math.floor(Number(texObj?.width));
  const h = Math.floor(Number(texObj?.height));
  if (!(w > 0 && h > 0) || !texObj?.rgba || texObj.rgba.length < w * h * 4) {
    throw new Error('dilateTextureGutters: invalid texture object');
  }
  const r = Math.max(0, Math.floor(Number(radius) || 0));
  if (r === 0) return texObj;

  const rgba = texObj.rgba;
  const before = rgba.slice();
  const isSrc = (i) => (islandMask ? islandMask[i] === 1 : before[i * 4 + 3] >= 16);

  const offsets = [];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx === 0 && dy === 0) continue;
      offsets.push([dx, dy, dx * dx + dy * dy]);
    }
  }
  offsets.sort((a, b) => (a[2] - b[2]) || (a[1] - b[1]) || (a[0] - b[0]));

  const jobs = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (isSrc(i) || before[i * 4 + 3] !== 0) continue;
      for (const [dx, dy] of offsets) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const ni = ny * w + nx;
        if (isSrc(ni) && before[ni * 4 + 3] >= 16) {
          jobs.push([i * 4, before[ni * 4], before[ni * 4 + 1], before[ni * 4 + 2]]);
          break;
        }
      }
    }
  }
  for (const [off, cr, cg, cb] of jobs) {
    rgba[off] = cr;
    rgba[off + 1] = cg;
    rgba[off + 2] = cb;
  }
  return texObj;
}

/**
 * Compute Box UV island footprint [width, height].
 */
export function getBoxUVFootprint(cube, allowFloat = false) {
  const [w, h, d] = getCubeSize(cube, !allowFloat).map((v) => Math.max(0, Math.ceil(v)));
  return [2 * (d + w), d + h];
}

function nextPow2(n) {
  let p = 16;
  while (p < n) p *= 2;
  return p;
}

function rectForCubeFace(cube, faceName) {
  if (cube.box_uv) {
    const rects = computeBoxUVRects(cube, false);
    return rects[faceName] || null;
  }
  const f = cube.faces?.[faceName];
  if (!f || f.enabled === false) return null;
  return [f.uv[0], f.uv[1], f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]];
}

function copyFaceRect(srcRgba, srcW, srcH, srcRect, dstRgba, dstW, dstH, dstRect, scaleX, scaleY) {
  const [su0, sv0, su1, sv1] = srcRect.map((v, i) => v * (i % 2 === 0 ? scaleX : scaleY));
  const [du0, dv0, du1, dv1] = dstRect.map((v, i) => v * (i % 2 === 0 ? scaleX : scaleY));
  const sw = Math.round(Math.abs(su1 - su0));
  const sh = Math.round(Math.abs(sv1 - sv0));
  const dw = Math.round(Math.abs(du1 - du0));
  const dh = Math.round(Math.abs(dv1 - dv0));
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return 0;

  const sMinX = Math.round(Math.min(su0, su1));
  const sMinY = Math.round(Math.min(sv0, sv1));
  const dMinX = Math.round(Math.min(du0, du1));
  const dMinY = Math.round(Math.min(dv0, dv1));
  const sFlipX = su1 < su0;
  const sFlipY = sv1 < sv0;
  const dFlipX = du1 < du0;
  const dFlipY = dv1 < dv0;

  let copied = 0;
  for (let ly = 0; ly < dh; ly++) {
    const syLocal = Math.min(sh - 1, Math.floor((ly * sh) / dh));
    const sy = sFlipY ? (sMinY + sh - 1 - syLocal) : (sMinY + syLocal);
    const dy = dFlipY ? (dMinY + dh - 1 - ly) : (dMinY + ly);
    if (sy < 0 || sy >= srcH || dy < 0 || dy >= dstH) continue;
    for (let lx = 0; lx < dw; lx++) {
      const sxLocal = Math.min(sw - 1, Math.floor((lx * sw) / dw));
      const sx = sFlipX ? (sMinX + sw - 1 - sxLocal) : (sMinX + sxLocal);
      const dx = dFlipX ? (dMinX + dw - 1 - lx) : (dMinX + lx);
      if (sx < 0 || sx >= srcW || dx < 0 || dx >= dstW) continue;
      const so = (sy * srcW + sx) * 4;
      const dof = (dy * dstW + dx) * 4;
      dstRgba[dof] = srcRgba[so];
      dstRgba[dof + 1] = srcRgba[so + 1];
      dstRgba[dof + 2] = srcRgba[so + 2];
      dstRgba[dof + 3] = srcRgba[so + 3];
      copied++;
    }
  }
  return copied;
}

/**
 * Deterministic shelf-packing atlas generator for Box UV cubes (and per-face cubes when requested).
 * Automatically resizes texture_width / texture_height to power-of-two dimensions, and when an
 * embedded PNG texture (or opts.texture) exists, remaps painted pixels onto the new UV layout.
 */
export function packUVAtlas(project, opts = {}) {
  const padding = Math.max(0, Math.min(8, Number(opts.padding ?? 0)));
  const powerOfTwo = opts.powerOfTwo !== false;
  const maxWidth = Math.max(16, Number(opts.maxWidth ?? 2048));
  const mode = opts.mode || (project.box_uv ? 'box_uv' : 'per_face');
  const shouldRemap = opts.remapTexture !== false;

  // Snapshot previous UV rects for pixel-preserving repack
  const oldTexW = Math.max(1, project.texture_width || 16);
  const oldTexH = Math.max(1, project.texture_height || 16);
  let srcTex = null;
  let embeddedTexEntry = null;
  if (shouldRemap) {
    if (opts.texture && opts.texture.rgba && opts.texture.width && opts.texture.height) {
      srcTex = opts.texture;
    } else {
      embeddedTexEntry = (project.textures || []).find((t) => typeof t?.source === 'string' && t.source.startsWith('data:image/png;base64,'));
      if (embeddedTexEntry) {
        srcTex = decodePNG(Buffer.from(embeddedTexEntry.source.slice('data:image/png;base64,'.length), 'base64'));
      }
    }
  }
  const oldRectsByUuid = new Map();
  if (srcTex) {
    for (const cube of project.cubes) {
      if (cube.export === false) continue;
      const faces = {};
      for (const fn of FACE_NAMES) {
        const r = rectForCubeFace(cube, fn);
        if (r) faces[fn] = r;
      }
      oldRectsByUuid.set(cube.uuid, faces);
    }
  }

  const items = [];
  if (mode === 'box_uv') {
    for (const cube of project.cubes) {
      if (cube.export === false) continue;
      const [iw, ih] = getBoxUVFootprint(cube, false);
      if (iw === 0 && ih === 0) continue;
      items.push({ kind: 'cube', cube, w: iw + padding, h: ih + padding, rawW: iw, rawH: ih });
    }
  } else {
    // Pure-translation per_face pack: preserves existing face.uv_size (including negative mirrors) and face.rotation intact!
    for (const cube of project.cubes) {
      if (cube.export === false) continue;
      if (cube.box_uv) {
        const rects = computeBoxUVRects(cube, false);
        for (const fn of FACE_NAMES) {
          const r = rects[fn];
          if (!r) continue;
          if (!cube.faces) cube.faces = {};
          cube.faces[fn] = {
            uv: [r[0], r[1]],
            uv_size: [r[2] - r[0], r[3] - r[1]],
            rotation: cube.faces[fn]?.rotation || 0,
            material_instance: cube.faces[fn]?.material_instance || null,
            enabled: cube.faces[fn]?.enabled !== false,
          };
        }
      }
      for (const faceName of FACE_NAMES) {
        const f = cube.faces?.[faceName];
        if (!f || f.enabled === false) continue;
        const u0 = Number(f.uv?.[0]) || 0;
        const v0 = Number(f.uv?.[1]) || 0;
        const uw = Number(f.uv_size?.[0]) || 0;
        const vh = Number(f.uv_size?.[1]) || 0;
        if (uw === 0 && vh === 0) continue;
        const minU = Math.min(u0, u0 + uw);
        const minV = Math.min(v0, v0 + vh);
        const spanW = Math.max(1, Math.ceil(Math.abs(uw)));
        const spanH = Math.max(1, Math.ceil(Math.abs(vh)));
        items.push({
          kind: 'face',
          cube,
          faceName,
          w: spanW + padding,
          h: spanH + padding,
          rawW: spanW,
          rawH: spanH,
          dxFromMin: u0 - minU,
          dyFromMin: v0 - minV,
        });
      }
    }
  }

  // Sort tallest first, then widest, then deterministic name order
  items.sort((a, b) => (b.h - a.h) || (b.w - a.w) || a.cube.name.localeCompare(b.cube.name));

  let totalArea = 0;
  let widest = 16;
  for (const it of items) {
    totalArea += it.w * it.h;
    if (it.w > widest) widest = it.w;
  }

  let atlasW = Math.min(maxWidth, Math.max(widest, Math.ceil(Math.sqrt(totalArea * 1.25))));
  if (powerOfTwo) atlasW = Math.min(maxWidth, nextPow2(atlasW));

  function tryPack(width) {
    let x = 0;
    let y = 0;
    let shelfH = 0;
    let usedW = 0;
    const placements = [];
    for (const it of items) {
      if (it.w > width) return null;
      if (x + it.w > width) {
        x = 0;
        y += shelfH;
        shelfH = 0;
      }
      placements.push({ it, x, y });
      x += it.w;
      if (x > usedW) usedW = x;
      if (it.h > shelfH) shelfH = it.h;
    }
    return { placements, usedW, usedH: y + shelfH };
  }

  let packed = tryPack(atlasW);
  while (!packed && atlasW < maxWidth) {
    atlasW = powerOfTwo ? Math.min(maxWidth, atlasW * 2) : Math.min(maxWidth, atlasW + 64);
    packed = tryPack(atlasW);
  }
  if (!packed) {
    throw new Error(`UV atlas exceeds maxWidth=${maxWidth}`);
  }

  // Apply coordinates
  const finalW = powerOfTwo ? nextPow2(Math.max(16, packed.usedW)) : Math.max(16, packed.usedW);
  const finalH = powerOfTwo ? nextPow2(Math.max(16, packed.usedH)) : Math.max(16, packed.usedH);

  const mappings = [];
  for (const { it, x, y } of packed.placements) {
    if (it.kind === 'cube') {
      it.cube.box_uv = true;
      it.cube.uv_offset = [x, y];
      mappings.push({ cube: it.cube.name, uuid: it.cube.uuid, uv_offset: [x, y], size: [it.rawW, it.rawH] });
    } else {
      it.cube.box_uv = false;
      const face = it.cube.faces[it.faceName];
      // Shift uv by pure translation so signed uv_size (mirroring) and uv_rotation stay untouched
      face.uv = [x + it.dxFromMin, y + it.dyFromMin];
      mappings.push({
        cube: it.cube.name,
        uuid: it.cube.uuid,
        face: it.faceName,
        uv: [...face.uv],
        uv_size: [...face.uv_size],
      });
    }
  }

  project.texture_width = finalW;
  project.texture_height = finalH;
  project.box_uv = mode === 'box_uv';

  // Remap existing painted texture pixels onto the new UV coordinates
  let remappedPixels = 0;
  let remappedTexture = null;
  if (srcTex) {
    const scaleX = Math.max(1, srcTex.width / oldTexW);
    const scaleY = Math.max(1, srcTex.height / oldTexH);
    const dstW = Math.max(1, Math.round(finalW * scaleX));
    const dstH = Math.max(1, Math.round(finalH * scaleY));
    const dstRgba = new Uint8Array(dstW * dstH * 4);
    for (const cube of project.cubes) {
      if (cube.export === false) continue;
      const oldFaces = oldRectsByUuid.get(cube.uuid);
      if (!oldFaces) continue;
      for (const fn of FACE_NAMES) {
        const sRect = oldFaces[fn];
        const dRect = rectForCubeFace(cube, fn);
        if (!sRect || !dRect) continue;
        remappedPixels += copyFaceRect(srcTex.rgba, srcTex.width, srcTex.height, sRect, dstRgba, dstW, dstH, dRect, scaleX, scaleY);
      }
    }
    remappedTexture = { width: dstW, height: dstH, rgba: dstRgba };
    const gutterRadius = Math.min(8, Math.max(0, Math.floor(Number(opts.gutter_dilation) || 0)));
    if (gutterRadius > 0) {
      const islandMask = new Uint8Array(dstW * dstH);
      const markRect = (rx, ry, rw, rh) => {
        const x0 = Math.min(rx, rx + rw);
        const x1 = Math.max(rx, rx + rw);
        const y0 = Math.min(ry, ry + rh);
        const y1 = Math.max(ry, ry + rh);
        const xs = Math.max(0, Math.min(dstW - 1, Math.floor(x0 * scaleX)));
        const xe = Math.max(0, Math.min(dstW, Math.ceil(x1 * scaleX)));
        const ys = Math.max(0, Math.min(dstH - 1, Math.floor(y0 * scaleY)));
        const ye = Math.max(0, Math.min(dstH, Math.ceil(y1 * scaleY)));
        for (let py = ys; py < ye; py++) {
          for (let px = xs; px < xe; px++) islandMask[py * dstW + px] = 1;
        }
      };
      for (const m of mappings) {
        if (m.uv_offset && m.size) {
          markRect(m.uv_offset[0], m.uv_offset[1], m.size[0], m.size[1]);
        } else if (m.uv && m.uv_size) {
          markRect(m.uv[0], m.uv[1], m.uv_size[0], m.uv_size[1]);
        }
      }
      dilateTextureGutters(remappedTexture, islandMask, gutterRadius);
    }
    if (embeddedTexEntry) {
      const png = encodePNG(dstW, dstH, dstRgba);
      embeddedTexEntry.width = dstW;
      embeddedTexEntry.height = dstH;
      embeddedTexEntry.source = `data:image/png;base64,${png.toString('base64')}`;
    }
  }

  const warnings = [];
  if (shouldRemap && !srcTex) {
    warnings.push('UVs were repacked without a source texture; painted pixels (if stored in an external PNG) were NOT remapped.');
  }

  return {
    mode,
    texture_width: finalW,
    texture_height: finalH,
    used_width: packed.usedW,
    used_height: packed.usedH,
    packed_items: mappings.length,
    texture_remapped: Boolean(remappedTexture),
    remapped_pixels: remappedPixels,
    ...(remappedTexture ? { texture: remappedTexture } : {}),
    warnings,
    mappings,
  };
}

function drawRect(rgba, texW, texH, x0, y0, x1, y1, color) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1)));
  const maxX = Math.min(texW, Math.floor(Math.max(x0, x1)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1)));
  const maxY = Math.min(texH, Math.floor(Math.max(y0, y1)));

  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) {
      const idx = (y * texW + x) * 4;
      const isBorder = x === minX || x === maxX - 1 || y === minY || y === maxY - 1;
      const shade = isBorder ? 0.65 : (((x + y) & 1) === 0 ? 1.0 : 0.88);
      rgba[idx] = Math.min(255, Math.round(color[0] * shade));
      rgba[idx + 1] = Math.min(255, Math.round(color[1] * shade));
      rgba[idx + 2] = Math.min(255, Math.round(color[2] * shade));
      rgba[idx + 3] = color[3];
    }
  }
}

/**
 * Generate a color-coded UV template PNG texture sheet for the current project.
 */
export function generateTemplateTexture(project, opts = {}) {
  const scale = Math.max(1, Math.min(8, Math.floor(Number(opts.scale ?? 1))));
  const texW = Math.max(1, Math.round(project.texture_width) * scale);
  const texH = Math.max(1, Math.round(project.texture_height) * scale);
  const rgba = new Uint8Array(texW * texH * 4);

  // Transparent background with faint checker if requested
  if (opts.background) {
    for (let y = 0; y < texH; y++) {
      for (let x = 0; x < texW; x++) {
        const idx = (y * texW + x) * 4;
        const c = ((Math.floor(x / scale) + Math.floor(y / scale)) & 1) === 0 ? 34 : 44;
        rgba[idx] = c;
        rgba[idx + 1] = c + 2;
        rgba[idx + 2] = c + 6;
        rgba[idx + 3] = 255;
      }
    }
  }

  for (const cube of project.cubes) {
    if (cube.export === false) continue;
    if (cube.box_uv) {
      const rects = computeBoxUVRects(cube, false);
      for (const [faceName, r] of Object.entries(rects)) {
        drawRect(rgba, texW, texH, r[0] * scale, r[1] * scale, r[2] * scale, r[3] * scale, FACE_COLORS[faceName]);
      }
    } else {
      for (const [faceName, f] of Object.entries(cube.faces || {})) {
        if (!f || f.enabled === false) continue;
        drawRect(
          rgba,
          texW,
          texH,
          f.uv[0] * scale,
          f.uv[1] * scale,
          (f.uv[0] + f.uv_size[0]) * scale,
          (f.uv[1] + f.uv_size[1]) * scale,
          FACE_COLORS[faceName] || [200, 200, 200, 255],
        );
      }
    }
  }

  return { width: texW, height: texH, rgba, png: encodePNG(texW, texH, rgba) };
}

/**
 * Find overlapping UV pixel coordinates across exported Box UV cubes.
 */
export function findBoxUVOverlaps(project) {
  const occupied = new Map();
  const overlaps = [];
  let outOfBounds = 0;
  const maxW = project.texture_width || 16;
  const maxH = project.texture_height || 16;

  for (const cube of project.cubes) {
    if (cube.export === false || !cube.box_uv) continue;
    const rects = computeBoxUVRects(cube, false);
    for (const [faceName, [u1, v1, u2, v2]] of Object.entries(rects)) {
      const minX = Math.floor(Math.min(u1, u2));
      const maxX = Math.ceil(Math.max(u1, u2));
      const minY = Math.floor(Math.min(v1, v2));
      const maxY = Math.ceil(Math.max(v1, v2));
      for (let y = minY; y < maxY; y++) {
        for (let x = minX; x < maxX; x++) {
          if (x < 0 || y < 0 || x >= maxW || y >= maxH) {
            outOfBounds++;
            continue;
          }
          const key = `${x},${y}`;
          const prev = occupied.get(key);
          if (prev && prev.uuid !== cube.uuid) {
            if (overlaps.length < 32) {
              overlaps.push({ x, y, a: `${prev.name}.${prev.face}`, b: `${cube.name}.${faceName}` });
            }
          } else {
            occupied.set(key, { uuid: cube.uuid, name: cube.name, face: faceName });
          }
        }
      }
    }
  }
  return { overlaps, out_of_bounds_pixels: outOfBounds };
}

/**
 * Inspect BOTH Box UV and per-face UV cubes for overlapping UV regions and mirrored/negative-size faces.
 * Returns Sets of cube face keys (`${cubeName}.${faceName}`) for heatmap rendering and diagnostics.
 */
export function findUVIssues(project) {
  const occupied = new Map();
  const overlappingFaces = new Set();
  const mirroredFaces = new Set();
  const maxW = project.texture_width || 16;
  const maxH = project.texture_height || 16;

  for (const cube of project.cubes || []) {
    if (cube.export === false) continue;
    const faceMap = {};
    if (cube.box_uv) {
      const rects = computeBoxUVRects(cube, false);
      for (const [fName, [u1, v1, u2, v2]] of Object.entries(rects)) {
        faceMap[fName] = [u1, v1, u2, v2];
        if (cube.mirror_uv) mirroredFaces.add(`${cube.name}.${fName}`);
      }
    } else {
      for (const [fName, f] of Object.entries(cube.faces || {})) {
        if (!f || f.enabled === false) continue;
        const u1 = Number(f.uv?.[0] ?? 0);
        const v1 = Number(f.uv?.[1] ?? 0);
        const sw = Number(f.uv_size?.[0] ?? 0);
        const sh = Number(f.uv_size?.[1] ?? 0);
        faceMap[fName] = [u1, v1, u1 + sw, v1 + sh];
        if (sw < 0 || sh < 0 || cube.mirror_uv) {
          mirroredFaces.add(`${cube.name}.${fName}`);
        }
      }
    }

    for (const [fName, [u1, v1, u2, v2]] of Object.entries(faceMap)) {
      const minX = Math.max(0, Math.floor(Math.min(u1, u2)));
      const maxX = Math.min(maxW, Math.ceil(Math.max(u1, u2)));
      const minY = Math.max(0, Math.floor(Math.min(v1, v2)));
      const maxY = Math.min(maxH, Math.ceil(Math.max(v1, v2)));
      const faceKey = `${cube.name}.${fName}`;
      for (let y = minY; y < maxY; y++) {
        for (let x = minX; x < maxX; x++) {
          const pk = `${x},${y}`;
          const prev = occupied.get(pk);
          if (prev && prev.uuid !== cube.uuid) {
            overlappingFaces.add(prev.key);
            overlappingFaces.add(faceKey);
          } else if (!prev) {
            occupied.set(pk, { uuid: cube.uuid, key: faceKey });
          }
        }
      }
    }
  }

  return { overlappingFaces, mirroredFaces };
}
