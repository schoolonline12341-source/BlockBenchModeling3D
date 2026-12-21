/**
 * Opt-in plugin: shape_generator (gap shapes beyond built-in src/core/shapes.js).
 * Adds: sphere, torus, cone, stairs, prism, spiral.
 * Clean-room reimplementation. Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { FACE_NAMES, createCube } from '../../src/core/model.js';
import { computeBoxUVRects } from '../../src/core/uv.js';

function withPerFaceUV(cube) {
  if (cube.box_uv) return cube;
  const rects = computeBoxUVRects(cube, false);
  const faces = {};
  for (const fn of FACE_NAMES) {
    const r = rects[fn];
    faces[fn] = { uv: [r[0], r[1]], uv_size: [r[2] - r[0], r[3] - r[1]], rotation: 0, material_instance: null, enabled: true };
  }
  cube.faces = faces;
  return cube;
}

function addCube(project, added, opts) {
  const c = withPerFaceUV(createCube(opts));
  project.cubes.push(c);
  added.push(c.name);
}

function buildSphere(project, op) {
  const name = op.name || 'sphere';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 6, 0];
  const radius = Math.max(1, Number(op.radius ?? 5));
  const layers = Math.max(3, Math.min(15, Math.floor(Number(op.layers ?? 7))));
  const added = [];
  const stepH = (radius * 2) / layers;
  for (let i = 0; i < layers; i++) {
    const y0 = -radius + i * stepH;
    const y1 = y0 + stepH;
    const ym = (y0 + y1) / 2;
    const r = Math.max(0.5, Math.sqrt(Math.max(0, radius * radius - ym * ym)));
    addCube(project, added, {
      name: `${name}_layer_${i}`,
      bone,
      from: [roundNum(c[0] - r, 4), roundNum(c[1] + y0, 4), roundNum(c[2] - r, 4)],
      to: [roundNum(c[0] + r, 4), roundNum(c[1] + y1, 4), roundNum(c[2] + r, 4)],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

function buildTorus(project, op) {
  const name = op.name || 'torus';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 4, 0];
  const majorR = Math.max(2, Number(op.radius ?? 6));
  const tubeR = Math.max(0.5, Number(op.inner_radius ?? op.thickness ?? 1.5));
  const segments = Math.max(6, Math.min(24, Math.floor(Number(op.segments ?? 12))));
  const added = [];
  const segLen = (2 * Math.PI * majorR) / segments + 0.25;
  for (let i = 0; i < segments; i++) {
    const deg = (i / segments) * 360;
    const rad = (deg * Math.PI) / 180;
    const px = c[0] + Math.sin(rad) * majorR;
    const pz = c[2] + Math.cos(rad) * majorR;
    addCube(project, added, {
      name: `${name}_seg_${i}`,
      bone,
      from: [roundNum(px - segLen / 2, 4), roundNum(c[1] - tubeR, 4), roundNum(pz - tubeR, 4)],
      to: [roundNum(px + segLen / 2, 4), roundNum(c[1] + tubeR, 4), roundNum(pz + tubeR, 4)],
      origin: [roundNum(px, 4), roundNum(c[1], 4), roundNum(pz, 4)],
      rotation: [0, roundNum(deg, 3), 0],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

function buildCone(project, op) {
  const name = op.name || 'cone';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 0, 0];
  const radius = Math.max(1, Number(op.radius ?? 5));
  const height = Math.max(1, Number(op.height ?? 10));
  const layers = Math.max(2, Math.min(16, Math.floor(Number(op.layers ?? 6))));
  const added = [];
  const stepH = height / layers;
  for (let i = 0; i < layers; i++) {
    const t = i / layers;
    const r = Math.max(0.25, radius * (1 - t));
    addCube(project, added, {
      name: `${name}_layer_${i}`,
      bone,
      from: [roundNum(c[0] - r, 4), roundNum(c[1] + i * stepH, 4), roundNum(c[2] - r, 4)],
      to: [roundNum(c[0] + r, 4), roundNum(c[1] + (i + 1) * stepH, 4), roundNum(c[2] + r, 4)],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

function buildStairs(project, op) {
  const name = op.name || 'stairs';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 0, 0];
  const steps = Math.max(2, Math.min(16, Math.floor(Number(op.steps ?? op.layers ?? 4))));
  const width = Math.max(1, Number(op.width ?? 8));
  const depth = Math.max(1, Number(op.depth ?? 8));
  const height = Math.max(1, Number(op.height ?? 8));
  const stepH = height / steps;
  const stepD = depth / steps;
  const added = [];
  for (let i = 0; i < steps; i++) {
    addCube(project, added, {
      name: `${name}_step_${i}`,
      bone,
      from: [roundNum(c[0] - width / 2, 4), roundNum(c[1], 4), roundNum(c[2] - depth / 2 + i * stepD, 4)],
      to: [roundNum(c[0] + width / 2, 4), roundNum(c[1] + (i + 1) * stepH, 4), roundNum(c[2] - depth / 2 + (i + 1) * stepD, 4)],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

function buildPrism(project, op) {
  const name = op.name || 'prism';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 0, 0];
  const sides = Math.max(3, Math.min(16, Math.floor(Number(op.sides ?? 6))));
  const radius = Math.max(1, Number(op.radius ?? 5));
  const height = Math.max(1, Number(op.height ?? 8));
  const chord = 2 * radius * Math.sin(Math.PI / sides) + 0.1;
  const added = [];
  for (let i = 0; i < sides; i++) {
    const deg = (i / sides) * 360;
    addCube(project, added, {
      name: `${name}_side_${i}`,
      bone,
      from: [roundNum(c[0] - chord / 2, 4), roundNum(c[1], 4), roundNum(c[2], 4)],
      to: [roundNum(c[0] + chord / 2, 4), roundNum(c[1] + height, 4), roundNum(c[2] + radius, 4)],
      origin: c.slice(),
      rotation: [0, roundNum(deg, 3), 0],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

function buildSpiral(project, op) {
  const name = op.name || 'spiral';
  const bone = op.bone || null;
  const c = Array.isArray(op.center) ? op.center.map(Number) : [0, 0, 0];
  const radius = Math.max(1, Number(op.radius ?? 4));
  const height = Math.max(1, Number(op.height ?? 12));
  const turns = Math.max(0.5, Number(op.turns ?? 2));
  const segments = Math.max(6, Math.min(36, Math.floor(Number(op.segments ?? 16))));
  const thick = Math.max(0.5, Number(op.thickness ?? 1.5));
  const added = [];
  for (let i = 0; i < segments; i++) {
    const t = i / segments;
    const rad = t * turns * Math.PI * 2;
    const deg = (rad * 180) / Math.PI;
    const px = c[0] + Math.sin(rad) * radius;
    const py = c[1] + t * height;
    const pz = c[2] + Math.cos(rad) * radius;
    addCube(project, added, {
      name: `${name}_seg_${i}`,
      bone,
      from: [roundNum(px - thick / 2, 4), roundNum(py, 4), roundNum(pz - thick / 2, 4)],
      to: [roundNum(px + thick / 2, 4), roundNum(py + Math.max(thick, height / segments + 0.2), 4), roundNum(pz + thick / 2, 4)],
      origin: [roundNum(px, 4), roundNum(py, 4), roundNum(pz, 4)],
      rotation: [0, roundNum(deg, 3), 0],
      box_uv: Boolean(op.box_uv),
    });
  }
  return added;
}

export default {
  id: 'shape_generator',
  geometry_ops: {
    add_extra_shape(project, op) {
      let added;
      switch (op.shape) {
        case 'sphere': added = buildSphere(project, op); break;
        case 'torus': added = buildTorus(project, op); break;
        case 'cone': added = buildCone(project, op); break;
        case 'stairs': added = buildStairs(project, op); break;
        case 'prism': added = buildPrism(project, op); break;
        case 'spiral': added = buildSpiral(project, op); break;
        default: throw new Error(`shape_generator: unknown shape '${op.shape}' (expected sphere|torus|cone|stairs|prism|spiral)`);
      }
      return { shape: op.shape, cubes_added: added.length, names: added };
    },
  },
};
