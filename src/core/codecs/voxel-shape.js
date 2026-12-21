/**
 * Minecraft Bedrock voxel shape codec (`minecraft:voxel_shape`).
 * Matches Blockbench's exact [-8, 0, -8] <-> [+8, 0, +8] coordinate translation.
 */

import { roundNum } from '../math.js';
import { createBoundingBox, createProject } from '../model.js';

export function isVoxelShape(json) {
  return Boolean(json && typeof json === 'object' && json['minecraft:voxel_shape']);
}

export function parseVoxelShape(json) {
  if (!isVoxelShape(json)) {
    throw new Error('Input is not a valid Bedrock voxel_shape file');
  }
  const vs = json['minecraft:voxel_shape'];
  const id = vs?.description?.identifier || 'voxel_shape';
  const project = createProject({
    format: 'bedrock_block',
    identifier: id,
    name: id,
    source_format_version: json.format_version || '1.21.110',
  });
  const boxes = Array.isArray(vs?.shape?.boxes) ? vs.shape.boxes : [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!Array.isArray(b?.min) || !Array.isArray(b?.max)) continue;
    project.bounding_boxes.push(createBoundingBox({
      name: `box_${i}`,
      bone: 'voxel_shape',
      from: [roundNum(b.min[0] - 8, 6), roundNum(b.min[1], 6), roundNum(b.min[2] - 8, 6)],
      to: [roundNum(b.max[0] - 8, 6), roundNum(b.max[1], 6), roundNum(b.max[2] - 8, 6)],
    }));
  }
  return project;
}

export function compileVoxelShape(project, opts = {}) {
  const boxes = [];
  for (const bb of project.bounding_boxes || []) {
    if (bb.export === false) continue;
    boxes.push({
      min: [roundNum(bb.from[0] + 8, 6), roundNum(bb.from[1], 6), roundNum(bb.from[2] + 8, 6)],
      max: [roundNum(bb.to[0] + 8, 6), roundNum(bb.to[1], 6), roundNum(bb.to[2] + 8, 6)],
    });
  }
  return {
    format_version: opts.format_version || '1.21.110',
    'minecraft:voxel_shape': {
      description: {
        identifier: project.identifier || 'voxel_shape',
      },
      shape: {
        boxes,
      },
    },
  };
}
