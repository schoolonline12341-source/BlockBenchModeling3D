/**
 * Opt-in plugin: two_bone_ik (extensions beyond built-in src/core/ik.js).
 * Adds FABRIK multi-bone chain IK, aim/look-at IK, cubic spline IK,
 * IK/FK blending, and frame-range baking.
 * Clean-room reimplementation. Zero side effects on import.
 */

import { RAD2DEG, roundNum, v3Add, v3Len, v3Scale, v3Sub } from '../../src/core/math.js';
import { resolveAnimationByName, sampleAnimationPose } from '../../src/core/codecs/animation.js';

function resolveBone(project, name) {
  const b = (project.bones || []).find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  if (!b) throw new Error(`two_bone_ik: bone '${name}' not found`);
  return b;
}

function getAnim(project, name) {
  const a = resolveAnimationByName(project.animations || [], name);
  if (!a) throw new Error(`two_bone_ik: animation '${name}' not found`);
  return a;
}

function setRotKeyframe(anim, boneName, time, rotDeg) {
  if (!anim.bones[boneName]) anim.bones[boneName] = { channels: {} };
  if (!anim.bones[boneName].channels.rotation) anim.bones[boneName].channels.rotation = [];
  const list = anim.bones[boneName].channels.rotation;
  const t = roundNum(time, 6);
  const val = rotDeg.map((v) => roundNum(v, 4));
  const idx = list.findIndex((k) => Math.abs(k.time - t) < 1e-5);
  const entry = { time: t, pre: val.slice(), post: val.slice(), interpolation: 'linear' };
  if (idx >= 0) list[idx] = entry;
  else {
    list.push(entry);
    list.sort((a, b) => a.time - b.time);
  }
}

function dirToEulerDeg(dir, forwardAxis = '-z') {
  const d = v3Len(dir) > 1e-6 ? dir : [0, 0, -1];
  const horiz = Math.hypot(d[0], d[2]);
  if (forwardAxis === 'y' || forwardAxis === '+y') {
    const yaw = Math.atan2(d[0], d[2]) * RAD2DEG;
    const pitch = Math.atan2(horiz, d[1]) * RAD2DEG;
    return [pitch, yaw, 0];
  }
  if (forwardAxis === '-y') {
    const yaw = Math.atan2(d[0], d[2]) * RAD2DEG;
    const pitch = -Math.atan2(horiz, -d[1]) * RAD2DEG;
    return [pitch, yaw, 0];
  }
  const yaw = Math.atan2(-d[0], -d[2]) * RAD2DEG;
  const pitch = Math.atan2(d[1], horiz) * RAD2DEG;
  return [pitch, yaw, 0];
}

function blendRot(fk, ik, blend) {
  const w = Math.max(0, Math.min(1, Number(blend ?? 1)));
  return [0, 1, 2].map((i) => (Number(fk[i]) || 0) * (1 - w) + (Number(ik[i]) || 0) * w);
}

/**
 * FABRIK (Forward And Backward Reaching Inverse Kinematics) on world-space pivots.
 */
function solveFabrikPoints(pivots, target, iterations = 12, tolerance = 0.05) {
  const n = pivots.length;
  const pts = pivots.map((p) => p.slice());
  const lengths = [];
  let totalLen = 0;
  for (let i = 0; i < n - 1; i++) {
    const l = Math.max(0.01, v3Len(v3Sub(pts[i + 1], pts[i])));
    lengths.push(l);
    totalLen += l;
  }
  const root = pts[0].slice();
  const distToTarget = v3Len(v3Sub(target, root));
  if (distToTarget >= totalLen - 1e-4) {
    const dir = v3Scale(v3Sub(target, root), 1 / Math.max(1e-6, distToTarget));
    for (let i = 0; i < n - 1; i++) {
      pts[i + 1] = v3Add(pts[i], v3Scale(dir, lengths[i]));
    }
    return { points: pts, reached: false, error: roundNum(distToTarget - totalLen, 4) };
  }

  for (let iter = 0; iter < iterations; iter++) {
    pts[n - 1] = target.slice();
    for (let i = n - 2; i >= 0; i--) {
      const r = Math.max(1e-6, v3Len(v3Sub(pts[i], pts[i + 1])));
      const lam = lengths[i] / r;
      pts[i] = v3Add(v3Scale(pts[i + 1], 1 - lam), v3Scale(pts[i], lam));
    }
    pts[0] = root.slice();
    for (let i = 0; i < n - 1; i++) {
      const r = Math.max(1e-6, v3Len(v3Sub(pts[i + 1], pts[i])));
      const lam = lengths[i] / r;
      pts[i + 1] = v3Add(v3Scale(pts[i], 1 - lam), v3Scale(pts[i + 1], lam));
    }
    if (v3Len(v3Sub(pts[n - 1], target)) <= tolerance) break;
  }
  return { points: pts, reached: v3Len(v3Sub(pts[n - 1], target)) <= tolerance * 2, error: roundNum(v3Len(v3Sub(pts[n - 1], target)), 4) };
}

function evalPolylineSpline(ctrlPts, t) {
  if (ctrlPts.length === 1) return ctrlPts[0].slice();
  const u = Math.max(0, Math.min(1, t)) * (ctrlPts.length - 1);
  const i = Math.min(ctrlPts.length - 2, Math.floor(u));
  const f = u - i;
  const p0 = ctrlPts[Math.max(0, i - 1)];
  const p1 = ctrlPts[i];
  const p2 = ctrlPts[i + 1];
  const p3 = ctrlPts[Math.min(ctrlPts.length - 1, i + 2)];
  const f2 = f * f;
  const f3 = f2 * f;
  return [0, 1, 2].map((k) => 0.5 * (
    2 * p1[k]
    + (-p0[k] + p2[k]) * f
    + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * f2
    + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * f3
  ));
}

function solveAndWriteFabrik(project, anim, op, time) {
  const boneNames = (op.bones || []).map(String);
  if (boneNames.length < 2) throw new Error('solve_fabrik_ik requires at least 2 bone names');
  const boneObjs = boneNames.map((n) => resolveBone(project, n));
  const target = (op.target || [0, 0, 0]).map(Number);
  const tipGuess = op.end_offset ? v3Add(boneObjs[boneObjs.length - 1].origin, op.end_offset.map(Number)) : v3Add(boneObjs[boneObjs.length - 1].origin, [0, -2, 0]);
  const pivots = [...boneObjs.map((b) => b.origin.slice()), tipGuess];
  const solved = solveFabrikPoints(pivots, target, Number(op.iterations ?? 12), Number(op.tolerance ?? 0.05));
  const fkPose = sampleAnimationPose(anim, time, {}).pose || {};
  const blend = Number(op.blend ?? 1);
  const outRots = {};
  for (let i = 0; i < boneObjs.length; i++) {
    const dir = v3Sub(solved.points[i + 1], solved.points[i]);
    const ikRot = dirToEulerDeg(dir, op.forward_axis || '-y');
    const fkRot = fkPose[boneObjs[i].name]?.rotation || [0, 0, 0];
    const finalRot = blendRot(fkRot, ikRot, blend);
    setRotKeyframe(anim, boneObjs[i].name, time, finalRot);
    outRots[boneObjs[i].name] = finalRot.map((v) => roundNum(v, 3));
  }
  return { mode: 'fabrik', reached: solved.reached, error: solved.error, rotations: outRots };
}

function solveAndWriteAim(project, anim, op, time) {
  const boneObj = resolveBone(project, op.bone);
  const target = (op.target || [0, 0, -10]).map(Number);
  const dir = v3Sub(target, boneObj.origin);
  const ikRot = dirToEulerDeg(dir, op.forward_axis || '-z');
  const fkPose = sampleAnimationPose(anim, time, {}).pose || {};
  const fkRot = fkPose[boneObj.name]?.rotation || [0, 0, 0];
  const finalRot = blendRot(fkRot, ikRot, op.blend ?? 1);
  setRotKeyframe(anim, boneObj.name, time, finalRot);
  return { mode: 'aim', bone: boneObj.name, rotation: finalRot.map((v) => roundNum(v, 3)) };
}

function solveAndWriteSpline(project, anim, op, time) {
  const boneNames = (op.bones || []).map(String);
  if (boneNames.length < 2) throw new Error('solve_spline_ik requires at least 2 bone names');
  const ctrl = (op.points || []).map((p) => p.map(Number));
  if (ctrl.length < 2) throw new Error('solve_spline_ik requires at least 2 control points');
  const fkPose = sampleAnimationPose(anim, time, {}).pose || {};
  const blend = Number(op.blend ?? 1);
  const outRots = {};
  for (let i = 0; i < boneNames.length; i++) {
    const boneObj = resolveBone(project, boneNames[i]);
    const pA = evalPolylineSpline(ctrl, i / boneNames.length);
    const pB = evalPolylineSpline(ctrl, (i + 1) / boneNames.length);
    const ikRot = dirToEulerDeg(v3Sub(pB, pA), op.forward_axis || '+y');
    const fkRot = fkPose[boneObj.name]?.rotation || [0, 0, 0];
    const finalRot = blendRot(fkRot, ikRot, blend);
    setRotKeyframe(anim, boneObj.name, time, finalRot);
    outRots[boneObj.name] = finalRot.map((v) => roundNum(v, 3));
  }
  return { mode: 'spline', rotations: outRots };
}

export default {
  id: 'two_bone_ik',
  animation_ops: {
    solve_fabrik_ik(project, op) {
      const anim = getAnim(project, op.animation);
      return solveAndWriteFabrik(project, anim, op, Number(op.time ?? 0));
    },
    solve_aim_ik(project, op) {
      const anim = getAnim(project, op.animation);
      return solveAndWriteAim(project, anim, op, Number(op.time ?? 0));
    },
    solve_spline_ik(project, op) {
      const anim = getAnim(project, op.animation);
      return solveAndWriteSpline(project, anim, op, Number(op.time ?? 0));
    },
    bake_ik_range(project, op) {
      const anim = getAnim(project, op.animation);
      const t0 = Number(op.start_time ?? 0);
      const t1 = Number(op.end_time ?? anim.length ?? 1);
      const fps = Math.max(1, Math.min(60, Number(op.fps ?? 10)));
      const step = 1 / fps;
      let frames = 0;
      for (let t = t0; t <= t1 + 1e-6; t += step) {
        const tc = Math.min(t, t1);
        if (op.mode === 'aim') solveAndWriteAim(project, anim, op, tc);
        else if (op.mode === 'spline') solveAndWriteSpline(project, anim, op, tc);
        else solveAndWriteFabrik(project, anim, op, tc);
        frames++;
      }
      return { animation: anim.name, mode: op.mode || 'fabrik', frames_baked: frames, start_time: t0, end_time: t1, fps };
    },
  },
};
