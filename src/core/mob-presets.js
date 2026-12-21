/**
 * Smart Bedrock mob rigging & standard Molang animation library (P1 #4).
 * Pure, zero-dependency procedural helpers covering 18 standard animations,
 * rig slot presets, idle->walk->attack->death state-machine controller presets,
 * and a Molang life-simulation preview environment.
 */

import { createBone, createLocator } from './model.js';

export const ANIMATION_PRESETS = [
  'head_look',
  'walk_legs',
  'idle_breathe',
  'wing_flap',
  'tail_wag',
  'quadruped_walk',
  'quadruped_run',
  'fly_cycle',
  'swim_cycle',
  'attack_melee',
  'hurt_flash',
  'death_fall',
  'eat',
  'sleep',
  'sit',
  'baby_scale',
  'ridden_idle',
  'ear_twitch',
];

export const RIG_SLOT_PRESETS = [
  'humanoid_rig',
  'held_item_slots',
  'armor_slots',
  'quadruped_rig',
  'dragon_rig',
  'bird_rig',
  'fish_rig',
  'serpent_rig',
  'spider_rig',
  'small_biped_rig',
];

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

function setBoneChannel(anim, boneName, channel, keyframes) {
  anim.bones[boneName] = anim.bones[boneName] || { rotation_global: false, channels: {} };
  anim.bones[boneName].channels = anim.bones[boneName].channels || {};
  anim.bones[boneName].channels[channel] = keyframes.map((kf) => ({
    time: kf.time,
    pre: kf.value.slice(),
    post: kf.value.slice(),
    interpolation: kf.interpolation || 'linear',
  }));
}

function setBoneRotExpr(anim, boneName, exprVec) {
  setBoneChannel(anim, boneName, 'rotation', [{ time: 0, value: exprVec }]);
}

function setBonePosExpr(anim, boneName, exprVec) {
  setBoneChannel(anim, boneName, 'position', [{ time: 0, value: exprVec }]);
}

function setBoneScaleExpr(anim, boneName, exprVec) {
  setBoneChannel(anim, boneName, 'scale', [{ time: 0, value: exprVec }]);
}

/**
 * Generate any of the 18 standard Bedrock Molang animation presets targeting bones in `project`.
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

  if (preset === 'walk_legs' || preset === 'quadruped_walk' || preset === 'quadruped_run') {
    const isRun = preset === 'quadruped_run';
    const isQuad = preset !== 'walk_legs';
    const defaultName = isRun ? `animation.${id}.run` : `animation.${id}.walk`;
    const anim = getOrCreateAnim(project, opts.animation || defaultName, 'loop', 1.0);
    const swing = Number(((isRun ? 75 : 57.3) * amplitude).toFixed(3));
    const freq = Number(((isRun ? 58 : 38.17) * speed).toFixed(3));
    const pairs = isQuad
      ? [
          [findBoneCI(project, ['frontLeftLeg', 'front_left_leg']), 1],
          [findBoneCI(project, ['frontRightLeg', 'front_right_leg']), isRun ? 1 : -1],
          [findBoneCI(project, ['backLeftLeg', 'back_left_leg']), isRun ? -1 : -1],
          [findBoneCI(project, ['backRightLeg', 'back_right_leg']), isRun ? -1 : 1],
        ]
      : [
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
    if (!isQuad && opts.include_arms !== false) {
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
    if (isRun) {
      const body = findBoneCI(project, ['body', 'torso']);
      if (body) {
        setBoneRotExpr(anim, body, [`math.sin(query.modified_distance_moved * ${freq}) * 6`, 0, 0]);
        configuredBones.push(body);
      }
    }
    if (configuredBones.length === 0) throw new Error(`${preset}: no leg bones found`);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'idle_breathe' || preset === 'ridden_idle') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.${preset === 'ridden_idle' ? 'ridden_idle' : 'idle'}`, 'loop', 1.0);
    const body = (opts.bone && findBoneCI(project, [opts.bone])) || findBoneCI(project, ['body', 'torso', 'waist', 'root']);
    if (!body) throw new Error(`${preset}: no body/root bone found`);
    const rate = Number((90 * speed).toFixed(3));
    const amt = Number(((preset === 'ridden_idle' ? 0.015 : 0.025) * amplitude).toFixed(4));
    setBoneScaleExpr(anim, body, [1, `1 + math.sin(query.life_time * ${rate}) * ${amt}`, `1 + math.sin(query.life_time * ${rate}) * ${amt}`]);
    configuredBones.push(body);
    if (preset === 'idle_breathe') {
      const sway = Number((2.5 * amplitude).toFixed(3));
      const lArm = findBoneCI(project, ['leftArm', 'left_arm', 'armL', 'arm_l']);
      const rArm = findBoneCI(project, ['rightArm', 'right_arm', 'armR', 'arm_r']);
      if (lArm) { setBoneRotExpr(anim, lArm, [0, 0, `-math.cos(query.life_time * ${rate}) * ${sway}`]); configuredBones.push(lArm); }
      if (rArm) { setBoneRotExpr(anim, rArm, [0, 0, `math.cos(query.life_time * ${rate}) * ${sway}`]); configuredBones.push(rArm); }
    }
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'wing_flap' || preset === 'fly_cycle') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.${preset === 'fly_cycle' ? 'fly' : 'flap'}`, 'loop', 1.0);
    const lWing = findBoneCI(project, ['leftWing', 'left_wing', 'wingL', 'wing_l', 'wing_left']);
    const rWing = findBoneCI(project, ['rightWing', 'right_wing', 'wingR', 'wing_r', 'wing_right']);
    const rate = Number((360 * speed).toFixed(3));
    const deg = Number(((preset === 'fly_cycle' ? 42 : 35) * amplitude).toFixed(3));
    if (lWing) { setBoneRotExpr(anim, lWing, [0, 0, `math.sin(query.life_time * ${rate}) * ${deg}`]); configuredBones.push(lWing); }
    if (rWing) { setBoneRotExpr(anim, rWing, [0, 0, `-math.sin(query.life_time * ${rate}) * ${deg}`]); configuredBones.push(rWing); }
    if (preset === 'fly_cycle') {
      const lTip = findBoneCI(project, ['leftWingTip', 'left_wing_tip']);
      const rTip = findBoneCI(project, ['rightWingTip', 'right_wing_tip']);
      if (lTip) { setBoneRotExpr(anim, lTip, [0, 0, `math.sin(query.life_time * ${rate} - 40) * ${Number((deg * 0.6).toFixed(2))}`]); configuredBones.push(lTip); }
      if (rTip) { setBoneRotExpr(anim, rTip, [0, 0, `-math.sin(query.life_time * ${rate} - 40) * ${Number((deg * 0.6).toFixed(2))}`]); configuredBones.push(rTip); }
      const body = findBoneCI(project, ['body', 'torso']);
      if (body) { setBonePosExpr(anim, body, [0, `math.cos(query.life_time * ${rate}) * 1.2`, 0]); configuredBones.push(body); }
    }
    if (configuredBones.length === 0) throw new Error(`${preset}: no wing bones found`);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'swim_cycle') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.swim`, 'loop', 1.0);
    const rate = Number((280 * speed).toFixed(3));
    const deg = Number((18 * amplitude).toFixed(3));
    const body = findBoneCI(project, ['body', 'torso']);
    const tail = findBoneCI(project, ['tail', 'tailFin', 'tail_fin']);
    if (body) { setBoneRotExpr(anim, body, [0, `math.sin(query.life_time * ${rate}) * ${Number((deg * 0.45).toFixed(2))}`, 0]); configuredBones.push(body); }
    if (tail) { setBoneRotExpr(anim, tail, [0, `math.sin(query.life_time * ${rate} - 50) * ${deg}`, 0]); configuredBones.push(tail); }
    const lFin = findBoneCI(project, ['leftWing', 'leftFin', 'left_fin']);
    const rFin = findBoneCI(project, ['rightWing', 'rightFin', 'right_fin']);
    if (lFin) { setBoneRotExpr(anim, lFin, [0, `math.cos(query.life_time * ${rate}) * 15`, 0]); configuredBones.push(lFin); }
    if (rFin) { setBoneRotExpr(anim, rFin, [0, `-math.cos(query.life_time * ${rate}) * 15`, 0]); configuredBones.push(rFin); }
    if (configuredBones.length === 0) throw new Error('swim_cycle: no body/tail/fin bones found');
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'attack_melee') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.attack`, 'once', 0.45);
    const rArm = findBoneCI(project, ['rightArm', 'right_arm', 'armR', 'jaw', 'head']);
    if (!rArm) throw new Error('attack_melee: no rightArm/jaw/head bone found');
    setBoneChannel(anim, rArm, 'rotation', [
      { time: 0.0, value: [0, 0, 0] },
      { time: 0.15, value: [-65 * amplitude, 0, 0] },
      { time: 0.3, value: [35 * amplitude, 0, 0] },
      { time: 0.45, value: [0, 0, 0] },
    ]);
    configuredBones.push(rArm);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'hurt_flash') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.hurt`, 'once', 0.3);
    const body = findBoneCI(project, ['body', 'torso', 'root']);
    if (!body) throw new Error('hurt_flash: no body/root bone found');
    setBoneChannel(anim, body, 'rotation', [
      { time: 0.0, value: [0, 0, 0] },
      { time: 0.1, value: [-12 * amplitude, 0, 8 * amplitude] },
      { time: 0.3, value: [0, 0, 0] },
    ]);
    configuredBones.push(body);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'death_fall') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.death`, 'hold_on_last_frame', 0.6);
    const root = findBoneCI(project, ['body', 'torso', 'root']);
    if (!root) throw new Error('death_fall: no body/root bone found');
    setBoneChannel(anim, root, 'rotation', [
      { time: 0.0, value: [0, 0, 0] },
      { time: 0.5, value: [0, 0, 90] },
    ]);
    configuredBones.push(root);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'eat') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.eat`, 'loop', 1.2);
    const head = findBoneCI(project, ['head', 'neck']);
    if (!head) throw new Error('eat: no head bone found');
    setBoneRotExpr(anim, head, [`35 + math.sin(query.life_time * 900) * ${Number((10 * amplitude).toFixed(2))}`, 0, 0]);
    configuredBones.push(head);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'sleep') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.sleep`, 'loop', 2.0);
    const body = findBoneCI(project, ['body', 'torso', 'root']);
    if (!body) throw new Error('sleep: no body/root bone found');
    setBonePosExpr(anim, body, [0, -4 * amplitude, 0]);
    setBoneScaleExpr(anim, body, [1, `1 + math.sin(query.life_time * 60) * 0.03`, 1]);
    configuredBones.push(body);
    const head = findBoneCI(project, ['head']);
    if (head) { setBoneRotExpr(anim, head, [18, 22, 0]); configuredBones.push(head); }
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'sit') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.sit`, 'loop', 1.0);
    const body = findBoneCI(project, ['body', 'torso', 'root']);
    if (!body) throw new Error('sit: no body/root bone found');
    setBonePosExpr(anim, body, [0, -3 * amplitude, 0]);
    setBoneRotExpr(anim, body, [-20, 0, 0]);
    configuredBones.push(body);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'baby_scale') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.baby`, 'loop', 1.0);
    const head = findBoneCI(project, ['head']);
    if (!head) throw new Error('baby_scale: no head bone found');
    setBoneScaleExpr(anim, head, ['query.is_baby ? 1.5 : 1.0', 'query.is_baby ? 1.5 : 1.0', 'query.is_baby ? 1.5 : 1.0']);
    configuredBones.push(head);
    return { preset, animation: anim.name, bones: configuredBones };
  }

  if (preset === 'ear_twitch') {
    const anim = getOrCreateAnim(project, opts.animation || `animation.${id}.ear_twitch`, 'loop', 1.5);
    const ears = (project.bones || []).filter((b) => /^ear/i.test(b.name)).map((b) => b.name);
    if (ears.length === 0) throw new Error('ear_twitch: no ear bones found (expected earL/earR)');
    ears.forEach((bn, idx) => {
      const sign = idx % 2 === 0 ? 1 : -1;
      setBoneRotExpr(anim, bn, [0, 0, `${sign} * math.max(0, math.sin(query.life_time * 180)) * ${Number((14 * amplitude).toFixed(2))}`]);
      configuredBones.push(bn);
    });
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
 * Create a standard mob state-machine animation controller connecting idle -> move -> attack -> death.
 */
export function buildMobStateController(project, opts = {}) {
  const id = project.identifier || 'mob';
  const ctrlName = opts.name || `controller.animation.${id}.state`;
  const moveSlot = opts.moveSlot || 'walk';
  const hasAnim = (short) => (project.animations || []).some((a) => a.name.endsWith(`.${short}`));
  const states = [
    {
      name: 'idle',
      animations: hasAnim('idle') ? ['idle'] : [],
      transitions: [
        { move: 'q.modified_move_speed > 0.05' },
        ...(hasAnim('attack') ? [{ attack: 'v.attack_time > 0' }] : []),
        ...(hasAnim('death') ? [{ death: '!q.is_alive' }] : []),
      ],
      on_entry: [],
      on_exit: [],
      blend_transition: 0.2,
    },
    {
      name: 'move',
      animations: hasAnim(moveSlot) ? [moveSlot] : [],
      transitions: [
        { idle: 'q.modified_move_speed <= 0.05' },
        ...(hasAnim('attack') ? [{ attack: 'v.attack_time > 0' }] : []),
        ...(hasAnim('death') ? [{ death: '!q.is_alive' }] : []),
      ],
      on_entry: [],
      on_exit: [],
      blend_transition: 0.2,
    },
  ];
  if (hasAnim('attack')) {
    states.push({
      name: 'attack',
      animations: ['attack'],
      transitions: [{ idle: 'q.all_animations_finished' }],
      on_entry: [],
      on_exit: [],
      blend_transition: 0.1,
    });
  }
  if (hasAnim('death')) {
    states.push({
      name: 'death',
      animations: ['death'],
      transitions: [],
      on_entry: [],
      on_exit: [],
      blend_transition: 0.1,
    });
  }
  const ctrl = { name: ctrlName, initial_state: 'idle', states, variables: {} };
  project.animation_controllers = (project.animation_controllers || []).filter((c) => c.name !== ctrlName);
  project.animation_controllers.push(ctrl);
  return ctrl;
}

/**
 * Build a rich Molang "life simulation" preview environment (`query.*` + `variable.*`)
 * covering ground speed, distance moved, variant, rider state, on-ground, baby, life_time, and scale.
 */
export function buildLifeSimulationEnv(opts = {}) {
  const time = Number(opts.time ?? opts.life_time ?? 0);
  const groundSpeed = Number(opts.ground_speed ?? opts.modified_move_speed ?? 0);
  const distanceMoved = Number(opts.modified_distance_moved ?? (groundSpeed * time * 4));
  const query = {
    anim_time: time,
    life_time: Number(opts.life_time ?? time),
    ground_speed: groundSpeed,
    modified_move_speed: Number(opts.modified_move_speed ?? Math.min(1, groundSpeed)),
    modified_distance_moved: distanceMoved,
    variant: Number(opts.variant ?? 0),
    mark_variant: Number(opts.mark_variant ?? 0),
    has_rider: opts.has_rider ? 1 : 0,
    is_saddled: opts.is_saddled ? 1 : 0,
    is_on_ground: opts.is_on_ground === false ? 0 : 1,
    is_in_water: opts.is_in_water ? 1 : 0,
    is_baby: opts.is_baby ? 1 : 0,
    is_tamed: opts.is_tamed ? 1 : 0,
    is_angry: opts.is_angry ? 1 : 0,
    is_alive: opts.is_alive === false ? 0 : 1,
    health: Number(opts.health ?? 20),
    max_health: Number(opts.max_health ?? 20),
    target_x_rotation: Number(opts.target_x_rotation ?? 0),
    target_y_rotation: Number(opts.target_y_rotation ?? 0),
    scale: Number(opts.scale ?? (opts.is_baby ? 0.5 : 1.0)),
    all_animations_finished: opts.all_animations_finished ? 1 : 0,
    ...(opts.query || {}),
  };
  const variable = {
    attack_time: Number(opts.attack_time ?? 0),
    has_armor: opts.has_armor ? 1 : 0,
    ...(opts.variable || {}),
  };
  return { query, variable, q: query, v: variable };
}

/**
 * Add standard Bedrock humanoid, held-item (`rightItem`/`leftItem`), or armor attachment slots.
 * Non-destructive: keeps any existing bones/locators untouched.
 */
export function setupRigSlots(project, opts = {}) {
  const preset = String((typeof opts === 'string' ? opts : opts?.preset) || 'held_item_slots').toLowerCase();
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
    const existing = (project.locators || []).find((l) => l.name.toLowerCase() === spec.name.toLowerCase());
    if (existing) return existing.name;
    project.locators = project.locators || [];
    project.locators.push(createLocator(spec));
    createdLocators.push(spec.name);
    return spec.name;
  };

  if (preset === 'humanoid_rig') {
    const root = ensureBone({ name: 'root', origin: [0, 0, 0] });
    const waist = ensureBone({ name: 'waist', parent: root, origin: [0, 12, 0] });
    const body = ensureBone({ name: 'body', parent: waist, origin: [0, 24, 0] });
    ensureBone({ name: 'head', parent: body, origin: [0, 24, 0] });
    ensureBone({ name: 'rightArm', parent: body, origin: [5, 22, 0] });
    ensureBone({ name: 'leftArm', parent: body, origin: [-5, 22, 0] });
    ensureBone({ name: 'rightLeg', parent: root, origin: [1.9, 12, 0] });
    ensureBone({ name: 'leftLeg', parent: root, origin: [-1.9, 12, 0] });
  } else if (preset === 'held_item_slots') {
    const rArm = findBoneCI(project, ['rightArm', 'right_arm', 'armR', 'arm_r']) || ensureBone({ name: 'rightArm', parent: findBoneCI(project, ['body', 'root']) || null, origin: [5, 22, 0] });
    const lArm = findBoneCI(project, ['leftArm', 'left_arm', 'armL', 'arm_l']) || ensureBone({ name: 'leftArm', parent: findBoneCI(project, ['body', 'root']) || null, origin: [-5, 22, 0] });
    ensureBone({ name: 'rightItem', parent: rArm, origin: [6, 15, -1], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
    ensureBone({ name: 'leftItem', parent: lArm, origin: [-6, 15, -1], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
    ensureLocator({ name: 'hand_right', bone: rArm, position: [6, 15, -1] });
    ensureLocator({ name: 'hand_left', bone: lArm, position: [-6, 15, -1] });
  } else if (preset === 'armor_slots') {
    // armor_slots
    const body = findBoneCI(project, ['body', 'torso', 'root']) || ensureBone({ name: 'body', origin: [0, 12, 0] });
    const head = findBoneCI(project, ['head']) || ensureBone({ name: 'head', parent: body, origin: [0, 24, 0] });
    ensureBone({ name: 'helmet', parent: head, origin: [0, 24, 0] });
    ensureBone({ name: 'chestplate', parent: body, origin: [0, 12, 0] });
    ensureBone({ name: 'leggings', parent: body, origin: [0, 12, 0] });
    ensureBone({ name: 'boots', parent: findBoneCI(project, ['root']) || body, origin: [0, 0, 0] });
    ensureLocator({ name: 'armor_offset', bone: body, position: [0, 20, 0] });
  } else {
    // Creature template rigs with matching bone names + seat/lead/breath locators
    const root = ensureBone({ name: 'root', origin: [0, 0, 0] });
    const body = ensureBone({ name: 'body', parent: root, origin: [0, 10, 0] });
    const head = ensureBone({ name: 'head', parent: body, origin: [0, 12, -6] });
    ensureLocator({ name: 'lead', bone: head, position: [0, 12, -8] });
    if (preset === 'quadruped_rig') {
      ensureBone({ name: 'earL', parent: head, origin: [-2.5, 16, -9] });
      ensureBone({ name: 'earR', parent: head, origin: [2.5, 16, -9] });
      ensureBone({ name: 'tail', parent: body, origin: [0, 12, 7] });
      ensureBone({ name: 'frontLeftLeg', parent: body, origin: [-3, 7, -5] });
      ensureBone({ name: 'frontRightLeg', parent: body, origin: [3, 7, -5] });
      ensureBone({ name: 'backLeftLeg', parent: body, origin: [-3, 7, 5] });
      ensureBone({ name: 'backRightLeg', parent: body, origin: [3, 7, 5] });
      ensureLocator({ name: 'seat', bone: body, position: [0, 14.5, 0] });
    } else if (preset === 'dragon_rig') {
      const neck = ensureBone({ name: 'neck', parent: body, origin: [0, 16, -9] });
      const lw = ensureBone({ name: 'leftWing', parent: body, origin: [-5, 18, -3] });
      const rw = ensureBone({ name: 'rightWing', parent: body, origin: [5, 18, -3] });
      ensureBone({ name: 'leftWingTip', parent: lw, origin: [-19, 19, -3] });
      ensureBone({ name: 'rightWingTip', parent: rw, origin: [19, 19, -3] });
      ensureBone({ name: 'jaw', parent: head, origin: [0, 17.5, -17] });
      const t0 = ensureBone({ name: 'tail', parent: body, origin: [0, 14, 9] });
      ensureBone({ name: 'tail1', parent: t0, origin: [0, 14, 17] });
      ensureBone({ name: 'frontLeftLeg', parent: body, origin: [-4, 10, -6] });
      ensureBone({ name: 'frontRightLeg', parent: body, origin: [4, 10, -6] });
      ensureBone({ name: 'backLeftLeg', parent: body, origin: [-4.5, 10, 6] });
      ensureBone({ name: 'backRightLeg', parent: body, origin: [4.5, 10, 6] });
      ensureLocator({ name: 'seat', bone: body, position: [0, 19.5, 0] });
      ensureLocator({ name: 'breath', bone: head, position: [0, 18, -24] });
      void neck;
    } else if (preset === 'bird_rig') {
      ensureBone({ name: 'leftWing', parent: body, origin: [-2.5, 7.5, 0] });
      ensureBone({ name: 'rightWing', parent: body, origin: [2.5, 7.5, 0] });
      ensureBone({ name: 'tail', parent: body, origin: [0, 6, 3] });
      ensureBone({ name: 'leftLeg', parent: root, origin: [-1.5, 4, 0] });
      ensureBone({ name: 'rightLeg', parent: root, origin: [1.5, 4, 0] });
    } else if (preset === 'fish_rig') {
      ensureBone({ name: 'tail', parent: body, origin: [0, 5, 5] });
      ensureBone({ name: 'leftWing', parent: body, origin: [-2, 4.5, -1] });
      ensureBone({ name: 'rightWing', parent: body, origin: [2, 4.5, -1] });
    } else if (preset === 'serpent_rig') {
      let prev = root;
      for (let i = 1; i <= 4; i++) prev = ensureBone({ name: `body${i}`, parent: prev, origin: [0, 2, -10 + (i - 1) * 5] });
      ensureBone({ name: 'tail', parent: prev, origin: [0, 2, 10] });
    } else if (preset === 'spider_rig') {
      ensureBone({ name: 'abdomen', parent: body, origin: [0, 7, 5] });
      for (let i = 1; i <= 4; i++) {
        ensureBone({ name: `leftLeg${i}`, parent: body, origin: [-3.5, 5.5, -5 + i * 2] });
        ensureBone({ name: `rightLeg${i}`, parent: body, origin: [3.5, 5.5, -5 + i * 2] });
      }
    } else if (preset === 'small_biped_rig') {
      const la = ensureBone({ name: 'leftArm', parent: body, origin: [-4, 11, 0] });
      const ra = ensureBone({ name: 'rightArm', parent: body, origin: [4, 11, 0] });
      ensureBone({ name: 'rightItem', parent: ra, origin: [4, 6, 0], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
      ensureBone({ name: 'leftItem', parent: la, origin: [-4, 6, 0], binding: 'q.item_slot_to_bone_name(c.item_slot)' });
      ensureBone({ name: 'leftLeg', parent: root, origin: [-1.5, 5, 0] });
      ensureBone({ name: 'rightLeg', parent: root, origin: [1.5, 5, 0] });
    }
  }

  return { preset, created_bones: createdBones, created_locators: createdLocators };
}
