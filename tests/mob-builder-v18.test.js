import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI } from './helpers.js';

import { buildZipBuffer, readZipBuffer, buildMcaddonBuffer } from '../src/core/zip.js';
import { buildClientEntityJSON, buildRenderControllerJSON } from '../src/core/codecs/client-entity.js';
import { buildBehaviorPackArtifacts, MOVEMENT_PRESETS, BEHAVIOR_ARCHETYPES } from '../src/core/behavior-pack.js';
import {
  buildAttachableJSON,
  buildCustomMaterials,
  buildLangAssets,
  buildPackIconPNG,
  buildParticleAsset,
  buildPlaceholderWAV,
  buildSoundAssets,
  buildSpawnEggItemAsset,
} from '../src/core/rp-assets.js';
import { CREATURE_TEMPLATES, createCreatureTemplate } from '../src/core/creature-templates.js';
import {
  ANIMATION_PRESETS,
  applyAnimationPreset,
  buildLifeSimulationEnv,
  buildMobStateController,
} from '../src/core/mob-presets.js';
import { validateProject } from '../src/core/validator.js';
import { validateFullPack } from '../src/core/pack-validator.js';
import { buildMobPack, createMobProject, loadMobProjectFromDir, savePackArtifacts } from '../src/core/mob-project.js';
import { decodePNG } from '../src/core/png.js';
import { sampleAnimationPose } from '../src/core/codecs/animation.js';

test('v1.8 P0: zip/.mcaddon round-trip verifies CRC-32 and excludes dev extras', () => {
  const z = buildZipBuffer({ 'a.txt': 'hello bedrock', 'dir/b.bin': Buffer.from([1, 2, 3, 4]) });
  const parsed = readZipBuffer(z);
  assert.equal(parsed['a.txt'].toString('utf8'), 'hello bedrock');
  assert.deepEqual([...parsed['dir/b.bin']], [1, 2, 3, 4]);

  const mc = buildMcaddonBuffer({
    name: 'ember_fox',
    rpFiles: {
      'manifest.json': '{"format_version":2}',
      'source/ember_fox.bbmodel': '{}',
      'exports/ember_fox.obj': 'o cube',
      'previews/ember_fox_turnaround.png': Buffer.from([0x89, 0x50]),
      'models/entity/ember_fox.geo.json': '{}',
    },
    bpFiles: {
      'manifest.json': '{"format_version":2}',
      'entities/ember_fox.json': '{}',
    },
  });
  const entries = Object.keys(readZipBuffer(mc)).sort();
  assert.deepEqual(entries, [
    'ember_fox_bp/entities/ember_fox.json',
    'ember_fox_bp/manifest.json',
    'ember_fox_rp/manifest.json',
    'ember_fox_rp/models/entity/ember_fox.geo.json',
  ]);
});

test('v1.8 P0: client entity, render controller, rich BP builder, spawn_rules, loot_tables, and RP assets', () => {
  const ce = buildClientEntityJSON({
    name: 'frost_drake',
    identifier: 'demo:frost_drake',
    geometry: { default: 'geometry.frost_drake', baby: 'geometry.frost_drake_baby' },
    textures: { default: 'textures/entity/frost_drake', tamed: 'textures/entity/frost_drake_tamed', emissive: 'textures/entity/frost_drake_glow' },
    materials: { default: 'entity_alphatest', glow: 'frost_drake_emissive' },
    scripts: { initialize: ['v.has_armor = 0;'], pre_animation: ['v.speed = q.ground_speed;'], animate: ['idle', { fly: '!q.is_on_ground' }], scale: 'q.is_baby ? 0.5 : 1.0' },
    particle_effects: { aura: 'demo:frost_drake_aura' },
    sound_effects: { roar: 'mob.frost_drake.attack' },
    enable_attachables: true,
  });
  assert.equal(ce['minecraft:client_entity'].description.geometry.baby, 'geometry.frost_drake_baby');
  assert.equal(ce['minecraft:client_entity'].description.scripts.scale, 'q.is_baby ? 0.5 : 1.0');
  assert.equal(ce['minecraft:client_entity'].description.enable_attachables, true);

  const rc = buildRenderControllerJSON({
    name: 'frost_drake',
    arrays: { textures: { 'Array.skins': ['Texture.default', 'Texture.tamed'] } },
    textures: ['Array.skins[q.is_tamed]'],
    part_visibility: [{ '*': true }, { 'saddle*': 'q.is_saddled' }, { 'armor*': 'v.has_armor' }],
    overlay_color: { r: 1, g: 0, b: 0, a: 'q.hurt_time > 0 ? 0.5 : 0.0' },
    ignore_lighting: true,
  });
  assert.equal(rc.render_controllers['controller.render.frost_drake'].part_visibility.length, 3);
  assert.equal(rc.render_controllers['controller.render.frost_drake'].ignore_lighting, true);

  // All 7 movement presets + archetypes compile cleanly
  const dragon = createCreatureTemplate('dragon', 'frost_drake');
  for (const mv of MOVEMENT_PRESETS) {
    const bp = buildBehaviorPackArtifacts(dragon, { name: 'frost_drake', entityIdentifier: 'demo:frost_drake', behavior: { movement: mv } });
    assert.equal(bp.movement, mv);
  }
  assert.ok(BEHAVIOR_ARCHETYPES.length >= 7);

  const richBp = buildBehaviorPackArtifacts(dragon, {
    name: 'frost_drake',
    entityIdentifier: 'demo:frost_drake',
    archetype: 'mount',
    behavior: {
      movement: 'fly',
      attack: { type: 'ranged', projectile: 'minecraft:small_fireball', radius: 18 },
      targetFamilies: ['monster'],
      hurtByTarget: true,
      breed: ['minecraft:cod'],
      variants: 3,
      fireImmune: true,
      knockbackResistance: 0.6,
      inventory: { size: 15 },
      boss: { hud_range: 48, name: 'Frost Drake' },
      damageSensor: [{ cause: 'fall', deals_damage: false }],
    },
    spawnRules: { biomes: ['frozen', 'cold'], brightness: { min: 7, max: 15 }, weight: 8, herd: { min: 1, max: 2 } },
    lootTable: { drops: [{ item: 'minecraft:diamond', min: 1, max: 3, looting: true, chance: 0.5, killedByPlayer: true }] },
    includeTestFunction: true,
  });
  const ent = JSON.parse(richBp.files['entities/frost_drake.json'])['minecraft:entity'];
  assert.ok(ent.components['minecraft:shooter']);
  assert.ok(ent.components['minecraft:boss']);
  assert.ok(ent.components['minecraft:inventory']);
  assert.ok(ent.components['minecraft:equippable']);
  assert.ok(ent.components['minecraft:rideable']);
  assert.ok(ent.component_groups.frost_drake_baby);
  assert.ok(ent.component_groups.frost_drake_tamed);
  assert.ok(ent.component_groups.frost_drake_variant_2);
  assert.ok(ent.events['frost_drake:on_tame']);
  assert.ok(richBp.files['functions/test_frost_drake.mcfunction'].includes('summon demo:frost_drake'));
  assert.equal(JSON.parse(richBp.files['spawn_rules/frost_drake.json'])['minecraft:spawn_rules'].conditions.length, 1);
  assert.equal(JSON.parse(richBp.files['loot_tables/entities/frost_drake.json']).pools[0].entries[0].name, 'minecraft:diamond');

  // RP assets: WAV, sounds, particle + PNG, materials, lang, spawn-egg PNG, pack icon, attachable
  const wav = buildPlaceholderWAV({ durationSec: 0.1, freqHz: 440 });
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  const snd = buildSoundAssets({ name: 'frost_drake', entityIdentifier: 'demo:frost_drake' });
  assert.ok(snd.files['sounds.json'] && snd.files['sounds/sound_definitions.json']);
  assert.ok(!Object.keys(snd.files).some((k) => k.endsWith('.wav')), 'default buildSoundAssets emits definitions only without placeholder WAVs');
  const sndPh = buildSoundAssets({ name: 'frost_drake', entityIdentifier: 'demo:frost_drake', placeholders: true });
  assert.ok(Object.keys(sndPh.files).some((k) => k.endsWith('.wav')));
  const part = buildParticleAsset({ name: 'frost_drake', namespace: 'demo', effect: 'aura', color: '#64d8ff' });
  assert.equal(decodePNG(part.files['textures/particle/frost_drake_aura.png']).width, 16);
  const mats = buildCustomMaterials({ name: 'frost_drake' });
  assert.ok(mats.materialNames.includes('frost_drake_emissive'));
  const lang = buildLangAssets({ name: 'frost_drake', entityIdentifier: 'demo:frost_drake', displayName: 'Frost Drake' });
  assert.match(lang.files['texts/en_US.lang'], /entity\.demo:frost_drake\.name=Frost Drake/);
  const egg = buildSpawnEggItemAsset({ name: 'frost_drake', baseColor: '#4488cc', overlayColor: '#ddf6ff' });
  assert.equal(decodePNG(egg.files['textures/items/frost_drake_spawn_egg.png']).width, 16);
  assert.equal(decodePNG(buildPackIconPNG(dragon, { size: 64 })).width, 64);
  const att = buildAttachableJSON({ name: 'drake_helm', entityIdentifier: 'demo:drake_helm' });
  assert.equal(att['minecraft:attachable'].description.identifier, 'demo:drake_helm');
});

test('v1.8 P1: all 7 creature templates, 18 animation presets, state controller, and life-sim Molang env', () => {
  assert.equal(CREATURE_TEMPLATES.length, 7);
  for (const t of CREATURE_TEMPLATES) {
    const p = createCreatureTemplate(t, `test_${t}`);
    const v = validateProject(p);
    assert.equal(v.valid, true, `template ${t} failed validation: ${JSON.stringify(v.issues)}`);
  }

  assert.equal(ANIMATION_PRESETS.length, 18);
  const dragon = createCreatureTemplate('dragon', 'ember_drake');
  for (const preset of ['head_look', 'idle_breathe', 'fly_cycle', 'wing_flap', 'tail_wag', 'attack_melee', 'hurt_flash', 'death_fall', 'eat', 'sleep', 'sit', 'baby_scale', 'ridden_idle']) {
    applyAnimationPreset(dragon, { preset });
  }
  const quad = createCreatureTemplate('quadruped', 'moss_wolf');
  for (const preset of ['quadruped_walk', 'quadruped_run', 'ear_twitch']) {
    applyAnimationPreset(quad, { preset });
  }
  const fish = createCreatureTemplate('fish', 'glow_carp');
  applyAnimationPreset(fish, { preset: 'swim_cycle' });
  const biped = createCreatureTemplate('small_biped', 'imp');
  applyAnimationPreset(biped, { preset: 'walk_legs' });

  const ctrl = buildMobStateController(dragon, { moveSlot: 'fly' });
  assert.ok(ctrl.states.some((s) => s.name === 'idle'));
  assert.ok(ctrl.states.some((s) => s.name === 'move'));
  assert.ok(ctrl.states.some((s) => s.name === 'attack'));
  assert.ok(ctrl.states.some((s) => s.name === 'death'));

  const env = buildLifeSimulationEnv({ life_time: 1.5, ground_speed: 0.8, is_baby: true, is_saddled: true, variant: 2 });
  assert.equal(env.query.is_baby, 1);
  assert.equal(env.query.is_saddled, 1);
  assert.equal(env.query.variant, 2);
  const babyAnim = dragon.animations.find((a) => a.name.endsWith('.baby'));
  const sampled = sampleAnimationPose(babyAnim, 1.5, env);
  assert.equal(sampled.pose.head.scale[0], 1.5);
});

test('v1.8 P0: unified Mob Project, whole-pack validator, negative checks, and CLI mob-build/validate-pack', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bb-v18-mob-'));
  try {
    const mob = createMobProject({
      name: 'moss_wolf',
      displayName: 'Moss Wolf',
      template: 'quadruped',
      archetype: 'mount',
      rpAssets: {
        sounds: true,
        placeholder_sounds: true,
        placeholder_particles: true,
        particles: [{ effect: 'spores', color: '#80e070' }],
        materials: true,
        lang: true,
        icon: true,
        spawnEggTexture: true,
      },
      spawnRules: { biomes: ['forest'], weight: 10, herd: { min: 2, max: 4 } },
      lootTable: { drops: [{ item: 'minecraft:leather', min: 1, max: 2, looting: true }] },
      includeTestFunction: true,
    });
    const built = buildMobPack(mob, { runtimeOnly: true, buildMcaddon: true });
    assert.deepEqual([...built.placeholder_assets].sort(), ['particles', 'sounds']);
    assert.equal(built.validation.valid, true, `unexpected errors: ${JSON.stringify(built.validation.issues)}`);
    assert.ok(built.mcaddon && built.mcaddon.length > 500);
    const mcEntries = Object.keys(readZipBuffer(built.mcaddon));
    assert.ok(mcEntries.some((e) => e.endsWith('pack_icon.png')));
    assert.ok(mcEntries.some((e) => e.endsWith('sounds/sound_definitions.json')));
    assert.ok(mcEntries.some((e) => e.endsWith('particles/moss_wolf_spores.particle.json')));
    assert.ok(mcEntries.some((e) => e.endsWith('texts/en_US.lang')));
    assert.ok(mcEntries.some((e) => e.endsWith('functions/test_moss_wolf.mcfunction')));
    assert.ok(!mcEntries.some((e) => e.endsWith('.bbmodel') || e.includes('/exports/') || e.includes('/previews/')));

    const outDir = join(tmp, 'pack');
    savePackArtifacts(built.artifacts, outDir);
    const loaded = loadMobProjectFromDir(outDir);
    assert.equal(loaded.entityIdentifier, 'custom:moss_wolf');
    assert.equal(loaded.validation.valid, true);
    assert.ok(loaded.project.animations.length >= 4);

    // Negative check: whole-pack validator catches broken UUID, missing texture, bad scripts.animate alias, and ID mismatch
    const broken = structuredClone(built.artifacts);
    const bpMan = JSON.parse(broken['behavior_pack/manifest.json']);
    bpMan.dependencies[0].uuid = '00000000-0000-0000-0000-000000000000';
    broken['behavior_pack/manifest.json'] = JSON.stringify(bpMan);
    const ce = JSON.parse(broken['entity/moss_wolf.entity.json']);
    ce['minecraft:client_entity'].description.textures.ghost = 'textures/entity/missing';
    ce['minecraft:client_entity'].description.scripts = { animate: ['nonexistent_alias'] };
    broken['entity/moss_wolf.entity.json'] = JSON.stringify(ce);
    const bpEnt = JSON.parse(broken['behavior_pack/entities/moss_wolf.json']);
    bpEnt['minecraft:entity'].description.identifier = 'custom:wrong_id';
    broken['behavior_pack/entities/moss_wolf.json'] = JSON.stringify(bpEnt);

    const badReport = validateFullPack(broken);
    assert.equal(badReport.valid, false);
    const checks = new Set(badReport.issues.map((i) => i.check));
    assert.ok(checks.has('manifest_dependency_mismatch'));
    assert.ok(checks.has('missing_texture'));
    assert.ok(checks.has('missing_script_animate_alias'));
    assert.ok(checks.has('entity_id_mismatch'));

    // CLI smoke: create-creature, mob-build --mcaddon, validate-pack
    const geoPath = join(tmp, 'spider.geo.json');
    execFileSync(process.execPath, [CLI, 'create-creature', 'spider', '-o', geoPath], { encoding: 'utf8' });
    assert.equal(JSON.parse(readFileSync(geoPath, 'utf8'))['minecraft:geometry'][0].description.identifier, 'geometry.spider');

    const cfgPath = join(tmp, 'mob.json');
    const mcPath = join(tmp, 'sky_bird.mcaddon');
    writeFileSync(cfgPath, JSON.stringify({ name: 'sky_bird', template: 'bird', archetype: 'flying_mob', spawnRules: { biomes: ['plains'], weight: 6 } }));
    const mobOut = JSON.parse(execFileSync(process.execPath, [CLI, 'mob-build', cfgPath, '--out-dir', join(tmp, 'bird_pack'), '--mcaddon', mcPath, '--runtime-only'], { encoding: 'utf8' }));
    assert.equal(mobOut.validation.valid, true);
    assert.ok(mobOut.mcaddon.bytes > 500);

    const valOut = JSON.parse(execFileSync(process.execPath, [CLI, 'validate-pack', join(tmp, 'bird_pack')], { encoding: 'utf8' }));
    assert.equal(valOut.valid, true);

    // Regression: top-level `movement` in mob-build / export-pack --mob-config must be honored
    const dragonCfg = join(tmp, 'dragon_top_mv.json');
    const dragonOut = join(tmp, 'dragon_pack');
    writeFileSync(dragonCfg, JSON.stringify({ name: 'sky_drake', template: 'dragon', movement: 'fly' }));
    execFileSync(process.execPath, [CLI, 'mob-build', dragonCfg, '--out-dir', dragonOut, '--runtime-only'], { encoding: 'utf8' });
    const dragonEnt = JSON.parse(readFileSync(join(dragonOut, 'behavior_pack/entities/sky_drake.json'), 'utf8'))['minecraft:entity'].components;
    assert.ok(dragonEnt['minecraft:movement.fly'], 'top-level movement: "fly" must emit minecraft:movement.fly');
    assert.ok(dragonEnt['minecraft:navigation.fly'], 'top-level movement: "fly" must emit minecraft:navigation.fly');
    assert.equal(dragonEnt['minecraft:movement.basic'], undefined);
    assert.equal(dragonEnt['minecraft:navigation.walk'], undefined);

    // Precedence: behavior.movement wins over top-level movement
    const precMob = createMobProject({ name: 'swim_drake', template: 'dragon', movement: 'fly', behavior: { movement: 'swim' } });
    const precEnt = JSON.parse(buildMobPack(precMob, { runtimeOnly: true }).artifacts['behavior_pack/entities/swim_drake.json'])['minecraft:entity'].components;
    assert.ok(precEnt['minecraft:navigation.swim']);
    assert.equal(precEnt['minecraft:navigation.fly'], undefined);

    // Invalid movement throws loudly instead of silently falling back to walk
    assert.throws(() => buildMobPack(createMobProject({ name: 'bad_mv', template: 'dragon', movement: 'teleport' })), /Unknown movement preset/);

    // export-pack --mob-config also honors top-level movement
    const epOut = join(tmp, 'ep_dragon');
    execFileSync(process.execPath, [CLI, 'create-creature', 'dragon', '-o', join(tmp, 'drk.geo.json')], { encoding: 'utf8' });
    execFileSync(process.execPath, [CLI, 'export-pack', join(tmp, 'drk.geo.json'), '--mob-config', dragonCfg, '--out-dir', epOut, '--runtime-only'], { encoding: 'utf8' });
    const epEnt = JSON.parse(readFileSync(join(epOut, 'behavior_pack/entities/sky_drake.json'), 'utf8'))['minecraft:entity'].components;
    assert.ok(epEnt['minecraft:movement.fly']);
    assert.ok(epEnt['minecraft:navigation.fly']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
