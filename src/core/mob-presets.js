/**
 * Smart Bedrock mob rigging & standard Molang animation presets.
 * Pure, zero-dependency procedural helpers for head look-at, walk leg swing,
 * idle breathing, wing flap, tail wag, and standard humanoid / armor / held-item slots.
 */

import { createBone, createLocator } from './model.js';

export const ANIMATION_PRESETS = ['head_look', 'walk_legs', 'idle_breathe', 'wing_flap', 'tail_wag'];
export const RIG_SLOT_PRESETS = ['humanoid_rig', 'held_item_slots', 'armor_slots'];

function findBoneCI(project, candidates) {
  const bones = project.bones || [];
  for (const cand of candidates) {
    const low = String(cand).toLowerCase();
    const hit = bones.find((b) => b.name.toLowerCase() === low);
    if (hit) return hit.name;
  }
  return null;
}

function getOrCreateAnim(project, animName, loop = 'loop', length = 1.0) {
  const fullName = animName.startsWith('animation.') ? animName : `animation.${project.identifier || 'mob'}.${animName}`;
  project.animations = project.animations || [];
  let anim = project.animations.find((a) => a.name === fullName);
  if (!anim) {
    anim = {
      name: fullName,
      loop,
      length,
      length_explicit: true,
      bones: {},
      sound_effects: {},
      particle_effects: {},
      timeline: {},
    };
    project.animations.push(anim);
  }
  anim.bones = anim.bones || {};
  return anim;
}

function setBoneRotExpr(anim, boneName, exprVec) {
  anim.bones[boneName] = anim.bones[boneName] || { rotation_global: false, channels: {} };
  anim.bones[boneName].channels = anim.bones[boneName].channels || {};
  anim.bones[boneName].channels.rotation = [
    { time: 0, pre: exprVec.slice(), post: exprVec.slice(), interpolation: 'linear' },
  ];
}

function setBoneScaleExpr(anim, boneName, exprVec) {
  anim.bones[boneName] = anim.bones[boneName] || { rotation_global: false, channels: {} };
  anim.bones[boneName].channels = anim.bones[boneName].channels || {};
  anim.bones[boneName].channels.scale = [
    { time: 0, pre: exprVec.slice(), post: exprVec.slice(), interpolation: 'linear' },
  ];
}

/**
 * Generate a standard Bedrock Molang animation preset targeting existing bones in `project`.
 */
export function applyAnimationPreset(project, opts = {}) {
  const preset = String(opts.preset || '').toLowerCase();
  if (!ANIMATION_PRESETS.includes(preset)) {
    throw new Error(`Unknown animation preset '${preset}'. Valid: ${ANIMATION_PRESETS.join(', ')}`);
  }

  const amplitude = Number(opts.amplitude ?? 1);
  const speed = Number(opts.speed ?? 1);
  const id = project.identifier || 'mob';
  const configuredBones = [];

  if (preset === 'head_look') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.look_at_target`, 'loop', 1.0);
    const head = (opts.bone && findBoneCI(project, [opts.bone])) || findBoneCI(project, ['head', 'neck', 'skull']);
    if (!head) throw new Error('head_look: no head bone found (pass `bone` or add a `head` bone)');
    const maxPitch = Math.max(5, Math.min(89, Number(opts.max_pitch ?? 55)));
    const maxYaw = Math.max(5, Math.min(120, Number(opts.max_yaw ?? 70)));
    setBoneRotExpr(anim, head, [
      `math.clamp(-query.target_x_rotation, -${maxPitch}, ${maxPitch})`,
      `math.clamp(-query.target_y_rotation, -${maxYaw}, ${maxYaw})`,
      0,
    ]);
    configuredBones.push(head);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'walk_legs') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.walk`, 'loop', 1.0);
    const swing = Number((57.3 * amplitude).toFixed(3));
    const freq = Number((38.17 * speed).toFixed(3));
    const pairs = [
      [findBoneCI(project, ['rightLeg', 'right_leg', 'legR', 'leg_r', 'backRightLeg', 'frontRightLeg']), 1],
      [findBoneCI(project, ['leftLeg', 'left_leg', 'legL', 'leg_l', 'backLeftLeg', 'frontLeftLeg']), -1],
      [findBoneCI(project, ['frontRightLeg', 'front_right_leg']), -1],
      [findBoneCI(project, ['frontLeftLeg', 'front_left_leg']), 1],
    ];
    const seen = new Set();
    for (const [bName, sign] of pairs) {
      if (!bName || seen.has(bName)) continue;
      seen.add(bName);
      const s = sign > 0 ? '' : '-';
      setBoneRotExpr(anim, bName, [`${s}math.cos(query.modified_distance_moved * ${freq}) * query.modified_move_speed * ${swing}`, 0, 0]);
      configuredBones.push(bName);
    }
    if (opts.include_arms !== false) {
      const rArm = findBoneCI(project, ['rightArm', 'right_arm', 'armR', 'arm_r']);
      const lArm = findBoneCI(project, ['leftArm', 'left_arm', 'armL', 'arm_l']);
      if (rArm && !seen.has(rArm)) {
        setBoneRotExpr(anim, rArm, [`-math.cos(query.modified_distance_moved * ${freq}) * query.modified_move_speed * ${Number((swing * 0.7).toFixed(3))}`, 0, 0]);
        configuredBones.push(rArm);
      }
      if (lArm && !seen.has(lArm)) {
        setBoneRotExpr(anim, lArm, [`math.cos(query.modified_distance_moved * ${freq}) * query.modified_move_speed * ${Number((swing * 0.7).toFixed(3))}`, 0, 0]);
        configuredBones.push(lArm);
      }
    }
    if (configuredBones.length === 0) {
      throw new Error('walk_legs: no leg/arm bones found (expected leftLeg/rightLeg etc.)');
    }
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'idle_breathe') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.idle`, 'loop', 1.0);
    const body = (opts.bone && findBoneCI(project, [opts.bone])) || findBoneCI(project, ['body', 'torso', 'waist', 'root']);
    if (!body) throw new Error('idle_breathe: no body/root bone found');
    const rate = Number((90 * speed).toFixed(3));
    const amt = Number((0.025 * amplitude).toFixed(4));
    const sway = Number((2.5 * amplitude).toFixed(3));
    setBoneScaleExpr(anim, body, [1, `1 + math.sin(query.life_time * ${rate}) * ${amt}`, `1 + math.sin(query.life_time * ${rate}) * ${amt}`]);
    configuredBones.push(body);
    const lArm = findBoneCI(project, ['leftArm', 'left_arm', 'armL', 'arm_l']);
    const rArm = findBoneCI(project, ['rightArm', 'right_arm', 'armR', 'arm_r']);
    if (lArm) {
      setBoneRotExpr(anim, lArm, [0, 0, `-math.cos(query.life_time * ${rate}) * ${sway}`]);
      configuredBones.push(lArm);
    }
    if (rArm) {
      setBoneRotExpr(anim, rArm, [0, 0, `math.cos(query.life_time * ${rate}) * ${sway}`]);
      configuredBones.push(rArm);
    }
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'wing_flap') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.flap`, 'loop', 1.0);
    const lWing = findBoneCI(project, ['leftWing', 'left_wing', 'wingL', 'wing_l', 'wing_left']);
    const rWing = findBoneCI(project, ['rightWing', 'right_wing', 'wingR', 'wing_r', 'wing_right']);
    const rate = Number((360 * speed).toFixed(3));
    const deg = Number((35 * amplitude).toFixed(3));
    if (lWing) {
      setBoneRotExpr(anim, lWing, [0, 0, `math.sin(query.life_time * ${rate}) * ${deg}`]);
      configuredBones.push(lWing);
    }
    if (rWing) {
      setBoneRotExpr(anim, rWing, [0, 0, `-math.sin(query.life_time * ${rate}) * ${deg}`]);
      configuredBones.push(rWing);
    }
    if (configuredBones.length === 0) {
      throw new Error('wing_flap: no wing bones found (expected leftWing/rightWing)');
    }
    return { preset, animation: anim.name, bones: configuredBones };
  }

  // tail_wag
  const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.tail_wag`, 'loop', 1.0);
  const tailBones = (project.bones || [])
    .filter((b) => /^tail\d*$/i.test(b.name) || /^tail_/i.test(b.name))
    .map((b) => b.name);
  if (tailBones.length === 0) {
    throw new Error('tail_wag: no tail bone found (expected tail, tail1, tail_2, ...)');
  }
  const rate = Number((220 * speed).toFixed(3));
  const deg = Number((18 * amplitude).toFixed(3));
  tailBones.forEach((bn, idx) => {
    const phase = idx * 45;
    setBoneRotExpr(anim, bn, [0, `math.sin(query.life_time * ${rate} - ${phase}) * ${deg}`, 0]);
    configuredBones.push(bn);
  });
  return { preset, animation: anim.name, bones: configuredBones };
}

/**
 * Add standard Bedrock humanoid, held-item (`rightItem`/`leftItem`), or armor attachment slots.
 * Non-destructive: keeps any existing bones/locators untouched.
 */
export function setupRigSlots(project, opts = {}) {
  const preset = String(opts.preset || 'held_item_slots').toLowerCase();
  if (!RIG_SLOT_PRESETS.includes(preset)) {
    throw new Error(`Unknown rig slot preset '${preset}'. Valid: ${RIG_SLOT_PRESETS.join(', ')}`);
  }

  const createdBones = [];
  const createdLocators = [];

  const ensureBone = (spec) => {
    const existing = findBoneCI(project, [spec.name]);
    if (existing) return existing;
    project.bones.push(createBone(spec));
    createdBones.push(spec.name);
    return spec.name;
  };

  const ensureLocator = (spec) => {
    const exists = (project.locators || []).some((l) => l.name.toLowerCase() === spec.name.toLowerCase());
    if (exists) return;
    project.locators.push(createLocator(spec));
    createdLocators.push(spec.name);
  };

  if (preset === 'humanoid_rig') {
    ensureBone({ name: 'root', origin: [0, 0, 0] });
    ensureBone({ name: 'waist', parent: 'root', origin: [0, 12, 0] });
    ensureBone({ name: 'body', parent: 'waist', origin: [0, 24, 0] });
    ensureBone({ name: 'head', parent: 'body', origin: [0, 24, 0] });
    ensureBone({ name: 'rightArm', parent: 'body', origin: [5, 22, 0] });
    ensureBone({ name: 'leftArm', parent: 'body', origin: [-5, 22, 0] });
    ensureBone({ name: 'rightLeg', parent: 'root', origin: [1.9, 12, 0] });
    ensureBone({ name: 'leftLeg', parent: 'root', origin: [-1.9, 12, 0] });
  } else if (preset === 'held_item_slots') {
    const rArm = ensureBone({ name: 'rightArm', parent: findBoneCI(project, ['body', 'waist', 'root']), origin: [5, 22, 0] });
    const lArm = ensureBone({ name: 'leftArm', parent: findBoneCI(project, ['body', 'waist', 'root']), origin: [-5, 22, 0] });
    ensureBone({ name: 'rightItem', parent: rArm, origin: [6, 15, 1], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
    ensureBone({ name: 'leftItem', parent: lArm, origin: [-6, 15, 1], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
    ensureLocator({ name: 'hand_right', bone: rArm, position: [6, 12, 0] });
    ensureLocator({ name: 'hand_left', bone: lArm, position: [-6, 12, 0] });
  } else if (preset === 'armor_slots') {
    const body = ensureBone({ name: 'body', parent: findBoneCI(project, ['waist', 'root']), origin: [0, 24, 0] });
    const head = ensureBone({ name: 'head', parent: body, origin: [0, 24, 0] });
    const rArm = ensureBone({ name: 'rightArm', parent: body, origin: [5, 22, 0] });
    const lArm = ensureBone({ name: 'leftArm', parent: body, origin: [-5, 22, 0] });
    const rLeg = ensureBone({ name: 'rightLeg', parent: findBoneCI(project, ['root']), origin: [1.9, 12, 0] });
    const lLeg = ensureBone({ name: 'leftLeg', parent: findBoneCI(project, ['root']), origin: [-1.9, 12, 0] });
    ensureBone({ name: 'hat', parent: head, origin: [0, 24, 0] });
    ensureLocator({ name: 'lead', bone: body, position: [0, 24, 0] });
    ensureLocator({ name: 'armor_offset', bone: body, position: [0, 24, 0] });
    ensureLocator({ name: 'head_hat', bone: head, position: [0, 30, 0] });
    ensureLocator({ name: 'hand_right', bone: rArm, position: [6, 12, 0] });
    ensureLocator({ name: 'hand_left', bone: lArm, position: [-6, 12, 0] });
    ensureLocator({ name: 'boot_right', bone: rLeg, position: [1.9, 2, 0] });
    ensureLocator({ name: 'boot_left', bone: lLeg, position: [-1.9, 2, 0] });
  }

  return { preset, created_bones: createdBones, created_locators: createdLocators };
}
