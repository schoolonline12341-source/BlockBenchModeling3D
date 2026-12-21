import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

import { getCapabilities } from '../src/core/capabilities.js';
import { createCreatureTemplate, CREATURE_TEMPLATES } from '../src/core/creature-templates.js';
import { applyTexturePreset, TEXTURE_PRESETS } from '../src/core/texture-presets.js';
import { applyProjectOp, createPresetProject } from '../src/core/ops.js';
import { buildPreviewEnv } from '../src/core/preview-env.js';
import { RIG_SLOT_PRESETS, setupRigSlots } from '../src/core/mob-presets.js';
import { loadMobProjectFromDir, editMobProject, exportMobProject } from '../src/core/mob-project.js';
import { validateFullPack } from '../src/core/pack-validator.js';
import { validateProject } from '../src/core/validator.js';
import { decodePNG } from '../src/core/png.js';
import { renderContactSheetPNG } from '../src/core/renderer.js';

const CLI = join(import.meta.dirname, '../bin/bedrock-bb.js');

function writeRel(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

test('v1.9 P0: MobProject v2 lossless round-trip & single-cube dirty export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-v19-p0-'));
  try {
    const rpManifest = JSON.stringify({
      format_version: 2,
      header: { name: 'RP', uuid: '11111111-1111-4111-8111-111111111111', version: [1, 0, 0], min_engine_version: [1, 21, 0] },
      modules: [{ type: 'resources', uuid: '22222222-2222-4222-8222-222222222222', version: [1, 0, 0] }],
    }, null, 2);
    const bpManifest = JSON.stringify({
      format_version: 2,
      header: { name: 'BP', uuid: '33333333-3333-4333-8333-333333333333', version: [1, 0, 0], min_engine_version: [1, 21, 0] },
      modules: [{ type: 'data', uuid: '44444444-4444-4444-8444-444444444444', version: [1, 0, 0] }],
    }, null, 2);
    const geoRaw = JSON.stringify({
      format_version: '1.12.0',
      'minecraft:geometry': [{
        description: { identifier: 'geometry.drake', texture_width: 64, texture_height: 64, visible_bounds_width: 2, visible_bounds_height: 2, visible_bounds_offset: [0, 1, 0] },
        bones: [
          { name: 'root', pivot: [0, 0, 0] },
          { name: 'body', parent: 'root', pivot: [0, 6, 0], cubes: [{ origin: [-4, 2, -4], size: [8, 8, 8], uv: [0, 0] }] },
        ],
      }],
    }, null, 2);
    const ceRaw = JSON.stringify({
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'test:drake',
          materials: { default: 'entity_alphatest' },
          textures: { default: 'textures/entity/drake' },
          geometry: { default: 'geometry.drake' },
          render_controllers: ['controller.render.drake'],
          scripts: {
            initialize: ['v.flap = 0;'],
            pre_animation: ['v.flap = math.sin(q.anim_time * 90);'],
            animate: ['idle'],
            variables: { 'variable.flap': 'public' },
          },
          animations: { idle: 'animation.drake.idle' },
          particle_effects: { flame: 'test:flame_puff' },
          sound_effects: { roar: 'mob.drake.roar' },
          spawn_egg: { base_color: '#225533', overlay_color: '#ddaa44' },
          enable_attachables: true,
        },
      },
    }, null, 2);
    const rcRaw = JSON.stringify({
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.drake': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    }, null, 2);
    const bpEntityRaw = JSON.stringify({
      format_version: '1.21.0',
      'minecraft:entity': {
        description: { identifier: 'test:drake', is_spawnable: true, is_summonable: true, is_experimental: false },
        components: { 'minecraft:health': { value: 40, max: 40 } },
        component_groups: { 'test:angry': { 'minecraft:scale': { value: 1.2 } } },
        events: { 'test:enrage': { add: { component_groups: ['test:angry'] } } },
      },
    }, null, 2);
    const animRaw = JSON.stringify({
      format_version: '1.8.0',
      animations: {
        'animation.drake.idle': { loop: true, animation_length: 1.0, bones: { body: { rotation: { '0.0': [0, 0, 0], '1.0': [5, 0, 0] } } } },
      },
    }, null, 2);
    const extraTxt = 'keep-me-verbatim\n';

    const fixtures = {
      'RP/manifest.json': rpManifest,
      'RP/models/entity/drake.geo.json': geoRaw,
      'RP/entity/drake.entity.json': ceRaw,
      'RP/render_controllers/drake.render_controllers.json': rcRaw,
      'RP/animations/drake.animation.json': animRaw,
      'RP/custom_notes.txt': extraTxt,
      'BP/manifest.json': bpManifest,
      'BP/entities/drake.json': bpEntityRaw,
    };
    for (const [k, v] of Object.entries(fixtures)) writeRel(dir, k, v);

    const mob = loadMobProjectFromDir(dir);
    assert.equal(mob.version, 2);
    const ceParsed = mob.clientEntities[0].parsed;
    assert.deepEqual(ceParsed.spawn_egg, { base_color: '#225533', overlay_color: '#ddaa44' });
    assert.equal(ceParsed.enable_attachables, true);
    assert.deepEqual(ceParsed.particle_effects, { flame: 'test:flame_puff' });

    // Untouched round-trip: every file matches verbatim!
    const cleanOut = exportMobProject(mob);
    for (const [rel, expected] of Object.entries(fixtures)) {
      assert.ok(cleanOut[rel] !== undefined, `missing exported file ${rel}`);
      assert.equal(cleanOut[rel].toString('utf8'), expected, `verbatim mismatch on ${rel}`);
    }

    // Edit ONE cube -> only geometry changes; every other file remains byte-for-byte identical!
    editMobProject(mob, { op: 'move_cube', cube: mob.project.cubes[0].name, dy: 2 });
    const editedOut = exportMobProject(mob);
    assert.notEqual(editedOut['RP/models/entity/drake.geo.json'].toString('utf8'), geoRaw);
    const updatedGeo = JSON.parse(editedOut['RP/models/entity/drake.geo.json'].toString('utf8'));
    assert.equal(updatedGeo['minecraft:geometry'][0].bones[1].cubes[0].origin[1], 4);
    for (const [rel, expected] of Object.entries(fixtures)) {
      if (rel === 'RP/models/entity/drake.geo.json') continue;
      assert.equal(editedOut[rel].toString('utf8'), expected, `untouched file mutated: ${rel}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.9 P1: controller & animation editing ops, parameterized creatures, rig presets, relative geometry/UV ops', () => {
  // Parameterized dragon with integer snap and custom wingspan/tailSegments
  const drake = createCreatureTemplate('dragon', 'big_drake', {
    scale: 1.25, headScale: 1.3, wingspan: 1.4, tailSegments: 4, snapInt: true,
  });
  assert.ok(drake.bones.some((b) => b.name === 'tail3'), 'dragon should honor tailSegments: 4');
  for (const c of drake.cubes) {
    for (const v of [...c.from, ...c.to]) {
      assert.ok(Number.isInteger(v), `snapInt should produce integer coords, got ${v} on ${c.name}`);
    }
  }

  // All 7 creature rig presets produce matching bones + locators
  for (const preset of RIG_SLOT_PRESETS) {
    const p = createPresetProject('empty', `rig_${preset}`);
    setupRigSlots(p, preset);
    if (preset === 'dragon_rig') {
      assert.ok(p.locators.some((l) => l.name === 'breath'));
      assert.ok(p.locators.some((l) => l.name === 'seat'));
      assert.ok(p.locators.some((l) => l.name === 'lead'));
    }
    if (preset === 'quadruped_rig') {
      assert.ok(p.bones.some((b) => b.name === 'frontLeftLeg'));
      assert.ok(p.locators.some((l) => l.name === 'seat'));
    }
  }

  // Relative geometry & UV ops
  const proj = createCreatureTemplate('quadruped', 'wolf_edit');
  const torso = proj.cubes.find((c) => c.name === 'torso');
  const origY0 = torso.from[1];
  applyProjectOp(proj, { op: 'move_cube', cube: 'torso', dx: 1, dy: 2, dz: -1 });
  assert.equal(torso.from[1], origY0 + 2);
  applyProjectOp(proj, { op: 'resize_cube', cube: 'torso', dy: 2, anchor: 'min' });
  assert.equal(torso.from[1], origY0 + 2);
  applyProjectOp(proj, { op: 'rotate_face_uv', cube: 'torso', face: 'north', delta: 90 });
  assert.equal(torso.faces.north.rotation, 90);
  const uBefore = torso.faces.north.uv[0];
  const wBefore = torso.faces.north.uv_size[0];
  applyProjectOp(proj, { op: 'flip_face_uv', cube: 'torso', face: 'north', axis: 'u' });
  assert.equal(torso.faces.north.uv[0], uBefore + wBefore);
  assert.equal(torso.faces.north.uv_size[0], -wBefore);

  // mirror_model duplicates unmatched left bone/cube
  const asym = createPresetProject('empty', 'asym');
  applyProjectOp(asym, { op: 'add_bone', name: 'leftHorn', parent: 'root', origin: [-2, 10, 0] });
  applyProjectOp(asym, { op: 'add_cube', name: 'horn_l', bone: 'leftHorn', from: [-3, 10, -1], to: [-1, 14, 1] });
  const mRes = applyProjectOp(asym, { op: 'mirror_model', axis: 'x' });
  assert.ok(mRes.bones_added >= 1 && mRes.cubes_added >= 1);
  assert.ok(asym.bones.some((b) => b.name === 'rightHorn'));
  assert.ok(asym.cubes.some((c) => c.name === 'horn_r'));

  // merge_cubes combines two cubes into AABB
  applyProjectOp(asym, { op: 'add_cube', name: 'a', bone: 'root', from: [0, 0, 0], to: [2, 2, 2] });
  applyProjectOp(asym, { op: 'add_cube', name: 'b', bone: 'root', from: [2, 0, 0], to: [5, 3, 2] });
  const merged = applyProjectOp(asym, { op: 'merge_cubes', cubes: ['a', 'b'], new_name: 'ab' });
  assert.deepEqual(merged.cube.to, [5, 3, 2]);
  assert.ok(!asym.cubes.some((c) => c.name === 'a' || c.name === 'b'));

  // Full animation & controller editing ops
  applyProjectOp(proj, { op: 'add_animation', name: 'animation.wolf.walk', loop: 'loop', length: 1.0 });
  applyProjectOp(proj, { op: 'update_animation', name: 'animation.wolf.walk', length: 2.0, blend_weight: 'q.ground_speed' });
  const anim = proj.animations.find((a) => a.name === 'animation.wolf.walk');
  assert.equal(anim.length, 2.0);
  assert.equal(anim.blend_weight, 'q.ground_speed');

  applyProjectOp(proj, { op: 'add_keyframe', animation: 'animation.wolf.walk', bone: 'body', channel: 'rotation', time: 0, value: [0, 0, 0] });
  applyProjectOp(proj, { op: 'update_keyframe', animation: 'animation.wolf.walk', bone: 'body', channel: 'rotation', time: 0, new_time: 0.5, value: [10, 0, 0], interpolation: 'catmullrom' });
  assert.equal(anim.bones.body.channels.rotation[0].time, 0.5);
  assert.deepEqual(anim.bones.body.channels.rotation[0].pre, [10, 0, 0]);
  assert.equal(anim.bones.body.channels.rotation[0].interpolation, 'catmullrom');

  applyProjectOp(proj, { op: 'add_animation_controller', name: 'ctrl_move', initial_state: 'idle' });
  applyProjectOp(proj, { op: 'add_controller_state', controller: 'controller.animation.ctrl_move', state: 'idle', animations: ['idle'] });
  applyProjectOp(proj, { op: 'add_state_animation', controller: 'controller.animation.ctrl_move', state: 'idle', animation: 'breathe', condition: 'q.is_alive' });
  applyProjectOp(proj, { op: 'add_transition', controller: 'controller.animation.ctrl_move', state: 'idle', to: 'walk', condition: 'q.ground_speed > 0.1' });
  applyProjectOp(proj, { op: 'update_controller_state', controller: 'controller.animation.ctrl_move', state: 'idle', blend_transition: 0.25 });
  let ctrl = proj.animation_controllers[0];
  assert.equal(ctrl.states[0].animations.length, 2);
  assert.equal(ctrl.states[0].transitions.length, 1);
  assert.equal(ctrl.states[0].blend_transition, 0.25);

  applyProjectOp(proj, { op: 'remove_state_animation', controller: 'controller.animation.ctrl_move', state: 'idle', animation: 'breathe' });
  applyProjectOp(proj, { op: 'remove_transition', controller: 'controller.animation.ctrl_move', state: 'idle', to: 'walk' });
  assert.equal(ctrl.states[0].animations.length, 1);
  assert.equal(ctrl.states[0].transitions.length, 0);

  applyProjectOp(proj, { op: 'remove_controller_state', controller: 'controller.animation.ctrl_move', state: 'idle' });
  assert.equal(ctrl.states.length, 0);
  applyProjectOp(proj, { op: 'remove_animation_controller', name: 'ctrl_move' });
  assert.equal(proj.animation_controllers.length, 0);
});

test('v1.9 P1: template-aware texture presets & life_sim preview env wiring', () => {
  const map = {
    quadruped: 'wolf', dragon: 'dragon', bird: 'robin', fish: 'ocean',
    spider: 'spider', serpent: 'serpent', small_biped: 'forest_spirit',
  };
  for (const tpl of CREATURE_TEMPLATES) {
    const p = createCreatureTemplate(tpl, tpl);
    const res = applyTexturePreset(p, { preset: map[tpl] });
    assert.ok(TEXTURE_PRESETS[res.preset]);
    assert.ok(res.png.length > 100);
    const decoded = decodePNG(res.png);
    assert.equal(decoded.width, p.texture_width);
    assert.ok(res.zones_painted.head >= 1 || res.zones_painted.snout >= 1);
    assert.ok(res.zones_painted.body >= 1);
  }

  // paint_creature op embeds PNG directly into project.textures
  const wolf = createCreatureTemplate('quadruped', 'painted_wolf');
  const opRes = applyProjectOp(wolf, { op: 'paint_creature', preset: 'wolf' });
  assert.equal(opRes.preset, 'wolf');
  assert.ok(Array.isArray(wolf.textures) && wolf.textures[0]?.source?.startsWith('data:image/png;base64,'));

  // life_sim merged into buildPreviewEnv
  const built = buildPreviewEnv({
    lifeSim: { time: 1.5, is_baby: true, ground_speed: 0.75, variant: 3, has_rider: true },
  });
  assert.equal(built.env.query.is_baby, 1);
  assert.equal(built.env.query.variant, 3);
  assert.equal(built.env.query.ground_speed, 0.75);
  assert.equal(built.env.query.has_rider, 1);
  assert.equal(built.env.query.anim_time, 1.5);
});

test('v1.9 P2: deeper pack validator cross-refs, fix hints, dry-run diff, and op_schemas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-v19-p2-'));
  try {
    writeRel(dir, 'RP/manifest.json', JSON.stringify({
      format_version: 2,
      header: { name: 'RP', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', version: [1, 0, 0], min_engine_version: [1, 21, 0] },
      modules: [{ type: 'resources', uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', version: [1, 0, 0] }],
    }));
    writeRel(dir, 'RP/models/entity/bug.geo.json', JSON.stringify({
      format_version: '1.12.0',
      'minecraft:geometry': [{
        description: { identifier: 'geometry.bug', texture_width: 64, texture_height: 64 },
        bones: [{ name: 'root', pivot: [0, 0, 0], cubes: [{ origin: [-1, 0, -1], size: [2, 2, 2], uv: [0, 0] }] }],
      }],
    }));
    writeRel(dir, 'RP/entity/bug.entity.json', JSON.stringify({
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'test:bug',
          materials: { default: 'entity_alphatest' },
          textures: { default: 'textures/entity/bug' },
          geometry: { default: 'geometry.bug' },
          render_controllers: ['controller.render.bug'],
          animations: { move: 'controller.animation.bug', spark: 'animation.bug.spark' },
        },
      },
    }));
    writeRel(dir, 'RP/animation_controllers/bug.animation_controllers.json', JSON.stringify({
      format_version: '1.10.0',
      animation_controllers: {
        'controller.animation.bug': {
          initial_state: 'default',
          states: { default: { animations: ['missing_alias'] } },
        },
      },
    }));
    writeRel(dir, 'RP/render_controllers/bug.render_controllers.json', JSON.stringify({
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.bug': {
          geometry: 'Geometry.ghost_geo',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
          part_visibility: [{ nonexistent_bone: false }],
        },
      },
    }));
    writeRel(dir, 'RP/animations/bug.animation.json', JSON.stringify({
      format_version: '1.8.0',
      animations: {
        'animation.bug.spark': {
          animation_length: 1,
          particle_effects: { '0.0': { effect: 'missing_fx', locator: 'missing_loc' } },
        },
      },
    }));
    writeRel(dir, 'BP/manifest.json', JSON.stringify({
      format_version: 2,
      header: { name: 'BP', uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', version: [1, 0, 0], min_engine_version: [1, 21, 0] },
      modules: [{ type: 'data', uuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', version: [1, 0, 0] }],
    }));
    writeRel(dir, 'BP/entities/bug.json', JSON.stringify({
      format_version: '1.21.0',
      'minecraft:entity': {
        description: { identifier: 'test:bug', is_spawnable: true, is_summonable: true },
        component_groups: { unused_group: {} },
        events: { broken_evt: { add: { component_groups: ['ghost_group'] } } },
      },
    }));
    writeRel(dir, 'BP/spawn_rules/bug.json', JSON.stringify({
      format_version: '1.8.0',
      'minecraft:spawn_rules': { description: { identifier: 'test:bug' }, conditions: [] },
    }));
    writeRel(dir, 'BP/loot_tables/entities/bug.json', JSON.stringify({ pools: [] }));

    const report = validateFullPack(dir);
    const checks = new Set(report.issues.map((i) => i.check));
    for (const expected of [
      'controller_state_missing_alias',
      'rc_missing_slot',
      'rc_missing_part_bone',
      'anim_missing_effect_def',
      'anim_missing_locator',
      'bp_undefined_component_group',
      'bp_orphan_component_group',
      'empty_spawn_conditions',
      'empty_loot_pools',
    ]) {
      assert.ok(checks.has(expected), `expected validator check '${expected}', got: ${[...checks].join(', ')}`);
    }
    for (const issue of report.issues) {
      assert.ok(typeof issue.fix === 'string' && issue.fix.length > 0, `missing fix hint on ${issue.check}`);
    }

    // CLI dry-run returns diff + validation without writing output file
    const geoPath = join(dir, 'RP/models/entity/bug.geo.json');
    const outPath = join(dir, 'should_not_exist.geo.json');
    const dryOut = JSON.parse(execFileSync(process.execPath, [
      CLI, 'edit', geoPath, '--op', JSON.stringify({ op: 'add_cube', name: 'extra', bone: 'root', from: [0, 2, 0], to: [2, 4, 2] }),
      '--dry-run', '-o', outPath,
    ], { encoding: 'utf8' }));
    assert.equal(dryOut.dry_run, true);
    assert.equal(dryOut.diff.cube_count_delta, 1);
    assert.equal(dryOut.diff.equal, false);
    assert.ok(!existsSync(outPath), 'dry-run must not write output file');

    // CLI create --dry-run returns validation without writing output file
    const createOutPath = join(dir, 'created_should_not_exist.bbmodel');
    const createDry = JSON.parse(execFileSync(process.execPath, [
      CLI, 'create', '--preset', 'dragon', '--params', JSON.stringify({ wingspan: 1.3 }),
      '--texture-preset', 'dragon', '--dry-run', '-o', createOutPath,
    ], { encoding: 'utf8' }));
    assert.equal(createDry.dry_run, true);
    assert.equal(createDry.paint.preset, 'dragon');
    assert.ok(!existsSync(createOutPath), 'create --dry-run must not write output file');

    // CLI render --life-sim produces valid PNG
    const lifePng = join(dir, 'life.png');
    execFileSync(process.execPath, [
      CLI, 'render', geoPath, '--life-sim', JSON.stringify({ is_baby: true, ground_speed: 0.8 }), '-o', lifePng,
    ], { encoding: 'utf8' });
    assert.ok(readFileSync(lifePng).length > 100);

    // Capabilities exposes op_schemas for every geometry & animation op, and paint_op_schemas for every paint op
    const caps = getCapabilities();
    for (const k of [...Object.keys(caps.geometry_ops), ...Object.keys(caps.animation_ops)]) {
      const schema = caps.op_schemas?.[k];
      assert.ok(schema && schema.type === 'object' && Array.isArray(schema.required) && schema.properties, `missing/invalid op_schemas.${k}`);
      assert.equal(schema.properties.type?.const, k, `op_schemas.${k}.properties.type.const mismatch`);
    }
    for (const k of Object.keys(caps.paint_ops)) {
      const schema = caps.paint_op_schemas?.[k];
      assert.ok(schema && schema.type === 'object' && Array.isArray(schema.required) && schema.properties, `missing/invalid paint_op_schemas.${k}`);
      assert.equal(schema.properties.type?.const, k, `paint_op_schemas.${k}.properties.type.const mismatch`);
    }

    // CLI --help advertises --params, --texture-preset, --dry-run, and --life-sim
    const help = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('--params'), 'CLI --help missing --params');
    assert.ok(help.includes('--texture-preset'), 'CLI --help missing --texture-preset');
    assert.ok(help.includes('--dry-run'), 'CLI --help missing --dry-run');
    assert.ok(help.includes('--life-sim'), 'CLI --help missing --life-sim');

    // Project-level validator.js issues all include actionable fix hints
    const brokenProj = createPresetProject('empty', 'bad!id');
    brokenProj.is_attachable = true;
    brokenProj.bones.push({ name: 'child', parent: 'ghost_parent', origin: [0, 0, 0], rotation: [0, 0, 0], binding: 'math.sin(' });
    brokenProj.cubes.push({ name: 'neg', bone: 'ghost_bone', from: [2, 2, 2], to: [0, 0, 0], origin: [0, 0, 0], rotation: [0, 0, 0], box_uv: true });
    brokenProj.animation_controllers = [{ name: 'bad_ctrl', initial_state: 'missing', states: [{ name: 'idle', animations: [], transitions: [{ nope: '1+' }], on_entry: [], on_exit: [] }] }];
    const projReport = validateProject(brokenProj);
    assert.ok(projReport.issues.length >= 6);
    for (const issue of projReport.issues) {
      assert.ok(typeof issue.fix === 'string' && issue.fix.length > 0, `validator.js issue '${issue.check}' missing fix hint`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.9 P1 showcase: render contact sheet of painted creature presets', () => {
  const pair = [
    ['quadruped', 'wolf'],
    ['dragon', 'dragon'],
    ['bird', 'robin'],
    ['fish', 'ocean'],
    ['spider', 'spider'],
    ['serpent', 'serpent'],
    ['small_biped', 'forest_spirit'],
  ];
  const out = [];
  for (const [tpl, preset] of pair) {
    const p = createCreatureTemplate(tpl, tpl);
    const painted = applyTexturePreset(p, { preset });
    out.push({ view: 'iso', model: p, texture: decodePNG(painted.png), label: `${tpl} (${preset})` });
  }
  const sheet = renderContactSheetPNG(createCreatureTemplate('dragon', 'sheet'), {
    frames: out, cellWidth: 160, cellHeight: 140, cols: 4, mode: 'textured',
  });
  assert.ok(sheet.png.length > 1000);
});
