/**
 * Clean-room MagicaVoxel `.vox` binary parser & greedy box-merger compiling to plain
 * positive-size vanilla Bedrock `cubes` (Box UV packed + flat unshaded palette texture).
 * v1 reads raw XYZI model-space voxels without applying scene-graph nTRN/nGRP transforms.
 */

import { roundNum } from './math.js';
import { createBone, createCube, createProject } from './model.js';
import { applyPaintOp, createTexture } from './painter.js';
import { packUVAtlas } from './uv.js';

function hsvToRgb(h01, s, v) {
  const h6 = ((h01 % 1) + 1) % 1 * 6;
  const i = Math.floor(h6);
  const f = h6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6];
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function fallbackPaletteColor(colorIndex) {
  const hue = ((colorIndex * 137.508) % 360) / 360;
  return [...hsvToRgb(hue, 0.65, 0.85), 255];
}

/**
 * Parse a MagicaVoxel `.vox` Buffer into normalized voxels and palette colors.
 * Classic 1-based palette convention: voxel `colorIndex` in `1..255` reads RGBA slot `colorIndex - 1`.
 */
export function parseVox(input, opts = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || buf.subarray(0, 4).toString('ascii') !== 'VOX ') {
    throw new Error('Not a MagicaVoxel .vox file');
  }
  const version = buf.readUInt32LE(4);
  if (!(version > 0)) {
    throw new Error('Not a MagicaVoxel .vox file (invalid version)');
  }

  const pairs = [];
  let rgbaContent = null;
  let pendingSize = null;
  const warnings = [];

  const walkRange = (start, limit, insideMain) => {
    let pos = start;
    while (pos < limit) {
      if (pos + 12 > limit) throw new Error('Truncated or corrupt .vox chunk');
      const id = buf.subarray(pos, pos + 4).toString('ascii');
      const cBytes = buf.readUInt32LE(pos + 4);
      const chBytes = buf.readUInt32LE(pos + 8);
      const contentStart = pos + 12;
      const childrenStart = contentStart + cBytes;
      const end = childrenStart + chBytes;
      if (end > limit || end < contentStart) {
        throw new Error('Truncated or corrupt .vox chunk');
      }

      if (!insideMain && id === 'MAIN') {
        walkRange(childrenStart, end, true);
      } else if (insideMain) {
        if (id === 'SIZE') {
          if (cBytes < 12) throw new Error('Invalid SIZE chunk size');
          pendingSize = [
            buf.readInt32LE(contentStart),
            buf.readInt32LE(contentStart + 4),
            buf.readInt32LE(contentStart + 8),
          ];
        } else if (id === 'XYZI') {
          if (cBytes < 4) throw new Error('Invalid XYZI chunk size');
          const count = buf.readUInt32LE(contentStart);
          if (4 + count * 4 > cBytes) throw new Error('Invalid XYZI chunk size');
          const size = pendingSize || [0, 0, 0];
          pendingSize = null;
          pairs.push({ size, xyzi: buf.subarray(contentStart, childrenStart), count });
        } else if (id === 'RGBA') {
          if (cBytes >= 1024) rgbaContent = buf.subarray(contentStart, contentStart + 1024);
        }
      }
      pos = end;
    }
  };

  walkRange(8, buf.length, false);
  if (pairs.length === 0) {
    throw new Error('No SIZE/XYZI voxel model found in .vox file');
  }

  const idx = Number(opts.modelIndex ?? 0);
  if (!Number.isInteger(idx) || idx < 0 || idx >= pairs.length) {
    throw new Error(`vox: modelIndex ${idx} out of range (modelCount=${pairs.length})`);
  }
  if (pairs.length > 1) {
    warnings.push(`File contains ${pairs.length} models; imported modelIndex=${idx}.`);
  }

  const sel = pairs[idx];
  const voxels = [];
  let skippedZeroIndex = 0;
  for (let i = 0; i < sel.count; i++) {
    const o = 4 + i * 4;
    const x = sel.xyzi.readUInt8(o);
    const y = sel.xyzi.readUInt8(o + 1);
    const z = sel.xyzi.readUInt8(o + 2);
    const colorIndex = sel.xyzi.readUInt8(o + 3);
    if (colorIndex === 0) {
      skippedZeroIndex++;
      continue;
    }
    let color;
    if (rgbaContent) {
      // Classic MagicaVoxel 1-based palette: colorIndex 1..255 maps to RGBA slot 0..254.
      const po = (colorIndex - 1) * 4;
      color = [
        rgbaContent.readUInt8(po),
        rgbaContent.readUInt8(po + 1),
        rgbaContent.readUInt8(po + 2),
        opts.keepAlpha === true ? rgbaContent.readUInt8(po + 3) : 255,
      ];
    } else {
      color = fallbackPaletteColor(colorIndex);
    }
    voxels.push({ x, y, z, colorIndex, color });
  }

  return {
    version,
    modelCount: pairs.length,
    size: sel.size,
    voxels,
    skippedZeroIndex,
    warnings,
  };
}

/**
 * Convert a parsed `.vox` structure into a Box-UV Bedrock project and solid-painted RGBA texture.
 * Coordinate mapping: `.vox` Z (height/up) -> Bedrock Y (up); `.vox` Y (depth) -> Bedrock Z.
 */
export function voxToProject(parsed, opts = {}) {
  const scale = opts.scale ?? 1;
  if (!Number.isInteger(scale) || scale < 1) {
    throw new Error('vox: scale must be an integer >= 1');
  }
  const stack = opts.stack !== false;

  // Group voxels by `.vox` height slice Z
  const slices = new Map();
  let remaining = 0;
  for (const v of parsed.voxels || []) {
    if (!slices.has(v.z)) slices.set(v.z, new Map());
    const sm = slices.get(v.z);
    const k = `${v.x},${v.y}`;
    if (!sm.has(k)) {
      sm.set(k, v);
      remaining++;
    }
  }

  const zs = [...slices.keys()].sort((a, b) => a - b);
  const boxes = [];
  for (const z of zs) {
    if (remaining <= 0) break;
    const sm = slices.get(z);
    if (!sm || sm.size === 0) continue;
    const sortedCells = [...sm.values()].sort((a, b) => (a.y - b.y) || (a.x - b.x));
    for (const cell of sortedCells) {
      const startKey = `${cell.x},${cell.y}`;
      if (!sm.has(startKey)) continue;
      const { x: x0, y: y0, colorIndex, color } = cell;

      let lenX = 1;
      while (sm.get(`${x0 + lenX},${y0}`)?.colorIndex === colorIndex) lenX++;

      let lenY = 1;
      outerY: while (true) {
        for (let dx = 0; dx < lenX; dx++) {
          if (sm.get(`${x0 + dx},${y0 + lenY}`)?.colorIndex !== colorIndex) break outerY;
        }
        lenY++;
      }

      let hVox = 1;
      if (stack) {
        outerZ: while (true) {
          const nextSlice = slices.get(z + hVox);
          if (!nextSlice) break;
          for (let dy = 0; dy < lenY; dy++) {
            for (let dx = 0; dx < lenX; dx++) {
              if (nextSlice.get(`${x0 + dx},${y0 + dy}`)?.colorIndex !== colorIndex) break outerZ;
            }
          }
          hVox++;
        }
      }

      for (let dz = 0; dz < hVox; dz++) {
        const sl = slices.get(z + dz);
        for (let dy = 0; dy < lenY; dy++) {
          for (let dx = 0; dx < lenX; dx++) {
            sl.delete(`${x0 + dx},${y0 + dy}`);
            remaining--;
          }
        }
      }
      boxes.push({ x0, y0, z0: z, lenX, lenY, hVox, colorIndex, color });
    }
  }

  const name = String(opts.name || 'vox_model').replace(/[^a-zA-Z0-9_.-]/g, '_') || 'vox_model';
  const project = createProject({
    identifier: name,
    name,
    format: 'bedrock',
    box_uv: true,
    texture_width: 64,
    texture_height: 64,
  });
  const boneObj = createBone({ name: opts.bone || 'root', origin: [0, 0, 0] });
  project.bones.push(boneObj);

  const coloredCubes = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const originFile = [b.x0 * scale, b.z0 * scale, b.y0 * scale];
    const sizeFile = [b.lenX * scale, b.hVox * scale, b.lenY * scale];
    const from = [
      roundNum(-(originFile[0] + sizeFile[0]), 6),
      roundNum(originFile[1], 6),
      roundNum(originFile[2], 6),
    ];
    const to = [
      roundNum(from[0] + sizeFile[0], 6),
      roundNum(from[1] + sizeFile[1], 6),
      roundNum(from[2] + sizeFile[2], 6),
    ];
    const mc = createCube({ name: `cube_${i}`, bone: boneObj.name, from, to, box_uv: true });
    project.cubes.push(mc);
    coloredCubes.push({ cube: mc, color: b.color });
  }

  packUVAtlas(project, { mode: 'box_uv', padding: 2, powerOfTwo: true });
  const texture = createTexture(project.texture_width, project.texture_height, [30, 30, 30, 255]);
  for (const { cube, color } of coloredCubes) {
    const [r, g, b] = color;
    const hex = `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('')}`;
    applyPaintOp(project, texture, {
      type: 'fill_cube',
      cube: cube.uuid,
      faces: 'all',
      color: hex,
      overwrite: true,
      directional_shade: false,
    });
  }

  return {
    project,
    texture,
    stats: {
      voxelCount: (parsed.voxels || []).length,
      mergedCubeCount: boxes.length,
    },
  };
}

export function importVoxProject(buffer, opts = {}) {
  return voxToProject(parseVox(buffer, opts), opts);
}
