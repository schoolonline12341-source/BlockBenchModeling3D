/**
 * Opt-in plugin: simplify.
 * Merges contiguous axis-aligned matching cubes and prunes zero-volume/duplicate cubes.
 * Clean-room concept reimplementation. Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';

const eq = (a, b, tol) => Math.abs(a - b) <= tol;

function canMergePair(a, b, tol) {
  if (a.bone !== b.bone) return -1;
  if (a.box_uv !== b.box_uv) return -1;
  if (!eq(a.inflate || 0, b.inflate || 0, tol)) return -1;
  if (a.rotation.some((v) => Math.abs(v) > tol) || b.rotation.some((v) => Math.abs(v) > tol)) return -1;
  for (let axis = 0; axis < 3; axis++) {
    const o1 = (axis + 1) % 3;
    const o2 = (axis + 2) % 3;
    if (!eq(a.from[o1], b.from[o1], tol) || !eq(a.to[o1], b.to[o1], tol)) continue;
    if (!eq(a.from[o2], b.from[o2], tol) || !eq(a.to[o2], b.to[o2], tol)) continue;
    if (eq(a.to[axis], b.from[axis], tol) || eq(b.to[axis], a.from[axis], tol)) {
      return axis;
    }
  }
  return -1;
}

export default {
  id: 'simplify',
  geometry_ops: {
    simplify_cubes(project, op) {
      const tol = Math.max(0, Number(op.tolerance ?? 1e-4));
      const pruneZero = op.prune_zero_volume !== false;
      const pruneDupes = op.prune_duplicates !== false;
      const before = project.cubes.length;
      let zeroRemoved = 0;
      let dupesRemoved = 0;
      let merged = 0;

      if (pruneZero) {
        project.cubes = project.cubes.filter((c) => {
          const sx = Math.abs(c.to[0] - c.from[0]);
          const sy = Math.abs(c.to[1] - c.from[1]);
          const sz = Math.abs(c.to[2] - c.from[2]);
          const flatCount = (sx <= tol ? 1 : 0) + (sy <= tol ? 1 : 0) + (sz <= tol ? 1 : 0);
          if (flatCount >= 2) {
            zeroRemoved++;
            return false;
          }
          return true;
        });
      }

      if (pruneDupes) {
        const seen = new Set();
        project.cubes = project.cubes.filter((c) => {
          const key = `${c.bone}|${c.from.map((v) => roundNum(v, 3))}|${c.to.map((v) => roundNum(v, 3))}|${c.rotation.map((v) => roundNum(v, 2))}`;
          if (seen.has(key)) {
            dupesRemoved++;
            return false;
          }
          seen.add(key);
          return true;
        });
      }

      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < project.cubes.length; i++) {
          for (let j = i + 1; j < project.cubes.length; j++) {
            const a = project.cubes[i];
            const b = project.cubes[j];
            const axis = canMergePair(a, b, tol);
            if (axis >= 0) {
              a.from[axis] = Math.min(a.from[axis], b.from[axis]);
              a.to[axis] = Math.max(a.to[axis], b.to[axis]);
              project.cubes.splice(j, 1);
              merged++;
              changed = true;
              break;
            }
          }
          if (changed) break;
        }
      }

      return { cubes_before: before, cubes_after: project.cubes.length, merged, zero_removed: zeroRemoved, duplicates_removed: dupesRemoved };
    },
  },
};
