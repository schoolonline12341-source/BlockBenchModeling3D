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

test('v1.6 §7.8A: parseVox + greedy merge + Box UV packUVAtlas + flat fill_cube painting', () => {
  const chunk = (id, contentBuf, childrenBuf = Buffer.alloc(0)) => {
    const b = Buffer.alloc(12 + contentBuf.length + childrenBuf.length);
    b.write(id, 0, 4, 'ascii');
    b.writeUInt32LE(contentBuf.length, 4);
    b.writeUInt32LE(childrenBuf.length, 8);
    contentBuf.copy(b, 12);
    childrenBuf.copy(b, 12 + contentBuf.length);
    return b;
  };
  const sizeContent = Buffer.alloc(12);
  sizeContent.writeInt32LE(4, 0); sizeContent.writeInt32LE(4, 4); sizeContent.writeInt32LE(3, 8);
  const xyzContent = Buffer.alloc(4 + 4 * 4);
  xyzContent.writeUInt32LE(4, 0);
  [[0, 0, 0, 1], [1, 0, 0, 1], [2, 0, 0, 1], [0, 0, 1, 2]].forEach(([x, y, z, ci], i) => {
    xyzContent.writeUInt8(x, 4 + i * 4);
    xyzContent.writeUInt8(y, 4 + i * 4 + 1);
    xyzContent.writeUInt8(z, 4 + i * 4 + 2);
    xyzContent.writeUInt8(ci, 4 + i * 4 + 3);
  });
  const rgbaContent = Buffer.alloc(1024);
  rgbaContent.set([10, 200, 30, 255], 0);
  rgbaContent.set([200, 20, 220, 255], 4);
  const verBuf = Buffer.alloc(4);
  verBuf.writeUInt32LE(150, 0);
  const fullBuf = Buffer.concat([
    Buffer.from('VOX ', 'ascii'),
    verBuf,
    chunk('MAIN', Buffer.alloc(0), Buffer.concat([chunk('SIZE', sizeContent), chunk('XYZI', xyzContent), chunk('RGBA', rgbaContent)])),
  ]);

  const parsed = parseVox(fullBuf);
  assert.equal(parsed.voxels.length, 4);
  assert.deepEqual(parsed.voxels.find((v) => v.colorIndex === 1).color, [10, 200, 30, 255]);
  const badMagic = Buffer.from(fullBuf); badMagic.writeUInt8(0x58, 0);
  assert.throws(() => parseVox(badMagic), /MagicaVoxel/);

  const { project, texture } = voxToProject(parsed, { name: 'vox_test' });
  assert.equal(project.cubes.length, 2);
  assert.deepEqual(project.cubes.map((c) => getCubeSize(c, false).reduce((a, b) => a * b, 1)).sort((a, b) => a - b), [1, 3]);
  let c1Count = 0; let c2Count = 0;
  for (let i = 0; i < texture.width * texture.height; i++) {
    const o = i * 4;
    if (texture.rgba[o] === 10 && texture.rgba[o + 1] === 200 && texture.rgba[o + 2] === 30 && texture.rgba[o + 3] === 255) c1Count++;
    if (texture.rgba[o] === 200 && texture.rgba[o + 1] === 20 && texture.rgba[o + 2] === 220 && texture.rgba[o + 3] === 255) c2Count++;
  }
  assert.ok(c1Count >= 6);
  assert.ok(c2Count >= 1);
  const geo = compileBedrockGeometry(project);
  assert.equal(geo['minecraft:geometry'][0].description.identifier, 'geometry.vox_test');
  const dec = decodePNG(encodePNG(texture.width, texture.height, texture.rgba));
  assert.equal(dec.width, texture.width);
});

test('v1.6 §7.3 & §7.8B: client-entity codec/links, indexResourcePack JSONC + determinism, legacy 1.10.0 locators, display gate', () => {
  const ceJson = {
    'minecraft:client_entity': {
      description: {
        identifier: 'test:mob',
        geometry: { default: 'geometry.test_a' },
        textures: { default: 'textures/entity/test.png' },
        animations: { walk: 'animation.test.walk' },
        render_controllers: [{ 'controller.render.test': 'q.is_alive' }],
        scripts: { animate: [{ walk: 'q.modified_move_speed' }], pre_animation: ['v.t = 1;'] },
      },
    },
  };
  assert.equal(isClientEntity(ceJson), true);
  const desc = parseClientEntity(ceJson);
  assert.deepEqual(listClientEntityAnimationRefs(desc), [{ slot: 'walk', condition: 'q.modified_move_speed' }]);
  assert.deepEqual(listClientEntityRenderControllers(desc), [{ controller: 'controller.render.test', condition: 'q.is_alive' }]);
  const ceIssues = validateClientEntityLinks(desc, { geometryIds: ['geometry.other'], animationIds: ['animation.other'] }).issues;
  assert.ok(ceIssues.some((i) => i.check === 'ce_missing_geometry'));
  assert.ok(ceIssues.some((i) => i.check === 'ce_texture_extension'));
  assert.ok(ceIssues.some((i) => i.check === 'ce_broken_animation_ref'));

  // Legacy 1.10.0 locator object export vs 1.8.0 plain array
  const lp = createProject({ identifier: 'leg_loc', format: 'bedrock_old' });
  lp.bones.push(createBone({ name: 'root' }));
  lp.locators.push({ name: 'sit', bone: 'root', position: [2, 3, 4], rotation: [0, 45, 0] });
  const l110 = compileLegacyBedrockGeometry(lp, { format_version: '1.10.0' });
  assert.ok(typeof l110['geometry.leg_loc'].bones[0].locators.sit === 'object' && !Array.isArray(l110['geometry.leg_loc'].bones[0].locators.sit));
  const l180 = compileLegacyBedrockGeometry(lp, { format_version: '1.8.0' });
  assert.ok(Array.isArray(l180['geometry.leg_loc'].bones[0].locators.sit));

  // include_item_display_transforms explicit opt-in & opt-out
  const entD = createPresetProject('humanoid', 'disp_gate');
  entD.display_transforms = { gui: { rotation: [0, 45, 0], translation: [0, 0, 0], scale: [1, 1, 1] } };
  assert.equal(compileBedrockGeometry(entD)['minecraft:geometry'][0].item_display_transforms, undefined);
  assert.ok(compileBedrockGeometry(entD, { include_item_display_transforms: true })['minecraft:geometry'][0].item_display_transforms.gui);
  assert.equal(compileBedrockGeometry(entD, { include_item_display_transforms: false })['minecraft:geometry'][0].item_display_transforms, undefined);

  // indexResourcePack on synthetic temp RP
  const tmp = mkdtempSync(join(tmpdir(), 'bbrp-test-'));
  try {
    for (const sub of ['models/entity', 'animations', 'animation_controllers', 'entity', 'render_controllers', 'textures/entity']) {
      mkdirSync(join(tmp, sub), { recursive: true });
    }
    writeFileSync(join(tmp, 'models/entity/multi.geo.json'), JSON.stringify({ format_version: '1.21.0', 'minecraft:geometry': [{ description: { identifier: 'geometry.test_a', texture_width: 16, texture_height: 16 }, bones: [] }, { description: { identifier: 'geometry.test_b', texture_width: 16, texture_height: 16 }, bones: [] }] }, null, 2));
    writeFileSync(join(tmp, 'models/legacy.geo.json'), JSON.stringify({ format_version: '1.8.0', 'geometry.legacy_thing': { texturewidth: 32, textureheight: 32, bones: [] } }));
    writeFileSync(join(tmp, 'animations/walk.json'), '// header comment\n' + JSON.stringify({ format_version: '1.8.0', animations: { 'animation.test.walk': { loop: true, animation_length: 1.0 } } }, null, 2) + '\n// trailing\n');
    writeFileSync(join(tmp, 'entity/test.entity.json'), '// client entity\n' + JSON.stringify({ 'minecraft:client_entity': { description: { identifier: 'test:mob', geometry: { default: 'geometry.test_a' }, textures: { default: 'textures/entity/test' }, animations: { walk: 'animation.test.walk' } } } }));
    writeFileSync(join(tmp, 'animation_controllers/ac.json'), JSON.stringify({ format_version: '1.10.0', animation_controllers: { 'controller.animation.test': { initial_state: 'default', states: {} } } }));
    writeFileSync(join(tmp, 'render_controllers/rc.json'), JSON.stringify({ 'minecraft:render_controllers': { 'render_controllers.test': { geometry: 'Geometry.default' } } }));
    writeFileSync(join(tmp, 'textures/entity/test.png'), encodePNG(2, 2, new Uint8Array(2 * 2 * 4).fill(255)));

    const mBase = indexResourcePack(tmp);
    assert.equal(mBase.warnings.length, 0);
    assert.ok(mBase.geometries.some((r) => r.id === 'geometry.test_a' && r.file === 'models/entity/multi.geo.json'));
    assert.ok(mBase.geometries.some((r) => r.id === 'geometry.test_b'));
    assert.ok(mBase.geometries.some((r) => r.id === 'geometry.legacy_thing'));
    assert.ok(mBase.animations.some((r) => r.id === 'animation.test.walk' && r.file === 'animations/walk.json'));
    assert.ok(mBase.textures.some((t) => t.path === 'textures/entity/test.png' && t.ref === 'textures/entity/test'));
    assert.ok(!('entity_links' in mBase));
    const mLinks = indexResourcePack(tmp, { includeLinks: true });
    assert.ok(mLinks.entity_links.some((el) => el.entity === 'test:mob' && el.geometries.includes('geometry.test_a') && el.textures.includes('textures/entity/test') && el.animations.includes('animation.test.walk')));
    assert.equal(mBase.counts.geometries, mBase.geometries.length);
    assert.equal(mBase.counts.animations, mBase.animations.length);
    assert.equal(mBase.counts.controllers, mBase.controllers.length);
    assert.equal(mBase.counts.entities, mBase.entities.length);
    assert.equal(mBase.counts.render_controllers, mBase.render_controllers.length);
    assert.equal(mBase.counts.textures, mBase.textures.length);

    writeFileSync(join(tmp, 'broken.json'), '{ broken', 'utf8');
    const m1 = indexResourcePack(tmp);
    const m2 = indexResourcePack(tmp);
    assert.equal(JSON.stringify(m1), JSON.stringify(m2));
    assert.ok(m1.warnings.some((w) => JSON.stringify(w).includes('broken.json')));
    for (const k of ['geometries', 'animations', 'controllers', 'entities', 'render_controllers', 'textures']) {
      assert.deepEqual(m1[k], mBase[k]);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
