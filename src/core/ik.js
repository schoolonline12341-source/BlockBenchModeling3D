/**
 * Clean-room analytical two-bone IK triangle solver + hinge-axis Gauss-Newton baker.
 * Output feeds into `bakeAnimation` as a `poseAtTime` hook producing vanilla `linear` rotation keys.
 */

import { computeBoneWorldMatrices, m4TransformPoint, roundNum } from './math.js';

const AXIS_INDEX = { x: 0, y: 1, z: 2 };

function v3Sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function v3Add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function v3Scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function v3Dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function v3Len(a) { return Math.hypot(a[0], a[1], a[2]); }
function v3Dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

/**
 * Scalar law-of-cosines triangle solver for two segments L1 (upper) and L2 (lower).
 */
export function solveTwoBoneAngles(L1, L2, distance) {
  if (!(L1 > 0 && L2 > 0)) {
    throw new Error('solveTwoBoneAngles requires positive segment lengths L1 and L2');
  }
  const maxReach = L1 + L2;
  const minReach = Math.abs(L1 - L2);
  const dRaw = Math.max(0, Number(distance) || 0);
  const reachable = dRaw <= maxReach + 1e-6 && dRaw >= minReach - 1e-6;
  const eps = Math.min(L1, L2) * 1e-4;
  const d = Math.min(maxReach - eps, Math.max(minReach + eps, dRaw));
  const clamp11 = (x) => Math.max(-1, Math.min(1, x));
  const kneeInteriorRad = Math.acos(clamp11((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2)));
  const rootOffsetRad = Math.acos(clamp11((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  return { kneeInteriorRad, rootOffsetRad, reachable };
}

function cloneBoneRot(ps, boneName) {
  return {
    ...ps,
    [boneName]: {
      ...(ps[boneName] || {}),
      rotation: [...(ps[boneName]?.rotation || [0, 0, 0])],
    },
  };
}

/**
 * Build a `poseAtTime(t, basePose)` hook that aims a 2-bone hinge limb at a target point/fn/locator.
 */
export function bakeTwoBoneIK(project, opts = {}) {
  const bones = project.bones || [];
  const upper = bones.find((b) => b.name.toLowerCase() === String(opts.upperBone || '').toLowerCase());
  const lower = bones.find((b) => b.name.toLowerCase() === String(opts.lowerBone || '').toLowerCase());
  if (!upper) throw new Error(`bakeTwoBoneIK: upperBone '${opts.upperBone}' not found`);
  if (!lower) throw new Error(`bakeTwoBoneIK: lowerBone '${opts.lowerBone}' not found`);

  const hasTargetArr = Array.isArray(opts.target) && opts.target.length === 3;
  const hasTargetFn = typeof opts.targetFn === 'function';
  const hasTargetLoc = typeof opts.targetLocator === 'string' && opts.targetLocator.length > 0;
  if (!hasTargetArr && !hasTargetFn && !hasTargetLoc) {
    throw new Error('bakeTwoBoneIK: provide opts.target [x,y,z], opts.targetFn(t), or opts.targetLocator');
  }

  const L1 = opts.limbLength1 !== undefined ? Number(opts.limbLength1) : v3Dist(lower.origin, upper.origin);
  const L2 = Number(opts.limbLength2);
  if (!(L1 > 1e-6)) throw new Error('bakeTwoBoneIK: limbLength1 must be > 0');
  if (!(L2 > 1e-6)) throw new Error('bakeTwoBoneIK: explicit positive limbLength2 is required');

  const poleRaw = Array.isArray(opts.poleDir) && opts.poleDir.length === 3 ? opts.poleDir : [0, 0, -1];
  const tipOffset = Array.isArray(opts.tipOffset) && opts.tipOffset.length === 3 ? opts.tipOffset : [0, -L2, 0];
  const tipRestModel = v3Add(lower.origin, tipOffset);
  const hingeAxis = String(opts.hingeAxis || 'x').toLowerCase();
  const axisIdx = AXIS_INDEX[hingeAxis];
  if (axisIdx === undefined) throw new Error(`bakeTwoBoneIK: invalid hingeAxis '${opts.hingeAxis}' (use x, y, or z)`);
  const ikWeight = opts.ikWeight !== undefined ? Math.max(0, Math.min(1, Number(opts.ikWeight))) : 1;
  const warnings = [];

  const resolveTarget = (t, bms) => {
    if (hasTargetFn) return opts.targetFn(t);
    if (hasTargetLoc) {
      const loc = (project.locators || []).find((l) => l.name.toLowerCase() === opts.targetLocator.toLowerCase());
      if (!loc) throw new Error(`bakeTwoBoneIK: targetLocator '${opts.targetLocator}' not found`);
      const bm = loc.bone ? bms.get(String(loc.bone).toLowerCase()) : null;
      return bm ? m4TransformPoint(bm, loc.position) : loc.position.slice();
    }
    return opts.target.map(Number);
  };

  const poseAtTime = (t, basePose) => {
    let pose = { ...(basePose || {}) };
    const bms0 = computeBoneWorldMatrices(project, pose);
    const bmU = bms0.get(upper.name.toLowerCase());
    const S = bmU ? m4TransformPoint(bmU, upper.origin) : upper.origin.slice();
    const T = resolveTarget(t, bms0);
    const dVec = v3Sub(T, S);
    const d = v3Len(dVec);
    const eps = Math.min(L1, L2) * 1e-4;
    const dClamped = Math.min(L1 + L2 - eps, Math.max(Math.abs(L1 - L2) + eps, d));
    const { rootOffsetRad, reachable } = solveTwoBoneAngles(L1, L2, dClamped);
    if (!reachable && warnings.length < 4) {
      warnings.push(`Target at t=${roundNum(t, 3)} is outside limb reach [${roundNum(Math.abs(L1 - L2), 2)}, ${roundNum(L1 + L2, 2)}].`);
    }

    const uTo = d > 1e-8 ? v3Scale(dVec, 1 / d) : [0, -1, 0];
    let rawB = v3Sub(poleRaw, v3Scale(uTo, v3Dot(poleRaw, uTo)));
    if (v3Len(rawB) < 1e-6) {
      const abs = [Math.abs(uTo[0]), Math.abs(uTo[1]), Math.abs(uTo[2])];
      const fallback = abs[0] <= abs[1] && abs[0] <= abs[2] ? [1, 0, 0] : (abs[1] <= abs[2] ? [0, 1, 0] : [0, 0, 1]);
      rawB = v3Sub(fallback, v3Scale(uTo, v3Dot(fallback, uTo)));
    }
    const bendDir = v3Scale(rawB, 1 / Math.max(v3Len(rawB), 1e-9));
    const J = v3Add(S, v3Scale(v3Add(v3Scale(uTo, Math.cos(rootOffsetRad)), v3Scale(bendDir, Math.sin(rootOffsetRad))), L1));
    const Tclamped = v3Add(S, v3Scale(uTo, dClamped));

    const solveHinge = (boneName, pointFn, goalVec) => {
      pose = cloneBoneRot(pose, boneName);
      for (let iter = 0; iter < 12; iter++) {
        const p0 = pointFn(pose);
        const err = v3Sub(goalVec, p0);
        if (v3Dot(err, err) < 1e-4) break;
        const probed = cloneBoneRot(pose, boneName);
        probed[boneName].rotation[axisIdx] += 1;
        const deriv = v3Sub(pointFn(probed), p0);
        const denom = Math.max(v3Dot(deriv, deriv), 1e-9);
        const stepDeg = Math.max(-30, Math.min(30, v3Dot(err, deriv) / denom));
        pose[boneName].rotation[axisIdx] = roundNum(pose[boneName].rotation[axisIdx] + stepDeg, 4);
      }
    };

    const lowerKey = lower.name.toLowerCase();
    solveHinge(upper.name, (ps) => {
      const bm = computeBoneWorldMatrices(project, ps).get(lowerKey);
      return bm ? m4TransformPoint(bm, lower.origin) : lower.origin.slice();
    }, J);
    solveHinge(lower.name, (ps) => {
      const bm = computeBoneWorldMatrices(project, ps).get(lowerKey);
      return bm ? m4TransformPoint(bm, tipRestModel) : tipRestModel.slice();
    }, Tclamped);

    if (ikWeight < 1) {
      for (const bn of [upper.name, lower.name]) {
        const baseRot = basePose?.[bn]?.rotation || [0, 0, 0];
        const solvedRot = pose[bn].rotation;
        pose[bn].rotation = [0, 1, 2].map((i) => roundNum(baseRot[i] + (solvedRot[i] - baseRot[i]) * ikWeight, 4));
      }
    }
    return pose;
  };

  return { poseAtTime, limbLengths: { L1, L2 }, warnings };
}
