/**
 * Procedural 3D shape builders for Bedrock models (pure cubes + bone/cube rotations).
 * Enables AI agents to effortlessly construct cylinders, wheels, arches, domes, tubes,
 * stairs, pyramids, and extruded 2D pixel-art silhouettes (swords, wings, horns, crests).
 */

import { RAD2DEG, roundNum, v3Len, v3Sub } from './math.js';
import { FACE_NAMES, createCube } from './model.js';
import { computeBoxUVRects } from './uv.js';

function assignPerFaceCrossUVs(cube) {
  if (cube.box_uv) return cube;
  const rects = computeBoxUVRects(cube, false);
  const faces = {};
  for (const fn of FACE_NAMES) {
    const r = rects[fn];
    faces[fn] = {
      uv: [r[0], r[1]],
      uv_size: [r[2] - r[0], r[3] - r[1]],
      rotation: 0,
      material_instance: null,
      enabled: true,
    };
  }
  cube.faces = faces;
  return cube;
}

/**
 * Approximate a cylinder / wheel / barrel / cannon using rotated cubes arranged radially.
 */
export function buildCylinderApprox(project, opts = {}) {
  const name = opts.name || 'cyl';
  const bone = opts.bone || null;
  const center = Array.isArray(opts.center) ? opts.center.map(Number) : [0, 0, 0];
  const radius = Math.max(0.5, Number(opts.radius ?? 4));
  const height = Math.max(0.5, Number(opts.height ?? 4));
  const segments = Math.max(4, Math.min(24, Math.floor(Number(opts.segments ?? 8))));
  const axis = opts.axis || 'y'; // 'y' | 'x' | 'z'
  const hollow = Boolean(opts.hollow);
  const thickness = Math.max(0.5, Number(opts.thickness ?? 1.5));
  const boxUv = opts.box_uv !== undefined ? Boolean(opts.box_uv) : false;

  const added = [];
  const stepDeg = 360 / segments;
  const chord = 2 * radius * Math.sin(Math.PI / segments) + 0.15;

  for (let i = 0; i < segments; i++) {
    const angle = i * stepDeg;
    let from, to, rot;
    if (axis === 'z') {
      const rIn = hollow ? Math.max(0.2, radius - thickness) : 0;
      from = [center[0] - chord / 2, center[1] + rIn, center[2] - height / 2];
      to = [center[0] + chord / 2, center[1] + radius, center[2] + height / 2];
      rot = [0, 0, roundNum(angle, 3)];
    } else if (axis === 'x') {
      const rIn = hollow ? Math.max(0.2, radius - thickness) : 0;
      from = [center[0] - height / 2, center[1] + rIn, center[2] - chord / 2];
      to = [center[0] + height / 2, center[1] + radius, center[2] + chord / 2];
      rot = [roundNum(angle, 3), 0, 0];
    } else {
      const rIn = hollow ? Math.max(0.2, radius - thickness) : 0;
      from = [center[0] - chord / 2, center[1], center[2] + rIn];
      to = [center[0] + chord / 2, center[1] + height, center[2] + radius];
      rot = [0, roundNum(angle, 3), 0];
    }
    const c = assignPerFaceCrossUVs(createCube({
      name: `${name}_seg_${i}`,
      bone,
      from: from.map((v) => roundNum(v, 4)),
      to: to.map((v) => roundNum(v, 4)),
      origin: center.slice(),
      rotation: rot,
      box_uv: boxUv,
    }));
    project.cubes.push(c);
    added.push(c);
  }
  return added;
}

/**
 * Build a rotated cube connecting point `start` to point `end` (tails, cables, struts, limbs, necks).
 */
export function buildTubeSegment(project, opts = {}) {
  const name = opts.name || 'tube';
  const bone = opts.bone || null;
  const start = Array.isArray(opts.start ?? opts.from) ? (opts.start ?? opts.from).map(Number) : [0, 0, 0];
  const end = Array.isArray(opts.end ?? opts.to) ? (opts.end ?? opts.to).map(Number) : [0, 6, 0];
  const width = Math.max(0.25, Number(opts.width ?? 2));
  const depth = Math.max(0.25, Number(opts.depth ?? width));
  const boxUv = opts.box_uv !== undefined ? Boolean(opts.box_uv) : false;

  const delta = v3Sub(end, start);
  const length = Math.max(0.1, v3Len(delta));
  const horiz = Math.hypot(delta[0], delta[2]);
  // Intrinsic ZYX angles that map +Y axis onto delta direction
  const yaw = Math.atan2(delta[0], delta[2]) * RAD2DEG;
  const pitch = Math.atan2(horiz, delta[1]) * RAD2DEG;

  const cube = assignPerFaceCrossUVs(createCube({
    name,
    bone,
    from: [roundNum(start[0] - width / 2, 4), roundNum(start[1], 4), roundNum(start[2] - depth / 2, 4)],
    to: [roundNum(start[0] + width / 2, 4), roundNum(start[1] + length, 4), roundNum(start[2] + depth / 2, 4)],
    origin: start.map((v) => roundNum(v, 4)),
    rotation: [roundNum(pitch, 3), roundNum(yaw, 3), 0],
    box_uv: boxUv,
  }));
  project.cubes.push(cube);
  return [cube];
}

/**
 * Build a curved arch/rib/halo from cube segments sweeping from startAngle to endAngle.
 */
export function buildArch(project, opts = {}) {
  const name = opts.name || 'arch';
  const bone = opts.bone || null;
  const center = Array.isArray(opts.center) ? opts.center.map(Number) : [0, 0, 0];
  const radius = Math.max(1, Number(opts.radius ?? 8));
  const thickness = Math.max(0.5, Number(opts.thickness ?? 2));
  const depth = Math.max(0.5, Number(opts.depth ?? 2));
  const segments = Math.max(2, Math.min(24, Math.floor(Number(opts.segments ?? 7))));
  const startDeg = Number(opts.start_angle ?? opts.start_deg ?? -90);
  const endDeg = Number(opts.end_angle ?? opts.end_deg ?? 90);
  const boxUv = opts.box_uv !== undefined ? Boolean(opts.box_uv) : false;

  const span = Math.abs(endDeg - startDeg);
  const segLen = (radius * (span * Math.PI / 180)) / segments + 0.25;
  const added = [];

  for (let i = 0; i < segments; i++) {
    const t = (i + 0.5) / segments;
    const deg = startDeg + (endDeg - startDeg) * t;
    const rad = deg * Math.PI / 180;
    const px = center[0] + Math.sin(rad) * radius;
    const py = center[1] + Math.cos(rad) * radius;
    const c = assignPerFaceCrossUVs(createCube({
      name: `${name}_${i}`,
      bone,
      from: [roundNum(px - segLen / 2, 4), roundNum(py - thickness / 2, 4), roundNum(center[2] - depth / 2, 4)],
      to: [roundNum(px + segLen / 2, 4), roundNum(py + thickness / 2, 4), roundNum(center[2] + depth / 2, 4)],
      origin: [roundNum(px, 4), roundNum(py, 4), roundNum(center[2], 4)],
      rotation: [0, 0, roundNum(-deg, 3)],
      box_uv: boxUv,
    }));
    project.cubes.push(c);
    added.push(c);
  }
  return added;
}

/**
 * Build a stepped pyramid, cone, or dome from stacked centered slabs.
 */
export function buildLayeredDomeOrPyramid(project, opts = {}) {
  const kind = opts.kind || 'pyramid'; // 'pyramid' | 'dome'
  const name = opts.name || kind;
  const bone = opts.bone || null;
  const base = Array.isArray(opts.center) ? opts.center.map(Number) : [0, 0, 0];
  const radius = Math.max(1, Number(opts.radius ?? opts.base_radius ?? 6));
  const height = Math.max(1, Number(opts.height ?? 6));
  const layers = Math.max(2, Math.min(16, Math.floor(Number(opts.layers ?? 5))));
  const boxUv = opts.box_uv !== undefined ? Boolean(opts.box_uv) : false;
  const layerH = height / layers;
  const added = [];

  for (let i = 0; i < layers; i++) {
    const t = i / layers;
    const r = kind === 'dome'
      ? Math.max(0.5, radius * Math.cos(t * Math.PI * 0.48))
      : Math.max(0.5, radius * (1 - t * 0.85));
    const y0 = base[1] + i * layerH;
    const y1 = y0 + layerH;
    const c = assignPerFaceCrossUVs(createCube({
      name: `${name}_layer_${i}`,
      bone,
      from: [roundNum(base[0] - r, 4), roundNum(y0, 4), roundNum(base[2] - r, 4)],
      to: [roundNum(base[0] + r, 4), roundNum(y1, 4), roundNum(base[2] + r, 4)],
      box_uv: boxUv,
    }));
    project.cubes.push(c);
    added.push(c);
  }
  return added;
}

/**
 * Extrude a 2D ASCII silhouette matrix into greedy horizontal-run 3D cubes.
 * Great for swords, axes, wings, horns, antlers, shields, capes, fins, and custom item silhouettes!
 */
export function buildExtrudedGrid(project, opts = {}) {
  const name = opts.name || 'extruded';
  const bone = opts.bone || null;
  const rows = Array.isArray(opts.rows ?? opts.grid) ? (opts.rows ?? opts.grid) : [];
  if (rows.length === 0) throw new Error('extrude_grid requires non-empty `rows` (or `grid`) array');
  const origin = Array.isArray(opts.origin) ? opts.origin.map(Number) : [0, 0, 0];
  const cell = Math.max(0.25, Number(opts.cell_size ?? 1));
  const thickness = Math.max(0.25, Number(opts.thickness ?? 1));
  const plane = opts.plane || 'xy'; // 'xy' | 'zy' | 'xz'
  const emptyChar = opts.empty || opts.ignore_char || '.';
  const boxUv = opts.box_uv !== undefined
    ? Boolean(opts.box_uv)
    : (Number.isInteger(cell) && Number.isInteger(thickness));

  const added = [];
  let idx = 0;
  for (let r = 0; r < rows.length; r++) {
    const line = String(rows[r]);
    let c = 0;
    while (c < line.length) {
      const ch = line[c];
      if (ch === emptyChar || ch === ' ') {
        c++;
        continue;
      }
      // Greedy horizontal run merge across identical non-empty chars
      let end = c + 1;
      while (end < line.length && line[end] === ch) end++;
      const runLen = end - c;
      const yFromTop = rows.length - 1 - r;

      let from, to;
      if (plane === 'zy') {
        from = [origin[0] - thickness / 2, origin[1] + yFromTop * cell, origin[2] + c * cell];
        to = [origin[0] + thickness / 2, origin[1] + (yFromTop + 1) * cell, origin[2] + (c + runLen) * cell];
      } else if (plane === 'xz') {
        from = [origin[0] + c * cell, origin[1] - thickness / 2, origin[2] + r * cell];
        to = [origin[0] + (c + runLen) * cell, origin[1] + thickness / 2, origin[2] + (r + 1) * cell];
      } else {
        from = [origin[0] + c * cell, origin[1] + yFromTop * cell, origin[2] - thickness / 2];
        to = [origin[0] + (c + runLen) * cell, origin[1] + (yFromTop + 1) * cell, origin[2] + thickness / 2];
      }
      const cube = assignPerFaceCrossUVs(createCube({
        name: `${name}_${ch}_${idx++}`,
        bone,
        from: from.map((v) => roundNum(v, 4)),
        to: to.map((v) => roundNum(v, 4)),
        box_uv: boxUv,
      }));
      project.cubes.push(cube);
      added.push(cube);
      c = end;
    }
  }
  return added;
}

export function applyShapeBuilder(project, spec) {
  switch (spec.shape) {
    case 'cylinder':
      return buildCylinderApprox(project, spec);
    case 'tube':
      return buildTubeSegment(project, spec);
    case 'arch':
      return buildArch(project, spec);
    case 'pyramid':
      return buildLayeredDomeOrPyramid(project, { ...spec, kind: 'pyramid' });
    case 'dome':
      return buildLayeredDomeOrPyramid(project, { ...spec, kind: 'dome' });
    case 'extrude_grid':
      return buildExtrudedGrid(project, spec);
    default:
      throw new Error(`Unknown shape builder '${spec.shape}' (expected cylinder|tube|arch|pyramid|dome|extrude_grid)`);
  }
}
