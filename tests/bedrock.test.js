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

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const CLI = join(ROOT, 'bin/bedrock-bb.js');
const BOT_GEO = JSON.parse(readFileSync(join(ROOT, 'examples/guardian_bot.geo.json'), 'utf8'));
const BOT_ANIM = JSON.parse(readFileSync(join(ROOT, 'examples/guardian_bot.animation.json'), 'utf8'));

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

test('security helpers block path traversal, dotfiles, symlink escapes, and foreign Host headers', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bb-sec-'));
  const outside = mkdtempSync(join(tmpdir(), 'bb-out-'));
  try {
    writeFileSync(join(outside, 'secret.json'), '{}');
    symlinkSync(join(outside, 'secret.json'), join(tmp, 'link.json'));
    writeFileSync(join(tmp, 'ok.json'), '{}');

    assert.equal(resolveJailedPath(tmp, 'ok.json', { mustBeFile: true }), resolve(tmp, 'ok.json'));
    assert.throws(() => resolveJailedPath(tmp, '../etc/passwd'));
    assert.throws(() => resolveJailedPath(tmp, '/etc/passwd'));
    assert.throws(() => resolveJailedPath(tmp, '.env'));
    assert.throws(() => resolveJailedPath(tmp, 'link.json'));

    assert.equal(isHostAllowed('127.0.0.1:8080', ['127.0.0.1', 'localhost']), true);
    assert.equal(isHostAllowed('8080-abc123.e2b.app', ['*.e2b.app']), true);
    assert.equal(isHostAllowed('evil.example.com', ['127.0.0.1', '*.e2b.app']), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('HTTP server enforces auth on 0.0.0.0, rejects bad Host/CSRF/unauth, and serves valid API + PNG + UI', async () => {
  // Refuse unauthenticated non-loopback bind
  assert.throws(() => createBedrockServer({ host: '0.0.0.0', port: 0 }), /Refusing to bind/);

  const srv = createBedrockServer({
    host: '127.0.0.1',
    port: 0,
    authToken: 'test-secret-token-1234567890',
    workspace: ROOT,
  });
  const addr = await srv.listen();

  function req(path, opts = {}) {
    return new Promise((res, rej) => {
      const r = http.request({
        host: '127.0.0.1',
        port: addr.port,
        path,
        method: opts.method || 'GET',
        headers: opts.headers || {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks) }));
      });
      r.on('error', rej);
      if (opts.body) r.write(opts.body);
      r.end();
    });
  }

  try {
    // Public health check
    const health = await req('/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');

    // UI loads cleanly with relative URLs only
    const ui = await req('/');
    assert.equal(ui.status, 200);
    assert.match(ui.body.toString('utf8'), /\/api\/render/);
    assert.doesNotMatch(ui.body.toString('utf8'), /127\.0\.0\.1|localhost/);

    // Reject foreign Host (DNS rebinding)
    const badHost = await req('/health', { headers: { Host: 'evil.com' } });
    assert.equal(badHost.status, 403);

    // Reject missing/invalid token
    const noAuth = await req('/api/info');
    assert.equal(noAuth.status, 401);
    const badAuth = await req('/api/info', { headers: { Authorization: 'Bearer wrong' } });
    assert.equal(badAuth.status, 401);

    // Reject non-JSON POST (CSRF defense)
    const badCt = await req('/api/validate', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-secret-token-1234567890', 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(badCt.status, 415);

    // Authorized validate + render + traversal reject
    const authHeaders = { Authorization: 'Bearer test-secret-token-1234567890', 'Content-Type': 'application/json' };
    const valRes = await req('/api/validate', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: BOT_GEO }),
    });
    assert.equal(valRes.status, 200);
    assert.equal(JSON.parse(valRes.body.toString('utf8')).validation.valid, true);

    const renRes = await req('/api/render', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: BOT_GEO, width: 96, height: 96 }),
    });
    assert.equal(renRes.status, 200);
    assert.equal(renRes.headers['content-type'], 'image/png');
    assert.equal(decodePNG(renRes.body).width, 96);

    const trav = await req('/api/files/read?path=../../etc/passwd', {
      headers: { Authorization: 'Bearer test-secret-token-1234567890' },
    });
    assert.equal(trav.status, 403);
  } finally {
    await srv.close();
  }
});

test('CLI end-to-end and MCP stdio protocol work cleanly', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bb-cli-'));
  try {
    const outPng = join(tmp, 'bot.png');
    const outObj = join(tmp, 'bot.obj');
    const vOut = execFileSync(process.execPath, [CLI, 'validate', join(ROOT, 'examples/guardian_bot.geo.json')], { encoding: 'utf8' });
    assert.equal(JSON.parse(vOut).valid, true);

    execFileSync(process.execPath, [CLI, 'render', join(ROOT, 'examples/guardian_bot.geo.json'), '-o', outPng, '--size', '128x128', '--anim', join(ROOT, 'examples/guardian_bot.animation.json'), '--anim-name', 'animation.guardian_bot.walk', '--time', '0.25']);
    assert.equal(decodePNG(readFileSync(outPng)).width, 128);

    execFileSync(process.execPath, [CLI, 'convert', join(ROOT, 'examples/guardian_bot.geo.json'), '--to', 'obj', '-o', outObj]);
    assert.match(readFileSync(outObj, 'utf8'), /o guardian_bot/);

    // MCP stdio handshake & tool call
    const mcpResponses = await new Promise((res, rej) => {
      const child = spawn(process.execPath, [CLI, 'mcp', '--workspace', ROOT], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d.toString('utf8'); });
      child.on('error', rej);
      child.on('close', () => {
        res(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bedrock_molang_eval', arguments: { expression: 'math.sin(90) * 45' } } }) + '\n');
      child.stdin.end();
    });
    assert.equal(mcpResponses.length, 3);
    assert.equal(mcpResponses[0].result.serverInfo.name, 'bedrock-bb');
    assert.ok(mcpResponses[1].result.tools.length >= 16);
    assert.equal(JSON.parse(mcpResponses[2].result.content[0].text).value, 45);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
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

test('Phase 2: HTTP 413 clean response, new paint/sheet/animate/capabilities endpoints, and CLI negative numeric flags', async () => {
  const srv = createBedrockServer({ host: '127.0.0.1', port: 0, maxBodyBytes: 2048, workspace: ROOT });
  const addr = await srv.listen();
  const req = (path, opts = {}) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: addr.port, path, method: opts.method || 'GET', headers: opts.headers || {} }, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', rej);
    if (opts.body) r.write(opts.body);
    r.end();
  });
  try {
    const cap = await req('/api/capabilities');
    assert.equal(cap.status, 200);
    assert.ok(JSON.parse(cap.body.toString('utf8')).paint_ops.draw_pattern);

    const big = await req('/api/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(5000) }),
    });
    assert.equal(big.status, 413);

    const paint = await req('/api/paint?format=json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: BOT_GEO, ops: [{ type: 'fill_cube', cube: 'all', color: '#4488cc' }] }),
    });
    assert.equal(paint.status, 200);
    const pJson = JSON.parse(paint.body.toString('utf8'));
    assert.ok(pJson.png_base64.length > 20);

    const sheet = await req('/api/render-sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: BOT_GEO, cell_width: 64, cell_height: 64, views: ['iso', 'front'], texture_base64: pJson.png_base64 }),
    });
    assert.equal(sheet.status, 200);
    assert.equal(decodePNG(sheet.body).width, 128);
  } finally {
    await srv.close();
  }

  // CLI negative numeric flags (--yaw -45 --pitch -20)
  const tmp = mkdtempSync(join(tmpdir(), 'bb-neg-'));
  try {
    const outPng = join(tmp, 'neg.png');
    const out = execFileSync(process.execPath, [CLI, 'render', join(ROOT, 'examples/guardian_bot.geo.json'), '-o', outPng, '--yaw', '-45', '--pitch', '-20', '--size', '64x64'], { encoding: 'utf8' });
    assert.equal(JSON.parse(out).width, 64);
    assert.equal(decodePNG(readFileSync(outPng)).height, 64);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Workspace-storage AI agent round-trip via MCP (23 tools) and HTTP API preserves .bbmodel names, embedded PNG, animations, controllers, and packs', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'bb-ws-agent-'));
  try {
    // 1. Multi-turn MCP session strictly using jailed workspace storage (no direct fs writes!)
    const rpc = (calls) => new Promise((res, rej) => {
      const child = spawn(process.execPath, [CLI, 'mcp', '--workspace', ws], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d.toString('utf8'); });
      child.on('error', rej);
      child.on('close', () => {
        res(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
      });
      for (const c of calls) child.stdin.write(JSON.stringify(c) + '\n');
      child.stdin.end();
    });

    const responses = await rpc([
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: {
          name: 'bedrock_create',
          arguments: {
            identifier: 'lantern_golem',
            ops: [
              { type: 'add_bone', name: 'root', origin: [0, 0, 0] },
              { type: 'add_bone', name: 'body', parent: 'root', origin: [0, 10, 0] },
              { type: 'add_cube', name: 'torso', bone: 'body', from: [-5, 6, -4], to: [5, 16, 4] },
              { type: 'add_cube', name: 'visor', bone: 'body', from: [-3, 12, -4.6], to: [3, 14, -4] },
              { type: 'add_shape', shape: 'dome', name: 'hat', bone: 'body', center: [0, 16, 0], radius: 4.5, height: 3, layers: 3 },
              { type: 'add_bone', name: 'arm_L', parent: 'body', origin: [5, 14, 0] },
              { type: 'add_cube', name: 'arm_L_seg', bone: 'arm_L', from: [5, 6, -1.5], to: [8, 15, 1.5] },
              { type: 'mirror_bone', bone: 'arm_L', new_name: 'arm_R' },
              { type: 'add_locator', name: 'flame', bone: 'body', position: [0, 10, -4.6] },
            ],
            pack_uv: true,
            paint_ops: [
              { type: 'material', cube: 'all', material: 'stone', color: '#5c6672', color2: '#39414b' },
              { type: 'material', cube: 'hat_*', material: 'metal', color: '#c48a46', color2: '#6e471e', rivets: true },
              { type: 'auto_shade', cube: 'all' },
            ],
            output_path: 'projects/lantern_golem.bbmodel',
          },
        },
      },
      // Re-open .bbmodel from disk in next tool call — named cubes & embedded texture MUST survive!
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bedrock_info', arguments: { path: 'projects/lantern_golem.bbmodel' } } },
      // Paint directly onto named cube 'visor' & embed back + request inline MCP image return!
      {
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: {
          name: 'bedrock_paint_texture',
          arguments: {
            path: 'projects/lantern_golem.bbmodel',
            ops: [{ type: 'draw_pattern', cube: 'visor', face: 'north', rows: ['FFFFFF', 'FCCCCF'], palette: { F: '#ffe066', C: '#22d3ee' }, overwrite: true }],
            embed_into_path: 'projects/lantern_golem.bbmodel',
            return_image: true,
          },
        },
      },
      // Edit geometry, add animation & controller directly inside the .bbmodel
      {
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: {
          name: 'bedrock_edit',
          arguments: {
            path: 'projects/lantern_golem.bbmodel',
            ops: [
              { type: 'add_shape', shape: 'arch', name: 'halo', bone: 'body', center: [0, 17, 0], radius: 5, segments: 5 },
              { type: 'pack_uv', mode: 'box_uv' },
            ],
            output_path: 'projects/lantern_golem.bbmodel',
          },
        },
      },
      {
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: {
          name: 'bedrock_animate_edit',
          arguments: {
            path: 'projects/lantern_golem.bbmodel',
            ops: [
              { type: 'add_animation', name: 'animation.lantern_golem.wave', loop: 'loop', length: 1 },
              { type: 'add_keyframe', animation: 'animation.lantern_golem.wave', bone: 'arm_L', channel: 'rotation', time: 0, value: [0, 0, 0] },
              { type: 'add_keyframe', animation: 'animation.lantern_golem.wave', bone: 'arm_L', channel: 'rotation', time: 0.5, value: [-60, 0, -25] },
              { type: 'add_keyframe', animation: 'animation.lantern_golem.wave', bone: 'arm_L', channel: 'rotation', time: 1, value: [0, 0, 0] },
            ],
            output_path: 'projects/lantern_golem.bbmodel',
          },
        },
      },
      {
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: {
          name: 'bedrock_controller_edit',
          arguments: {
            path: 'projects/lantern_golem.bbmodel',
            ops: [
              { type: 'add_animation_controller', name: 'controller.animation.lantern_golem', initial_state: 'idle' },
              { type: 'add_controller_state', controller: 'controller.animation.lantern_golem', state: 'idle', animations: ['wave'] },
            ],
            output_path: 'projects/lantern_golem.bbmodel',
          },
        },
      },
      // Render turnaround & animation strip purely from .bbmodel (auto-embedded texture + animation) + inline image!
      {
        jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: {
          name: 'bedrock_render_sheet',
          arguments: { path: 'projects/lantern_golem.bbmodel', views: ['iso', 'front', 'right', 'back'], cell_width: 96, cell_height: 96, output_path: 'previews/sheet.png', return_image: true },
        },
      },
      // Export full multi-file Bedrock pack!
      {
        jsonrpc: '2.0', id: 9, method: 'tools/call',
        params: { name: 'bedrock_export_pack', arguments: { path: 'projects/lantern_golem.bbmodel', out_dir: 'packs/lantern_golem', show_locators: true } },
      },
      // Workspace CRUD + jail test
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'bedrock_list_files', arguments: {} } },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bedrock_read_file', arguments: { path: 'packs/lantern_golem/textures/entity/lantern_golem.png' } } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'bedrock_write_file', arguments: { path: 'notes/custom.mtl', text: '# custom\n' } } },
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'bedrock_delete_file', arguments: { path: 'notes/custom.mtl' } } },
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'bedrock_read_file', arguments: { path: '../outside.json' } } },
    ]);

    const byId = Object.fromEntries(responses.map((r) => [r.id, r]));
    assert.equal(byId[1].result.tools.length, 23);

    const info = JSON.parse(byId[3].result.content[0].text);
    assert.equal(info.has_embedded_texture, true);
    assert.ok(info.cube_names.includes('visor'), 'cube names must survive .bbmodel reload');
    assert.ok(info.cube_names.includes('arm_R_seg'), 'mirrored cube names must survive .bbmodel reload');

    // Inline MCP image block on paint & render-sheet
    assert.equal(byId[4].result.content[1].type, 'image');
    assert.equal(byId[4].result.content[1].mimeType, 'image/png');
    assert.equal(byId[8].result.content[1].type, 'image');
    assert.equal(decodePNG(Buffer.from(byId[8].result.content[1].data, 'base64')).width, 192);

    const pack = JSON.parse(byId[9].result.content[0].text);
    const packPaths = pack.files.map((f) => f.path);
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.bbmodel')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.geo.json')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.png')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.animation.json')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.animation_controller.json')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.gltf')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.obj')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem.mtl')));
    assert.ok(packPaths.some((p) => p.endsWith('lantern_golem_turnaround.png')));

    const listed = JSON.parse(byId[10].result.content[0].text).files.map((f) => f.path);
    assert.ok(listed.includes('projects/lantern_golem.bbmodel'));
    assert.equal(byId[11].result.content[1].type, 'image'); // reading PNG returns image block too
    assert.equal(JSON.parse(byId[13].result.content[0].text).deleted, 'notes/custom.mtl');
    assert.equal(byId[14].result.isError, true); // path escape strictly rejected

    // 2. Verify HTTP workspace API supports PNG read/write, export-pack, and DELETE inside jailed workspace
    const srv = createBedrockServer({ host: '127.0.0.1', port: 0, workspace: ws });
    const addr = await srv.listen();
    const req = (path, opts = {}) => new Promise((res, rej) => {
      const r = http.request({ host: '127.0.0.1', port: addr.port, path, method: opts.method || 'GET', headers: opts.headers || {} }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body: Buffer.concat(chunks) }));
      });
      r.on('error', rej);
      if (opts.body) r.write(opts.body);
      r.end();
    });
    try {
      const pngRead = await req('/api/files/read?path=packs/lantern_golem/textures/entity/lantern_golem.png');
      assert.equal(pngRead.status, 200);
      const pngB64 = JSON.parse(pngRead.body.toString('utf8')).base64;

      const pngWrite = await req('/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'copies/tex_copy.png', base64: pngB64 }),
      });
      assert.equal(pngWrite.status, 200);

      const pngDel = await req('/api/files?path=copies/tex_copy.png', { method: 'DELETE' });
      assert.equal(pngDel.status, 200);

      const bbRead = await req('/api/files/read?path=projects/lantern_golem.bbmodel');
      assert.equal(bbRead.status, 200);
      const bbRaw = JSON.parse(bbRead.body.toString('utf8')).raw;
      const exp = await req('/api/export-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: bbRaw, out_dir: 'http_pack', include_turnaround: false }),
      });
      assert.equal(exp.status, 200);
      assert.ok(JSON.parse(exp.body.toString('utf8')).files.length >= 6);
    } finally {
      await srv.close();
    }

    // 3. Verify CLI export-pack reads .bbmodel directly
    const cliPack = execFileSync(process.execPath, [CLI, 'export-pack', join(ws, 'projects/lantern_golem.bbmodel'), '--out-dir', join(ws, 'cli_pack')], { encoding: 'utf8' });
    assert.ok(JSON.parse(cliPack).files.length >= 9);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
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

test('v1.3: CORS preflight permits DELETE for workspace file cleanup', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'bb-cors-'));
  const srv = createBedrockServer({ host: '127.0.0.1', port: 0, workspaceRoot: ws, allowedOrigins: ['https://studio.example'] });
  try {
    const { port } = await srv.listen();
    const res = await new Promise((resOk, rej) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/files',
        method: 'OPTIONS',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: 'https://studio.example',
          'Access-Control-Request-Method': 'DELETE',
        },
      }, (r) => { r.resume(); r.on('end', () => resOk(r.headers)); });
      req.on('error', rej);
      req.end();
    });
    assert.ok(String(res['access-control-allow-methods'] || '').includes('DELETE'));
  } finally {
    await srv.close();
    rmSync(ws, { recursive: true, force: true });
  }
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

test('v1.4: F6/F7/F20/F22 multi-geo preserve, rotated per-face UV pack, sword binding, strict anim_name error, honest engine field', () => {
  // F6: serializeProjectForPath preserves sibling geometries in a multi-geo file
  const pA = createPresetProject('crate', 'crate_a');
  const pB = createPresetProject('crate', 'crate_b');
  const multi = mergeIntoBedrockFile(compileBedrockGeometry(pA), pB);
  applyProjectOp(pA, { type: 'add_bone', name: 'lid', parent: 'root' });
  const saved = serializeProjectForPath(pA, 'multi.geo.json', multi);
  assert.equal(listGeometries(saved).length, 2);

  // F7: pure-translation per-face UV pack preserves signed uv_size and rotation intact
  const rotBox = createPresetProject('empty', 'rot_uv');
  applyProjectOp(rotBox, { type: 'add_cube', name: 'bar', bone: 'root', from: [0, 0, 0], to: [2, 8, 2], box_uv: false });
  applyProjectOp(rotBox, { type: 'set_face_uv', cube: 'bar', face: 'north', uv: [0, 0], uv_size: [2, 8], rotation: 90 });
  const packRes = packUVAtlas(rotBox, { mode: 'per_face', padding: 1 });
  assert.ok(packRes.texture_width >= 8);
  const nf = rotBox.cubes[0].faces.north;
  assert.deepEqual(nf.uv_size, [2, 8]);
  assert.equal(nf.rotation, 90);
  assert.ok(packRes.warnings.length >= 1, 'untextured pack should emit warning');

  // F20: sword preset has item binding
  const sword = createPresetProject('sword', 'iron_sword');
  assert.equal(sword.bones[0].binding, 'q.item_slot_to_bone_name(c.item_slot)');

  // F20 + F22 CLI smoke: strict --anim-name fails clearly; `engine` reports node honestly
  const eng = JSON.parse(execFileSync(process.execPath, [CLI, 'engine'], { encoding: 'utf8' }));
  assert.equal(eng.engine, 'node');
  assert.equal(eng.version, '1.7.0');
  assert.equal(eng.rust_accelerator_active, false);
  const tmpOut = join(tmpdir(), `bb-bad-anim-${Date.now()}.png`);
  assert.throws(() => {
    execFileSync(process.execPath, [
      CLI, 'render',
      join(ROOT, 'examples/guardian_bot.geo.json'),
      '--anim', join(ROOT, 'examples/guardian_bot.animation.json'),
      '--anim-name', 'animation.does_not_exist',
      '-o', tmpOut,
    ], { stdio: 'pipe' });
  });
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
  assert.deepEqual(RIG_SLOT_PRESETS, ['humanoid_rig', 'held_item_slots', 'armor_slots']);
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'humanoid_rig' }).created_bones.length >= 7);
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'held_item_slots' }).created_bones.includes('rightItem'));
  assert.ok(applyProjectOp(rig, { type: 'setup_rig_slots', preset: 'armor_slots' }).created_locators.includes('armor_offset'));
  applyProjectOp(rig, { type: 'add_bone', name: 'leftWing', parent: 'body', origin: [-4, 20, 0] });
  applyProjectOp(rig, { type: 'add_bone', name: 'tail1', parent: 'body', origin: [0, 14, 4] });
  assert.equal(ANIMATION_PRESETS.length, 5);
  for (const preset of ANIMATION_PRESETS) {
    const ar = applyProjectOp(rig, { type: 'apply_animation_preset', preset });
    assert.ok(ar.bones.length >= 1, `preset ${preset} should configure >=1 bone`);
  }
  const headLookAnim = rig.animations.find((a) => a.name.endsWith('look_at_target'));
  assert.ok(String(headLookAnim.bones.head.channels.rotation[0].post[0]).includes('query.target_x_rotation'));
  const walkAnim = rig.animations.find((a) => a.name.endsWith('.walk'));
  const pose = sampleAnimationPose(walkAnim, 0, { query: { modified_distance_moved: 0, modified_move_speed: 1 } }).pose;
  assert.ok(Number.isFinite(pose.rightLeg.rotation[0]) && pose.rightLeg.rotation[0] === -pose.leftLeg.rotation[0]);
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


