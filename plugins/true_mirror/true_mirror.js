/**
 * Opt-in plugin: true_mirror.
 * Exact reflection across an arbitrary X/Y/Z plane with pivot, rotation, UV flip, and paired naming.
 * Clean-room reimplementation (upstream MIT). Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createBone, createCube } from '../../src/core/model.js';

function swapNameSide(name, suffix, replaceLR) {
  if (replaceLR) {
    if (/(^|_)left($|_)/i.test(name)) return name.replace(/(^|_)left($|_)/i, (_, a, b) => `${a}${/LEFT/.test(name) ? 'RIGHT' : /Left/.test(name) ? 'Right' : 'right'}${b}`);
    if (/(^|_)right($|_)/i.test(name)) return name.replace(/(^|_)right($|_)/i, (_, a, b) => `${a}${/RIGHT/.test(name) ? 'LEFT' : /Right/.test(name) ? 'Left' : 'left'}${b}`);
    if (/Left/.test(name)) return name.replace('Left', 'Right');
    if (/Right/.test(name)) return name.replace('Right', 'Left');
  }
  return `${name}${suffix}`;
}

function reflectVec(v, axisIdx, plane) {
  const out = v.slice();
  out[axisIdx] = roundNum(2 * plane - out[axisIdx], 4);
  return out;
}

function reflectRot(r, axisIdx) {
  const out = r.slice();
  // Reflecting across axisIdx negates the two orthogonal Euler rotation axes.
  for (let i = 0; i < 3; i++) {
    if (i !== axisIdx) out[i] = roundNum(-out[i], 3);
  }
  return out;
}

function mirrorCubeAcross(src, name, boneName, axisIdx, plane, mirrorUV) {
  const a = reflectVec(src.from, axisIdx, plane);
  const b = reflectVec(src.to, axisIdx, plane);
  const from = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const to = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  const faces = structuredClone(src.faces || {});
  if (mirrorUV && !src.box_uv) {
    for (const f of Object.values(faces)) {
      if (f && Array.isArray(f.uv_size)) {
        f.uv = [roundNum(f.uv[0] + f.uv_size[0], 4), f.uv[1]];
        f.uv_size = [-f.uv_size[0], f.uv_size[1]];
      }
    }
  }
  return createCube({
    ...structuredClone(src),
    name,
    bone: boneName,
    from,
    to,
    origin: reflectVec(src.origin, axisIdx, plane),
    rotation: reflectRot(src.rotation, axisIdx),
    mirror_uv: mirrorUV ? !src.mirror_uv : src.mirror_uv,
    faces,
  });
}

export default {
  id: 'true_mirror',
  geometry_ops: {
    true_mirror(project, op) {
      const targets = Array.isArray(op.targets) ? op.targets.map(String) : [];
      if (targets.length === 0) throw new Error('true_mirror requires non-empty `targets` array');
      const axis = op.axis || 'x';
      const axisIdx = axis === 'y' ? 1 : axis === 'z' ? 2 : 0;
      const plane = Number(op.plane ?? 0);
      const mirrorUV = op.mirror_uv !== false;
      const replaceLR = op.replace_left_right !== false;
      const suffix = op.suffix || '_mirrored';
      const createdBones = [];
      const createdCubes = [];

      for (const target of targets) {
        const bone = project.bones.find((b) => b.name === target);
        if (bone) {
          const newBoneName = swapNameSide(bone.name, suffix, replaceLR);
          const dupBone = createBone({
            ...structuredClone(bone),
            name: newBoneName,
            origin: reflectVec(bone.origin, axisIdx, plane),
            rotation: reflectRot(bone.rotation, axisIdx),
            mirror_uv: mirrorUV ? !bone.mirror_uv : bone.mirror_uv,
          });
          project.bones.push(dupBone);
          createdBones.push(newBoneName);
          for (const c of project.cubes.filter((x) => x.bone === bone.name)) {
            const newCubeName = swapNameSide(c.name, suffix, replaceLR);
            const dupC = mirrorCubeAcross(c, newCubeName, newBoneName, axisIdx, plane, mirrorUV);
            project.cubes.push(dupC);
            createdCubes.push(newCubeName);
          }
          continue;
        }
        const cube = project.cubes.find((c) => c.name === target);
        if (!cube) throw new Error(`true_mirror: target '${target}' not found as bone or cube`);
        const newCubeName = swapNameSide(cube.name, suffix, replaceLR);
        const dupC = mirrorCubeAcross(cube, newCubeName, cube.bone, axisIdx, plane, mirrorUV);
        project.cubes.push(dupC);
        createdCubes.push(newCubeName);
      }

      return { axis, plane, created_bones: createdBones, created_cubes: createdCubes };
    },
  },
};
