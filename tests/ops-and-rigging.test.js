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

test('validator catches bone cycles, missing parents, block 30x30x30 limit, attachable binding, and bad Molang', () => {
  const proj = createPresetProject('block', 'oversized_block');
  proj.cubes[0].to = [40, 12, 8]; // violates 30x30x30
  proj.bones.push({ ...proj.bones[0], name: 'a', parent: 'b' });
  proj.bones.push({ ...proj.bones[0], name: 'b', parent: 'a' });
  proj.bones.push({ ...proj.bones[0], name: 'orphan', parent: 'ghost' });
  proj.is_attachable = true;
  const rep = validateProject(proj);
  assert.equal(rep.valid, false);
  const checks = new Set(rep.issues.map((i) => i.check));
  assert.ok(checks.has('cube_size_limit'));
  assert.ok(checks.has('bone_cycle'));
  assert.ok(checks.has('missing_parent'));
  assert.ok(checks.has('bedrock_binding'));
});

test('exporters produce valid OBJ, binary/ASCII STL, and embedded glTF 2.0', () => {
  const proj = parseBedrockGeometry(BOT_GEO);
  const tris = triangulateProject(proj);
  assert.equal(tris.length, proj.cubes.length * 12);

  const obj = exportOBJ(proj);
  assert.match(obj, /^o guardian_bot/m);
  assert.match(obj, /^f /m);

  const stlBin = exportSTL(proj);
  assert.equal(stlBin.length, 84 + tris.length * 50);
  assert.equal(stlBin.readUInt32LE(80), tris.length);

  const stlAscii = exportSTL(proj, { ascii: true }).toString('utf8');
  assert.match(stlAscii, /^solid guardian_bot/);

  const gltf = exportGLTF(proj);
  assert.equal(gltf.asset.version, '2.0');
  assert.equal(gltf.accessors[0].count, tris.length * 3);
  assert.ok(gltf.buffers[0].uri.startsWith('data:application/octet-stream;base64,'));
});

test('ops mirror, diff, and Undo/Redo history behave deterministically', () => {
  const p = createPresetProject('crate', 'mirror_demo');
  const hist = new ProjectHistory(p);
  applyProjectOp(p, { type: 'add_bone', name: 'armL', parent: 'root', origin: [4, 6, 0] });
  applyProjectOp(p, { type: 'add_cube', name: 'armL_cube', bone: 'armL', from: [4, 2, -1], to: [6, 8, 1] });
  applyProjectOp(p, { type: 'mirror_bone', bone: 'armL', new_name: 'armR' });
  hist.push(p);

  const d = diffProjects(hist.states[0], hist.current());
  assert.deepEqual(d.added_bones, ['armL', 'armR']);
  assert.equal(d.cube_count_delta, 2);

  const undone = hist.undo();
  assert.equal(undone.bones.length, 1);
  const redone = hist.redo();
  assert.equal(redone.bones.length, 3);
});

test('Phase 2: procedural shapes, recursive mirror/duplicate, UV rotation validation, Molang warnings, and embedded glTF/OBJ+MTL', () => {
  const proj = createPresetProject('empty', 'mecha_test');
  applyProjectOp(proj, { type: 'add_bone', name: 'legL', parent: 'root', origin: [-4, 10, 0] });
  applyProjectOp(proj, { type: 'add_cube', name: 'legL_upper', bone: 'legL', from: [-6, 5, -2], to: [-2, 10, 2] });
  applyProjectOp(proj, { type: 'add_bone', name: 'legL_shin', parent: 'legL', origin: [-4, 5, 0] });
  applyProjectOp(proj, { type: 'add_cube', name: 'legL_lower', bone: 'legL_shin', from: [-5.5, 0, -1.5], to: [-2.5, 5, 1.5] });
  applyProjectOp(proj, { type: 'add_locator', name: 'foot_L', bone: 'legL_shin', position: [-4, 0, 0] });

  const mir = applyProjectOp(proj, { type: 'mirror_bone', bone: 'legL', new_name: 'legR' });
  assert.equal(mir.bones_created, 2);
  assert.equal(mir.cubes_created, 2);
  assert.equal(mir.locators_created, 1);

  // Build every procedural shape
  const shapes = [
    { shape: 'cylinder', name: 'wheel', bone: 'root', center: [0, 8, 0], radius: 4, height: 3, segments: 8, axis: 'x' },
    { shape: 'tube', name: 'strut', bone: 'root', from: [0, 0, 0], to: [4, 8, 2], width: 1.5, depth: 1.5 },
    { shape: 'arch', name: 'halo', bone: 'root', center: [0, 12, 0], radius: 6, segments: 5 },
    { shape: 'pyramid', name: 'spire', bone: 'root', center: [0, 14, 0], base_radius: 4, height: 6, layers: 4 },
    { shape: 'dome', name: 'cap', bone: 'root', center: [0, 10, 0], base_radius: 5, height: 4, layers: 3 },
    { shape: 'extrude_grid', name: 'crest', bone: 'root', origin: [-2, 16, 0], cell_size: 1, thickness: 1, grid: ['.X.', 'XXX', '.X.'] },
  ];
  for (const s of shapes) {
    const res = applyShapeBuilder(proj, s);
    assert.ok(res.length > 0, `Shape ${s.shape} must emit cubes`);
  }

  // Transform, duplicate, per-face UV, display transform, animation & controller authoring
  applyProjectOp(proj, { type: 'duplicate_cube', target: 'legL_upper', new_name: 'legL_plate', offset: [0, 0, -1] });
  applyProjectOp(proj, { type: 'set_display_transform', slot: 'gui', translation: [0, 1, 0], rotation: [30, 45, 0], scale: [0.6, 0.6, 0.6] });
  applyProjectOp(proj, { type: 'pack_uv', mode: 'box_uv' });
  applyProjectOp(proj, { type: 'set_face_uv', cube: 'legL_plate', face: 'north', uv: [0, 0], uv_size: [4, 4], rotation: 90 });
  applyProjectOp(proj, { type: 'add_animation', name: 'animation.mecha.idle', loop: 'loop', length: 2 });
  applyProjectOp(proj, { type: 'add_keyframe', animation: 'animation.mecha.idle', bone: 'legL', channel: 'rotation', time: 0, value: [0, 0, 0] });
  applyProjectOp(proj, { type: 'add_keyframe', animation: 'animation.mecha.idle', bone: 'legL', channel: 'rotation', time: 1, value: [15, 0, 0] });
  applyProjectOp(proj, { type: 'add_effect_keyframe', animation: 'animation.mecha.idle', effect_type: 'sound', time: 0.5, effect: 'step' });
  applyProjectOp(proj, { type: 'add_animation_controller', name: 'controller.animation.mecha', initial_state: 'idle' });
  applyProjectOp(proj, { type: 'add_controller_state', controller: 'controller.animation.mecha', state: 'idle', animations: ['idle'] });

  // Validation catches invalid uv_rotation & per-face OOB
  const badCube = proj.cubes.find((c) => c.name === 'legL_plate');
  badCube.faces.north.rotation = 45;
  badCube.faces.south.uv = [999, 999];
  const rep = validateProject(proj);
  assert.ok(rep.issues.some((i) => i.check === 'uv_rotation' && i.severity === 'error'));
  assert.ok(rep.issues.some((i) => i.check === 'per_face_uv_bounds'));

  // Molang detects unknown namespace & non-math calls
  const mBad = validateMolang('qury.anim_time + process.exit(1)');
  assert.ok(mBad.unknown_namespaces.includes('qury'));
  assert.ok(mBad.unknown_namespaces.includes('process'));
  assert.ok(mBad.unknown_calls.includes('process.exit'));

  // Embedded texture in glTF 2.0 & OBJ + MTL
  const tex = runPaintPipeline(proj, [{ type: 'fill_canvas', color: '#446688' }]);
  const gltf = exportGLTF(proj, { texturePng: tex.png });
  assert.equal(gltf.samplers[0].magFilter, 9728);
  assert.ok(gltf.images[0].uri.startsWith('data:image/png;base64,'));
  assert.equal(gltf.meshes[0].primitives[0].material, 0);

  const obj = exportOBJ(proj, { mtlName: 'mecha.mtl' });
  assert.match(obj, /mtllib mecha\.mtl/);
  assert.match(generateMTL('mecha_mat', 'mecha.png'), /map_Kd mecha\.png/);

  assert.ok(getCapabilities().procedural_shapes.cylinder);
  const sword = createPresetProject('sword');
  assert.equal(sword.is_attachable, true);
  assert.equal(sword.locators[0].name, 'tip');

  // applyAnimationOp helper
  const animRes = applyAnimationOp([], { type: 'add_keyframe', animation: 'a.test', bone: 'root', channel: 'rotation', time: 1, value: [0, 90, 0] });
  assert.equal(animRes.animations[0].length, 1);
});

test('v1.5: F3/F4/F5/F6/F8/F10/F11/F12/F13/F14/F15/F16/F17/F18/F19/F20/F21/F22/I1/I2 full audit verification', () => {
  // F3: BOM-prefixed JSONC
  assert.deepEqual(parseJSONWithComments('\uFEFF{ // comment\n  "a": 1,\n}'), { a: 1 });

  // F4: float suffix, arrow operator, per-bone `this` accumulator, per-channel error tolerance, catmullrom Molang warning
  assert.equal(evalMolang('180.0f / 2.0F'), 90);
  assert.equal(evalMolang('c.owning_entity->v.missing'), 0);
  assert.equal(evalMolang('c.owning_entity->v.flag', { context: { owning_entity: { flag: 7 } } }), 7);
  const badAnimProj = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.test.safe': {
        bones: {
          arm: {
            rotation: ['unknown_fn(1)', 10, 20],
            position: [0, 5, 0],
          },
        },
      },
    },
  });
  const safeSample = sampleAnimationPose(badAnimProj[0], 0, {});
  assert.ok(safeSample.warnings.length >= 1);
  assert.deepEqual(safeSample.pose.arm.position, [0, 5, 0]);
  const cmMolang = createPresetProject('empty', 'cm_warn');
  applyProjectOp(cmMolang, { type: 'add_keyframe', animation: 'walk', bone: 'root', channel: 'rotation', time: 0, value: ['math.sin(q.anim_time)', 0, 0], interpolation: 'catmullrom' });
  applyProjectOp(cmMolang, { type: 'add_keyframe', animation: 'walk', bone: 'root', channel: 'rotation', time: 1, value: [0, 0, 0], interpolation: 'catmullrom' });
  applyProjectOp(cmMolang, { type: 'add_keyframe', animation: 'walk', bone: 'root', channel: 'rotation', time: 2, value: [10, 0, 0], interpolation: 'catmullrom' });
  assert.ok(validateProject(cmMolang).issues.some((i) => i.check === 'catmullrom_keyframes' && i.message.includes('Molang')));

  // F5: Blockbench v5 `.bbmodel` animations[] + animation_controllers[] + material + variable_placeholders
  const bbSrc = createPresetProject('crate', 'bb_anim_rt');
  bbSrc.bones[0].material = 'alpha_test';
  bbSrc.variable_placeholders = 'v.preview_speed = 1.0;';
  applyProjectOp(bbSrc, { type: 'add_animation', name: 'spin', loop: 'loop', length: 2 });
  applyProjectOp(bbSrc, { type: 'add_keyframe', animation: 'spin', bone: 'root', channel: 'rotation', time: 0, value: [0, 0, 0] });
  applyProjectOp(bbSrc, { type: 'add_keyframe', animation: 'spin', bone: 'root', channel: 'rotation', time: 2, value: [0, 360, 0] });
  applyProjectOp(bbSrc, { type: 'add_effect_keyframe', animation: 'spin', effect_type: 'sound', time: 1, effect: 'step.wood' });
  applyProjectOp(bbSrc, { type: 'add_animation_controller', name: 'main', initial_state: 'idle' });
  applyProjectOp(bbSrc, { type: 'add_controller_state', controller: 'controller.animation.main', state: 'idle', animations: ['spin'] });
  const bbJson = compileBBModel(bbSrc);
  assert.ok(Array.isArray(bbJson.animations), 'bbmodel must emit Blockbench-native animations[] array');
  assert.ok(Array.isArray(bbJson.animation_controllers), 'bbmodel must emit animation_controllers[] array');
  assert.equal(bbJson.outliner[0].material, 'alpha_test');
  const bbParsed = parseBBModel(bbJson);
  assert.equal(bbParsed.bones[0].material, 'alpha_test');
  assert.equal(bbParsed.variable_placeholders, 'v.preview_speed = 1.0;');
  assert.equal(bbParsed.animations[0].name, 'animation.spin');
  assert.equal(bbParsed.animations[0].bones.root.channels.rotation.length, 2);
  assert.equal(bbParsed.animation_controllers[0].name, 'controller.animation.main');

  // F6 + F10d: legacy multi-geo listGeometries, `_null_` round-trip, serializeProjectForPath honors bedrock_old
  const legacyMulti = {
    format_version: '1.8.0',
    'geometry.one': {
      texturewidth: 64,
      textureheight: 32,
      bones: [{ name: 'root', pivot: [0, 0, 0], locators: { _null_grip: [1, 2, 3], tip: [0, 4, 0] } }],
    },
    'geometry.two': { texturewidth: 32, textureheight: 32, bones: [{ name: 'b', pivot: [0, 0, 0] }] },
  };
  assert.equal(listGeometries(legacyMulti).length, 2);
  const legProj = parseLegacyBedrockGeometry(legacyMulti, { index: 0 });
  assert.equal(legProj.null_objects.length, 1);
  assert.equal(legProj.null_objects[0].name, 'grip');
  assert.equal(legProj.locators.length, 1);
  const legSaved = serializeProjectForPath(legProj, 'legacy.geo.json', legacyMulti);
  assert.ok(legSaved['geometry.one'] && legSaved['geometry.two']);
  assert.deepEqual(legSaved['geometry.one'].bones[0].locators._null_grip, [1, 2, 3]);
  const legMerged = mergeIntoBedrockFile(legacyMulti, legProj);
  assert.ok(legMerged['geometry.one'] && legMerged['geometry.two'], 'mergeIntoBedrockFile must preserve legacy siblings');

  // F8: buildBedrockPackArtifacts produces real Bedrock RP without mutating caller
  const rpSrc = createPresetProject('crate', 'rp_crate');
  applyProjectOp(rpSrc, { type: 'add_animation', name: 'bob', length: 1 });
  const origTexCount = rpSrc.textures.length;
  const fakePng = encodePNG(16, 16, new Uint8Array(16 * 16 * 4).fill(255));
  const rp = buildBedrockPackArtifacts(rpSrc, { texturePng: fakePng, includeExports: true, includeTurnaround: false });
  assert.equal(rpSrc.textures.length, origTexCount, 'caller project must not be mutated');
  const manifest = JSON.parse(rp['manifest.json']);
  assert.equal(manifest.format_version, 2);
  assert.equal(manifest.modules[0].type, 'resources');
  assert.ok(Array.isArray(manifest.header.min_engine_version));
  assert.ok(rp['models/entity/rp_crate.geo.json']);
  assert.ok(rp['textures/entity/rp_crate.png']);
  assert.ok(rp['source/rp_crate.bbmodel']);
  assert.ok(rp['render_controllers/rp_crate.render_controllers.json']);
  const entityJson = JSON.parse(rp['entity/rp_crate.entity.json']);
  assert.equal(entityJson['minecraft:client_entity'].description.animations.bob, 'animation.bob');
  assert.ok(rp['exports/rp_crate.mtl'].includes('../textures/entity/rp_crate.png'));

  // F10/F11/F12: case-insensitive bone ops, inflate inherit, remove_bone drops dead anim tracks + reparent validation,
  // mirrorPerFaceUVs rotation reflection + texture_meshes scale[0], atomic set_face_uv
  const opProj = createPresetProject('empty', 'ops_ci');
  applyProjectOp(opProj, { type: 'add_bone', name: 'leftArm', parent: 'root', origin: [4, 12, 0], inflate: 0.5 });
  const armCube = applyProjectOp(opProj, { type: 'add_cube', name: 'arm_c', bone: 'leftArm', from: [2, 6, -2], to: [6, 12, 2], box_uv: false });
  assert.equal(armCube.inflate, 0.5);
  applyProjectOp(opProj, { type: 'set_face_uv', cube: 'arm_c', face: 'north', uv: [0, 0], uv_size: [4, 6], rotation: 90 });
  applyProjectOp(opProj, { type: 'add_texture_mesh', name: 'blade_L', bone: 'leftArm', texture_name: 'blade', origin: [4, 10, 0], scale: [1, 1, 1] });
  applyProjectOp(opProj, { type: 'mirror_bone', bone: 'LEFTARM', new_name: 'rightArm' });
  const mirroredCube = opProj.cubes.find((c) => c.bone === 'rightArm');
  assert.equal(mirroredCube.faces.north.rotation, 270);
  const mirroredTm = opProj.texture_meshes.find((t) => t.bone === 'rightArm');
  assert.equal(mirroredTm.scale[0], -1);
  // Atomic set_face_uv: invalid rotation must NOT flip box_uv to false
  const boxC = applyProjectOp(opProj, { type: 'add_cube', name: 'box_atom', bone: 'root', from: [0, 0, 0], to: [4, 4, 4], box_uv: true });
  assert.throws(() => applyProjectOp(opProj, { type: 'set_face_uv', cube: 'box_atom', face: 'north', rotation: 45 }));
  assert.equal(boxC.box_uv, true);
  // remove_bone drops dead animation tracks & validates reparent_to
  applyProjectOp(opProj, { type: 'add_keyframe', animation: 'wave', bone: 'rightArm', channel: 'rotation', time: 0, value: [0, 0, 10] });
  assert.throws(() => applyProjectOp(opProj, { type: 'remove_bone', name: 'rightArm', cascade: false, reparent_to: 'no_such_bone' }));
  applyProjectOp(opProj, { type: 'remove_bone', name: 'RIGHTARM', cascade: true });
  assert.equal(opProj.animations[0].bones.rightArm, undefined);

  // F13: texel-extruded texture_meshes + fallback 12-tri slab + negative-scale winding flip
  const tmProj = createProject({ identifier: 'spear_test', texture_width: 4, texture_height: 4 });
  tmProj.bones.push({ uuid: 'b1', name: 'hand', parent: null, origin: [0, 0, 0], rotation: [0, 0, 0], binding: null, material: null, inflate: 0, mirror_uv: false, reset: false, export: true });
  applyProjectOp(tmProj, { type: 'add_texture_mesh', name: 'tip', bone: 'hand', texture_name: 'default', origin: [0, 0, 0], scale: [1, 1, 1] });
  const fallbackTris = triangulateProject(tmProj);
  assert.equal(fallbackTris.length, 12);
  const px2 = new Uint8Array(4 * 4 * 4);
  px2[(1 * 4 + 1) * 4 + 3] = 255; // single opaque texel -> 6 faces = 12 triangles with inset side UVs
  const extTris = triangulateProject(tmProj, { texture: { width: 4, height: 4, rgba: px2 } });
  assert.equal(extTris.length, 12);
  assert.ok(extTris.some((t) => Math.abs(t.uvs[0][0] - (1.15 / 4)) < 1e-6), 'side quad UVs must be inset to 0.15..0.85');
  tmProj.texture_meshes[0].scale = [-1, 1, 1];
  const flippedTris = triangulateProject(tmProj, { texture: { width: 4, height: 4, rgba: px2 } });
  assert.equal(flippedTris.length, 12);
  assert.equal(flippedTris[0].normal[2], -extTris[0].normal[2]);

  // F14: length_explicit + event time + rotation_global in computeBoneWorldMatrices
  const implicitAnims = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.test.walk': {
        loop: true,
        bones: { leg: { rotation: { '0': [0, 0, 0], '2': [40, 0, 0] } } },
        sound_effects: { '2.5': { effect: 'step' } },
      },
    },
  });
  assert.equal(implicitAnims[0].length_explicit, false);
  assert.equal(implicitAnims[0].length, 2.5);
  assert.equal(compileBedrockAnimations(implicitAnims).animations['animation.test.walk'].animation_length, undefined);
  const rgProj = createProject({ identifier: 'rg' });
  applyProjectOp(rgProj, { type: 'add_bone', name: 'body', origin: [0, 0, 0], rotation: [0, 0, 90] });
  applyProjectOp(rgProj, { type: 'add_bone', name: 'head', parent: 'body', origin: [0, 10, 0] });
  const mats = computeBoneWorldMatrices(rgProj, { head: { rotation: [0, 90, 0], rotation_global: true } });
  const headY = m4TransformDir(mats.get('head'), [0, 1, 0]);
  assert.ok(Math.abs(headY[1] - 1) < 1e-5, 'rotation_global should keep entity Y upright');

  // F15: bezier easing in preview + baking to linear on compile + invalid_interpolation warning
  const bezProj = createPresetProject('empty', 'bez_test');
  applyProjectOp(bezProj, { type: 'add_keyframe', animation: 'animation.bez', bone: 'root', channel: 'rotation', time: 0, value: [0, 0, 0], interpolation: 'linear' });
  applyProjectOp(bezProj, { type: 'add_keyframe', animation: 'animation.bez', bone: 'root', channel: 'rotation', time: 1, value: [90, 0, 0], interpolation: 'bezier' });
  const compiledBez = compileBedrockAnimations(bezProj.animations).animations['animation.bez'].bones.root.rotation;
  for (const val of Object.values(compiledBez)) {
    assert.ok(Array.isArray(val) || val.lerp_mode !== 'bezier', 'must never emit lerp_mode: bezier');
  }
  const bezAt02 = sampleAnimationPose(bezProj.animations[0], 0.2, {}).pose.root.rotation[0];
  assert.ok(Math.abs(bezAt02 - 90 * bezierEasedT(0.2)) < 0.5);
  applyProjectOp(bezProj, { type: 'add_keyframe', animation: 'animation.bez', bone: 'root', channel: 'position', time: 0, value: [0, 0, 0], interpolation: 'bogus_mode' });
  assert.ok(validateProject(bezProj).issues.some((i) => i.check === 'invalid_interpolation'));

  // F16: auto-prefix animations & controllers + prefix-tolerant removal
  const prefProj = createPresetProject('empty', 'pref');
  applyProjectOp(prefProj, { type: 'add_animation', name: 'walk' });
  assert.equal(prefProj.animations[0].name, 'animation.walk');
  applyProjectOp(prefProj, { type: 'add_keyframe', animation: 'walk', bone: 'root', channel: 'rotation', time: 0.5, value: [10, 0, 0] });
  assert.equal(prefProj.animations.length, 1);
  assert.equal(applyProjectOp(prefProj, { type: 'remove_animation', name: 'walk' }).removed, 'animation.walk');
  applyProjectOp(prefProj, { type: 'add_animation_controller', name: 'idle' });
  assert.ok(compileAnimationControllers(prefProj.animation_controllers).animation_controllers['controller.animation.idle']);

  // F17: orphan severity:'error' + unified `_null_` duplicate_locator per bone
  const v17 = createPresetProject('empty', 'v17');
  applyProjectOp(v17, { type: 'add_bone', name: 'leftArm' });
  applyProjectOp(v17, { type: 'add_bone', name: 'rightArm' });
  applyProjectOp(v17, { type: 'add_locator', name: 'tip', bone: 'leftArm', position: [0, 0, 0] });
  applyProjectOp(v17, { type: 'add_locator', name: 'tip', bone: 'rightArm', position: [0, 0, 0] });
  applyProjectOp(v17, { type: 'add_locator', name: '_null_item', bone: 'leftArm', position: [1, 0, 0] });
  applyProjectOp(v17, { type: 'add_null', name: 'item', bone: 'leftArm', position: [2, 0, 0] });
  applyProjectOp(v17, { type: 'add_locator', name: 'ghost_loc', bone: 'missing_bone', position: [0, 0, 0] });
  const r17 = validateProject(v17);
  assert.ok(r17.issues.some((i) => i.check === 'orphan_locator' && i.severity === 'error'));
  assert.ok(r17.issues.some((i) => i.check === 'duplicate_locator' && i.target === '_null_item'));
  assert.ok(!r17.issues.some((i) => i.check === 'duplicate_locator' && i.target === 'tip'));

  // F18: shapes.js curved builders default to per-face UVs with 0 fractional box_uv warnings
  const shProj = createProject({ format: 'bedrock', texture_width: 64, texture_height: 64 });
  const cyl = applyShapeBuilder(shProj, { shape: 'cylinder', name: 'wheel', radius: 4, height: 3, segments: 8 });
  assert.ok(cyl.every((c) => c.box_uv === false));
  assert.equal(validateProject(shProj).issues.filter((i) => i.check === 'box_uv').length, 0);
  const gridInt = applyShapeBuilder(shProj, { shape: 'extrude_grid', name: 'px', rows: ['##'], cell_size: 1, thickness: 1 });
  assert.ok(gridInt.every((c) => c.box_uv === true));
  const gridFrac = applyShapeBuilder(shProj, { shape: 'extrude_grid', name: 'pxf', rows: ['##'], cell_size: 0.5, thickness: 1 });
  assert.ok(gridFrac.every((c) => c.box_uv === false));

  // F19: entity_format_scope advisory warnings/info
  const entScope = createPresetProject('empty', 'scope');
  applyProjectOp(entScope, { type: 'set_display_transform', slot: 'gui', translation: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  applyProjectOp(entScope, { type: 'add_bounding_box', name: 'bb', from: [0, 0, 0], to: [1, 1, 1] });
  const scIssues = validateProject(entScope).issues.filter((i) => i.check === 'entity_format_scope');
  assert.ok(scIssues.some((i) => i.target === 'display_transforms' && i.severity === 'warning'));
  assert.ok(scIssues.some((i) => i.target === 'bounding_boxes' && i.severity === 'info'));

  // F20: resolveAnimationByName
  assert.equal(resolveAnimationByName([{ name: 'animation.walk' }], 'walk')?.name, 'animation.walk');
  assert.equal(resolveAnimationByName([{ name: 'animation.walk' }], undefined)?.name, 'animation.walk');
  assert.equal(resolveAnimationByName([{ name: 'animation.walk' }], 'typo'), null);

  // F21: compileBedrockGeometry opts.offset shifts bone, cube, locator AND texture_mesh by exact internal delta
  const offProj = createProject({ identifier: 'off' });
  applyProjectOp(offProj, { type: 'add_bone', name: 'root', origin: [2, 10, 0] });
  applyProjectOp(offProj, { type: 'add_cube', name: 'c', bone: 'root', from: [-4, 8, -3], to: [4, 16, 3], origin: [1, 12, 0], rotation: [10, 20, 0] });
  applyProjectOp(offProj, { type: 'add_locator', name: 'l', bone: 'root', position: [3, 12, 5], rotation: [0, 15, 0] });
  applyProjectOp(offProj, { type: 'add_texture_mesh', name: 'tm', bone: 'root', texture_name: 'default', origin: [6, 22, 4] });
  const baseParsed = parseBedrockGeometry(compileBedrockGeometry(offProj));
  const offParsed = parseBedrockGeometry(compileBedrockGeometry(offProj, { offset: [10, 5, 3] }));
  assert.deepEqual(offParsed.bones[0].origin, baseParsed.bones[0].origin.map((v, i) => v + [10, 5, 3][i]));
  assert.deepEqual(offParsed.cubes[0].from, baseParsed.cubes[0].from.map((v, i) => v + [10, 5, 3][i]));
  assert.deepEqual(offParsed.locators[0].position, baseParsed.locators[0].position.map((v, i) => v + [10, 5, 3][i]));
  assert.deepEqual(offParsed.texture_meshes[0].origin, baseParsed.texture_meshes[0].origin.map((v, i) => v + [10, 5, 3][i]));

  // F22: BEDROCK_RUST_BIN pointing at a directory returns null; runRustAccelSafe falls back cleanly
  const tmpDir = mkdtempSync(join(tmpdir(), 'bb-rust-dir-'));
  const prevEnv = process.env.BEDROCK_RUST_BIN;
  try {
    process.env.BEDROCK_RUST_BIN = tmpDir;
    assert.equal(isRustAcceleratorAvailable(), false);
    assert.equal(runRustAccelSafe('molang', {}, () => ({ fallback: true })).fallback, true);
  } finally {
    if (prevEnv === undefined) delete process.env.BEDROCK_RUST_BIN;
    else process.env.BEDROCK_RUST_BIN = prevEnv;
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // I1: legacy bind_pose_rotation applies to owning bone cubes only, stays 1.8.0 stable across round-trips, and bakes on modern upgrade
  const pigLike = {
    format_version: '1.8.0',
    'geometry.pig_like_bpr': {
      texturewidth: 64,
      textureheight: 32,
      bones: [
        { name: 'body', pivot: [0, 13, 2], bind_pose_rotation: [90, 0, 0], cubes: [{ origin: [-5, 7, -5], size: [10, 16, 8], uv: [28, 8] }] },
        { name: 'head', parent: 'body', pivot: [0, 12, -6], cubes: [{ origin: [-4, 8, -14], size: [8, 8, 8], uv: [0, 0] }] },
        { name: 'leg', parent: 'body', pivot: [3, 6, 7], cubes: [{ origin: [1, 0, 5], size: [4, 6, 4], uv: [0, 16] }] },
      ],
    },
  };
  const aabbOf = (proj) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const tri of triangulateProject(proj)) {
      for (const p of tri.positions) {
        for (let i = 0; i < 3; i++) {
          if (p[i] < min[i]) min[i] = p[i];
          if (p[i] > max[i]) max[i] = p[i];
        }
      }
    }
    return { min: min.map((v) => Math.round(v * 1000) / 1000), max: max.map((v) => Math.round(v * 1000) / 1000) };
  };
  const pigProj = parseLegacyBedrockGeometry(pigLike);
  assert.deepEqual(pigProj.bones.find((b) => b.name === 'body').rotation, [0, 0, 0]);
  const pigBox = aabbOf(pigProj);
  assert.deepEqual(pigBox.min, [-5, 0, -14]);
  assert.deepEqual(pigBox.max, [5, 16, 9]);
  const pigLegacyOut = compileLegacyBedrockGeometry(pigProj);
  assert.equal(pigLegacyOut.format_version, '1.8.0');
  assert.deepEqual(aabbOf(parseLegacyBedrockGeometry(pigLegacyOut)), pigBox);
  const pigModernOut = compileBedrockGeometry(pigProj);
  const pigModernParsed = parseBedrockGeometry(pigModernOut);
  assert.equal(pigModernParsed.bones.find((b) => b.name === 'body').bind_pose_rotation, undefined);
  assert.deepEqual(aabbOf(pigModernParsed), pigBox);

  // I2: sampleAnimationStack + override + evalMolangScript + 7 math.ease_* + buildPreviewEnv
  const easeNames = ['ease_out_circ', 'ease_in_circ', 'ease_in_out_elastic', 'ease_in_quad', 'ease_in_out_sine', 'ease_in_out_expo', 'ease_in_out_back'];
  for (const fn of easeNames) {
    assert.ok(Math.abs(evalMolang(`math.${fn}(10, 20, 0)`) - 10) < 1e-6);
    assert.ok(Math.abs(evalMolang(`math.${fn}(10, 20, 1)`) - 20) < 1e-6);
  }
  const scr = evalMolangScript([
    'variable.tcos0 = math.cos(query.modified_distance_moved * 38.17) * query.modified_move_speed * 57.3;',
    'variable.other = variable.tcos0 + 5;',
  ], { query: { modified_distance_moved: 1.5, modified_move_speed: 0.2 } });
  assert.equal(scr.ok, true);
  assert.ok(Math.abs(scr.variable.other - (scr.variable.tcos0 + 5)) < 1e-6);
  const pe = buildPreviewEnv({ preAnimation: 'variable.tcos0 = 10;', overrideVariables: { tcos0: 45 } });
  assert.equal(pe.env.variable.tcos0, 45);
  const stAnims = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.a1': { loop: true, animation_length: 1, bones: { arm: { rotation: [0, 0, 40], position: [2, 0, 0] } } },
      'animation.a2': { loop: true, animation_length: 1, override_previous_animation: true, bones: { arm: { rotation: [0, 0, 20] } } },
    },
  });
  const stacked = sampleAnimationStack([{ animation: stAnims[0], weight: 1 }, { animation: stAnims[1], weight: 1 }], 0);
  assert.deepEqual(stacked.pose.arm.rotation, [0, 0, 20]);
  assert.deepEqual(stacked.pose.arm.position, [-2, 0, 0]);
  assert.deepEqual(sampleAnimationStack([{ animation: stAnims[0], weight: 0 }], 0).pose, {});
});

test('v1.6 §7.5A: optimizeFaces same-bone full-coverage union culling and box_uv opt-in', () => {
  const mkP = () => {
    const p = createProject({ identifier: 'opt_test', format: 'bedrock', texture_width: 64, texture_height: 64 });
    for (const bn of ['body', 'bA', 'armL', 'armR']) p.bones.push(createBone({ name: bn }));
    return p;
  };
  const addC = (p, name, bone, from, to, boxUV = false) => {
    const c = createCube({ name, bone, from, to, box_uv: boxUV });
    p.cubes.push(c);
    return c;
  };

  const pa = mkP();
  const c1 = addC(pa, 'c1', 'body', [0, 0, 0], [4, 4, 4]);
  const c2 = addC(pa, 'c2', 'body', [4, 0, 0], [8, 4, 4]);
  const triBefore = triangulateProject(pa).length;
  const ra = optimizeFaces(pa);
  assert.equal(ra.faces_disabled, 2);
  assert.equal(c1.faces.east.enabled, false);
  assert.equal(c2.faces.west.enabled, false);
  assert.equal(c1.faces.west.enabled, true);
  assert.equal(triangulateProject(pa).length, triBefore - 4);

  const pb = mkP();
  const c3 = addC(pb, 'c3', 'bA', [0, 0, 0], [4, 4, 4]);
  const c4 = addC(pb, 'c4', 'bA', [4, 0, 0], [8, 2, 4]);
  assert.equal(optimizeFaces(pb).faces_disabled, 1);
  assert.equal(c3.faces.east.enabled, true);
  assert.equal(c4.faces.west.enabled, false);

  const pc = mkP();
  const cA = addC(pc, 'cA', 'body', [-4, 0, 0], [0, 4, 4]);
  addC(pc, 'n1', 'body', [-8, 0, 0], [-4, 4, 2]);
  addC(pc, 'n2', 'body', [-8, 0, 2], [-4, 4, 4]);
  optimizeFaces(pc);
  assert.equal(cA.faces.west.enabled, false);
  assert.equal(cA.faces.east.enabled, true);

  const pd = mkP();
  addC(pd, 'cL', 'armL', [-4, 0, 0], [0, 4, 4]);
  addC(pd, 'cR', 'armR', [0, 0, 0], [4, 4, 4]);
  assert.equal(optimizeFaces(pd).faces_disabled, 0);

  const pe = mkP();
  const cb1 = addC(pe, 'cb1', 'body', [0, 0, 0], [4, 4, 4], true);
  const cb2 = addC(pe, 'cb2', 'body', [4, 0, 0], [8, 4, 4], true);
  assert.equal(optimizeFaces(pe).faces_disabled, 0);
  assert.equal(cb1.box_uv, true);
  optimizeFaces(pe, { convert_box_uv: true });
  assert.equal(cb1.box_uv, false);
  assert.equal(cb1.faces.east.enabled, false);
  assert.equal(cb2.faces.west.enabled, false);
});

test('v1.6 §7.5B/C: snap_to_grid thickness guard + rename_bones atomic swap and rollback', () => {
  const p = createProject({ identifier: 'snap_test', format: 'bedrock' });
  const c = createCube({ name: 'thin', from: [0.1, 0, 0], to: [0.3, 2.3, 4.0], box_uv: false });
  c.origin = [0.35, 1.15, 2];
  p.cubes.push(c);
  const res = applyProjectOp(p, { type: 'snap_to_grid', grid: 1 });
  assert.deepEqual(c.from, [0, 0, 0]);
  assert.deepEqual(c.to, [1, 2, 4]);
  assert.equal(res.bumped_thickness_count, 1);
  assert.equal(res.snapped_cubes, 1);
  assert.deepEqual(c.origin, [0.35, 1.15, 2]);
  const beforeCube = JSON.stringify(c);
  assert.throws(() => applyProjectOp(p, { type: 'snap_to_grid', grid: 0 }), /grid must be a positive/);
  assert.equal(JSON.stringify(c), beforeCube);

  const p2 = createProject({ identifier: 'snap_flat', format: 'bedrock' });
  const c2 = createCube({ name: 'thin2', from: [0.1, 0, 0], to: [0.3, 2.3, 4.0], box_uv: false });
  p2.cubes.push(c2);
  applyProjectOp(p2, { type: 'snap_to_grid', grid: 1, allow_flat: true });
  assert.equal(c2.from[0], 0);
  assert.equal(c2.to[0], 0);

  // Atomic swap via rename_bones
  const pr = createProject({ identifier: 'ren_test', format: 'bedrock' });
  const body = createBone({ name: 'body' });
  const armL = createBone({ name: 'armL', parent: 'body' });
  const armR = createBone({ name: 'armR', parent: 'body' });
  const armLWing = createBone({ name: 'armLWing', parent: 'armL' });
  pr.bones.push(body, armL, armR, armLWing);
  const rc = createCube({ name: 'c1', bone: 'armL', from: [0, 0, 0], to: [2, 2, 2] });
  pr.cubes.push(rc);
  pr.locators.push({ name: 'loc1', bone: 'armL', position: [0, 0, 0], rotation: [0, 0, 0] });
  pr.null_objects.push({ name: 'no1', bone: 'armL', position: [0, 0, 0], rotation: [0, 0, 0] });
  pr.texture_meshes.push({ name: 'tm1', bone: 'armL' });
  pr.animations.push({
    name: 'animation.test_rename',
    length: 1,
    length_explicit: true,
    loop: 'once',
    bones: {
      armL: { rotation_global: false, channels: { rotation: [{ time: 0, pre: [1, 2, 3], post: [1, 2, 3], interpolation: 'linear' }] } },
      armR: { rotation_global: false, channels: { rotation: [{ time: 0, pre: [7, 8, 9], post: [7, 8, 9], interpolation: 'linear' }] } },
    },
  });
  const renRes = applyProjectOp(pr, { type: 'rename_bones', renames: { armL: 'armR', armR: 'armL' } });
  assert.equal(renRes.renamed_bones, 2);
  assert.deepEqual(renRes.mapping, { armL: 'armR', armR: 'armL' });
  assert.equal(armL.name, 'armR');
  assert.equal(armR.name, 'armL');
  assert.equal(armLWing.parent, 'armR');
  assert.equal(rc.bone, 'armR');
  assert.equal(pr.locators[0].bone, 'armR');
  assert.equal(pr.null_objects[0].bone, 'armR');
  assert.equal(pr.texture_meshes[0].bone, 'armR');
  assert.deepEqual(pr.animations[0].bones.armR.channels.rotation[0].post, [1, 2, 3]);
  assert.deepEqual(pr.animations[0].bones.armL.channels.rotation[0].post, [7, 8, 9]);

  const p3 = createProject({ identifier: 'ren_bad', format: 'bedrock' });
  p3.bones.push(createBone({ name: 'armL' }), createBone({ name: 'body' }));
  const snapP3 = JSON.stringify(p3);
  assert.throws(() => applyProjectOp(p3, { type: 'rename_bones', renames: { armL: 'Body' } }));
  assert.equal(JSON.stringify(p3), snapP3);
});

test('v1.7: Behavior Pack skeleton generation, collision_box, spawn_egg pairing, rideable seat, and CLI export-bp', () => {
  const p = createPresetProject('humanoid', 'sky_knight');
  p.locators.push({ name: 'seat', bone: 'body', position: [0, 20, 0], rotation: [0, 0, 0] });
  const col = computeCollisionBox(p);
  assert.ok(col.width >= 0.4 && col.height >= 1.5);

  const pack = buildBedrockPackArtifacts(p, {
    includeBehaviorPack: true,
    includeExports: false,
    includeTurnaround: false,
    entityIdentifier: 'test:sky_knight',
    health: 40,
    movementSpeed: 0.35,
    spawnEggBase: '#112233',
    spawnEggOverlay: '#AABBCC',
  });
  const rpManifest = JSON.parse(pack['manifest.json']);
  const rpEntity = JSON.parse(pack['entity/sky_knight.entity.json']);
  assert.deepEqual(rpEntity['minecraft:client_entity'].description.spawn_egg, {
    base_color: '#112233',
    overlay_color: '#AABBCC',
  });

  const bpManifest = JSON.parse(pack['behavior_pack/manifest.json']);
  assert.equal(bpManifest.modules[0].type, 'data');
  assert.equal(bpManifest.dependencies[0].uuid, rpManifest.header.uuid);

  const bpEntity = JSON.parse(pack['behavior_pack/entities/sky_knight.json']);
  assert.equal(bpEntity['minecraft:entity'].description.identifier, 'test:sky_knight');
  assert.equal(bpEntity['minecraft:entity'].components['minecraft:health'].max, 40);
  assert.equal(bpEntity['minecraft:entity'].components['minecraft:movement'].value, 0.35);
  assert.deepEqual(bpEntity['minecraft:entity'].components['minecraft:collision_box'], { width: col.width, height: col.height });
  assert.ok(bpEntity['minecraft:entity'].components['minecraft:rideable']);
  assert.deepEqual(JSON.parse(pack['behavior_pack/loot_tables/entities/sky_knight.json']), { pools: [] });
  assert.equal(JSON.parse(pack['behavior_pack/spawn_rules/sky_knight.json'])['minecraft:spawn_rules'].description.identifier, 'test:sky_knight');

  const tmp = mkdtempSync(join(tmpdir(), 'bb-bp-cli-'));
  try {
    const out = JSON.parse(execFileSync(process.execPath, [
      CLI, 'export-bp', join(ROOT, 'examples/guardian_bot.geo.json'),
      '--out-dir', tmp, '--entity-id', 'demo:bot', '--health', '30',
    ], { encoding: 'utf8' }));
    assert.equal(out.entity_identifier, 'demo:bot');
    assert.ok(out.files.length === 4);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.7: mirror_bones symmetry (mirrored vs shared UV), Molang presets, and rig slot helpers', () => {
  const p = createProject({ identifier: 'sym_mob', format: 'bedrock' });
  applyProjectOp(p, { type: 'add_bone', name: 'root', origin: [0, 0, 0] });
  applyProjectOp(p, { type: 'add_bone', name: 'leftWing', parent: 'root', origin: [-4, 14, 0], rotation: [0, 15, 25] });
  applyProjectOp(p, { type: 'add_cube', name: 'leftWing_blade', bone: 'leftWing', from: [-10, 12, -1], to: [-4, 16, 1], box_uv: true, uv_offset: [0, 0], mirror_uv: false });
  const mRes = applyProjectOp(p, { type: 'mirror_bones', bones: ['leftWing'], mirror_uv: false });
  assert.equal(mRes.mirrored_groups, 1);
  const rWing = p.bones.find((b) => b.name === 'rightWing');
  assert.ok(rWing);
  assert.deepEqual(rWing.origin, [4, 14, 0]);
  assert.deepEqual(rWing.rotation, [0, -15, -25]);
  const rCube = p.cubes.find((c) => c.bone === 'rightWing');
  assert.equal(rCube.mirror_uv, false, 'mirror_uv: false must share UVs without flipping');
  assert.deepEqual(rCube.from, [4, 12, -1]);
  assert.deepEqual(rCube.to, [10, 16, 1]);

  // Rig slot presets & Molang presets
  const rig = createPresetProject('empty', 'rigged_mob');
  assert.deepEqual(RIG_SLOT_PRESETS, [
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
  ]);
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'humanoid_rig' }).created_bones.length >= 7);
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'held_item_slots' }).created_bones.includes('rightItem'));
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'armor_slots' }).created_locators.includes('armor_offset'));
  applyProjectOp(rig, { type: 'add_bone', name: 'leftWing', parent: 'body', origin: [-4, 20, 0] });
  applyProjectOp(rig, { type: 'add_bone', name: 'tail1', parent: 'body', origin: [0, 14, 4] });
  assert.equal(ANIMATION_PRESETS.length, 18);
  for (const preset of ['head_look', 'walk_legs', 'idle_breathe', 'wing_flap', 'tail_wag']) {
    const ar = applyProjectOp(rig, { type: 'apply_animation_preset', preset });
    assert.ok(ar.bones.length >= 1, `preset ${preset} should configure >=1 bone`);
  }
  const headLookAnim = rig.animations.find((a) => a.name.endsWith('look_at_target'));
  assert.ok(String(headLookAnim.bones.head.channels.rotation[0].post[0]).includes('query.target_x_rotation'));
  const walkAnim = rig.animations.find((a) => a.name.endsWith('.walk'));
  const pose = sampleAnimationPose(walkAnim, 0, { query: { modified_distance_moved: 0, modified_move_speed: 1 } }).pose;
  assert.ok(Number.isFinite(pose.rightLeg.rotation[0]) && pose.rightLeg.rotation[0] === -pose.leftLeg.rotation[0]);
});
