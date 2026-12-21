/**
 * Opt-in plugin: outline_creator.
 * Generates inverted-hull silhouette outline cubes via inflate offsets.
 * Clean-room concept reimplementation. Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createCube } from '../../src/core/model.js';

export default {
  id: 'outline_creator',
  geometry_ops: {
    create_outline(project, op) {
      const targets = Array.isArray(op.targets) && op.targets.length > 0 ? new Set(op.targets.map(String)) : null;
      const thickness = Math.max(0.05, Number(op.thickness ?? 0.35));
      const suffix = op.suffix || '_outline';
      const boneOverride = op.bone || null;
      const existingNames = new Set(project.cubes.map((c) => c.name));
      const source = project.cubes.filter((c) => !c.name.endsWith(suffix) && (!targets || targets.has(c.name) || (c.bone && targets.has(c.bone))));
      const created = [];

      for (const c of source) {
        const outName = `${c.name}${suffix}`;
        if (existingNames.has(outName)) continue;
        // Standard inverted-hull outline: swap min/max with positive thickness when negative_inflate_hint requested,
        // otherwise add positive inflate shell cube so geometry remains valid in strict Bedrock viewers.
        const inflated = roundNum((Number(c.inflate) || 0) + thickness, 4);
        const dup = createCube({
          ...structuredClone(c),
          name: outName,
          bone: boneOverride || c.bone,
          inflate: inflated,
        });
        if (op.negative_inflate_hint) {
          dup.from = c.from.map((v) => roundNum(v + thickness, 4));
          dup.to = c.to.map((v) => roundNum(v - thickness, 4));
          dup.inflate = -thickness;
        }
        project.cubes.push(dup);
        existingNames.add(outName);
        created.push(outName);
      }

      return { created_count: created.length, thickness, suffix, created };
    },
  },
};
