/**
 * Opt-in preview-only plugin: animated_platforms.
 * Generates temporary moving treadmill/ground plane cubes for preview renders only.
 * NEVER mutates caller project or writes into exported assets.
 * Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createCube } from '../../src/core/model.js';

export default {
  id: 'animated_platforms',
  actions: {
    build_preview_overlay(input = {}) {
      const mode = input.mode || 'walk';
      const speed = Number(input.speed ?? (mode === 'run' ? 24 : mode === 'fly' ? 32 : 12));
      const time = Number(input.time ?? 0);
      const size = Math.max(12, Number(input.size ?? 32));
      const offsetZ = ((time * speed) % 8);
      const cubes = [];
      const baseColor = mode === 'swim' ? 'water' : mode === 'fly' ? 'clouds' : 'treadmill';

      cubes.push(createCube({
        name: `__preview_platform_${baseColor}`,
        bone: '__preview_only__',
        from: [-size / 2, -1, -size / 2],
        to: [size / 2, 0, size / 2],
      }));
      // Moving belt stripes to visually show travel direction & speed during animation sheets
      for (let z = -size / 2; z < size / 2; z += 8) {
        const zs = roundNum(z + offsetZ, 3);
        if (zs + 1 > size / 2) continue;
        cubes.push(createCube({
          name: `__preview_platform_stripe_${Math.round(z)}`,
          bone: '__preview_only__',
          from: [-size / 2 + 1, -0.95, zs],
          to: [size / 2 - 1, 0.05, roundNum(zs + 1.2, 3)],
        }));
      }
      return {
        cubes,
        summary: { preview_only: true, exportable: false, mode, speed, time, belt_offset_z: roundNum(offsetZ, 3), cube_count: cubes.length },
      };
    },
  },
};
