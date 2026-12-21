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

test('headless software 3D renderer generates non-blank PNG frames for static and animated poses', () => {
  const proj = parseBedrockGeometry(BOT_GEO);
  const anims = parseBedrockAnimations(BOT_ANIM);
  const pose = sampleAnimationPose(anims[0], 0.25).pose;

  const r1 = renderProjectPNG(proj, { width: 128, height: 128, view: 'iso', mode: 'shaded', wireframe: true });
  const r2 = renderProjectPNG(proj, { width: 128, height: 128, view: 'iso', mode: 'shaded', wireframe: true, pose });
  const dec1 = decodePNG(r1.png);
  assert.equal(dec1.width, 128);
  assert.equal(dec1.height, 128);
  assert.ok(!r1.png.equals(r2.png), 'animated pose render must differ from rest pose render');

  // Verify PNG round-trip helper directly
  const px = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual(decodePNG(encodePNG(2, 2, px)).rgba, px);
});

test('v1.3: depth-tested locator crosshairs are occluded by solid geometry unless locatorsXray is true', () => {
  const proj = createPresetProject('empty', 'loc_occ');
  applyProjectOp(proj, { type: 'add_cube', name: 'wall', bone: 'root', from: [-8, 0, -8], to: [8, 16, 8], box_uv: true });
  // CAMERA_PRESETS.front (yaw=180) looks from -Z toward +Z, so +9 is behind the wall
  applyProjectOp(proj, { type: 'add_locator', name: 'hidden_core', bone: 'root', position: [0, 8, 9] });
  const withoutLoc = renderProjectPNG(proj, { width: 128, height: 128, view: 'front', showLocators: false });
  const occluded = renderProjectPNG(proj, { width: 128, height: 128, view: 'front', showLocators: true, locatorsXray: false });
  const xray = renderProjectPNG(proj, { width: 128, height: 128, view: 'front', showLocators: true, locatorsXray: true });

  const diffPixels = (a, b) => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
    }
    return n;
  };
  const occludedDiff = diffPixels(withoutLoc.rgba, occluded.rgba);
  const xrayDiff = diffPixels(withoutLoc.rgba, xray.rgba);
  assert.equal(occludedDiff, 0, 'locator behind solid wall should be occluded by default');
  assert.ok(xrayDiff > 0, 'locatorsXray: true should draw marker through geometry');

  // Verify buildBedrockPackArtifacts respects custom views option
  const pack = buildBedrockPackArtifacts(proj, { views: ['front', 'back'], includeExports: false });
  assert.ok(pack['previews/loc_occ_turnaround.png'] instanceof Buffer);
  const sheetInfo = decodePNG(pack['previews/loc_occ_turnaround.png']);
  assert.equal(sheetInfo.width, 512);
  assert.equal(sheetInfo.height, 256);
});

test('v1.6 §7.7: preview overlays (seatPosition, reference, treadmillOffset) draw visibly and never leak', () => {
  const p = createProject({ identifier: 'ref_main', format: 'bedrock' });
  p.bones.push(createBone({ name: 'body' }));
  p.cubes.push(createCube({ name: 'c1', bone: 'body', from: [-2, 0, -2], to: [2, 4, 2], box_uv: false }));
  p.locators.push({ name: 'seat', bone: 'body', position: [2, 10, 0], rotation: [0, 0, 0] });
  const refP = createProject({ identifier: 'ref_model', format: 'bedrock' });
  refP.bones.push(createBone({ name: 'ref_body' }));
  refP.cubes.push(createCube({ name: 'rc1', bone: 'ref_body', from: [0, 0, 0], to: [4, 4, 4], box_uv: false }));

  const geoBefore = JSON.stringify(compileBedrockGeometry(p));
  const objBefore = exportOBJ(p);
  const refGeoBefore = JSON.stringify(compileBedrockGeometry(refP));

  const r0 = renderProjectPNG(p, { width: 256, height: 256, grid: true });
  const r1 = renderProjectPNG(p, { width: 256, height: 256, grid: true, seatPosition: 'seat', showLocators: false });
  assert.ok(!r0.png.equals(r1.png));
  assert.equal(r1.triangles, r0.triangles);
  assert.throws(() => renderProjectPNG(p, { width: 64, height: 64, seatPosition: 'missing_seat' }), /Seat locator.*not found/);

  const countPureRed = (img) => {
    let n = 0;
    for (let i = 0; i < img.width * img.height; i++) {
      if (img.rgba[i * 4 + 1] === 0 && img.rgba[i * 4 + 2] === 0 && img.rgba[i * 4] > 50) n++;
    }
    return n;
  };
  const rRef = renderProjectPNG(p, { width: 256, height: 256, grid: false, reference: { project: refP, offset: [24, 0, 0], tint: [255, 0, 0, 255] } });
  assert.ok(countPureRed(rRef) >= 20);
  assert.equal(rRef.triangles, r0.triangles);
  assert.ok(rRef.reference_triangles > 0);

  const rSolid = renderProjectPNG(p, {
    width: 256,
    height: 256,
    mode: 'textured',
    texture: { width: 16, height: 16, rgba: new Uint8Array(16 * 16 * 4) },
    grid: false,
    reference: { project: refP, offset: [24, 0, 0], tint: [255, 0, 0, 255] },
  });
  assert.ok(countPureRed(rSolid) >= 20);

  const rTread = renderProjectPNG(p, { width: 256, height: 256, grid: true, treadmillOffset: 1.3 });
  assert.ok(!rTread.png.equals(r0.png));
  assert.equal(rTread.triangles, r0.triangles);

  assert.equal(JSON.stringify(compileBedrockGeometry(p)), geoBefore);
  assert.equal(exportOBJ(p), objBefore);
  assert.equal(JSON.stringify(compileBedrockGeometry(refP)), refGeoBefore);
});

test('v1.7: renderer debug overlays (showBounds, showPivots, uv_heatmap overlap & mirror highlight)', () => {
  const p = createProject({ identifier: 'dbg_ov', format: 'bedrock', texture_width: 32, texture_height: 32 });
  p.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
  p.bones.push(createBone({ name: 'arm', parent: 'root', origin: [4, 12, 0] }));
  // Intentionally overlap two cubes at uv [0, 0] and mirror a third
  p.cubes.push(createCube({ name: 'c1', bone: 'root', from: [-4, 0, -4], to: [4, 8, 4], box_uv: true, uv_offset: [0, 0] }));
  p.cubes.push(createCube({ name: 'c2', bone: 'arm', from: [4, 4, -2], to: [8, 12, 2], box_uv: true, uv_offset: [0, 0] }));
  p.cubes.push(createCube({ name: 'c3', bone: 'root', from: [-10, 0, -2], to: [-6, 6, 2], box_uv: false }));
  p.cubes[2].faces.north = { uv: [24, 24], uv_size: [-4, 6], rotation: 0, enabled: true };

  const base = renderProjectPNG(p, { width: 160, height: 160, mode: 'shaded', grid: false });
  const withBounds = renderProjectPNG(p, { width: 160, height: 160, mode: 'shaded', grid: false, showBounds: true });
  const withPivots = renderProjectPNG(p, { width: 160, height: 160, mode: 'shaded', grid: false, showPivots: true });
  const heatmap = renderProjectPNG(p, { width: 160, height: 160, mode: 'uv_heatmap', grid: false });
  assert.ok(!withBounds.png.equals(base.png), 'showBounds must draw visible_bounds and collision_box wireframes');
  assert.ok(!withPivots.png.equals(base.png), 'showPivots must draw RGB axis gizmos and hierarchy connectors');

  let brightRed = 0;
  let amberMirror = 0;
  for (let i = 0; i < heatmap.width * heatmap.height; i++) {
    const o = i * 4;
    if (heatmap.rgba[o] > 90 && heatmap.rgba[o + 1] < 35 && heatmap.rgba[o + 2] < 35) brightRed++;
    if (heatmap.rgba[o] > 90 && heatmap.rgba[o + 1] > 55 && heatmap.rgba[o + 2] < 35) amberMirror++;
  }
  assert.ok(brightRed > 50, `uv_heatmap should highlight overlapping cubes in bright red (got ${brightRed})`);
  assert.ok(amberMirror > 10, `uv_heatmap should highlight mirrored/negative uv_size faces in amber (got ${amberMirror})`);
  assert.equal(withBounds.triangles, base.triangles);
});
