import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseBedrockGeometry, compileBedrockGeometry, mergeIntoBedrockFile, listGeometries } from '../src/core/codecs/bedrock.js';
import { parseLegacyBedrockGeometry, compileLegacyBedrockGeometry } from '../src/core/codecs/bedrock-old.js';
import { isClientEntity, listClientEntityAnimationRefs, listClientEntityRenderControllers, parseClientEntity, validateClientEntityLinks } from '../src/core/codecs/client-entity.js';
import { parseBedrockAnimations, compileBedrockAnimations, bezierEasedT, resolveAnimationByName, sampleAnimationPose, sampleAnimationStack } from '../src/core/codecs/animation.js';
import { buildPreviewEnv } from '../src/core/preview-env.js';
import { computeBoneWorldMatrices, m4TransformDir, m4TransformPoint, roundNum } from '../src/core/math.js';
import { createBone, createCube, createProject, getCubeSize } from '../src/core/model.js';
import { isRustAcceleratorAvailable, runRustAccelSafe } from '../src/core/rust-bridge.js';
import { parseAnimationControllers, compileAnimationControllers } from '../src/core/codecs/animation-controller.js';
import { parseVoxelShape, compileVoxelShape } from '../src/core/codecs/voxel-shape.js';
import { parseBBModel, compileBBModel, attachEmbeddedTexturePNG, extractEmbeddedTexturePNG } from '../src/core/codecs/bbmodel.js';
import { exportOBJ, exportSTL, exportGLTF, generateMTL, triangulateProject } from '../src/core/codecs/exporters.js';
import { evalMolang, evalMolangScript, validateMolang, invertMolang } from '../src/core/molang.js';
import { bakeBoxUVIntoFaces, computeBoxUVRects, dilateTextureGutters, packUVAtlas, generateTemplateTexture, findBoxUVOverlaps } from '../src/core/uv.js';
import { decodePNG, encodePNG } from '../src/core/png.js';
import { renderContactSheetPNG, renderProjectPNG } from '../src/core/renderer.js';
import { validateProject } from '../src/core/validator.js';
import { createPresetProject, applyProjectOp, applyAnimationOp, buildBedrockPackArtifacts, parseAnyBedrockJSON, serializeProjectForPath, diffProjects, ProjectHistory } from '../src/core/ops.js';
import { parseJSONWithComments } from '../src/core/json-safe.js';
import { createTexture, describeCubeUVMap, inspectTexture, runPaintPipeline } from '../src/core/painter.js';
import { buildBehaviorPackArtifacts, computeCollisionBox } from '../src/core/behavior-pack.js';
import { ANIMATION_PRESETS, RIG_SLOT_PRESETS, applyAnimationPreset, setupRigSlots } from '../src/core/mob-presets.js';
import { stitchTextures } from '../src/core/texture-stitch.js';
import { optimizeFaces } from '../src/core/optimize.js';
import { bakeAnimation, extractRootMotion } from '../src/core/bake.js';
import { EASINGS } from '../src/core/easing.js';
import { bakeTwoBoneIK, solveTwoBoneAngles } from '../src/core/ik.js';
import { parseVox, voxToProject } from '../src/core/vox.js';
import { indexResourcePack } from '../src/core/rp-index.js';
import { applyShapeBuilder } from '../src/core/shapes.js';
import { getCapabilities } from '../src/core/capabilities.js';
import { createBedrockServer } from '../src/server/http-server.js';
import { resolveJailedPath, isHostAllowed } from '../src/server/security.js';

import { ROOT, CLI, BOT_GEO, BOT_ANIM } from './helpers.js';

test('Molang AST parser/evaluator handles Bedrock degrees trig, ternary, blocks, and safely rejects injection', () => {
  assert.ok(Math.abs(evalMolang('math.sin(90)') - 1) < 1e-6);
  assert.ok(Math.abs(evalMolang('math.cos(180)') + 1) < 1e-6);
  assert.equal(evalMolang('t.x = 3; t.y = t.x * 4; return t.y + 2;'), 14);
  assert.equal(evalMolang('q.ground_speed > 0.5 ? 10 : -5', { ground_speed: 1.2 }), 10);
  assert.equal(evalMolang('math.clamp(math.lerp(0, 100, 0.5), 10, 40)'), 40);
  assert.equal(invertMolang('q.head_x_rotation'), '-q.head_x_rotation');
  assert.equal(invertMolang('-q.head_x_rotation'), 'q.head_x_rotation');
  assert.equal(validateMolang('math.sin(q.anim_time * 360)').ok, true);
  assert.equal(validateMolang('process.exit(1)').ok, true); // parses as unknown call
  assert.throws(() => evalMolang('process.exit(1)'), /Unknown Molang function/);
});

test('Bedrock animations & animation controllers round-trip and sample poses accurately', () => {
  const anims = parseBedrockAnimations(BOT_ANIM);
  assert.equal(anims.length, 2);
  const compiled = compileBedrockAnimations(anims);
  assert.equal(compiled.format_version, '1.8.0');
  assert.ok(compiled.animations['animation.guardian_bot.walk']);

  const sampled = sampleAnimationPose(anims[0], 0.25);
  assert.ok(Math.abs(Math.abs(sampled.pose.rightArm.rotation[0]) - 30) < 1e-4);

  const idleMid = sampleAnimationPose(anims[1], 1.0);
  assert.ok(Math.abs(idleMid.pose.body.position[1] - 0.75) < 1e-3);

  const ctrlIn = {
    format_version: '1.10.0',
    animation_controllers: {
      'controller.animation.bot.move': {
        initial_state: 'idle',
        states: {
          idle: { animations: ['idle'], transitions: [{ walk: 'q.ground_speed > 0.1' }] },
          walk: { animations: ['walk'], transitions: [{ idle: 'q.ground_speed <= 0.1' }] },
        },
      },
    },
  };
  const ctrls = parseAnimationControllers(ctrlIn);
  const ctrlOut = compileAnimationControllers(ctrls);
  assert.deepEqual(ctrlOut, ctrlIn);
});

test('v1.3: single-object effects/string timeline normalization, add_effect_keyframe, step hold, controller fields, and standalone validation', () => {
  const animJson = {
    format_version: '1.8.0',
    animations: {
      'animation.fx.test': {
        animation_length: 1.0,
        bones: {
          head: {
            rotation: {
              '0.0': [0, 0, 0],
              '0.5': [45, 0, 0],
            },
          },
        },
        sound_effects: { '0.0': { effect: 'step' } },
        particle_effects: { '0.25': { effect: 'spark', pre_effect_script: 'v.x = 1;' } },
        timeline: { '0.5': 'v.flag = 1;' },
      },
    },
  };
  const animProj = parseAnyBedrockJSON(animJson);
  // Standalone animation validation must NOT emit false missing-bone warnings
  const validReport = validateProject(animProj);
  assert.equal(validReport.summary.warnings, 0);
  assert.equal(validReport.valid, true);

  // Appending another sound/particle/timeline at the same timestamp must NOT crash
  const r1 = applyAnimationOp(animProj.animations, { type: 'add_effect_keyframe', animation: 'animation.fx.test', effect_type: 'sound', time: 0, effect: 'chime' });
  const r2 = applyAnimationOp(r1.animations, { type: 'add_effect_keyframe', animation: 'animation.fx.test', effect_type: 'particle', time: 0.25, effect: 'smoke', script: 'v.bad = (; ' });
  const r3 = applyAnimationOp(r2.animations, { type: 'add_effect_keyframe', animation: 'animation.fx.test', effect_type: 'timeline', time: 0.5, script: 'v.flag = 2;' });
  assert.equal(r3.animations[0].sound_effects['0.0'].length, 2);
  assert.equal(r3.animations[0].particle_effects['0.25'].length, 2);
  assert.equal(r3.animations[0].timeline['0.5'].length, 2);

  // Broken Molang inside particle pre_effect_script must fail validation
  const badAnimProj = parseAnyBedrockJSON(animJson);
  badAnimProj.animations = r3.animations;
  const badAnimReport = validateProject(badAnimProj);
  assert.ok(badAnimReport.issues.some((i) => i.check === 'molang_syntax' && i.target.includes('particle_effects')));

  // Step hold encoding emits { pre, post } on the next keyframe
  const stepAnims = parseBedrockAnimations({ format_version: '1.8.0', animations: { 'animation.step': { animation_length: 1.0 } } });
  const s1 = applyAnimationOp(stepAnims, { type: 'add_keyframe', animation: 'animation.step', bone: 'arm', channel: 'rotation', time: 0, value: [0, 0, 0], interpolation: 'step' });
  const s2 = applyAnimationOp(s1.animations, { type: 'add_keyframe', animation: 'animation.step', bone: 'arm', channel: 'rotation', time: 1, value: [90, 0, 0], interpolation: 'linear' });
  const compiledStep = compileBedrockAnimations(s2.animations);
  assert.deepEqual(compiledStep.animations['animation.step'].bones.arm.rotation['1.0'], { pre: [0, 0, 0], post: [-90, 0, 0] });

  // Animation controller preserves variables & blend_via_shortest_path and catches invalid transition target
  const ctrl = parseAnimationControllers({
    format_version: '1.10.0',
    animation_controllers: {
      'controller.animation.test': {
        initial_state: 'missing_init',
        states: {
          idle: {
            animations: [{ walk: 'v.bad = (' }],
            on_entry: ['v.ready = 1;'],
            transitions: [{ ghost_state: 'q.is_moving' }],
            blend_transition: 0.2,
            blend_via_shortest_path: true,
            variables: { blend_x: { input: 'q.ground_speed' } },
          },
        },
      },
    },
  });
  const compiledCtrl = compileAnimationControllers(ctrl);
  assert.equal(compiledCtrl.animation_controllers['controller.animation.test'].states.idle.blend_via_shortest_path, true);
  assert.deepEqual(compiledCtrl.animation_controllers['controller.animation.test'].states.idle.variables, { blend_x: { input: 'q.ground_speed' } });
  const ctrlProj = parseAnyBedrockJSON(compiledCtrl);
  const ctrlReport = validateProject(ctrlProj);
  assert.ok(ctrlReport.issues.some((i) => i.target.endsWith('.initial_state')));
  assert.ok(ctrlReport.issues.some((i) => i.target.includes('ghost_state')));
  assert.ok(ctrlReport.issues.some((i) => i.check === 'molang_syntax' && i.target.includes('.animations.walk')));
});

test('v1.4: F3/F4/F14/F15 JSONC comments, deep Molang + this + math funcs, case-insensitive bones, length=0 inference, bezier baking', () => {
  const parsed = parseJSONWithComments('// comment\n{"format_version": "1.21.0", /* block */ "a": 1, }');
  assert.equal(parsed.a, 1);

  // F4: flat 60-term sum must not blow recursion depth
  const longSum = Array.from({ length: 60 }, (_, i) => String(i + 1)).join(' + ');
  assert.equal(evalMolang(longSum, {}), 1830);
  assert.equal(evalMolang('this + 5', { thisValue: 10 }), 15);
  assert.equal(evalMolang('math.copy_sign(5, -2)', {}), -5);
  assert.equal(evalMolang('math.inverse_lerp(10, 20, 15)', {}), 0.5);
  assert.equal(evalMolang('math.sign(-9)', {}), -1);
  assert.equal(evalMolang('math.triangle_wave(0, 4)', {}), 0);
  assert.equal(evalMolang('math.triangle_wave(1, 4)', {}), 1);
  assert.equal(evalMolang('math.triangle_wave(3, 4)', {}), -1);
  const roll = evalMolang('math.die_roll_integer(3, 1, 6)', {});
  assert.ok(Number.isInteger(roll) && roll >= 3 && roll <= 18);

  // F14: length=0 infers max keyframe time + case-insensitive bone pose lookup
  const [anim] = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.test.wave': {
        loop: true,
        bones: { HEAD: { rotation: { '0.0': [0, 0, 0], '1.0': [20, 0, 0] } } },
      },
    },
  });
  const sampled = sampleAnimationPose(anim, 0.5, {});
  assert.equal(sampled.pose.HEAD.rotation[0], -10);
  const rig = createPresetProject('humanoid', 'case_rig');
  const tris = triangulateProject(rig, sampled.pose);
  assert.ok(tris.length > 0);

  // F15: bezier keyframes warn in validator & compile as valid linear in actor_animation:1.8.0
  rig.animations.push({
    name: 'animation.case.bz',
    loop: 'once',
    length: 1,
    bones: {
      head: {
        rotation_global: false,
        channels: {
          rotation: [
            { time: 0, pre: [0, 0, 0], post: [0, 0, 0], interpolation: 'bezier' },
            { time: 1, pre: [15, 0, 0], post: [15, 0, 0], interpolation: 'linear' },
          ],
        },
      },
    },
    sound_effects: [],
    particle_effects: [],
    timeline: [],
  });
  const v = validateProject(rig);
  assert.ok(v.issues.some((i) => i.check === 'bezier_baked'));
  const compiledAnim = compileBedrockAnimations(rig.animations);
  assert.equal(compiledAnim.animations['animation.case.bz'].bones.head.rotation['0.0'].lerp_mode, undefined);
});

test('v1.6 §7.6: bakeAnimation, 20 EASINGS, apply_easing, IK solver, and extractRootMotion', () => {
  const project = createProject({ identifier: 'bake_test', format: 'bedrock' });
  project.bones.push(createBone({ name: 'head' }));
  const anim = {
    name: 'animation.src_move',
    length: 2,
    length_explicit: true,
    loop: 'loop',
    bones: {
      head: {
        rotation_global: false,
        channels: {
          rotation: [
            { time: 0, pre: [0, 0, 0], post: [0, 0, 0], interpolation: 'linear' },
            { time: 1, pre: [60, 20, 0], post: [60, 20, 0], interpolation: 'linear' },
            { time: 2, pre: [0, 0, 0], post: [0, 0, 0], interpolation: 'linear' },
          ],
        },
      },
    },
  };
  project.animations.push(anim);
  const { animation: baked } = bakeAnimation(project, { animation: anim, fps: 20, name: 'animation.baked_move' });
  assert.equal(baked.bones.head.channels.rotation.length, 41);
  for (const t of [0, 0.05, 0.25, 0.5, 1.0]) {
    const rb = sampleAnimationPose(baked, t, {}).pose.head.rotation;
    const rs = sampleAnimationPose(anim, t, {}).pose.head.rotation;
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(rb[i] - rs[i]) < 1e-4);
  }
  const compiled = JSON.stringify(compileBedrockAnimations([baked]));
  assert.ok(!compiled.includes('bezier'));
  assert.ok(!compiled.includes('lerp_mode'));

  assert.equal(Object.keys(EASINGS).length, 20);
  for (const fn of Object.values(EASINGS)) {
    assert.ok(Math.abs(fn(0)) < 1e-6);
    assert.ok(Math.abs(fn(1) - 1) < 1e-6);
    for (let i = 0; i <= 20; i++) assert.ok(Number.isFinite(fn(i / 20)));
  }

  const easeRes = applyProjectOp(project, { type: 'apply_easing', animation: 'src_move', easing: 'out_quad', fps: 10 });
  assert.ok(easeRes.keys_inserted > 0);

  // Two-bone IK solver & reach check
  const rFar = solveTwoBoneAngles(5, 5, 100);
  assert.equal(rFar.reachable, false);
  assert.ok(Number.isFinite(rFar.kneeInteriorRad) && Number.isFinite(rFar.rootOffsetRad));
  const rZero = solveTwoBoneAngles(5, 5, 0);
  assert.equal(rZero.reachable, true);
  assert.ok(Number.isFinite(rZero.kneeInteriorRad) && Number.isFinite(rZero.rootOffsetRad));
  assert.throws(() => solveTwoBoneAngles(0, 5, 3), /positive segment lengths/);

  const ikProj = createProject({ identifier: 'ik_test', format: 'bedrock' });
  ikProj.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
  ikProj.bones.push(createBone({ name: 'upper', origin: [0, 20, 0], parent: 'root' }));
  ikProj.bones.push(createBone({ name: 'lower', origin: [0, 12, 0], parent: 'upper' }));
  const target = [0, 8, -5];
  const { poseAtTime } = bakeTwoBoneIK(ikProj, { upperBone: 'upper', lowerBone: 'lower', target, limbLength1: 8, limbLength2: 8, tipOffset: [0, -8, 0], hingeAxis: 'x', poleDir: [0, 0, -1] });
  const basePose = {};
  const solved = poseAtTime(0, basePose);
  const tip = m4TransformPoint(computeBoneWorldMatrices(ikProj, solved).get('lower'), [0, 4, 0]);
  assert.ok(Math.hypot(tip[0] - target[0], tip[1] - target[1], tip[2] - target[2]) < 1.0);
  assert.deepEqual(basePose, {});

  // Root motion extraction
  const rmProj = createProject({ identifier: 'rm_test', format: 'bedrock' });
  rmProj.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
  rmProj.bones.push(createBone({ name: 'body', origin: [0, 10, 0], parent: 'root' }));
  const rmAnim = {
    name: 'animation.rm_src',
    length: 2,
    length_explicit: true,
    loop: 'once',
    bones: {
      body: {
        rotation_global: false,
        channels: {
          position: [
            { time: 0, pre: [0, 0, 0], post: [0, 0, 0], interpolation: 'linear' },
            { time: 2, pre: [8, 2, 6], post: [8, 2, 6], interpolation: 'linear' },
          ],
        },
      },
    },
  };
  const rmHook = extractRootMotion(rmProj, { animation: rmAnim, rootBone: 'root', driverBone: 'body' });
  const rmMid = rmHook.poseAtTime(1, sampleAnimationPose(rmAnim, 1, {}).pose);
  assert.deepEqual(rmMid.root.position, [4, 0, 3]);
  assert.deepEqual(rmMid.body.position, [0, 1, 0]);
  const rmBaked = bakeAnimation(rmProj, { animation: rmAnim, name: 'animation.rootmoved', poseAtTime: rmHook.poseAtTime, fps: 20 });
  assert.ok(rmBaked.animation.bones.root.channels.position.length > 2);
});

test('v1.6: Bedrock-signed `this` in stacked animations preserves X/Y sign parity with invertMolang', () => {
  assert.equal(invertMolang('this'), '-this');
  assert.equal(invertMolang('-this'), 'this');
  const anims = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.base': { loop: true, animation_length: 1, bones: { arm: { rotation: [10, 20, 30], position: [4, 0, 0] } } },
      'animation.delta': { loop: true, animation_length: 1, override_previous_animation: true, bones: { arm: { rotation: ['this + 5', 'this', 'this'], position: ['this + 2', 0, 0] } } },
    },
  });
  const stacked = sampleAnimationStack([{ animation: anims[0], weight: 1 }, { animation: anims[1], weight: 1 }], 0);
  // Bedrock rotation [10, 20, 30] -> internal [-10, -20, 30]; delta Bedrock [15, 20, 30] -> internal [-15, -20, 30]
  assert.deepEqual(stacked.pose.arm.rotation, [-15, -20, 30]);
  // Bedrock position [4, 0, 0] -> internal [-4, 0, 0]; delta Bedrock [6, 0, 0] -> internal [-6, 0, 0]
  assert.deepEqual(stacked.pose.arm.position, [-6, 0, 0]);
});
