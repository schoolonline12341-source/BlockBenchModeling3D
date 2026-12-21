/**
 * Internal Bedrock model project representation (clean-room recreation of Blockbench's
 * Bedrock Entity / Bedrock Block / Bedrock Legacy / Voxel Shape project graph).
 */

import { randomUUID } from 'node:crypto';
import { v3Clone, v3Sub, box3Empty, box3ExpandPoint, cubeCorners, computeBoneWorldMatrices, computeCubeRenderMatrix, m4TransformPoint } from './math.js';

export const FACE_NAMES = ['north', 'east', 'south', 'west', 'up', 'down'];

export const DISPLAY_SLOTS = [
  'gui',
  'firstperson_righthand',
  'firstperson_lefthand',
  'thirdperson_righthand',
  'thirdperson_lefthand',
  'ground',
  'fixed',
  'head',
  'embedded',
  'on_shelf',
];

export const BEDROCK_DISPLAY_DEFAULTS = {
  gui: { translation: [0, 0, 0], rotation: [30, 45, 0], scale: [0.625, 0.625, 0.625], fit_to_frame: true },
  firstperson_righthand: { translation: [0, 0, 0], rotation: [0, 45, 0], scale: [0.4, 0.4, 0.4] },
  firstperson_lefthand: { translation: [0, 0, 0], rotation: [0, -135, 0], scale: [0.4, 0.4, 0.4] },
  thirdperson_righthand: { translation: [0, 2.5, 0], rotation: [70, 45, 0], scale: [0.375, 0.375, 0.375] },
  thirdperson_lefthand: { translation: [0, 2.5, 0], rotation: [70, 45, 0], scale: [0.375, 0.375, 0.375] },
  ground: { translation: [0, 3, 0], rotation: [0, 0, 0], scale: [0.25, 0.25, 0.25] },
  fixed: { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5] },
  head: { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  embedded: { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [0.75, 0.75, 0.75] },
  on_shelf: { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5] },
};

export function createDefaultFaces(size = [1, 1, 1]) {
  const [sx, sy, sz] = size.map((v) => Math.abs(v));
  return {
    north: { uv: [0, 0], uv_size: [sx, sy], rotation: 0, material_instance: null, enabled: true },
    east: { uv: [0, 0], uv_size: [sz, sy], rotation: 0, material_instance: null, enabled: true },
    south: { uv: [0, 0], uv_size: [sx, sy], rotation: 0, material_instance: null, enabled: true },
    west: { uv: [0, 0], uv_size: [sz, sy], rotation: 0, material_instance: null, enabled: true },
    up: { uv: [0, 0], uv_size: [sx, sz], rotation: 0, material_instance: null, enabled: true },
    down: { uv: [0, 0], uv_size: [sx, sz], rotation: 0, material_instance: null, enabled: true },
  };
}

export function createProject(opts = {}) {
  const format = opts.format === 'bedrock_block' ? 'bedrock_block' : (opts.format === 'bedrock_old' ? 'bedrock_old' : 'bedrock');
  return {
    uuid: opts.uuid || randomUUID(),
    format,
    identifier: String(opts.identifier || 'unknown').replace(/^geometry\./, ''),
    name: opts.name || opts.identifier || 'untitled',
    texture_width: Number(opts.texture_width) > 0 ? Number(opts.texture_width) : (format === 'bedrock_old' ? 64 : 16),
    texture_height: Number(opts.texture_height) > 0 ? Number(opts.texture_height) : (format === 'bedrock_old' ? 64 : 16),
    box_uv: opts.box_uv !== undefined ? Boolean(opts.box_uv) : format !== 'bedrock_block',
    visible_box: Array.isArray(opts.visible_box) && opts.visible_box.length === 3
      ? [Number(opts.visible_box[0]) || 0, Number(opts.visible_box[1]) || 0, Number(opts.visible_box[2]) || 0]
      : [1, 1, 0],
    is_attachable: Boolean(opts.is_attachable),
    bones: [],
    cubes: [],
    locators: [],
    null_objects: [],
    texture_meshes: [],
    bounding_boxes: [],
    display_transforms: {},
    textures: [],
    animations: [],
    animation_controllers: [],
    meta: {
      source_format_version: opts.source_format_version || null,
      created_by: 'bedrock-bb',
    },
  };
}

export function cloneProject(project) {
  return structuredClone(project);
}

export function createBone(opts = {}) {
  return {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || 'bone'),
    parent: opts.parent || null,
    origin: Array.isArray(opts.origin) ? v3Clone(opts.origin) : [0, 0, 0],
    rotation: Array.isArray(opts.rotation) ? v3Clone(opts.rotation) : [0, 0, 0],
    binding: opts.binding || null,
    material: opts.material || null,
    mirror_uv: Boolean(opts.mirror_uv),
    reset: Boolean(opts.reset),
    inflate: typeof opts.inflate === 'number' ? opts.inflate : null,
    export: opts.export !== false,
  };
}

export function createCube(opts = {}) {
  const from = Array.isArray(opts.from) ? v3Clone(opts.from) : [0, 0, 0];
  const to = Array.isArray(opts.to)
    ? v3Clone(opts.to)
    : (Array.isArray(opts.size)
      ? [from[0] + opts.size[0], from[1] + opts.size[1], from[2] + opts.size[2]]
      : [from[0] + 1, from[1] + 1, from[2] + 1]);
  const size = v3Sub(to, from);
  const boxUv = opts.box_uv !== undefined ? Boolean(opts.box_uv) : true;
  const cube = {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || 'cube'),
    bone: opts.bone || null,
    from,
    to,
    origin: Array.isArray(opts.origin) ? v3Clone(opts.origin) : [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2],
    rotation: Array.isArray(opts.rotation) ? v3Clone(opts.rotation) : [0, 0, 0],
    inflate: typeof opts.inflate === 'number' ? opts.inflate : 0,
    box_uv: boxUv,
    uv_offset: Array.isArray(opts.uv_offset) ? [Number(opts.uv_offset[0]) || 0, Number(opts.uv_offset[1]) || 0] : [0, 0],
    mirror_uv: Boolean(opts.mirror_uv),
    faces: opts.faces ? structuredClone(opts.faces) : createDefaultFaces(size),
    export: opts.export !== false,
  };
  return cube;
}

export function getCubeSize(cube, floored = false) {
  const raw = [cube.to[0] - cube.from[0], cube.to[1] - cube.from[1], cube.to[2] - cube.from[2]];
  if (!floored) return raw;
  return raw.map((v) => Math.floor(v + 1e-7));
}

export function createLocator(opts = {}) {
  return {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || 'locator'),
    bone: opts.bone || null,
    position: Array.isArray(opts.position) ? v3Clone(opts.position) : [0, 0, 0],
    rotation: Array.isArray(opts.rotation) ? v3Clone(opts.rotation) : [0, 0, 0],
    ignore_inherited_scale: Boolean(opts.ignore_inherited_scale),
    export: opts.export !== false,
  };
}

export function createNullObject(opts = {}) {
  return {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || 'null'),
    bone: opts.bone || null,
    position: Array.isArray(opts.position) ? v3Clone(opts.position) : [0, 0, 0],
    export: opts.export !== false,
  };
}

export function createTextureMesh(opts = {}) {
  return {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || opts.texture_name || opts.texture || 'texture_mesh'),
    bone: opts.bone || null,
    texture_name: String(opts.texture_name || opts.texture || ''),
    origin: Array.isArray(opts.origin ?? opts.position) ? v3Clone(opts.origin ?? opts.position) : [0, 0, 0],
    rotation: Array.isArray(opts.rotation) ? v3Clone(opts.rotation) : [0, 0, 0],
    local_pivot: Array.isArray(opts.local_pivot) ? v3Clone(opts.local_pivot) : [0, 0, 0],
    scale: Array.isArray(opts.scale) ? v3Clone(opts.scale) : [1, 1, 1],
    export: opts.export !== false,
  };
}

export function createBoundingBox(opts = {}) {
  return {
    uuid: opts.uuid || randomUUID(),
    name: String(opts.name || 'bounding_box'),
    bone: opts.bone || null,
    from: Array.isArray(opts.from) ? v3Clone(opts.from) : [0, 0, 0],
    to: Array.isArray(opts.to) ? v3Clone(opts.to) : [16, 16, 16],
    export: opts.export !== false,
  };
}

/**
 * Determine minimum Bedrock geometry format_version required by features used in project.
 * Mirrors Blockbench's exact escalation chain: 1.12.0 -> 1.16.0 -> 1.21.0 -> 1.21.110.
 */
export function detectFormatVersion(project, opts = {}) {
  const includeDisplay = project.format === 'bedrock_block' || Boolean(opts.include_display_transforms);
  if (includeDisplay && Object.keys(project.display_transforms || {}).length > 0) {
    return '1.21.110';
  }
  for (const cube of project.cubes) {
    if (cube.box_uv || cube.export === false) continue;
    for (const faceName of FACE_NAMES) {
      const f = cube.faces?.[faceName];
      if (f && f.enabled !== false && f.rotation) {
        return '1.21.0';
      }
    }
  }
  if (project.bones.some((b) => Boolean(b.binding))) {
    return '1.16.0';
  }
  return '1.12.0';
}

/**
 * Compute Bedrock visible_bounds_width, visible_bounds_height, and visible_bounds_offset[1].
 * Matches Blockbench's exact (+8, +8, +8) shift and ceil/floor block-unit rounding.
 */
export function calculateVisibleBox(project, mergeExisting = true) {
  const box = box3Empty();
  const boneMats = computeBoneWorldMatrices(project);
  let hasCube = false;

  for (const cube of project.cubes) {
    if (cube.export === false) continue;
    hasCube = true;
    const boneMat = cube.bone ? boneMats.get(cube.bone.toLowerCase()) : null;
    const worldMat = computeCubeRenderMatrix(project, cube, boneMat);
    for (const corner of cubeCorners(cube.from, cube.to, cube.inflate || 0)) {
      box3ExpandPoint(box, m4TransformPoint(worldMat, corner));
    }
  }

  if (!hasCube) {
    return mergeExisting ? [...project.visible_box] : [0, 0, 0];
  }

  const shiftedMin = [box.min[0] + 8, box.min[1] + 8, box.min[2] + 8];
  const shiftedMax = [box.max[0] + 8, box.max[1] + 8, box.max[2] + 8];

  let radius = Math.max(shiftedMax[0], shiftedMax[2], -shiftedMin[0], -shiftedMin[2]);
  if (!Number.isFinite(radius)) radius = 0;
  let width = Math.ceil((radius * 2) / 16);

  let yMin = Math.floor(shiftedMin[1] / 16);
  let yMax = Math.ceil(shiftedMax[1] / 16);
  if (!Number.isFinite(yMin)) yMin = 0;
  if (!Number.isFinite(yMax)) yMax = 0;

  if (mergeExisting && Array.isArray(project.visible_box)) {
    width = Math.max(width, project.visible_box[0] || 0);
    yMin = Math.min(yMin, (project.visible_box[2] || 0) - (project.visible_box[1] || 0) / 2);
    yMax = Math.max(yMax, (project.visible_box[2] || 0) + (project.visible_box[1] || 0) / 2);
  }

  const out = [width, yMax - yMin, (yMax + yMin) / 2];
  return out;
}

export function getProjectSummary(project) {
  return {
    identifier: project.identifier,
    name: project.name,
    format: project.format,
    format_version: detectFormatVersion(project),
    texture_width: project.texture_width,
    texture_height: project.texture_height,
    box_uv: project.box_uv,
    visible_box: project.visible_box,
    counts: {
      bones: project.bones.length,
      cubes: project.cubes.length,
      locators: project.locators.length,
      null_objects: project.null_objects.length,
      texture_meshes: project.texture_meshes.length,
      bounding_boxes: project.bounding_boxes.length,
      textures: project.textures.length,
      animations: project.animations.length,
      animation_controllers: project.animation_controllers.length,
      display_transforms: Object.keys(project.display_transforms || {}).length,
    },
  };
}
