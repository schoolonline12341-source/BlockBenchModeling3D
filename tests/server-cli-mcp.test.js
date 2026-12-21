import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('security helpers block path traversal, dotfiles, symlink escapes, and foreign Host headers', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bb-sec-'));
  const outside = mkdtempSync(join(tmpdir(), 'bb-out-'));
  try {
    writeFileSync(join(outside, 'secret.json'), '{}');
    symlinkSync(join(outside, 'secret.json'), join(tmp, 'link.json'));
    writeFileSync(join(tmp, 'ok.json'), '{}');

    assert.equal(resolveJailedPath(tmp, 'ok.json', { mustBeFile: true }), realpathSync(resolve(tmp, 'ok.json')));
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
  assert.equal(eng.version, '1.9.0');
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
