/**
 * Minecraft Bedrock Edition animation codec (format_version 1.8.0) and pose evaluator.
 * Supports: bones position/rotation/scale channels, linear/step/catmullrom/bezier interpolation,
 * pre/post keyframes, Molang expressions with X/Y axis inversion, sound_effects, particle_effects,
 * and timeline script keyframes.
 */

import { catmullRom, clamp, roundNum } from '../math.js';
import { evalMolang, invertMolang } from '../molang.js';

export function isBedrockAnimation(json) {
  return Boolean(json && typeof json === 'object' && json.animations && typeof json.animations === 'object');
}

function normalizeVec3Expr(val, defaultVal = 0) {
  if (Array.isArray(val)) {
    return [val[0] ?? defaultVal, val[1] ?? defaultVal, val[2] ?? defaultVal];
  }
  if (typeof val === 'number' || typeof val === 'string') {
    return [val, val, val];
  }
  return [defaultVal, defaultVal, defaultVal];
}

function invertChannelVec(vec, channel) {
  if (channel === 'position') {
    return [invertMolang(vec[0]), vec[1], vec[2]];
  }
  if (channel === 'rotation') {
    return [invertMolang(vec[0]), invertMolang(vec[1]), vec[2]];
  }
  return vec.slice();
}

function cubicBez(t, a, b) {
  const mt = 1 - t;
  return 3 * mt * mt * t * a + 3 * mt * t * t * b + t * t * t;
}

/**
 * Symmetric cubic-bezier ease-in-out curve P0=(0,0), P1=(0.42,0), P2=(0.58,1), P3=(1,1),
 * inverted in x by bisection so input `u` is time fraction in [0, 1].
 */
export function bezierEasedT(u) {
  const target = clamp(Number(u) || 0, 0, 1);
  if (target <= 0) return 0;
  if (target >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (cubicBez(mid, 0.42, 0.58) < target) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return cubicBez(t, 0, 1);
}

function isNumericVec(v) {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Resolve an animation by requested identifier, or return animations[0] ONLY when no name was requested.
 * Returns null when an explicit `requestedName` was given and is not in `animations`.
 */
export function resolveAnimationByName(animations, requestedName) {
  const list = Array.isArray(animations) ? animations : [];
  if (requestedName === undefined || requestedName === null || requestedName === '') {
    return list[0] || null;
  }
  const want = String(requestedName);
  const wantWithPrefix = want.startsWith('animation.') ? want : `animation.${want}`;
  return list.find((a) => a.name === want)
    || list.find((a) => a.name === wantWithPrefix)
    || null;
}

/**
 * Compute effective animation length across keyframes, sound_effects, particle_effects, and timeline entries.
 */
export function computeAnimationLength(animation) {
  if (!animation || typeof animation !== 'object') return 0;
  let maxT = 0;
  for (const b of Object.values(animation.bones || {})) {
    for (const kfs of Object.values(b.channels || {})) {
      if (!Array.isArray(kfs)) continue;
      for (const kf of kfs) {
        if (Number(kf.time) > maxT) maxT = Number(kf.time);
      }
    }
  }
  for (const mapName of ['sound_effects', 'particle_effects', 'timeline']) {
    for (const tk of Object.keys(animation[mapName] || {})) {
      const n = Number(tk);
      if (Number.isFinite(n) && n > maxT) maxT = n;
    }
  }
  return roundNum(maxT, 4);
}

function formatTimecode(t) {
  const r = roundNum(Number(t) || 0, 4);
  const s = String(r);
  return s.includes('.') ? s : `${s}.0`;
}

/**
 * Parse a Bedrock animations JSON file into normalized internal animation objects.
 */
export function parseBedrockAnimations(json) {
  if (!isBedrockAnimation(json)) {
    throw new Error('Input is not a valid Bedrock animations file (missing `animations` object)');
  }
  const animations = [];
  for (const [name, a] of Object.entries(json.animations)) {
    if (!a || typeof a !== 'object') continue;
    const hasExplicitLen = typeof a.animation_length === 'number' && a.animation_length > 0;
    const anim = {
      name,
      loop: a.loop === true ? 'loop' : (a.loop === 'hold_on_last_frame' ? 'hold_on_last_frame' : 'once'),
      length: typeof a.animation_length === 'number' ? a.animation_length : 0,
      length_explicit: hasExplicitLen,
      override: Boolean(a.override_previous_animation),
      anim_time_update: a.anim_time_update ?? null,
      blend_weight: a.blend_weight ?? null,
      start_delay: a.start_delay ?? null,
      loop_delay: a.loop_delay ?? null,
      bones: {},
      sound_effects: {},
      particle_effects: {},
      timeline: {},
    };

    if (a.bones && typeof a.bones === 'object') {
      for (const [boneName, b] of Object.entries(a.bones)) {
        const boneEntry = {
          rotation_global: b?.relative_to?.rotation === 'entity',
          channels: {},
        };
        for (const ch of ['rotation', 'position', 'scale']) {
          const raw = b?.[ch];
          if (raw === undefined) continue;
          const keyframes = [];
          if (Array.isArray(raw) || typeof raw === 'number' || typeof raw === 'string') {
            const vec = invertChannelVec(normalizeVec3Expr(raw, ch === 'scale' ? 1 : 0), ch);
            keyframes.push({ time: 0, pre: vec, post: vec, interpolation: 'linear' });
          } else if (raw && typeof raw === 'object' && ('post' in raw || 'pre' in raw)) {
            const pre = invertChannelVec(normalizeVec3Expr(raw.pre ?? raw.post, ch === 'scale' ? 1 : 0), ch);
            const post = invertChannelVec(normalizeVec3Expr(raw.post ?? raw.pre, ch === 'scale' ? 1 : 0), ch);
            keyframes.push({ time: 0, pre, post, interpolation: raw.lerp_mode || 'linear' });
          } else if (raw && typeof raw === 'object') {
            for (const [tk, val] of Object.entries(raw)) {
              const time = Number(tk);
              if (!Number.isFinite(time)) continue;
              if (Array.isArray(val) || typeof val === 'number' || typeof val === 'string') {
                const vec = invertChannelVec(normalizeVec3Expr(val, ch === 'scale' ? 1 : 0), ch);
                keyframes.push({ time, pre: vec, post: vec, interpolation: 'linear' });
              } else if (val && typeof val === 'object') {
                const pre = invertChannelVec(normalizeVec3Expr(val.pre ?? val.post ?? val.vector, ch === 'scale' ? 1 : 0), ch);
                const post = invertChannelVec(normalizeVec3Expr(val.post ?? val.pre ?? val.vector, ch === 'scale' ? 1 : 0), ch);
                keyframes.push({ time, pre, post, interpolation: val.lerp_mode || 'linear' });
              }
            }
            keyframes.sort((x, y) => x.time - y.time);
          }
          if (keyframes.length > 0) {
            boneEntry.channels[ch] = keyframes;
          }
        }
        anim.bones[boneName] = boneEntry;
      }
    }

    if (a.sound_effects && typeof a.sound_effects === 'object') {
      const normalized = {};
      for (const [tk, entry] of Object.entries(a.sound_effects)) {
        normalized[tk] = Array.isArray(entry) ? structuredClone(entry) : [structuredClone(entry)];
      }
      anim.sound_effects = normalized;
    }
    if (a.particle_effects && typeof a.particle_effects === 'object') {
      const normalized = {};
      for (const [tk, entry] of Object.entries(a.particle_effects)) {
        normalized[tk] = Array.isArray(entry) ? structuredClone(entry) : [structuredClone(entry)];
      }
      anim.particle_effects = normalized;
    }
    if (a.timeline && typeof a.timeline === 'object') {
      const normalized = {};
      for (const [tk, entry] of Object.entries(a.timeline)) {
        normalized[tk] = Array.isArray(entry) ? structuredClone(entry) : [String(entry)];
      }
      anim.timeline = normalized;
    }
    if (!anim.length_explicit) {
      anim.length = computeAnimationLength(anim);
    }
    animations.push(anim);
  }
  return animations;
}

/**
 * Compile normalized animations back to Bedrock 1.8.0 JSON format.
 * Numeric `bezier` segments are baked to plain linear keyframes at `opts.fps` (default 24).
 */
export function compileBedrockAnimations(animations, opts = {}) {
  const fps = Number(opts.fps) > 0 ? Number(opts.fps) : 24;
  const out = {};
  for (const anim of animations) {
    const entry = {};
    if (anim.loop === 'loop' || anim.loop === true) entry.loop = true;
    else if (anim.loop === 'hold_on_last_frame') entry.loop = 'hold_on_last_frame';
    if (anim.length > 0 && anim.length_explicit !== false) entry.animation_length = roundNum(anim.length, 4);
    if (anim.override) entry.override_previous_animation = true;
    if (anim.anim_time_update !== null && anim.anim_time_update !== undefined && anim.anim_time_update !== '') {
      entry.anim_time_update = anim.anim_time_update;
    }
    if (anim.blend_weight !== null && anim.blend_weight !== undefined && anim.blend_weight !== '') {
      entry.blend_weight = anim.blend_weight;
    }
    if (anim.start_delay !== null && anim.start_delay !== undefined && anim.start_delay !== '') {
      entry.start_delay = anim.start_delay;
    }
    if (anim.loop && anim.loop !== 'once' && anim.loop_delay !== null && anim.loop_delay !== undefined && anim.loop_delay !== '') {
      entry.loop_delay = anim.loop_delay;
    }

    const bones = {};
    for (const [boneName, b] of Object.entries(anim.bones || {})) {
      const boneTag = {};
      if (b.rotation_global) {
        boneTag.relative_to = { rotation: 'entity' };
        boneTag.rotation = [0, 0, 0.01];
      }
      for (const ch of ['rotation', 'position', 'scale']) {
        const kfs = b.channels?.[ch];
        if (!Array.isArray(kfs) || kfs.length === 0) continue;
        let sorted = [...kfs].sort((x, y) => x.time - y.time);
        if (sorted.length >= 2 && sorted.some((k) => k.interpolation === 'bezier')) {
          const allNumeric = sorted.every((k) => isNumericVec(k.pre) && isNumericVec(k.post));
          if (allNumeric) {
            const firstT = sorted[0].time;
            const lastT = sorted[sorted.length - 1].time;
            const sampleChannel = (atTime) => {
              if (atTime <= sorted[0].time) return [...sorted[0].post];
              if (atTime >= sorted[sorted.length - 1].time) return [...sorted[sorted.length - 1].post];
              let i2 = sorted.findIndex((k) => k.time > atTime);
              if (i2 <= 0) i2 = 1;
              const k1 = sorted[i2 - 1];
              const k2 = sorted[i2];
              const span = k2.time - k1.time;
              const u = span > 1e-8 ? clamp((atTime - k1.time) / span, 0, 1) : 0;
              if (k1.interpolation === 'step') return [...k1.post];
              if (k1.interpolation === 'catmullrom' || k2.interpolation === 'catmullrom') {
                const k0 = sorted[Math.max(0, i2 - 2)];
                const k3 = sorted[Math.min(sorted.length - 1, i2 + 1)];
                return [0, 1, 2].map((ax) => catmullRom(k0.post[ax], k1.post[ax], k2.pre[ax], k3.pre[ax], u));
              }
              if (k1.interpolation === 'bezier' || k2.interpolation === 'bezier') {
                const w = bezierEasedT(u);
                return [0, 1, 2].map((ax) => k1.post[ax] + (k2.pre[ax] - k1.post[ax]) * w);
              }
              return [0, 1, 2].map((ax) => k1.post[ax] + (k2.pre[ax] - k1.post[ax]) * u);
            };
            const dt = 1 / fps;
            const maxSteps = Math.ceil((lastT - firstT) / dt);
            const times = [];
            for (let s = 0; s <= maxSteps; s++) {
              const tv = Math.round((firstT + s * dt) * 10000) / 10000;
              if (tv > lastT + 1e-7) continue;
              if (!times.length || tv - times[times.length - 1] > 1e-4) times.push(tv);
            }
            if (!times.length || Math.abs(times[times.length - 1] - lastT) > 1e-4) times.push(lastT);
            sorted = times.map((tv) => {
              const v = sampleChannel(tv).map((n) => roundNum(n, 4));
              return { time: tv, pre: v, post: v, interpolation: 'linear' };
            });
          } else {
            sorted = sorted.map((k) => ({ ...k, interpolation: k.interpolation === 'bezier' ? 'linear' : k.interpolation }));
          }
        }
        if (sorted.length === 1 && sorted[0].interpolation !== 'catmullrom' && JSON.stringify(sorted[0].pre) === JSON.stringify(sorted[0].post)) {
          let vec = invertChannelVec(sorted[0].post, ch);
          if (b.rotation_global && ch === 'rotation' && Array.isArray(vec) && vec[0] === 0 && vec[1] === 0 && vec[2] === 0) {
            vec = [0, 0, 0.01];
          }
          if (ch === 'scale' && vec[0] === vec[1] && vec[1] === vec[2]) {
            vec = vec[0];
          }
          boneTag[ch] = vec;
        } else {
          const map = {};
          for (let ki = 0; ki < sorted.length; ki++) {
            const kf = sorted[ki];
            const prevKf = ki > 0 ? sorted[ki - 1] : null;
            const tc = formatTimecode(kf.time);
            let pre = invertChannelVec(kf.pre, ch);
            const post = invertChannelVec(kf.post, ch);
            let same = JSON.stringify(pre) === JSON.stringify(post);
            // Encode Bedrock step holds explicitly via { pre: prevPost, post: nextPost }
            if (prevKf && prevKf.interpolation === 'step' && same) {
              const holdVal = invertChannelVec(prevKf.post, ch);
              if (JSON.stringify(holdVal) !== JSON.stringify(post)) {
                pre = holdVal;
                same = false;
              }
            }
            // MS actor_animation:1.8.0 schema only permits linear or catmullrom; bake bezier to linear on export
            if (kf.interpolation === 'catmullrom') {
              map[tc] = same
                ? { post, lerp_mode: 'catmullrom' }
                : { pre, post, lerp_mode: 'catmullrom' };
            } else if (!same) {
              map[tc] = { pre, post };
            } else {
              map[tc] = post;
            }
          }
          boneTag[ch] = map;
        }
      }
      if (Object.keys(boneTag).length > 0) {
        bones[boneName] = boneTag;
      }
    }
    if (Object.keys(bones).length > 0) entry.bones = bones;
    if (anim.sound_effects && Object.keys(anim.sound_effects).length > 0) entry.sound_effects = structuredClone(anim.sound_effects);
    if (anim.particle_effects && Object.keys(anim.particle_effects).length > 0) entry.particle_effects = structuredClone(anim.particle_effects);
    if (anim.timeline && Object.keys(anim.timeline).length > 0) entry.timeline = structuredClone(anim.timeline);
    const outAnimName = anim.name && anim.name.startsWith('animation.')
      ? anim.name
      : `animation.${anim.name || 'model.anim'}`;
    out[outAnimName] = entry;
  }
  return {
    format_version: '1.8.0',
    animations: out,
  };
}

function evalVec(vec, env, baseVec = [0, 0, 0], channel = 'scale') {
  const thisVec = channel === 'position'
    ? [-baseVec[0], baseVec[1], baseVec[2]]
    : channel === 'rotation'
      ? [-baseVec[0], -baseVec[1], baseVec[2]]
      : baseVec;
  return [
    Number(evalMolang(vec[0], { ...env, this: thisVec[0], thisValue: thisVec[0] })) || 0,
    Number(evalMolang(vec[1], { ...env, this: thisVec[1], thisValue: thisVec[1] })) || 0,
    Number(evalMolang(vec[2], { ...env, this: thisVec[2], thisValue: thisVec[2] })) || 0,
  ];
}

function inferEffectiveLength(animation) {
  if (animation.length > 0) return animation.length;
  return computeAnimationLength(animation);
}

/**
 * Sample a normalized Bedrock animation at `time` seconds, returning per-bone pose overrides
 * in Blockbench internal space: { time, pose, warnings }.
 * `pose[boneName]` = { position?, rotation?, scale?, rotation_global? }.
 */
export function sampleAnimationPose(animation, time = 0, env = {}) {
  const length = inferEffectiveLength(animation);
  let t = Number(time) || 0;
  if (length > 0) {
    if (animation.loop === 'loop' || animation.loop === true) {
      t = ((t % length) + length) % length;
    } else if (animation.loop === 'hold_on_last_frame') {
      t = clamp(t, 0, length);
    } else {
      t = clamp(t, 0, length);
    }
  }
  const molangEnv = { ...env, anim_time: t };
  const pose = {};
  const warnings = [];
  const sharedLast = env?.__sharedLastVals instanceof Map ? env.__sharedLastVals : null;

  for (const [boneName, b] of Object.entries(animation.bones || {})) {
    const out = {};
    const bKey = boneName.toLowerCase();
    const lastVals = sharedLast?.get(bKey) || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    if (sharedLast && !sharedLast.has(bKey)) sharedLast.set(bKey, lastVals);
    if (b.rotation_global) out.rotation_global = true;

    for (const ch of ['position', 'rotation', 'scale']) {
      const kfs = b.channels?.[ch];
      if (!Array.isArray(kfs) || kfs.length === 0) continue;
      const baseVec = lastVals[ch] || (ch === 'scale' ? [1, 1, 1] : [0, 0, 0]);
      try {
        if (kfs.length === 1) {
          out[ch] = evalVec(kfs[0].post, molangEnv, baseVec, ch);
          lastVals[ch] = out[ch];
          continue;
        }
        // Find bracketing keyframes
        let i1 = kfs.findIndex((kf) => kf.time > t);
        if (i1 === -1) {
          out[ch] = evalVec(kfs[kfs.length - 1].post, molangEnv, baseVec, ch);
          lastVals[ch] = out[ch];
          continue;
        }
        if (i1 === 0) {
          out[ch] = evalVec(kfs[0].pre, molangEnv, baseVec, ch);
          lastVals[ch] = out[ch];
          continue;
        }
        const k1 = kfs[i1 - 1];
        const k2 = kfs[i1];
        const span = k2.time - k1.time;
        const u = span > 1e-8 ? clamp((t - k1.time) / span, 0, 1) : 0;

        if (k1.interpolation === 'step') {
          out[ch] = evalVec(k1.post, molangEnv, baseVec, ch);
        } else if (k1.interpolation === 'catmullrom' || k2.interpolation === 'catmullrom') {
          const k0 = kfs[Math.max(0, i1 - 2)];
          const k3 = kfs[Math.min(kfs.length - 1, i1 + 1)];
          const p0 = evalVec(k0.post, molangEnv, baseVec, ch);
          const p1 = evalVec(k1.post, molangEnv, baseVec, ch);
          const p2 = evalVec(k2.pre, molangEnv, baseVec, ch);
          const p3 = evalVec(k3.pre, molangEnv, baseVec, ch);
          out[ch] = [
            catmullRom(p0[0], p1[0], p2[0], p3[0], u),
            catmullRom(p0[1], p1[1], p2[1], p3[1], u),
            catmullRom(p0[2], p1[2], p2[2], p3[2], u),
          ];
        } else if (k1.interpolation === 'bezier' || k2.interpolation === 'bezier') {
          const a = evalVec(k1.post, molangEnv, baseVec, ch);
          const bVec = evalVec(k2.pre, molangEnv, baseVec, ch);
          const w = bezierEasedT(u);
          out[ch] = [
            a[0] + (bVec[0] - a[0]) * w,
            a[1] + (bVec[1] - a[1]) * w,
            a[2] + (bVec[2] - a[2]) * w,
          ];
        } else {
          const a = evalVec(k1.post, molangEnv, baseVec, ch);
          const bVec = evalVec(k2.pre, molangEnv, baseVec, ch);
          out[ch] = [
            a[0] + (bVec[0] - a[0]) * u,
            a[1] + (bVec[1] - a[1]) * u,
            a[2] + (bVec[2] - a[2]) * u,
          ];
        }
        lastVals[ch] = out[ch];
      } catch (err) {
        warnings.push(`${animation.name || 'animation'}.${boneName}.${ch}: ${err?.message || String(err)}`);
        out[ch] = [...baseVec];
      }
    }
    pose[boneName] = out;
  }
  return { time: roundNum(t, 4), pose, warnings };
}

/**
 * Preview-only multi-animation stack sampler (clean-room).
 * entries: Array<{ animation: object, weight?: number, time?: number }>
 * Returns { time, pose, warnings }.
 */
export function sampleAnimationStack(entries, time = 0, env = {}) {
  const t = Number(time) || 0;
  const acc = new Map();
  const warnings = [];
  const sharedLastVals = new Map();

  for (const entry of entries || []) {
    const anim = entry && (entry.animation || entry.anim);
    if (!anim || typeof anim !== 'object') continue;
    const atTime = entry.time !== undefined && entry.time !== null ? Number(entry.time) || 0 : t;
    let w;
    if (entry.weight !== undefined && entry.weight !== null) {
      w = Number(entry.weight);
    } else if (anim.blend_weight !== null && anim.blend_weight !== undefined && anim.blend_weight !== '') {
      try {
        w = Number(evalMolang(String(anim.blend_weight), { ...env, anim_time: atTime }));
      } catch {
        w = 1;
      }
    } else {
      w = 1;
    }
    if (!Number.isFinite(w)) w = 0;
    w = Math.max(0, w);
    if (w === 0) continue;
    const effLen = inferEffectiveLength(anim);
    if (anim.loop === 'once' && effLen > 0 && atTime > effLen) continue;

    let sampled;
    try {
      sampled = sampleAnimationPose(anim, atTime, { ...env, __sharedLastVals: sharedLastVals });
    } catch (err) {
      warnings.push(`Animation '${anim.name || '?'}' failed to sample: ${err?.message || String(err)}`);
      continue;
    }
    if (sampled.warnings?.length) warnings.push(...sampled.warnings);
    const pMap = sampled.pose || {};
    const isOverride = Boolean(anim.override);
    for (const [bName, p] of Object.entries(pMap)) {
      const key = bName.toLowerCase();
      if (!acc.has(key)) {
        acc.set(key, { boneName: bName, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], hasPos: false, hasRot: false, hasScale: false, rotGlobal: false });
      }
      const rec = acc.get(key);
      for (const ch of ['position', 'rotation']) {
        const val = p[ch];
        if (!Array.isArray(val)) continue;
        if (isOverride) rec[ch] = [0, 0, 0];
        if (ch === 'position') rec.hasPos = true;
        else rec.hasRot = true;
        for (let i = 0; i < 3; i++) {
          const v = Number(val[i]);
          rec[ch][i] += (Number.isFinite(v) ? v : 0) * w;
        }
      }
      if (Array.isArray(p.scale)) {
        if (isOverride) rec.scale = [1, 1, 1];
        for (let i = 0; i < 3; i++) {
          const sv = Number(p.scale[i]);
          const s = Number.isFinite(sv) ? sv : 1;
          rec.scale[i] *= (1 + (s - 1) * w);
        }
        rec.hasScale = true;
      }
      if (p.rotation_global) rec.rotGlobal = true;
    }
  }

  const pose = {};
  for (const rec of acc.values()) {
    const entryPose = {};
    if (rec.hasPos) entryPose.position = rec.position.map((v) => roundNum(v, 5));
    if (rec.hasRot) entryPose.rotation = rec.rotation.map((v) => roundNum(v, 5));
    if (rec.hasScale) entryPose.scale = rec.scale.map((v) => roundNum(v, 6));
    if (rec.rotGlobal) entryPose.rotation_global = true;
    pose[rec.boneName] = entryPose;
  }
  return { time: roundNum(t, 4), pose, warnings };
}
