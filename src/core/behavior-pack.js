/**
 * Minecraft Bedrock Edition Behavior Pack (BP) builder (P0 #2).
 * Pure, zero-dependency module producing server-side entity JSON (`format_version: 1.20.80`),
 * manifest.json (type: data), collision box derived from geometry bounds, movement/navigation presets,
 * combat & targeting behaviors, component_groups/events (growth, tame, anger, variants, equipment),
 * configurable spawn_rules, configurable loot_tables, and optional summon/test `.mcfunction`.
 */

import { randomUUID } from 'node:crypto';
import { calculateVisibleBox } from './model.js';
import { computeBoneWorldMatrices, m4FromPivotTransform, m4Mul, m4TransformPoint, cubeCorners, roundNum } from './math.js';

export const MOVEMENT_PRESETS = ['walk', 'fly', 'swim', 'climb', 'jump', 'amphibious', 'hover'];
export const BEHAVIOR_ARCHETYPES = ['passive', 'neutral', 'hostile', 'mount', 'boss', 'flying_mob', 'aquatic_mob'];

function sanitizeId(raw) {
  return String(raw || 'mob').replace(/^geometry\./, '').replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
}

function deterministicEggColors(id) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const toHex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('')}`;
  return {
    base_color: toHex(48 + (h & 0x7f), 48 + ((h >>> 7) & 0x7f), 48 + ((h >>> 14) & 0x7f)),
    overlay_color: toHex(128 + ((h >>> 3) & 0x7f), 128 + ((h >>> 11) & 0x7f), 128 + ((h >>> 19) & 0x7f)),
  };
}

/**
 * Compute Bedrock `minecraft:collision_box` `{ width, height }` in blocks (16 model units = 1 block).
 */
export function computeCollisionBox(project, opts = {}) {
  const cubes = (project.cubes || []).filter((c) => c.export !== false);
  if (cubes.length > 0) {
    const boneMats = computeBoneWorldMatrices(project);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const c of cubes) {
      const bm = c.bone ? (boneMats.get(String(c.bone).toLowerCase()) || null) : null;
      const cm = bm
        ? m4Mul(bm, m4FromPivotTransform(c.origin || [0, 0, 0], c.rotation || [0, 0, 0]))
        : m4FromPivotTransform(c.origin || [0, 0, 0], c.rotation || [0, 0, 0]);
      for (const p of cubeCorners(c.from, c.to, c.inflate || 0)) {
        const w = m4TransformPoint(cm, p);
        if (w[0] < minX) minX = w[0];
        if (w[1] < minY) minY = w[1];
        if (w[2] < minZ) minZ = w[2];
        if (w[0] > maxX) maxX = w[0];
        if (w[1] > maxY) maxY = w[1];
        if (w[2] > maxZ) maxZ = w[2];
      }
    }
    if (Number.isFinite(minX)) {
      const rawW = Math.min(maxX - minX, maxZ - minZ) / 16;
      const rawH = (maxY - minY) / 16;
      return {
        width: roundNum(Math.max(0.2, rawW), 3),
        height: roundNum(Math.max(0.2, rawH), 3),
        source: 'cube_aabb',
        bbox_blocks: {
          min: [roundNum(minX / 16, 3), roundNum(minY / 16, 3), roundNum(minZ / 16, 3)],
          max: [roundNum(maxX / 16, 3), roundNum(maxY / 16, 3), roundNum(maxZ / 16, 3)],
        },
      };
    }
  }
  const vb = calculateVisibleBox(project, true);
  return {
    width: roundNum(Math.max(0.2, Number(vb[0]) || 0.6), 3),
    height: roundNum(Math.max(0.2, Number(vb[1]) || 1.8), 3),
    source: 'visible_bounds',
  };
}

function applyMovementPreset(components, mode) {
  const m = String(mode || 'walk').toLowerCase();
  if (!MOVEMENT_PRESETS.includes(m)) {
    throw new Error(`Unknown movement preset '${mode}'. Valid: ${MOVEMENT_PRESETS.join(', ')}`);
  }
  if (m === 'fly') {
    components['minecraft:movement.fly'] = {};
    components['minecraft:navigation.fly'] = { can_path_over_water: true, can_pass_doors: false };
    components['minecraft:jump.static'] = {};
    components['minecraft:flying_speed'] = { value: 0.4 };
    components['minecraft:behavior.random_fly'] = { priority: 6, xz_dist: 12, y_dist: 5, speed_multiplier: 1.0 };
    components['minecraft:physics'] = { has_gravity: false, has_collision: true };
  } else if (m === 'hover') {
    components['minecraft:movement.hover'] = {};
    components['minecraft:navigation.hover'] = { can_path_over_water: true, avoid_damage_blocks: true };
    components['minecraft:physics'] = { has_gravity: false, has_collision: true };
    components['minecraft:behavior.random_hover'] = { priority: 6, xz_dist: 8, y_dist: 4, y_offset: -1, interval: 1 };
  } else if (m === 'swim') {
    components['minecraft:movement.sway'] = {};
    components['minecraft:navigation.swim'] = { is_amphibious: false, can_path_over_water: false, avoid_surface: false };
    components['minecraft:underwater_movement'] = { value: 0.18 };
    components['minecraft:breathable'] = { total_supply: 15, breathes_air: false, breathes_water: true };
    components['minecraft:behavior.random_swim'] = { priority: 5, speed_multiplier: 1.0, xz_dist: 10, y_dist: 4 };
  } else if (m === 'amphibious') {
    components['minecraft:movement.amphibious'] = {};
    components['minecraft:navigation.generic'] = { is_amphibious: true, can_swim: true, can_walk: true };
    components['minecraft:underwater_movement'] = { value: 0.12 };
    components['minecraft:breathable'] = { total_supply: 15, breathes_air: true, breathes_water: true };
    components['minecraft:jump.static'] = {};
    components['minecraft:behavior.random_swim'] = { priority: 6, speed_multiplier: 0.9 };
    components['minecraft:behavior.random_stroll'] = { priority: 7, speed_multiplier: 1.0 };
  } else if (m === 'climb') {
    components['minecraft:movement.basic'] = {};
    components['minecraft:navigation.climb'] = { can_path_over_water: true };
    components['minecraft:jump.static'] = {};
    components['minecraft:behavior.random_stroll'] = { priority: 6, speed_multiplier: 1.0 };
  } else if (m === 'jump') {
    components['minecraft:movement.jump'] = { jump_delay: [0.5, 1.5] };
    components['minecraft:navigation.walk'] = { can_path_over_water: false, avoid_water: true };
    components['minecraft:jump.static'] = {};
    components['minecraft:behavior.random_stroll'] = { priority: 6, speed_multiplier: 1.0 };
  } else {
    components['minecraft:movement.basic'] = {};
    components['minecraft:navigation.walk'] = { can_path_over_water: true, avoid_water: true };
    components['minecraft:jump.static'] = {};
    components['minecraft:behavior.float'] = { priority: 0 };
    components['minecraft:behavior.random_stroll'] = { priority: 6, speed_multiplier: 1.0 };
  }
}

/**
 * Build a Bedrock `spawn_rules` JSON object with real biome/brightness/herd/density conditions.
 */
export function buildSpawnRulesJSON(namespaceId, opts = {}) {
  const conditions = [];
  if (Array.isArray(opts.conditions) && opts.conditions.length > 0) {
    conditions.push(...structuredClone(opts.conditions));
  } else if (opts.enabled !== false && (opts.biomes || opts.surface || opts.underground || opts.weight !== undefined || opts.herd || opts.brightness || opts.populateDefault)) {
    const cond = {};
    if (opts.surface !== false && !opts.underground) cond['minecraft:spawns_on_surface'] = {};
    if (opts.underground) cond['minecraft:spawns_underground'] = {};
    if (opts.underwater) cond['minecraft:spawns_underwater'] = {};
    if (opts.brightness) {
      cond['minecraft:brightness_filter'] = {
        min: Number(opts.brightness.min ?? 0),
        max: Number(opts.brightness.max ?? 15),
        adjust_for_weather: Boolean(opts.brightness.adjust_for_weather ?? true),
      };
    }
    if (opts.weight !== undefined || opts.populateDefault) {
      cond['minecraft:weight'] = { default: Math.max(1, Math.round(Number(opts.weight ?? 10))) };
    }
    if (opts.herd) {
      cond['minecraft:herd'] = {
        min_size: Math.max(1, Math.round(Number(opts.herd.min ?? 1))),
        max_size: Math.max(1, Math.round(Number(opts.herd.max ?? 4))),
      };
    }
    if (opts.densityLimit) {
      cond['minecraft:density_limit'] = structuredClone(opts.densityLimit);
    }
    if (Array.isArray(opts.spawnsOnBlocks) && opts.spawnsOnBlocks.length > 0) {
      cond['minecraft:spawns_on_block_filter'] = opts.spawnsOnBlocks.slice();
    }
    if (Array.isArray(opts.biomes) && opts.biomes.length > 0) {
      cond['minecraft:biome_filter'] = opts.biomes.length === 1
        ? { test: 'has_biome_tag', operator: '==', value: opts.biomes[0] }
        : { any_of: opts.biomes.map((b) => ({ test: 'has_biome_tag', operator: '==', value: b })) };
    }
    conditions.push(cond);
  }
  return {
    format_version: opts.format_version || '1.8.0',
    'minecraft:spawn_rules': {
      description: {
        identifier: namespaceId,
        population_control: opts.populationControl || 'animal',
      },
      conditions,
    },
  };
}

/**
 * Build a Bedrock `loot_tables/entities/<id>.json` with real pools, entries, weights, functions, and conditions.
 */
export function buildLootTableJSON(opts = {}) {
  if (Array.isArray(opts.pools)) {
    return { pools: structuredClone(opts.pools) };
  }
  const drops = Array.isArray(opts.drops) ? opts.drops : [];
  if (drops.length === 0) return { pools: [] };
  const pools = drops.map((d) => {
    const entry = {
      type: d.type || 'item',
      name: d.item || d.name,
      weight: Math.max(1, Math.round(Number(d.weight ?? 1))),
    };
    const functions = [];
    if (d.min !== undefined || d.max !== undefined || d.count !== undefined) {
      const cMin = Number(d.min ?? d.count ?? 1);
      const cMax = Number(d.max ?? d.count ?? cMin);
      functions.push({ function: 'set_count', count: cMin === cMax ? cMin : { min: cMin, max: cMax } });
    }
    if (d.looting) {
      functions.push({ function: 'looting_enchant', count: { min: 0, max: Number(d.lootingMax ?? 1) } });
    }
    if (d.furnaceSmelt) {
      functions.push({
        function: 'furnace_smelt',
        conditions: [{ condition: 'entity_properties', entity: 'this', properties: { on_fire: true } }],
      });
    }
    if (functions.length > 0) entry.functions = functions;

    const pool = { rolls: d.rolls ?? 1, entries: [entry] };
    if (d.chance !== undefined) {
      pool.conditions = [{ condition: 'random_chance_with_looting', chance: Number(d.chance), looting_multiplier: Number(d.lootingMultiplier ?? 0.05) }];
    } else if (d.killedByPlayer) {
      pool.conditions = [{ condition: 'killed_by_player' }];
    }
    return pool;
  });
  return { pools };
}

function applyArchetypeDefaults(archetype, bCfg) {
  if (!archetype) return bCfg;
  const a = String(archetype).toLowerCase();
  const base = { ...bCfg };
  if (a === 'hostile') {
    base.attack ??= { type: 'melee', damage: 4 };
    base.targetFamilies ??= ['player'];
    base.hurtByTarget ??= true;
  } else if (a === 'neutral') {
    base.attack ??= { type: 'melee', damage: 3 };
    base.hurtByTarget ??= true;
    base.anger ??= { duration: 25 };
  } else if (a === 'passive') {
    base.panic ??= true;
    base.tempt ??= ['minecraft:wheat'];
    base.breed ??= ['minecraft:wheat'];
  } else if (a === 'mount') {
    base.tame ??= { items: ['minecraft:apple'] };
    base.rideable ??= true;
    base.saddle ??= true;
  } else if (a === 'boss') {
    base.attack ??= { type: 'melee', damage: 10 };
    base.targetFamilies ??= ['player'];
    base.hurtByTarget ??= true;
    base.boss ??= { hud_range: 55 };
    base.knockbackResistance ??= 0.8;
    base.fireImmune ??= true;
  } else if (a === 'flying_mob') {
    base.movement ??= 'fly';
    base.panic ??= true;
  } else if (a === 'aquatic_mob') {
    base.movement ??= 'swim';
  }
  return base;
}

/**
 * Generate a complete Minecraft Bedrock Behavior Pack (manifest, rich entity JSON,
 * configurable loot table, configurable spawn rules, and optional summon/test `.mcfunction`).
 * Never mutates caller `project`.
 */
export function buildBehaviorPackArtifacts(project, opts = {}) {
  const id = sanitizeId(opts.name || project.identifier || 'mob');
  const namespaceId = opts.entityIdentifier || `custom:${id}`;
  const collision = computeCollisionBox(project, opts);
  const vb = calculateVisibleBox(project, true);
  const rawBehavior = { ...(opts.behavior || {}) };
  if (rawBehavior.movement === undefined && opts.movement !== undefined && opts.movement !== null) {
    rawBehavior.movement = opts.movement;
  }
  const bCfg = applyArchetypeDefaults(opts.archetype || rawBehavior.archetype, rawBehavior);
  const health = Math.max(1, Math.round(Number(opts.health ?? bCfg.health ?? (opts.archetype === 'boss' ? 300 : 20))));
  const speed = Number.isFinite(Number(opts.movementSpeed ?? bCfg.movementSpeed)) ? Number(opts.movementSpeed ?? bCfg.movementSpeed) : 0.25;
  const eggDefaults = deterministicEggColors(id);
  const spawnEgg = {
    base_color: opts.spawnEggBase || eggDefaults.base_color,
    overlay_color: opts.spawnEggOverlay || eggDefaults.overlay_color,
  };
  const families = Array.isArray(opts.families) && opts.families.length > 0
    ? opts.families
    : (Array.isArray(bCfg.families) && bCfg.families.length > 0 ? bCfg.families : ['mob', id]);

  const manifest = {
    format_version: 2,
    header: {
      name: opts.packName || `${project.name || id} Behavior Pack`,
      description: opts.description || `Behavior Pack generated by bedrock-bb for ${namespaceId}`,
      uuid: opts.bpHeaderUuid || randomUUID(),
      version: [1, 0, 0],
      min_engine_version: opts.minEngineVersion || [1, 20, 80],
    },
    modules: [
      {
        type: 'data',
        uuid: opts.bpModuleUuid || randomUUID(),
        version: [1, 0, 0],
      },
    ],
  };
  if (opts.resourcePackUuid) {
    manifest.dependencies = [
      {
        uuid: opts.resourcePackUuid,
        version: opts.resourcePackVersion || [1, 0, 0],
      },
    ];
  }

  const components = {
    'minecraft:type_family': { family: families },
    'minecraft:collision_box': { width: collision.width, height: collision.height },
    'minecraft:health': { value: health, max: health },
    'minecraft:movement': { value: speed },
    'minecraft:physics': {},
    'minecraft:pushable': {
      is_pushable: bCfg.pushable !== false,
      is_pushable_by_piston: bCfg.pushableByPiston !== false,
    },
    'minecraft:loot': { table: `loot_tables/entities/${id}.json` },
    'minecraft:nameable': {},
    'minecraft:behavior.look_at_player': { priority: 7, look_distance: 6.0, probability: 0.02 },
    'minecraft:behavior.random_look_around': { priority: 8 },
  };

  applyMovementPreset(components, bCfg.movement || opts.movement || 'walk');

  // Specialized defenses / boss / timers
  if (bCfg.fireImmune) components['minecraft:fire_immune'] = {};
  if (bCfg.knockbackResistance !== undefined) {
    components['minecraft:knockback_resistance'] = { value: Math.max(0, Math.min(1, Number(bCfg.knockbackResistance))) };
  }
  if (bCfg.boss) {
    components['minecraft:boss'] = {
      should_darken_sky: Boolean(bCfg.boss.should_darken_sky),
      hud_range: Number(bCfg.boss.hud_range ?? 55),
      name: bCfg.boss.name || project.name || id,
    };
  }
  if (bCfg.damageSensor) {
    components['minecraft:damage_sensor'] = { triggers: structuredClone(bCfg.damageSensor) };
  }
  if (bCfg.inventory) {
    components['minecraft:inventory'] = {
      inventory_size: Math.max(1, Math.round(Number(bCfg.inventory.size ?? 16))),
      container_type: bCfg.inventory.container_type || 'horse',
      can_be_siphoned_from: Boolean(bCfg.inventory.can_be_siphoned_from),
    };
  }
  if (bCfg.despawn) {
    components['minecraft:despawn'] = { despawn_from_distance: {} };
  }
  if (bCfg.timer) {
    components['minecraft:timer'] = {
      looping: Boolean(bCfg.timer.looping),
      time: bCfg.timer.time ?? 10,
      time_down_event: { event: bCfg.timer.event || `${id}:timer_done`, target: 'self' },
    };
  }

  // Combat & targeting
  if (bCfg.attack) {
    const atkType = String(bCfg.attack.type || 'melee').toLowerCase();
    if (atkType === 'ranged') {
      components['minecraft:shooter'] = { def: bCfg.attack.projectile || 'minecraft:arrow' };
      components['minecraft:behavior.ranged_attack'] = {
        priority: 2,
        attack_interval_min: Number(bCfg.attack.intervalMin ?? 1.0),
        attack_interval_max: Number(bCfg.attack.intervalMax ?? 3.0),
        attack_radius: Number(bCfg.attack.radius ?? 15.0),
      };
    } else if (atkType === 'leap') {
      components['minecraft:attack'] = { damage: Number(bCfg.attack.damage ?? 3) };
      components['minecraft:behavior.leap_at_target'] = { priority: 2, yd: Number(bCfg.attack.leapY ?? 0.4), must_be_on_ground: false };
      components['minecraft:behavior.melee_attack'] = { priority: 3, speed_multiplier: Number(bCfg.attack.speedMultiplier ?? 1.2), track_target: true };
    } else {
      components['minecraft:attack'] = {
        damage: Number(bCfg.attack.damage ?? 4),
        ...(bCfg.attack.knockback ? { effect_duration: 0 } : {}),
      };
      components['minecraft:behavior.melee_attack'] = {
        priority: 2,
        speed_multiplier: Number(bCfg.attack.speedMultiplier ?? 1.15),
        track_target: true,
        require_complete_path: false,
      };
    }
  }
  if (Array.isArray(bCfg.targetFamilies) && bCfg.targetFamilies.length > 0) {
    components['minecraft:behavior.nearest_attackable_target'] = {
      priority: 2,
      must_see: true,
      reselect_targets: true,
      entity_types: [{
        filters: {
          any_of: bCfg.targetFamilies.map((f) => ({ test: 'is_family', subject: 'other', value: f })),
        },
        max_dist: Number(bCfg.targetRange ?? 16),
      }],
    };
  }
  if (bCfg.hurtByTarget) {
    components['minecraft:behavior.hurt_by_target'] = { priority: 1, alert_same_type: Boolean(bCfg.alertSameType) };
  }

  // Passive / social behaviors
  if (bCfg.panic) components['minecraft:behavior.panic'] = { priority: 1, speed_multiplier: 1.4 };
  if (Array.isArray(bCfg.fleeFrom) && bCfg.fleeFrom.length > 0) {
    components['minecraft:behavior.avoid_mob_type'] = {
      priority: 3,
      entity_types: [{
        filters: { any_of: bCfg.fleeFrom.map((f) => ({ test: 'is_family', subject: 'other', value: f })) },
        max_dist: Number(bCfg.fleeDist ?? 8),
        walk_speed_multiplier: 1.2,
        sprint_speed_multiplier: 1.5,
      }],
    };
  }
  if (Array.isArray(bCfg.tempt) && bCfg.tempt.length > 0) {
    components['minecraft:behavior.tempt'] = { priority: 4, speed_multiplier: 1.1, items: bCfg.tempt.slice() };
  }
  if (bCfg.followOwner) {
    components['minecraft:behavior.follow_owner'] = { priority: 5, speed_multiplier: 1.0, start_distance: 10, stop_distance: 2 };
  }
  if (bCfg.followParent) {
    components['minecraft:behavior.follow_parent'] = { priority: 5, speed_multiplier: 1.1 };
  }

  // Auto-wire `minecraft:rideable` when a `seat` locator exists OR explicitly requested (explicit `rideable: false` opts out)
  const seatLoc = (project.locators || []).find((l) => String(l.name).toLowerCase().includes('seat'));
  const wantRideable = bCfg.rideable === false ? false : (Boolean(seatLoc) || Boolean(bCfg.rideable));
  if (wantRideable) {
    const pos = seatLoc?.position || [0, Math.max(8, Math.round(collision.height * 12)), 0];
    components['minecraft:rideable'] = {
      seat_count: Number(bCfg.seatCount ?? 1),
      family_types: Array.isArray(bCfg.riderFamilies) ? bCfg.riderFamilies : ['player'],
      interact_text: bCfg.rideInteractText || 'action.interact.ride.horse',
      seats: {
        position: [roundNum(-pos[0] / 16, 3), roundNum(pos[1] / 16, 3), roundNum(pos[2] / 16, 3)],
      },
    };
  }

  // Component groups + events (baby/adult, tame, anger, variants, saddle)
  const componentGroups = structuredClone(opts.componentGroups || {});
  const events = structuredClone(opts.events || {});

  if (bCfg.breed && Array.isArray(bCfg.breed) && bCfg.breed.length > 0) {
    componentGroups[`${id}_baby`] = {
      'minecraft:is_baby': {},
      'minecraft:scale': { value: 0.5 },
      'minecraft:ageable': {
        duration: 1200,
        feed_items: bCfg.breed.slice(),
        grow_up: { event: `${id}:ageable_grow_up`, target: 'self' },
      },
    };
    componentGroups[`${id}_adult`] = {
      'minecraft:breedable': {
        require_tame: Boolean(bCfg.tame),
        breeds_with: { mate_type: namespaceId, baby_type: namespaceId, breed_event: { event: 'minecraft:entity_born', target: 'baby' } },
        breed_items: bCfg.breed.slice(),
      },
      'minecraft:behavior.breed': { priority: 3, speed_multiplier: 1.0 },
    };
    events['minecraft:entity_spawned'] = events['minecraft:entity_spawned'] || { add: { component_groups: [`${id}_adult`] } };
    events['minecraft:entity_born'] = { add: { component_groups: [`${id}_baby`] } };
    events[`${id}:ageable_grow_up`] = { remove: { component_groups: [`${id}_baby`] }, add: { component_groups: [`${id}_adult`] } };
  }

  if (bCfg.tame) {
    const tameItems = Array.isArray(bCfg.tame.items) ? bCfg.tame.items : ['minecraft:apple'];
    componentGroups[`${id}_wild`] = {
      'minecraft:tameable': {
        probability: Number(bCfg.tame.probability ?? 0.33),
        tame_items: tameItems,
        tame_event: { event: `${id}:on_tame`, target: 'self' },
      },
    };
    componentGroups[`${id}_tamed`] = {
      'minecraft:is_tamed': {},
      'minecraft:behavior.follow_owner': { priority: 5, speed_multiplier: 1.0, start_distance: 10, stop_distance: 2 },
    };
    events[`${id}:on_tame`] = { remove: { component_groups: [`${id}_wild`] }, add: { component_groups: [`${id}_tamed`] } };
    if (events['minecraft:entity_spawned']?.add?.component_groups) {
      events['minecraft:entity_spawned'].add.component_groups.push(`${id}_wild`);
    } else {
      events['minecraft:entity_spawned'] = { add: { component_groups: [`${id}_wild`] } };
    }
  }

  if (bCfg.anger) {
    componentGroups[`${id}_angry`] = {
      'minecraft:angry': {
        duration: Number(bCfg.anger.duration ?? 25),
        broadcast_anger: true,
        broadcast_range: 16,
        calm_event: { event: `${id}:on_calm`, target: 'self' },
      },
    };
    events[`${id}:become_angry`] = { add: { component_groups: [`${id}_angry`] } };
    events[`${id}:on_calm`] = { remove: { component_groups: [`${id}_angry`] } };
  }

  if (bCfg.saddle) {
    components['minecraft:equippable'] = {
      slots: [{
        slot: 0,
        item: 'saddle',
        accepted_items: ['saddle'],
        on_equip: { event: `${id}:on_saddled` },
        on_unequip: { event: `${id}:on_unsaddled` },
      }],
    };
    componentGroups[`${id}_saddled`] = {
      'minecraft:is_saddled': {},
      'minecraft:input_ground_controlled': {},
    };
    events[`${id}:on_saddled`] = { add: { component_groups: [`${id}_saddled`] } };
    events[`${id}:on_unsaddled`] = { remove: { component_groups: [`${id}_saddled`] } };
  }

  if (Number(bCfg.variants || 0) > 1) {
    const count = Math.round(Number(bCfg.variants));
    const rand = [];
    for (let v = 0; v < count; v++) {
      componentGroups[`${id}_variant_${v}`] = { 'minecraft:variant': { value: v } };
      rand.push({ weight: 1, add: { component_groups: [`${id}_variant_${v}`] } });
    }
    events[`${id}:pick_variant`] = { randomize: rand };
    events['minecraft:entity_spawned'] = events['minecraft:entity_spawned'] || {};
    events['minecraft:entity_spawned'].randomize = rand;
  }

  const entityDef = {
    format_version: '1.20.80',
    'minecraft:entity': {
      description: {
        identifier: namespaceId,
        is_spawnable: opts.isSpawnable !== false,
        is_summonable: opts.isSummonable !== false,
        is_experimental: false,
      },
      components,
      ...(Object.keys(componentGroups).length > 0 ? { component_groups: componentGroups } : {}),
      ...(Object.keys(events).length > 0 ? { events } : {}),
    },
  };

  const lootTable = buildLootTableJSON(opts.lootTable || {});
  const spawnRules = buildSpawnRulesJSON(namespaceId, {
    populationControl: opts.populationControl || (opts.archetype === 'hostile' ? 'monster' : (bCfg.movement === 'swim' ? 'water_animal' : 'animal')),
    ...(opts.spawnRules || {}),
  });

  const files = {
    'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    [`entities/${id}.json`]: JSON.stringify(entityDef, null, 2) + '\n',
    [`loot_tables/entities/${id}.json`]: JSON.stringify(lootTable, null, 2) + '\n',
    [`spawn_rules/${id}.json`]: JSON.stringify(spawnRules, null, 2) + '\n',
  };

  if (opts.includeTestFunction) {
    files[`functions/test_${id}.mcfunction`] = [
      `# Generated by bedrock-bb for ${namespaceId}`,
      `summon ${namespaceId} ~ ~ ~`,
      `give @s spawn_egg 1 0`,
    ].join('\n') + '\n';
  }

  return {
    files,
    spawnEgg,
    entityIdentifier: namespaceId,
    collision_box: { width: collision.width, height: collision.height },
    visible_bounds: vb,
    has_rideable_seat: wantRideable,
    movement: bCfg.movement || opts.movement || 'walk',
    component_groups: Object.keys(componentGroups),
    events: Object.keys(events),
    archetype: opts.archetype || null,
  };
}
