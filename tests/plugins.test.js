import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

import { getCapabilities } from '../src/core/capabilities.js';
import { createCreatureTemplate } from '../src/core/creature-templates.js';
import { applyProjectOp, buildBedrockPackArtifacts, parseAnyBedrockJSON } from '../src/core/ops.js';
import { createTexture, applyPaintOp } from '../src/core/painter.js';
import { encodePNG, decodePNG } from '../src/core/png.js';
import { buildBehaviorPackArtifacts } from '../src/core/behavior-pack.js';
import {
  PLUGIN_CATALOG,
  applyOpsWithPlugins,
  collectPreviewOverlays,
  listAvailablePlugins,
  runPaintWithPlugins,
  runPluginAction,
} from '../src/core/plugins.js';
import { createBedrockServer } from '../src/server/http-server.js';
import { renderProjectPNG } from '../src/core/renderer.js';

const REPO_ROOT = process.cwd();

function mcpCall(requests, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'bin/bedrock-bb.js'), 'mcp', '--workspace', cwd], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && !out.trim()) return reject(new Error(`MCP exit ${code}: ${err}`));
      const lines = out.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
      resolve(lines);
    });
    for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n');
    child.stdin.end();
  });
}

test('plugins: default discovery, zero side effects, separate available_plugins, exact 23 MCP tools, and docs hygiene', async () => {
  const caps = getCapabilities();
  assert.ok(Array.isArray(caps.available_plugins));
  assert.equal(caps.available_plugins.length, 21);
  assert.ok(Array.isArray(caps.easings) && caps.easings.length === 20);
  assert.ok(caps.pack_features.includes('pack_icon'));
  assert.ok(caps.pack_features.includes('opt_in_plugins'));
  assert.ok(caps.animation_ops.extract_root_motion);
  assert.ok(caps.op_schemas.extract_root_motion);

  // Zero built-in/plugin op collisions
  const builtInOps = new Set([...Object.keys(caps.geometry_ops), ...Object.keys(caps.animation_ops)]);
  const builtInPaint = new Set(Object.keys(caps.paint_ops));
  for (const p of caps.available_plugins) {
    assert.equal(p.enabled_by_default, false);
    assert.ok(['edit', 'preview', 'utility'].includes(p.kind));
    for (const k of [...Object.keys(p.geometry_ops), ...Object.keys(p.animation_ops)]) {
      assert.equal(builtInOps.has(k), false, `Plugin op '${k}' collides with built-in`);
    }
    for (const k of Object.keys(p.paint_ops)) {
      assert.equal(builtInPaint.has(k), false, `Plugin paint op '${k}' collides with built-in`);
    }
    const aboutPath = path.join(REPO_ROOT, 'plugins', p.id, 'about.md');
    const jsPath = path.join(REPO_ROOT, 'plugins', p.id, `${p.id}.js`);
    assert.ok(fs.existsSync(aboutPath), `Missing ${aboutPath}`);
    assert.ok(fs.existsSync(jsPath), `Missing ${jsPath}`);
    const about = fs.readFileSync(aboutPath, 'utf8');
    assert.match(about, /https:\/\/github\.com\/JannisX11\/blockbench-plugins/);
    assert.match(about, /\*\*Author:\*\*/);
    assert.match(about, /\*\*License:\*\*/);
    assert.match(about, /--plugin /);
    // Security: zero eval / new Function in plugin modules
    const src = fs.readFileSync(jsPath, 'utf8');
    assert.equal(/\beval\s*\(|new\s+Function\s*\(/.test(src), false, `Forbidden eval/Function in ${jsPath}`);
  }
  const loaderSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/core/plugins.js'), 'utf8');
  assert.equal(/\beval\s*\(|new\s+Function\s*\(/.test(loaderSrc), false);

  // Exact 23 MCP tools preserved
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'bb-mcp-plugins-'));
  try {
    const replies = await mcpCall([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ], tmp);
    const list = replies.find((r) => r.id === 2);
    assert.equal(list.result.tools.length, 23, 'MCP tool count must stay exactly 23');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('plugins: enable gate returns structured errors across core, CLI, HTTP API, and MCP', async () => {
  const proj = createCreatureTemplate('quadruped', 'gate_test');

  // Core: unenabled op
  await assert.rejects(
    () => applyOpsWithPlugins(proj, [{ type: 'add_extra_shape', shape: 'sphere' }], [], applyProjectOp),
    (err) => err.pluginError?.error === 'plugin_not_enabled'
      && err.pluginError?.plugin === 'shape_generator'
      && err.pluginError?.fix.includes('plugins:["shape_generator"]')
  );
  // Core: unknown plugin
  await assert.rejects(
    () => applyOpsWithPlugins(proj, [], ['no_such_plugin'], applyProjectOp),
    (err) => err.pluginError?.error === 'unknown_plugin'
      && Array.isArray(err.pluginError?.available_plugins)
      && err.pluginError.available_plugins.includes('shape_generator')
  );

  // CLI gate
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'bb-cli-gate-'));
  try {
    const modelPath = path.join(tmp, 'q.geo.json');
    fs.writeFileSync(modelPath, JSON.stringify({
      format_version: '1.12.0',
      'minecraft:geometry': [{ description: { identifier: 'geometry.q', texture_width: 64, texture_height: 64 }, bones: [{ name: 'root', pivot: [0, 0, 0], cubes: [{ origin: [-2, 0, -2], size: [4, 4, 4], uv: [0, 0] }] }] }],
    }));
    let caught = null;
    try {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'bin/bedrock-bb.js'), 'edit', modelPath, '--op', '{"type":"outline_bad"}'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) { caught = e; }
    assert.ok(caught);
    let gateErr = null;
    try {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'bin/bedrock-bb.js'), 'edit', modelPath, '--op', '{"type":"create_outline"}'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) { gateErr = JSON.parse(e.stderr); }
    assert.equal(gateErr.error, 'plugin_not_enabled');
    assert.equal(gateErr.plugin, 'outline_creator');

    // CLI approved dry-run echoes enabled_plugins
    const okOut = JSON.parse(execFileSync(process.execPath, [
      path.join(REPO_ROOT, 'bin/bedrock-bb.js'), 'edit', modelPath,
      '--plugin', 'outline_creator', '--dry-run',
      '--op', '{"type":"create_outline","thickness":0.3}',
    ], { encoding: 'utf8' }));
    assert.deepEqual(okOut.enabled_plugins, ['outline_creator']);
    assert.equal(okOut.results[0].created_count, 1);

    // HTTP API gate + success
    const srv = createBedrockServer({ host: '127.0.0.1', port: 0, authToken: 'tok-test', workspaceRoot: tmp });
    const addr = await srv.listen();
    try {
      const base = `http://127.0.0.1:${addr.port}`;
      const hdrs = { 'content-type': 'application/json', authorization: 'Bearer tok-test' };
      const r1 = await fetch(`${base}/api/edit`, { method: 'POST', headers: hdrs, body: JSON.stringify({ model: JSON.parse(fs.readFileSync(modelPath, 'utf8')), ops: [{ type: 'create_outline' }] }) });
      assert.equal(r1.status, 400);
      const b1 = await r1.json();
      assert.equal(b1.error, 'plugin_not_enabled');
      assert.equal(b1.plugin, 'outline_creator');

      const r2 = await fetch(`${base}/api/plugin-run`, { method: 'POST', headers: hdrs, body: JSON.stringify({ plugin: 'asset_browser', action: 'search_assets', plugins: ['asset_browser'], input: { dir: '.' } }) });
      assert.equal(r2.status, 200);
      const b2 = await r2.json();
      assert.deepEqual(b2.enabled_plugins, ['asset_browser']);
      assert.equal(b2.kind, 'utility');
    } finally {
      await srv.close();
    }

    // MCP gate + approved action
    const mcpReplies = await mcpCall([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bedrock_edit', arguments: { path: 'q.geo.json', ops: [{ type: 'create_outline' }] } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bedrock_edit', arguments: { path: 'q.geo.json', plugins: ['outline_creator'], dry_run: true, ops: [{ type: 'create_outline', thickness: 0.25 }] } } },
    ], tmp);
    const blocked = mcpReplies.find((r) => r.id === 2);
    assert.equal(blocked.result.isError, true);
    assert.equal(JSON.parse(blocked.result.content[0].text).error, 'plugin_not_enabled');
    const allowed = mcpReplies.find((r) => r.id === 3);
    assert.equal(allowed.result.isError, undefined);
    const allowedData = JSON.parse(allowed.result.content[0].text);
    assert.deepEqual(allowedData.enabled_plugins, ['outline_creator']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('plugins: built-in extract_root_motion op and rideable: false opt-out work without altering defaults', () => {
  const botGeo = parseAnyBedrockJSON(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'examples/guardian_bot.geo.json'), 'utf8')));
  const botAnim = parseAnyBedrockJSON(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'examples/guardian_bot.animation.json'), 'utf8')));
  botGeo.animations = botAnim.animations;
  const animName = botGeo.animations[0].name;
  const res = applyProjectOp(botGeo, { type: 'extract_root_motion', animation: animName, root_bone: 'root', driver_bone: 'body', fps: 10 });
  assert.equal(res.root_bone, 'root');
  assert.ok(res.baked_keys > 0);

  // Quadruped default still auto-wires rideable from seat locator; rideable: false opts out cleanly
  const q = createCreatureTemplate('quadruped', 'wolf_test');
  const bpDefault = buildBehaviorPackArtifacts(q, { name: 'wolf_test' });
  const entDefault = JSON.parse(bpDefault.files['entities/wolf_test.json']);
  assert.ok(entDefault['minecraft:entity'].components['minecraft:rideable']);

  const bpNoRide = buildBehaviorPackArtifacts(q, { name: 'wolf_test', behavior: { rideable: false } });
  const entNoRide = JSON.parse(bpNoRide.files['entities/wolf_test.json']);
  assert.equal(entNoRide['minecraft:entity'].components['minecraft:rideable'], undefined);
});

test('plugins: preview-class overlays never mutate project or leak into exports', async () => {
  const q = createCreatureTemplate('quadruped', 'prev_test');
  const cubeCountBefore = q.cubes.length;
  const baseRender = renderProjectPNG(q, { width: 128, height: 128 });
  const ov = await collectPreviewOverlays(q, ['animated_platforms', 'reference_models', 'hitbox_guard'], { time: 0.4 });
  assert.ok(ov.cubes.length > 0);
  assert.deepEqual(ov.enabled_plugins, ['animated_platforms', 'reference_models', 'hitbox_guard']);
  assert.equal(q.cubes.length, cubeCountBefore, 'Original project must never be mutated');

  const withOv = structuredClone(q);
  withOv.cubes.push(...ov.cubes);
  const ovRender = renderProjectPNG(withOv, { width: 128, height: 128 });
  assert.ok(ovRender.triangles > baseRender.triangles);

  const pack = buildBedrockPackArtifacts(q, { name: 'prev_test' });
  const geoStr = String(pack['models/entity/prev_test.geo.json'] || '');
  assert.equal(/__preview_|enabled_plugins/.test(geoStr), false, 'Preview data must never leak into exported .geo.json');
});

test('plugins: smoke test all 21 opt-in plugins end-to-end', async () => {
  const all = listAvailablePlugins();
  assert.equal(all.length, PLUGIN_CATALOG.length);

  // 1. minecraft_entity_wizard
  const wiz = await runPluginAction('minecraft_entity_wizard', 'scaffold_entity', { name: 'moss_hound', template: 'quadruped' }, ['minecraft_entity_wizard']);
  assert.equal(wiz.result.identifier, 'custom:moss_hound');
  assert.equal(wiz.result.template, 'quadruped');
  assert.ok(wiz.result.file_count > 10);
  assert.equal(wiz.result.valid, true);

  // 2. two_bone_ik
  const ikProj = createCreatureTemplate('small_biped', 'ik_test');
  applyProjectOp(ikProj, { type: 'add_animation', name: 'pose', length: 1 });
  const ikRes = await applyOpsWithPlugins(ikProj, [
    { type: 'solve_aim_ik', animation: 'pose', bone: 'head', target: [0, 12, -16], time: 0 },
    { type: 'solve_fabrik_ik', animation: 'pose', bones: ['leftArm', 'leftItem'], target: [4, 14, -4], time: 0, blend: 0.7 },
    { type: 'solve_spline_ik', animation: 'pose', bones: ['body', 'head'], points: [[0, 6, 0], [0, 12, -2], [2, 18, -4]], time: 0 },
    { type: 'bake_ik_range', animation: 'pose', mode: 'aim', bone: 'head', target: [0, 10, -16], start_time: 0, end_time: 0.5, fps: 4 },
  ], ['two_bone_ik'], applyProjectOp);
  assert.equal(ikRes.results.length, 4);
  assert.ok(ikRes.results[3].frames_baked >= 2);

  // 3. gltf_importer
  const gltfDoc = {
    asset: { version: '2.0' },
    nodes: [{ name: 'root', children: [1] }, { name: 'body', translation: [0, 0.5, 0], mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-0.25, -0.25, -0.25], max: [0.25, 0.25, 0.25], count: 8 }],
  };
  const gltfImp = await runPluginAction('gltf_importer', 'import_gltf', { name: 'box_prop', gltf: gltfDoc }, ['gltf_importer']);
  assert.equal(gltfImp.result.bones_imported, 2);
  assert.equal(gltfImp.result.cubes_imported, 1);

  // 4. gltf_to_minecraft
  const sampleObj = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n';
  const g2mObj = await runPluginAction('gltf_to_minecraft', 'obj_to_cubes', { obj: sampleObj, voxel_size: 4 }, ['gltf_to_minecraft']);
  assert.ok(g2mObj.result.cubes_created > 0);
  const g2mRemap = await runPluginAction('gltf_to_minecraft', 'remap_texture_uvs', { project: g2mObj.result.project, new_width: 128, new_height: 128 }, ['gltf_to_minecraft']);
  assert.equal(g2mRemap.result.project.texture_width, 128);

  // 5. meshy (must reject < 1.21.0 and succeed >= 1.21.0)
  await assert.rejects(() => runPluginAction('meshy', 'export_poly_mesh', { project: g2mObj.result.project, target_version: '1.16.0' }, ['meshy']));
  const meshyOut = await runPluginAction('meshy', 'obj_to_poly_mesh', { obj: sampleObj, target_version: '1.21.0' }, ['meshy']);
  assert.equal(meshyOut.result.geo.format_version, '1.21.0');
  assert.ok(meshyOut.result.geo['minecraft:geometry'][0].bones[0].poly_mesh.polys.length > 0);

  // 6-8. shape_generator, repeat_it, true_mirror
  const geoProj = createCreatureTemplate('quadruped', 'geo_plugins');
  const geoRes = await applyOpsWithPlugins(geoProj, [
    { type: 'add_extra_shape', shape: 'sphere', name: 'orb', radius: 3, layers: 5 },
    { type: 'add_extra_shape', shape: 'torus', name: 'ring', radius: 4, segments: 8 },
    { type: 'add_extra_shape', shape: 'cone', name: 'hat', radius: 3, height: 6, layers: 4 },
    { type: 'add_extra_shape', shape: 'stairs', name: 'st', steps: 3 },
    { type: 'add_extra_shape', shape: 'prism', name: 'pr', sides: 6 },
    { type: 'add_extra_shape', shape: 'spiral', name: 'sp', segments: 8 },
    { type: 'repeat_it', target: 'orb_layer_0', mode: 'linear', count: 2, offset: [4, 0, 0] },
    { type: 'true_mirror', targets: ['orb_layer_0'], axis: 'x', plane: 0 },
    { type: 'create_outline', targets: ['orb_layer_0'], thickness: 0.25 },
    { type: 'batch_rename', target_type: 'cubes', prefix: 'p_' },
    { type: 'resolve_duplicates', target_type: 'all' },
    { type: 'simplify_cubes', tolerance: 0.001 },
    { type: 'add_text_cubes', text: 'HI', cell_size: 1, thickness: 1 },
    { type: 'scale_uv_space', factor: 0.5 },
  ], ['shape_generator', 'repeat_it', 'true_mirror', 'outline_creator', 'batch_group_rename', 'simplify', 'mc_text_generator', 'texture_downscaler'], applyProjectOp);
  assert.equal(geoRes.results.length, 14);
  assert.equal(geoProj.texture_width, 32);

  // 9-12. paint plugins: palette_swap, baked_ambient_occlusion, noise_composite, brush_extras
  const paintProj = createCreatureTemplate('quadruped', 'paint_plugins');
  const baseTex = createTexture(64, 64, [60, 140, 220, 255]);
  const paintOut = await runPaintWithPlugins(paintProj, [
    { type: 'multi_gradient', stops: ['#224488', '#88ccff'], axis: 'vertical' },
    { type: 'noise_composite', mode: 'fbm', amount: 0.15, seed: 9 },
    { type: 'bake_ao', strength: 0.35, radius: 3 },
    { type: 'palette_swap', hue_shift: 90 },
    { type: 'clone_brush', sx: 4, sy: 4, dx: 20, dy: 20, radius: 3 },
    { type: 'smudge_brush', x0: 4, y0: 4, x1: 12, y1: 12, radius: 2 },
    { type: 'scatter_brush', color: '#ffaa00', radius: 5, count: 16, seed: 5 },
  ], baseTex, ['noise_composite', 'baked_ambient_occlusion', 'palette_swap', 'brush_extras'], { createTexture, applyPaintOp, encodePNG });
  assert.equal(paintOut.results.length, 7);
  assert.ok(paintOut.png.length > 50);

  // 13. palette_swap analyze_palette + texture_downscaler downscale_texture + mc_text_generator render_text_png + asset_browser
  const b64 = paintOut.png.toString('base64');
  const pal = await runPluginAction('palette_swap', 'analyze_palette', { texture_base64: b64 }, ['palette_swap']);
  assert.ok(pal.result.opaque_pixels > 0);
  const down = await runPluginAction('texture_downscaler', 'downscale_texture', { texture_base64: b64, factor: 2, method: 'box' }, ['texture_downscaler']);
  assert.deepEqual(down.result.new_size, [32, 32]);
  assert.equal(decodePNG(Buffer.from(down.result.texture_base64, 'base64')).width, 32);
  const txt = await runPluginAction('mc_text_generator', 'render_text_png', { text: 'OK' }, ['mc_text_generator']);
  assert.ok(txt.result.bytes > 20);
  const assets = await runPluginAction('asset_browser', 'search_assets', { dir: 'examples', type: 'geo' }, ['asset_browser'], { workspaceRoot: REPO_ROOT });
  assert.ok(assets.result.matches >= 1);
  const hb = await runPluginAction('hitbox_guard', 'check_bounds', { project: paintProj }, ['hitbox_guard']);
  assert.equal(hb.result.preview_only, true);
});
