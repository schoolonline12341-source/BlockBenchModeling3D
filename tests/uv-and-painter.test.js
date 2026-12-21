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

test('Box UV layout, mirror swap, atlas packer, and PNG template encode/decode round-trip', () => {
  const proj = createPresetProject('humanoid', 'atlas_test');
  const atlas = packUVAtlas(proj, { mode: 'box_uv', padding: 1 });
  assert.ok(atlas.texture_width >= 16 && atlas.texture_height >= 16);
  const overlaps = findBoxUVOverlaps(proj);
  assert.equal(overlaps.overlaps.length, 0);
  assert.equal(overlaps.out_of_bounds_pixels, 0);

  const sampleCube = proj.cubes[0];
  const normalRects = computeBoxUVRects({ ...sampleCube, mirror_uv: false });
  const mirroredRects = computeBoxUVRects({ ...sampleCube, mirror_uv: true });
  assert.notDeepEqual(normalRects.east, mirroredRects.east);

  const tpl = generateTemplateTexture(proj, { scale: 2, background: true });
  const decoded = decodePNG(tpl.png);
  assert.equal(decoded.width, tpl.width);
  assert.equal(decoded.height, tpl.height);
  assert.deepEqual(decoded.rgba.slice(0, 16), tpl.rgba.slice(0, 16));
});

test('Phase 2: painter UV-aware pixel art, materials, auto_shade, inspect, and UV map description', () => {
  const proj = createPresetProject('humanoid', 'painted_hero');
  const uvMap = describeCubeUVMap(proj);
  assert.ok(uvMap.some((c) => c.name === 'head_cube'));

  const painted = runPaintPipeline(proj, [
    { type: 'fill_cube', cube: 'all', color: '#4d657a' },
    { type: 'material', cube: 'torso', style: 'metal', base: '#7c8b99', accent: '#c0cfde', amount: 16, seed: 42 },
    { type: 'material', cube: 'right_leg', style: 'wood', base: '#8a5a3c', amount: 12 },
    { type: 'material', cube: 'left_leg', style: 'bricks', base: '#9e5347', accent: '#c7b8a8' },
    { type: 'draw_pattern', cube: 'head_cube', face: 'north', x: 1, y: 2, rows: ['BB..BB', '......', '.YYYY.'], palette: { B: '#38f6ff', Y: '#ffd54f' } },
    { type: 'auto_shade', cube: 'all', strength: 0.2, edge_highlight: true },
    { type: 'copy_rect', src_x: 0, src_y: 0, w: 4, h: 4, dst_x: 56, dst_y: 56, flip_x: true },
    { type: 'flood_fill', x: 60, y: 60, color: '#223344', tolerance: 5 },
    { type: 'border', cube: 'torso', face: 'north', color: '#1b2631', thickness: 1 },
  ]);
  const dec = decodePNG(painted.png);
  assert.equal(dec.width, proj.texture_width);
  assert.equal(dec.height, proj.texture_height);

  const info = inspectTexture(painted.texture, proj);
  assert.ok(info.unique_colors >= 6);
  assert.ok(info.uv_coverage.coverage_ratio >= 0.99, `Expected full UV coverage, got ${info.uv_coverage.coverage_ratio}`);

  // Textured render + contact sheet PNG
  const rTex = renderProjectPNG(proj, { width: 128, height: 128, view: 'iso', mode: 'textured', texture: dec, showLocators: true });
  assert.equal(decodePNG(rTex.png).width, 128);
  const sheet = renderContactSheetPNG(proj, { cellWidth: 64, cellHeight: 64, views: ['iso', 'front', 'right', 'back'], mode: 'textured', texture: dec });
  const sheetDec = decodePNG(sheet.png);
  assert.equal(sheetDec.width, 128);
  assert.equal(sheetDec.height, 128);
});

test('v1.3: packUVAtlas remaps embedded painted PNG pixels to new UV rects without losing colors', () => {
  const proj = createPresetProject('empty', 'repack_paint');
  applyProjectOp(proj, { type: 'add_cube', name: 'red_box', bone: 'root', from: [-4, 0, -4], to: [4, 8, 4], box_uv: true, uv_offset: [0, 0] });
  applyProjectOp(proj, { type: 'add_cube', name: 'blue_box', bone: 'root', from: [-2, 8, -2], to: [2, 12, 2], box_uv: true, uv_offset: [0, 0] }); // intentionally overlapping at [0,0]
  // Paint red on red_box only (after setting non-overlapping offsets manually first to test repack move)
  proj.cubes[0].uv_offset = [0, 0];
  proj.cubes[1].uv_offset = [32, 0];
  const painted = runPaintPipeline(proj, [
    { type: 'fill_cube', cube: 'red_box', color: '#ff0000', shade_faces: false },
    { type: 'fill_cube', cube: 'blue_box', color: '#0000ff', shade_faces: false },
  ]);
  attachEmbeddedTexturePNG(proj, painted.png, 'repack_paint.png');

  const oldRedRect = computeBoxUVRects(proj.cubes[0], false).north;
  const oldBlueRect = computeBoxUVRects(proj.cubes[1], false).north;
  const beforeTex = painted.texture;
  const oldRedPx = [
    beforeTex.rgba[(Math.floor(oldRedRect[1]) * beforeTex.width + Math.floor(oldRedRect[0])) * 4],
    beforeTex.rgba[(Math.floor(oldRedRect[1]) * beforeTex.width + Math.floor(oldRedRect[0])) * 4 + 2],
  ];
  const oldBluePx = [
    beforeTex.rgba[(Math.floor(oldBlueRect[1]) * beforeTex.width + Math.floor(oldBlueRect[0])) * 4],
    beforeTex.rgba[(Math.floor(oldBlueRect[1]) * beforeTex.width + Math.floor(oldBlueRect[0])) * 4 + 2],
  ];
  const oldRedOff = [...proj.cubes[0].uv_offset];
  const oldBlueOff = [...proj.cubes[1].uv_offset];
  const atlas = packUVAtlas(proj, { padding: 1 });
  assert.equal(atlas.texture_remapped, true);
  assert.ok(atlas.remapped_pixels > 0);
  // Ensure texture moved to non-overlapping layout and both cube colors still match bit-for-bit at new coords
  assert.ok(
    proj.cubes[0].uv_offset[0] !== oldRedOff[0] || proj.cubes[0].uv_offset[1] !== oldRedOff[1]
    || proj.cubes[1].uv_offset[0] !== oldBlueOff[0] || proj.cubes[1].uv_offset[1] !== oldBlueOff[1],
  );
  const remappedTex = decodePNG(extractEmbeddedTexturePNG(proj));
  const redRect = computeBoxUVRects(proj.cubes[0], false).north;
  const blueRect = computeBoxUVRects(proj.cubes[1], false).north;
  const rIdx = (Math.floor(redRect[1]) * remappedTex.width + Math.floor(redRect[0])) * 4;
  const bIdx = (Math.floor(blueRect[1]) * remappedTex.width + Math.floor(blueRect[0])) * 4;
  assert.equal(remappedTex.rgba[rIdx], oldRedPx[0]);
  assert.equal(remappedTex.rgba[rIdx + 2], oldRedPx[1]);
  assert.equal(remappedTex.rgba[bIdx], oldBluePx[0]);
  assert.equal(remappedTex.rgba[bIdx + 2], oldBluePx[1]);
  assert.ok(oldRedPx[0] >= 200 && oldRedPx[1] === 0);
  assert.ok(oldBluePx[0] === 0 && oldBluePx[1] >= 200);
});

test('v1.6 §7.4A: stitchTextures linear UV remap, Box UV bake, negative uv_size, and pixel agreement', () => {
  const mkSolid = (w, h, [r, g, b, a]) => {
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a; }
    return { width: w, height: h, rgba };
  };
  const mkStitchCase = () => {
    const pr = createProject({ identifier: 'stitch_demo', format: 'bedrock', texture_width: 64, texture_height: 64 });
    pr.bones.push(createBone({ name: 'body' }));
    const c1 = createCube({ name: 'b1', bone: 'body', from: [0, 0, 0], to: [4, 4, 4], box_uv: false });
    c1.faces.north = { uv: [10, 12], uv_size: [8, 6], rotation: 0, enabled: true };
    const c2 = createCube({ name: 'b2', bone: 'body', from: [10, 0, 0], to: [14, 4, 4], box_uv: false });
    c2.faces.south = { uv: [30, 8], uv_size: [-8, 6], rotation: 90, enabled: true };
    const c3 = createCube({ name: 'b3', bone: 'body', from: [20, 0, 0], to: [24, 4, 4], box_uv: true, uv_offset: [4, 2] });
    const pre = computeBoxUVRects(c3, false);
    pr.cubes.push(c1, c2, c3);
    return { pr, c1, c2, c3, pre };
  };

  const runA = mkStitchCase();
  const resultA = stitchTextures(runA.pr, [
    { id: 'red64', source: mkSolid(64, 64, [255, 0, 0, 255]), cubes: ['b1', 'b3'] },
    { id: 'blue16', source: mkSolid(16, 16, [0, 0, 255, 255]), cubes: ['b2'] },
  ]);
  assert.equal(resultA.texture.width, runA.pr.texture_width);
  assert.equal(resultA.texture.height, runA.pr.texture_height);
  assert.equal(resultA.placements.length, 2);
  assert.equal(resultA.texture.rgba.length, resultA.atlasWidth * resultA.atlasHeight * 4);
  assert.equal(runA.c1.box_uv, false);
  assert.equal(runA.c2.box_uv, false);
  assert.equal(runA.c3.box_uv, false);
  assert.equal(runA.c2.faces.south.rotation, 90);
  assert.ok(runA.c2.faces.south.uv_size[0] < 0);
  const plRed = resultA.placements.find((pl) => pl.id === 'red64');
  assert.deepEqual(runA.c1.faces.north.uv, [plRed.dx + 10, plRed.dy + 12]);
  assert.deepEqual(runA.c1.faces.north.uv_size, [8, 6]);
  assert.deepEqual(runA.c3.faces.north.uv, [roundNum(plRed.dx + runA.pre.north[0], 6), roundNum(plRed.dy + runA.pre.north[1], 6)]);
  const offPx = ((plRed.dy + 1) * resultA.atlasWidth + (plRed.dx + 1)) * 4;
  assert.deepEqual([resultA.texture.rgba[offPx], resultA.texture.rgba[offPx + 1], resultA.texture.rgba[offPx + 2], resultA.texture.rgba[offPx + 3]], [255, 0, 0, 255]);

  const gradSrc = (() => {
    const rgba = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const o = (y * 64 + x) * 4;
        rgba[o] = x; rgba[o + 1] = y; rgba[o + 2] = 0; rgba[o + 3] = 255;
      }
    }
    return { width: 64, height: 64, rgba };
  })();
  const runC = mkStitchCase();
  const resC = stitchTextures(runC.pr, [{ id: 'subg', source: gradSrc, cubes: ['b1'], uv_region: { uv: [8, 8], uv_size: [32, 32] }, scale: 2 }]);
  const plCg = resC.placements[0];
  assert.deepEqual(runC.c1.faces.north.uv, [plCg.dx + 8, plCg.dy + 16]);
  const co = (Math.floor(runC.c1.faces.north.uv[1]) * resC.atlasWidth + Math.floor(runC.c1.faces.north.uv[0])) * 4;
  assert.deepEqual([resC.texture.rgba[co], resC.texture.rgba[co + 1], resC.texture.rgba[co + 2], resC.texture.rgba[co + 3]], [10, 12, 0, 255]);

  // Rollback check on unmatched cube token
  const runBad = mkStitchCase();
  const snap = JSON.stringify(runBad.pr.cubes);
  assert.throws(() => stitchTextures(runBad.pr, [{ id: 'bad', source: mkSolid(16, 16, [1, 2, 3, 255]), cubes: ['missing'] }]), /missing/);
  assert.equal(JSON.stringify(runBad.pr.cubes), snap);
});

test('v1.6 §7.4B: dilateTextureGutters preserves alpha and packUVAtlas gutter_dilation default 0 is identical', () => {
  const tex = createTexture(32, 32, [0, 0, 0, 0]);
  const islandMask = new Uint8Array(32 * 32);
  for (let y = 4; y <= 13; y++) {
    for (let x = 4; x <= 13; x++) {
      const o = (y * 32 + x) * 4;
      tex.rgba[o] = 200; tex.rgba[o + 1] = 80; tex.rgba[o + 2] = 40; tex.rgba[o + 3] = 255;
      islandMask[y * 32 + x] = 1;
    }
  }
  const before = tex.rgba.slice();
  assert.equal(dilateTextureGutters(tex, islandMask, 4), tex);
  for (let i = 0; i < 1024; i++) assert.equal(tex.rgba[i * 4 + 3], before[i * 4 + 3]);
  for (const [x, y] of [[3, 6], [5, 3], [14, 10]]) {
    const o = (y * 32 + x) * 4;
    assert.deepEqual([tex.rgba[o], tex.rgba[o + 1], tex.rgba[o + 2]], [200, 80, 40]);
    assert.equal(tex.rgba[o + 3], 0);
  }
  const far = (31 * 32) * 4;
  assert.deepEqual([tex.rgba[far], tex.rgba[far + 1], tex.rgba[far + 2]], [0, 0, 0]);

  const mkPackCase = () => {
    const pr = createProject({ identifier: 'gd_pack', format: 'bedrock', texture_width: 32, texture_height: 32 });
    pr.bones.push(createBone({ name: 'body' }));
    pr.cubes.push(createCube({ name: 'gc1', bone: 'body', from: [0, 0, 0], to: [4, 4, 4], box_uv: true, uv_offset: [0, 0] }));
    const st = createTexture(32, 32, [120, 160, 220, 255]);
    return { pr, st };
  };
  const a = mkPackCase();
  const b = mkPackCase();
  const pA = packUVAtlas(a.pr, { mode: 'box_uv', texture: a.st, padding: 2 });
  const pB = packUVAtlas(b.pr, { mode: 'box_uv', texture: b.st, padding: 2, gutter_dilation: 0 });
  assert.deepEqual(Array.from(pA.texture.rgba), Array.from(pB.texture.rgba));
  assert.ok(packUVAtlas(createPresetProject('humanoid', 'nonthrowing_uv')).mode);
});
