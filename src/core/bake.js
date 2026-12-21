/**
 * Clean-room offline animation keyframe baker, easing-span helper, and root-motion extractor.
 * Works entirely in internal model space (zero manual X-flips — compileBedrockAnimations handles file conversion).
 */

import { roundNum } from './math.js';
import { resolveAnimationByName, sampleAnimationPose } from './codecs/animation.js';

const DEFAULTS = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
const CHANNELS = ['position', 'rotation', 'scale'];

export function easeVectorAt(fromVec, toVec, eVal) {
  return [0, 1, 2].map((i) => fromVec[i] + (toVec[i] - fromVec[i]) * eVal);
}

/**
 * Sample an animation (or custom `opts.samplePoseAtTime` / `opts.poseAtTime` hook) at discrete
 * timestamps and write plain `linear` keyframes that run natively on 100% vanilla Bedrock.
 */
export function bakeAnimation(project, opts = {}) {
  const allAnims = project.animations || [];
  const srcAnim = (opts.animation && typeof opts.animation === 'object')
    ? opts.animation
    : resolveAnimationByName(allAnims, typeof opts.animation === 'string' ? opts.animation : opts.animationName);
  if (!srcAnim && typeof opts.samplePoseAtTime !== 'function') {
    throw new Error('bakeAnimation: provide opts.animation, a valid opts.animationName, or opts.samplePoseAtTime');
  }

  const fps = Number(opts.fps ?? 20);
  if (!(fps >= 1 && fps <= 1000) || !Number.isFinite(fps)) {
    throw new Error('bakeAnimation: fps must be between 1 and 1000');
  }
  const duration = Number(opts.length ?? (srcAnim ? srcAnim.length : 0));
  if (!(duration > 0) || !Number.isFinite(duration)) {
    throw new Error('bakeAnimation: length must be > 0 (pass opts.length if source omits length)');
  }

  const steps = Math.max(1, Math.ceil(duration * fps - 1e-6));
  const times = Array.from({ length: steps + 1 }, (_, k) => (
    k === steps ? roundNum(duration, 6) : roundNum(Math.min(duration, k / fps), 6)
  ));

  const envBase = opts.env || {};
  const poseAt = typeof opts.samplePoseAtTime === 'function'
    ? opts.samplePoseAtTime
    : (t, env) => sampleAnimationPose(srcAnim, t, env).pose || {};

  const samplesByLower = times.map((t) => {
    const basePose = poseAt(t, envBase) || {};
    const fullPose = opts.poseAtTime ? (opts.poseAtTime(t, basePose) || {}) : basePose;
    return Object.fromEntries(Object.entries(fullPose).map(([k, v]) => [k.toLowerCase(), v]));
  });

  const activeByLower = new Map();
  const modelBoneByLower = new Map((project.bones || []).map((b) => [b.name.toLowerCase(), b]));
  for (const sample of samplesByLower) {
    for (const [kl, entry] of Object.entries(sample)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!activeByLower.has(kl)) {
        const mb = modelBoneByLower.get(kl);
        const srcBoneKey = srcAnim?.bones ? Object.keys(srcAnim.bones).find((k) => k.toLowerCase() === kl) : null;
        const srcBone = srcBoneKey ? srcAnim.bones[srcBoneKey] : null;
        activeByLower.set(kl, {
          boneName: mb ? mb.name : (srcBoneKey || kl),
          rotation_global: Boolean(srcBone?.rotation_global || mb?.rotation_global),
          channels: new Set(),
        });
      }
      const rec = activeByLower.get(kl);
      for (const ch of CHANNELS) {
        if (Array.isArray(entry[ch])) rec.channels.add(ch);
      }
    }
  }

  const bonesOut = {};
  for (const [kl, rec] of activeByLower) {
    if (rec.channels.size === 0) continue;
    const channels = {};
    for (const ch of rec.channels) {
      channels[ch] = times.map((tKey, ti) => {
        const v = samplesByLower[ti]?.[kl]?.[ch];
        const vec = (Array.isArray(v) ? v : DEFAULTS[ch]).map((n) => roundNum(Number(n) || 0, 5));
        return { time: tKey, pre: vec.slice(), post: vec.slice(), interpolation: 'linear' };
      });
    }
    bonesOut[rec.boneName] = { rotation_global: rec.rotation_global, channels };
  }

  const baked = {
    name: opts.name || `${srcAnim ? srcAnim.name : 'animation.baked'}.baked`,
    loop: opts.loop !== undefined ? opts.loop : (srcAnim?.loop || 'once'),
    length: roundNum(duration, 4),
    length_explicit: true,
    override: opts.override !== undefined ? opts.override : Boolean(srcAnim?.override),
    bones: bonesOut,
  };
  for (const k of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay']) {
    if (opts[k] !== undefined) baked[k] = opts[k];
    else if (srcAnim && srcAnim[k] !== null && srcAnim[k] !== undefined) baked[k] = srcAnim[k];
  }
  if (opts.keep_effects !== false && srcAnim) {
    for (const k of ['sound_effects', 'particle_effects', 'timeline']) {
      if (srcAnim[k] && Object.keys(srcAnim[k]).length > 0) baked[k] = structuredClone(srcAnim[k]);
    }
  }
  return { animation: baked, baked_keys: times.length, bones_baked: Object.keys(bonesOut).length };
}

/**
 * Separate horizontal X/Z translation from `driverBone` onto ancestor `rootBone`
 * without doubling net model motion. Keeps vertical Y bobbing on `driverBone`.
 */
export function extractRootMotion(project, { animation, rootBone = 'root', driverBone = 'body', env = {} } = {}) {
  const bones = project.bones || [];
  const rootBoneObj = bones.find((b) => b.name.toLowerCase() === String(rootBone).toLowerCase());
  const driverBoneObj = bones.find((b) => b.name.toLowerCase() === String(driverBone).toLowerCase());
  if (!rootBoneObj) throw new Error(`extractRootMotion: rootBone '${rootBone}' not found`);
  if (!driverBoneObj) throw new Error(`extractRootMotion: driverBone '${driverBone}' not found`);
  if (rootBoneObj === driverBoneObj) {
    throw new Error('extractRootMotion: driverBone and rootBone cannot be the same bone');
  }

  let cur = driverBoneObj;
  let isDesc = false;
  const visited = new Set();
  while (cur && cur.parent) {
    const pl = String(cur.parent).toLowerCase();
    if (pl === rootBoneObj.name.toLowerCase()) {
      isDesc = true;
      break;
    }
    if (visited.has(pl)) break;
    visited.add(pl);
    cur = bones.find((x) => x.name.toLowerCase() === pl);
  }
  if (!isDesc) {
    throw new Error(`extractRootMotion: driverBone '${driverBoneObj.name}' must be a descendant of rootBone '${rootBoneObj.name}' so subtracting local translation does not double or lose motion`);
  }

  const basePose0 = animation ? (sampleAnimationPose(animation, 0, env).pose || {}) : {};
  const k0 = Object.keys(basePose0).find((k) => k.toLowerCase() === driverBoneObj.name.toLowerCase());
  const basePos = (k0 && Array.isArray(basePose0[k0]?.position) ? basePose0[k0].position : [0, 0, 0]).slice();

  const warnings = [];
  if ((rootBoneObj.rotation || []).some((v) => Math.abs(Number(v) || 0) > 1e-6)) {
    warnings.push(`rootBone '${rootBoneObj.name}' has non-zero rest rotation; root motion transfer assumes an unrotated root bone.`);
  }

  const poseAtTime = (_t, basePose) => {
    const baseObj = basePose || {};
    const out = { ...baseObj };
    const driverKey = Object.keys(baseObj).find((k) => k.toLowerCase() === driverBoneObj.name.toLowerCase()) || driverBoneObj.name;
    const rootKey = Object.keys(baseObj).find((k) => k.toLowerCase() === rootBoneObj.name.toLowerCase()) || rootBoneObj.name;
    const curP = baseObj[driverKey]?.position || [0, 0, 0];
    const rootCurP = baseObj[rootKey]?.position || [0, 0, 0];
    const dx = curP[0] - basePos[0];
    const dz = curP[2] - basePos[2];
    out[rootKey] = {
      ...(baseObj[rootKey] || {}),
      position: [roundNum(rootCurP[0] + dx, 5), roundNum(rootCurP[1], 5), roundNum(rootCurP[2] + dz, 5)],
    };
    out[driverKey] = {
      ...(baseObj[driverKey] || {}),
      position: [roundNum(curP[0] - dx, 5), roundNum(curP[1], 5), roundNum(curP[2] - dz, 5)],
    };
    return out;
  };

  return { poseAtTime, warnings };
}
