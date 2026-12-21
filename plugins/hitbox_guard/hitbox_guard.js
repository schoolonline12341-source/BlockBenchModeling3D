/**
 * Opt-in preview-only plugin: hitbox_guard.
 * Visual frame-edge overlay comparing entity collision_box against visible cube bounds.
 * NEVER mutates caller project or writes into exported assets.
 * Zero side effects on import.
 */

import { computeCollisionBox } from '../../src/core/behavior-pack.js';
import { roundNum } from '../../src/core/math.js';
import { createCube } from '../../src/core/model.js';

function evalBounds(project, widthOverride, heightOverride) {
  const auto = computeCollisionBox(project || { cubes: [] });
  const wBlocks = Number(widthOverride ?? auto.width ?? 0.6);
  const hBlocks = Number(heightOverride ?? auto.height ?? 1.8);
  const hw = (wBlocks * 16) / 2;
  const h = hBlocks * 16;
  const visualMin = auto.bbox_blocks?.min || [0, 0, 0];
  const visualMax = auto.bbox_blocks?.max || [0, 0, 0];
  const visW = Math.max(Math.abs(visualMax[0] - visualMin[0]), Math.abs(visualMax[2] - visualMin[2]));
  const visH = visualMax[1] - visualMin[1];
  return {
    collision_blocks: { width: roundNum(wBlocks, 3), height: roundNum(hBlocks, 3) },
    visual_blocks: { width: roundNum(visW, 3), height: roundNum(visH, 3) },
    overlaps_height: hBlocks >= visH * 0.7,
    overlaps_width: wBlocks >= visW * 0.5,
    half_width_units: roundNum(hw, 3),
    height_units: roundNum(h, 3),
  };
}

export default {
  id: 'hitbox_guard',
  actions: {
    check_bounds(input = {}, ctx = {}) {
      return { preview_only: true, exportable: false, ...evalBounds(ctx.project || input.project, input.width, input.height) };
    },
    build_preview_overlay(input = {}, ctx = {}) {
      const stats = evalBounds(ctx.project || input.project, input.width, input.height);
      const hw = stats.half_width_units;
      const h = stats.height_units;
      const t = 0.25;
      const cubes = [
        // 4 vertical corner posts showing collision_box footprint without hiding the model
        createCube({ name: '__preview_hitbox_fl', bone: '__preview_only__', from: [-hw, 0, -hw], to: [-hw + t, h, -hw + t] }),
        createCube({ name: '__preview_hitbox_fr', bone: '__preview_only__', from: [hw - t, 0, -hw], to: [hw, h, -hw + t] }),
        createCube({ name: '__preview_hitbox_bl', bone: '__preview_only__', from: [-hw, 0, hw - t], to: [-hw + t, h, hw] }),
        createCube({ name: '__preview_hitbox_br', bone: '__preview_only__', from: [hw - t, 0, hw - t], to: [hw, h, hw] }),
      ];
      return { cubes, summary: { preview_only: true, exportable: false, ...stats } };
    },
  },
};
