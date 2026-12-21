/**
 * Opt-in plugin: repeat_it.
 * Linear, radial, and 3D grid array duplication for cubes and bones.
 * Clean-room concept reimplementation. Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createBone, createCube } from '../../src/core/model.js';

function cloneCubeWithTransform(src, name, offset, rotAdd, boneOverride) {
  const c = createCube({
    ...structuredClone(src),
    name,
    bone: boneOverride !== undefined ? boneOverride : src.bone,
    from: src.from.map((v, i) => roundNum(v + offset[i], 4)),
    to: src.to.map((v, i) => roundNum(v + offset[i], 4)),
    origin: src.origin.map((v, i) => roundNum(v + offset[i], 4)),
    rotation: src.rotation.map((v, i) => roundNum(v + rotAdd[i], 3)),
  });
  return c;
}

function rotatePoint(pt, center, axis, deg) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = pt[0] - center[0];
  const dy = pt[1] - center[1];
  const dz = pt[2] - center[2];
  if (axis === 'x') return [pt[0], roundNum(center[1] + dy * cos - dz * sin, 4), roundNum(center[2] + dy * sin + dz * cos, 4)];
  if (axis === 'z') return [roundNum(center[0] + dx * cos - dy * sin, 4), roundNum(center[1] + dx * sin + dy * cos, 4), pt[2]];
  return [roundNum(center[0] + dx * cos + dz * sin, 4), pt[1], roundNum(center[2] - dx * sin + dz * cos, 4)];
}

export default {
  id: 'repeat_it',
  geometry_ops: {
    repeat_it(project, op) {
      const target = String(op.target || '');
      const targetType = op.target_type || (project.cubes.some((c) => c.name === target) ? 'cube' : 'bone');
      const mode = op.mode || 'linear';
      const created = [];

      const srcCube = targetType === 'cube' ? project.cubes.find((c) => c.name === target) : null;
      const srcBone = targetType === 'bone' ? project.bones.find((b) => b.name === target) : null;
      if (targetType === 'cube' && !srcCube) throw new Error(`repeat_it: cube '${target}' not found`);
      if (targetType === 'bone' && !srcBone) throw new Error(`repeat_it: bone '${target}' not found`);

      const boneCubes = srcBone ? project.cubes.filter((c) => c.bone === srcBone.name) : [];

      const spawnCopy = (idx, offset, rotAdd, pivotOverride = null) => {
        const suffix = `_${idx}`;
        if (srcCube) {
          const dup = cloneCubeWithTransform(srcCube, `${srcCube.name}${suffix}`, offset, rotAdd);
          if (pivotOverride) dup.origin = pivotOverride.slice();
          project.cubes.push(dup);
          created.push(dup.name);
        } else {
          const newBoneName = `${srcBone.name}${suffix}`;
          const newBone = createBone({
            ...structuredClone(srcBone),
            name: newBoneName,
            origin: pivotOverride || srcBone.origin.map((v, i) => roundNum(v + offset[i], 4)),
            rotation: srcBone.rotation.map((v, i) => roundNum(v + rotAdd[i], 3)),
          });
          project.bones.push(newBone);
          created.push(newBoneName);
          for (const bc of boneCubes) {
            const dupC = cloneCubeWithTransform(bc, `${bc.name}${suffix}`, offset, [0, 0, 0], newBoneName);
            project.cubes.push(dupC);
          }
        }
      };

      if (mode === 'grid') {
        const [nx, ny, nz] = (Array.isArray(op.counts) ? op.counts : [2, 1, 2]).map((v) => Math.max(1, Math.min(8, Math.floor(Number(v)))));
        const step = Array.isArray(op.offset) ? op.offset.map(Number) : [4, 4, 4];
        let idx = 1;
        for (let ix = 0; ix < nx; ix++) {
          for (let iy = 0; iy < ny; iy++) {
            for (let iz = 0; iz < nz; iz++) {
              if (ix === 0 && iy === 0 && iz === 0) continue;
              spawnCopy(idx++, [ix * step[0], iy * step[1], iz * step[2]], [0, 0, 0]);
            }
          }
        }
      } else if (mode === 'radial') {
        const count = Math.max(2, Math.min(32, Math.floor(Number(op.count ?? 4))));
        const span = Number(op.angle_span ?? 360);
        const axis = op.axis || 'y';
        const center = Array.isArray(op.center) ? op.center.map(Number) : [0, 0, 0];
        const baseOrigin = srcCube ? srcCube.origin : srcBone.origin;
        const radius = Number(op.radius ?? 0);
        for (let i = 1; i < count; i++) {
          const deg = (span * i) / count;
          const rotAdd = axis === 'x' ? [deg, 0, 0] : axis === 'z' ? [0, 0, deg] : [0, deg, 0];
          const p = radius > 0
            ? [
              center[0] + (axis === 'y' || axis === 'z' ? Math.sin((deg * Math.PI) / 180) * radius : 0),
              center[1] + (axis === 'x' || axis === 'z' ? Math.cos((deg * Math.PI) / 180) * radius : 0),
              center[2] + (axis === 'y' || axis === 'x' ? Math.cos((deg * Math.PI) / 180) * radius : 0),
            ]
            : rotatePoint(baseOrigin, center, axis, deg);
          const offset = p.map((v, k) => roundNum(v - baseOrigin[k], 4));
          spawnCopy(i, offset, rotAdd, p);
        }
      } else {
        const count = Math.max(1, Math.min(32, Math.floor(Number(op.count ?? 3))));
        const step = Array.isArray(op.offset) ? op.offset.map(Number) : [4, 0, 0];
        const rotStep = Array.isArray(op.rotation_step) ? op.rotation_step.map(Number) : [0, 0, 0];
        for (let i = 1; i <= count; i++) {
          spawnCopy(i, step.map((v) => v * i), rotStep.map((v) => v * i));
        }
      }

      return { target, target_type: targetType, mode, created_count: created.length, created };
    },
  },
};
