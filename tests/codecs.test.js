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

test('modern Bedrock geometry round-trip preserves X-flips, rotations, bindings, locators, nulls, and texture_meshes', () => {
  const input = {
    format_version: '1.21.0',
    'minecraft:geometry': [{
      description: {
        identifier: 'geometry.test_entity',
        texture_width: 64,
        texture_height: 32,
        visible_bounds_width: 2,
        visible_bounds_height: 3,
        visible_bounds_offset: [0, 1.5, 0],
      },
      bones: [{
        name: 'root',
        pivot: [3, 12, -1],
        rotation: [10, -20, 5],
        binding: 'q.item_slot_to_bone_name(c.item_slot)',
        cubes: [
          {
            origin: [1, 2, 3],
            size: [4, 5, 6],
            pivot: [3, 4, 5],
            rotation: [15, -25, 30],
            inflate: 0.25,
            uv: {
              north: { uv: [0, 0], uv_size: [4, 5], uv_rotation: 90, material_instance: 'mat_front' },
              up: { uv: [10, 10], uv_size: [-4, -6] },
              down: { uv: [20, 10], uv_size: [-4, -6] },
            },
          },
        ],
        locators: {
          muzzle: { offset: [2, 10, -4], rotation: [5, -10, 15], ignore_inherited_scale: true },
          _null_anchor: [-3, 8, 1],
        },
        texture_meshes: [
          { texture: 'blade.png', position: [2, 5, 1], rotation: [0, 90, 0], local_pivot: [1, 2, 3], scale: [1.5, 1.5, 1] },
        ],
      }],
    }],
  };

  const proj = parseBedrockGeometry(input);
  // Check exact Blockbench X-flip math
  assert.deepEqual(proj.bones[0].origin, [-3, 12, -1]);
  assert.deepEqual(proj.bones[0].rotation, [-10, 20, 5]);
  assert.deepEqual(proj.cubes[0].from, [-5, 2, 3]);
  assert.deepEqual(proj.cubes[0].to, [-1, 7, 9]);
  assert.deepEqual(proj.cubes[0].rotation, [-15, 25, 30]);
  assert.deepEqual(proj.cubes[0].faces.up.uv, [6, 4]);
  assert.deepEqual(proj.cubes[0].faces.up.uv_size, [4, 6]);
  assert.equal(proj.locators[0].name, 'muzzle');
  assert.equal(proj.null_objects[0].name, 'anchor');

  const out = compileBedrockGeometry(proj);
  assert.equal(out.format_version, '1.21.0');
  const b = out['minecraft:geometry'][0].bones[0];
  assert.deepEqual(b.pivot, [3, 12, -1]);
  assert.deepEqual(b.rotation, [10, -20, 5]);
  assert.deepEqual(b.cubes[0].origin, [1, 2, 3]);
  assert.deepEqual(b.cubes[0].pivot, [3, 4, 5]);
  assert.deepEqual(b.cubes[0].rotation, [15, -25, 30]);
  assert.deepEqual(b.cubes[0].uv.up.uv, [10, 10]);
  assert.deepEqual(b.cubes[0].uv.up.uv_size, [-4, -6]);
  assert.equal(b.cubes[0].uv.north.uv_rotation, 90);
  assert.equal(b.cubes[0].uv.north.material_instance, 'mat_front');
  assert.deepEqual(b.locators._null_anchor, [-3, 8, 1]);
  assert.deepEqual(b.texture_meshes[0].position, [2, 5, 1]);
  assert.deepEqual(b.texture_meshes[0].local_pivot, [1, 2, 3]);
});

test('format_version escalates automatically to 1.21.110 when display transforms exist', () => {
  const proj = createPresetProject('block', 'demo_block');
  proj.display_transforms.gui = { translation: [0, 0, 0], rotation: [30, 45, 0], scale: [0.625, 0.625, 0.625] };
  const geo = compileBedrockGeometry(proj);
  assert.equal(geo.format_version, '1.21.110');
  assert.ok(geo['minecraft:geometry'][0].item_display_transforms.gui);
});

test('multi-geometry merge overwrites matching identifier and appends new ones', () => {
  const p1 = createPresetProject('crate', 'crate_a');
  const p2 = createPresetProject('crate', 'crate_b');
  const f1 = compileBedrockGeometry(p1);
  const merged = mergeIntoBedrockFile(f1, p2);
  assert.equal(listGeometries(merged).length, 2);
  const replaced = mergeIntoBedrockFile(merged, p1);
  assert.equal(listGeometries(replaced).length, 2);
});

test('legacy 1.8/1.10 Bedrock format round-trip converts cleanly to/from modern', () => {
  const proj = parseBedrockGeometry(BOT_GEO);
  const legacy = compileLegacyBedrockGeometry(proj);
  assert.ok(legacy['geometry.guardian_bot']);
  const reparsed = parseLegacyBedrockGeometry(legacy);
  assert.equal(reparsed.bones.length, proj.bones.length);
  assert.equal(reparsed.cubes.length, proj.cubes.length);
});

test('voxel_shape translates [-8,0,-8] <-> [+8,0,+8] accurately', () => {
  const vs = {
    format_version: '1.21.110',
    'minecraft:voxel_shape': {
      description: { identifier: 'demo:slab' },
      shape: { boxes: [{ min: [0, 0, 0], max: [16, 8, 16] }] },
    },
  };
  const proj = parseVoxelShape(vs);
  assert.deepEqual(proj.bounding_boxes[0].from, [-8, 0, -8]);
  assert.deepEqual(proj.bounding_boxes[0].to, [8, 8, 8]);
  const out = compileVoxelShape(proj);
  assert.deepEqual(out['minecraft:voxel_shape'].shape.boxes[0], { min: [0, 0, 0], max: [16, 8, 16] });
});

test('bbmodel round-trip preserves Bedrock structure and rejects non-Bedrock formats', () => {
  const proj = parseBedrockGeometry(BOT_GEO);
  const bb = compileBBModel(proj);
  const reparsed = parseBBModel(bb);
  assert.equal(reparsed.bones.length, proj.bones.length);
  assert.equal(reparsed.cubes.length, proj.cubes.length);
  assert.throws(() => parseBBModel({ meta: { model_format: 'java_block' }, elements: [] }), /Bedrock formats only/);
});

test('Upstream Blockbench Bedrock Entity parity: loose locator bb_main wrapper and rotation_global [0,0,0.01] quirk', () => {
  const proj = createPresetProject('empty', 'loose_loc_test');
  proj.bones = []; // no bones at all
  applyProjectOp(proj, { type: 'add_locator', name: 'world_anchor', bone: null, position: [1, 2, 3] });
  const compiled = compileBedrockGeometry(proj);
  const bbMain = compiled['minecraft:geometry'][0].bones.find((b) => b.name === 'bb_main');
  assert.ok(bbMain, 'loose locator without loose cubes must synthesize bb_main bone');
  assert.deepEqual(bbMain.locators.world_anchor, [-1, 2, 3]);

  const anims = parseBedrockAnimations({
    format_version: '1.8.0',
    animations: {
      'animation.test.global': {
        loop: true,
        bones: {
          head: { relative_to: { rotation: 'entity' }, rotation: [0, 0, 0] },
        },
      },
    },
  });
  const outAnim = compileBedrockAnimations(anims);
  assert.deepEqual(outAnim.animations['animation.test.global'].bones.head.relative_to, { rotation: 'entity' });
  assert.deepEqual(outAnim.animations['animation.test.global'].bones.head.rotation, [0, 0, 0.01]);
});

test('v1.3: bbmodel v5 groups[] + legacy cubes/geometry_name compatibility', () => {
  const bb5 = {
    meta: { format_version: '5.0', model_format: 'bedrock', box_uv: true },
    geometry_name: 'desktop_v5_mob',
    resolution: { width: 64, height: 64 },
    groups: [
      { uuid: 'g-root', name: 'root', origin: [0, 0, 0], rotation: [0, 0, 0], bedrock_binding: 'q.item_slot_to_bone_name(c.item_slot)', inflate: 0.25 },
    ],
    cubes: [
      { uuid: 'c-body', name: 'torso', from: [-4, 0, -2], to: [4, 8, 2], origin: [0, 0, 0], box_uv: true, uv_offset: [0, 0] },
    ],
    outliner: [{ uuid: 'g-root', children: ['c-body'] }],
  };
  const proj = parseBBModel(bb5);
  assert.equal(proj.identifier, 'desktop_v5_mob');
  assert.equal(proj.bones.length, 1);
  assert.equal(proj.bones[0].name, 'root');
  assert.equal(proj.bones[0].binding, 'q.item_slot_to_bone_name(c.item_slot)');
  assert.equal(proj.bones[0].inflate, 0.25);
  assert.equal(proj.cubes.length, 1);
  assert.equal(proj.cubes[0].bone, 'root');
});

test('v1.4: F1/F2/F9/F19/F21 empty bones, humanoid X-flip + rightItem/leftItem, rotated cube pivot center, display_transforms gate, applyOffset sign', () => {
  const human = createPresetProject('humanoid', 'player');
  assert.ok(human.bones.some((b) => b.name === 'rightItem' && b.parent === 'rightArm'));
  assert.ok(human.bones.some((b) => b.name === 'leftItem' && b.parent === 'leftArm'));
  const geo = compileBedrockGeometry(human);
  assert.equal(geo.format_version, '1.12.0');
  assert.equal(geo['minecraft:geometry'][0].item_display_transforms, undefined);
  const byName = new Map(geo['minecraft:geometry'][0].bones.map((b) => [b.name, b]));
  assert.deepEqual(byName.get('rightArm').pivot, [-5, 22, 0]);
  assert.deepEqual(byName.get('leftArm').pivot, [5, 22, 0]);
  assert.deepEqual(byName.get('rightArm').cubes[0].origin, [-8, 12, -2]);
  assert.deepEqual(byName.get('leftArm').cubes[0].origin, [4, 12, -2]);
  assert.ok(byName.has('rightItem')); // F1: empty group preserved by default

  // F9: rotated cube with omitted pivot defaults to box center in file space
  const rotCube = parseBedrockGeometry({
    format_version: '1.21.0',
    'minecraft:geometry': [{
      description: { identifier: 'geometry.rot_test', texture_width: 16, texture_height: 16 },
      bones: [{ name: 'b', pivot: [0, 0, 0], cubes: [{ origin: [2, 4, 6], size: [4, 6, 8], rotation: [15, 0, 0] }] }],
    }],
  });
  const compiledRot = compileBedrockGeometry(rotCube);
  assert.deepEqual(compiledRot['minecraft:geometry'][0].bones[0].cubes[0].pivot, [4, 7, 10]);

  // F19: entity with display_transforms omits them unless bedrock_block or opted in
  human.display_transforms.gui = { translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const entityNoDisp = compileBedrockGeometry(human);
  assert.equal(entityNoDisp.format_version, '1.12.0');
  assert.equal(entityNoDisp['minecraft:geometry'][0].item_display_transforms, undefined);
  const entityOptIn = compileBedrockGeometry(human, { include_display_transforms: true });
  assert.equal(entityOptIn.format_version, '1.21.110');
  assert.ok(entityOptIn['minecraft:geometry'][0].item_display_transforms.gui);

  // F21: applyOffset shifts in file space [-x, +y, +z]
  const shifted = compileBedrockGeometry(human, { offset: [2, 3, 4] });
  const sByName = new Map(shifted['minecraft:geometry'][0].bones.map((b) => [b.name, b]));
  assert.deepEqual(sByName.get('root').pivot, [-2, 3, 4]);
});

test('v1.4: F10/F11/F12/F13/F16/F17 legacy bind_pose_rotation, reparent, mirror UV swap, texture_mesh quads, auto-prefix, validator', () => {
  // Legacy bind_pose_rotation + object-form locator + bb_main fallback
  const legacyParsed = parseLegacyBedrockGeometry({
    'geometry.legacy_bind': {
      texturewidth: 32,
      textureheight: 32,
      bones: [{
        name: 'arm',
        pivot: [4, 12, 0],
        bind_pose_rotation: [0, 15, 0],
        locators: { tip: { offset: [4, 4, 0], rotation: [10, 0, 0] } },
      }],
    },
  });
  assert.deepEqual(legacyParsed.bones[0].bind_pose_rotation, [0, -15, 0]);
  assert.deepEqual(legacyParsed.locators[0].rotation, [-10, 0, 0]);
  const legacyOut = compileLegacyBedrockGeometry(legacyParsed);
  assert.deepEqual(legacyOut['geometry.legacy_bind'].bones[0].bind_pose_rotation, [0, 15, 0]);

  // F10: update_bone rename cascades to animations + inflate cascades; remove_bone(cascade:false) reparents
  const p = createPresetProject('humanoid', 'rig_ops');
  applyProjectOp(p, { type: 'add_animation', name: 'walk', length: 1 }); // F16: auto-prefix
  assert.equal(p.animations[0].name, 'animation.walk');
  applyProjectOp(p, { type: 'add_animation_controller', name: 'move' });
  assert.equal(p.animation_controllers[0].name, 'controller.animation.move');
  applyProjectOp(p, { type: 'add_keyframe', animation: 'animation.walk', bone: 'head', channel: 'rotation', time: 0, value: [5, 0, 0] });
  applyProjectOp(p, { type: 'update_bone', name: 'head', new_name: 'skull', inflate: 0.5 });
  assert.ok(p.animations[0].bones.skull);
  assert.equal(p.cubes.find((c) => c.bone === 'skull').inflate, 0.5);
  applyProjectOp(p, { type: 'remove_bone', name: 'waist', cascade: false });
  assert.equal(p.bones.find((b) => b.name === 'body').parent, 'root');

  // F11: mirror preserves null_objects, texture_meshes, export=false, and flips per-face east<->west UVs
  applyProjectOp(p, { type: 'add_null', name: 'rightAnchor', bone: 'rightArm', position: [6, 14, 0] });
  applyProjectOp(p, { type: 'add_texture_mesh', name: 'rightBlade', bone: 'rightArm', texture_name: 'blade' });
  const armCube = p.cubes.find((c) => c.bone === 'rightArm');
  applyProjectOp(p, { type: 'set_cube_uv_mode', cube: armCube.name, box_uv: false }); // F12: populates faces from Box UV
  assert.ok(armCube.faces.north.uv_size[0] > 0);
  const origEastUv = [...armCube.faces.east.uv];
  const origEastSize = [...armCube.faces.east.uv_size];
  const mirrored = applyProjectOp(p, { type: 'mirror_bone', bone: 'rightArm', new_name: 'rightArm_copy_m' });
  assert.equal(mirrored.null_objects_created, 1);
  assert.equal(mirrored.texture_meshes_created, 1);
  const mCube = p.cubes.find((c) => c.bone === 'rightArm_copy_m');
  assert.deepEqual(mCube.faces.west.uv, [origEastUv[0] + origEastSize[0], origEastUv[1]]);
  assert.deepEqual(mCube.faces.west.uv_size, [-origEastSize[0], origEastSize[1]]);

  // F13: untextured texture_meshes emit solid 1-texel fallback slab (12 triangles)
  const trisBefore = triangulateProject({ ...p, texture_meshes: [] }).length;
  const trisAfter = triangulateProject(p).length;
  assert.equal(trisAfter - trisBefore, p.texture_meshes.length * 12);

  // F17: same locator name on different bones is allowed; unified _null_ duplicate_locator & orphan errors
  p.locators.push({ uuid: 'l1', name: 'socket', bone: 'body', position: [0, 0, 0], rotation: [0, 0, 0], export: true });
  p.locators.push({ uuid: 'l2', name: 'socket', bone: 'skull', position: [0, 0, 0], rotation: [0, 0, 0], export: true });
  p.locators.push({ uuid: 'l3', name: '_null_rightAnchor', bone: 'rightArm', position: [0, 0, 0], rotation: [0, 0, 0], export: true });
  p.null_objects.push({ uuid: 'n1', name: 'ghost', bone: 'missing_bone', position: [0, 0, 0], export: true });
  const vr = validateProject(p);
  assert.ok(!vr.issues.some((i) => i.check === 'duplicate_locator' && String(i.target).includes('socket')));
  assert.ok(vr.issues.some((i) => i.check === 'duplicate_locator' && i.target === '_null_rightAnchor'));
  assert.ok(vr.issues.some((i) => i.check === 'orphan_null_object' && i.severity === 'error'));
});
