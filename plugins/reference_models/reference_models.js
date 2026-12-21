/**
 * Opt-in preview-only plugin: reference_models (folds animated_reference_models).
 * Generates temporary scale-reference silhouettes (player, block, horse, door)
 * with optional idle animation bob. NEVER exported.
 * Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createCube } from '../../src/core/model.js';

export default {
  id: 'reference_models',
  actions: {
    build_preview_overlay(input = {}) {
      const preset = input.preset || 'player';
      const [ox, oy, oz] = Array.isArray(input.offset) ? input.offset.map(Number) : [20, 0, 0];
      const animated = Boolean(input.animated);
      const time = Number(input.time ?? 0);
      const bob = animated ? roundNum(Math.sin(time * Math.PI * 2) * 0.4, 3) : 0;
      const cubes = [];

      if (preset === 'block') {
        cubes.push(createCube({ name: '__preview_ref_block', bone: '__preview_only__', from: [ox - 8, oy, oz - 8], to: [ox + 8, oy + 16, oz + 8] }));
      } else if (preset === 'door') {
        cubes.push(createCube({ name: '__preview_ref_door', bone: '__preview_only__', from: [ox - 8, oy, oz - 1.5], to: [ox + 8, oy + 32, oz + 1.5] }));
      } else if (preset === 'horse') {
        cubes.push(createCube({ name: '__preview_ref_horse_body', bone: '__preview_only__', from: [ox - 5, oy + 11 + bob, oz - 12], to: [ox + 5, oy + 21 + bob, oz + 12] }));
        cubes.push(createCube({ name: '__preview_ref_horse_head', bone: '__preview_only__', from: [ox - 3, oy + 22 + bob, oz - 18], to: [ox + 3, oy + 30 + bob, oz - 11] }));
      } else {
        // Player (1.8m = 28.8 units tall reference silhouette)
        cubes.push(createCube({ name: '__preview_ref_player_legs', bone: '__preview_only__', from: [ox - 4, oy, oz - 2], to: [ox + 4, oy + 12, oz + 2] }));
        cubes.push(createCube({ name: '__preview_ref_player_body', bone: '__preview_only__', from: [ox - 4, oy + 12 + bob, oz - 2], to: [ox + 4, oy + 24 + bob, oz + 2] }));
        cubes.push(createCube({ name: '__preview_ref_player_head', bone: '__preview_only__', from: [ox - 4, oy + 24 + bob, oz - 4], to: [ox + 4, oy + 32 + bob, oz + 4] }));
      }
      return {
        cubes,
        summary: { preview_only: true, exportable: false, preset, offset: [ox, oy, oz], animated, bob, cube_count: cubes.length },
      };
    },
  },
};
