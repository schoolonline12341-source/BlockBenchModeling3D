import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseAnyBedrockJSON } from '../src/core/ops.js';
import { decodePNG, encodePNG } from '../src/core/png.js';
import { renderContactSheetPNG, renderProjectPNG } from '../src/core/renderer.js';
import { detectBlender, renderProjectWithBlender } from '../src/core/blender-render.js';
import { createProject } from '../src/core/model.js';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const LEGACY_GUARDIAN_TEXTURED = '007ad22481c051ccd3d18afd54870c92a89d957b38948b8c23b5ad9a28d8c1e3';
const LEGACY_GUARDIAN_SHADED = '4a0b0929d9e7988c94b0f6245f6440c3c922c5c2ccddaaca69ec59911b5ca744';
const LEGACY_DRAGON_TEXTURED = '7ca5278c33a3411fc92841fc6d1cee0bc367ed4d685d23640b2f9cc15d40c978';

test('Part 2A: legacy software renders reproduce exact pre-upgrade SHA-256 hashes', () => {
  const bot = parseAnyBedrockJSON(JSON.parse(readFileSync('examples/guardian_bot.geo.json', 'utf8')));
  const dragon = parseAnyBedrockJSON(JSON.parse(readFileSync('tests/fixtures/aegis_dragonling.geo.json', 'utf8')));
  const dragonTex = decodePNG(readFileSync('tests/fixtures/aegis_dragonling.png'));

  const rBotTex = renderProjectPNG(bot, { width: 512, height: 512, view: 'iso', mode: 'textured', texture_filter: 'nearest', perspective_correct: true, ssaa: 1 });
  assert.equal(sha256(rBotTex.png), LEGACY_GUARDIAN_TEXTURED);
  assert.equal(rBotTex.render_engine, 'software');
  assert.equal(rBotTex.engine, 'node');
  assert.equal(rBotTex.ssaa, 1);
  assert.equal(rBotTex.texture_filter, 'nearest');
  assert.equal(rBotTex.perspective_correct, true);
  assert.ok(typeof rBotTex.duration_ms === 'number');

  const rBotShaded = renderProjectPNG(bot, { width: 512, height: 512, view: 'iso', mode: 'shaded', ssaa: 1 });
  assert.equal(sha256(rBotShaded.png), LEGACY_GUARDIAN_SHADED);

  const rDragonTex = renderProjectPNG(dragon, { width: 512, height: 512, view: 'iso', mode: 'textured', texture: dragonTex, texture_filter: 'nearest', perspective_correct: true, ssaa: 1 });
  assert.equal(sha256(rDragonTex.png), LEGACY_DRAGON_TEXTURED);
});

test('Part 2A: bilinear vs nearest, perspective_correct vs affine, SSAA 2x/4x, lit mode + src-over alpha blending', () => {
  const dragon = parseAnyBedrockJSON(JSON.parse(readFileSync('tests/fixtures/aegis_dragonling.geo.json', 'utf8')));
  const dragonTex = decodePNG(readFileSync('tests/fixtures/aegis_dragonling.png'));

  // Bilinear default in textured/lit differs from nearest
  const near = renderProjectPNG(dragon, { width: 256, height: 256, mode: 'textured', texture: dragonTex, texture_filter: 'nearest' });
  const bilin = renderProjectPNG(dragon, { width: 256, height: 256, mode: 'textured', texture: dragonTex });
  assert.equal(bilin.texture_filter, 'bilinear');
  assert.notEqual(sha256(near.png), sha256(bilin.png));

  // Debug modes force nearest even if bilinear requested
  const norm = renderProjectPNG(dragon, { width: 128, height: 128, mode: 'normals', texture_filter: 'bilinear' });
  assert.equal(norm.texture_filter, 'nearest');
  const uv = renderProjectPNG(dragon, { width: 128, height: 128, mode: 'uv_heatmap', texture_filter: 'bilinear' });
  assert.equal(uv.texture_filter, 'nearest');

  // Perspective-correct vs affine differs on strongly foreshortened checkered plane
  const proj = createProject({ identifier: 'skew_test', textureWidth: 16, textureHeight: 16 });
  proj.bones.push({ name: 'root', parent: null, origin: [0, 0, 0], rotation: [0, 0, 0] });
  proj.cubes.push({ name: 'board', bone: 'root', from: [-10, 0, -28], to: [10, 1, 28], origin: [0, 0, 0], rotation: [0, 0, 0], inflate: 0, box_uv: false, mirror_uv: false, export: true, faces: { up: { uv: [0, 0], uv_size: [16, 16], rotation: 0, enabled: true } } });
  const checker = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4;
      const w = ((x >> 1) + (y >> 1)) & 1;
      checker[i] = w ? 240 : 25; checker[i + 1] = w ? 240 : 25; checker[i + 2] = w ? 240 : 25; checker[i + 3] = 255;
    }
  }
  const cTex = { width: 16, height: 16, rgba: checker };
  const pCorr = renderProjectPNG(proj, { width: 256, height: 256, yaw: 180, pitch: 18, mode: 'textured', texture: cTex, texture_filter: 'nearest', perspective_correct: true });
  const affine = renderProjectPNG(proj, { width: 256, height: 256, yaw: 180, pitch: 18, mode: 'textured', texture: cTex, texture_filter: 'nearest', perspective_correct: false });
  assert.equal(pCorr.perspective_correct, true);
  assert.equal(affine.perspective_correct, false);
  assert.notEqual(sha256(pCorr.png), sha256(affine.png));

  // SSAA 2x returns requested dimensions and differs from 1x
  const s1 = renderProjectPNG(dragon, { width: 192, height: 192, mode: 'lit', texture: dragonTex, ssaa: 1 });
  const s2 = renderProjectPNG(dragon, { width: 192, height: 192, mode: 'lit', texture: dragonTex, ssaa: 2, wireframe: true });
  assert.equal(s2.width, 192);
  assert.equal(s2.height, 192);
  assert.equal(s2.ssaa, 2);
  assert.equal(s2.mode, 'lit');
  assert.notEqual(sha256(s1.png), sha256(s2.png));

  // Contact sheet propagates metadata
  const sheet = renderContactSheetPNG(dragon, { cellWidth: 96, cellHeight: 96, mode: 'lit', texture: dragonTex, ssaa: 1 });
  assert.equal(sheet.render_engine, 'software');
  assert.equal(sheet.mode, 'lit');

  // Src-over alpha blending in lit mode (translucent red pane in front of solid blue cube)
  const ap = createProject({ identifier: 'alpha_test', textureWidth: 16, textureHeight: 16 });
  ap.bones.push({ name: 'root', parent: null, origin: [0, 0, 0], rotation: [0, 0, 0] });
  ap.cubes.push({ name: 'back', bone: 'root', from: [-8, 0, -4], to: [8, 16, 0], origin: [0, 0, 0], rotation: [0, 0, 0], inflate: 0, box_uv: false, mirror_uv: false, export: true, faces: { south: { uv: [0, 0], uv_size: [8, 8], rotation: 0, enabled: true } } });
  ap.cubes.push({ name: 'glass', bone: 'root', from: [-8, 0, 2], to: [8, 16, 4], origin: [0, 0, 0], rotation: [0, 0, 0], inflate: 0, box_uv: false, mirror_uv: false, export: true, faces: { south: { uv: [8, 0], uv_size: [8, 8], rotation: 0, enabled: true } } });
  const aRgba = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4;
      if (x < 8) { aRgba[i] = 20; aRgba[i + 1] = 80; aRgba[i + 2] = 250; aRgba[i + 3] = 255; }
      else { aRgba[i] = 250; aRgba[i + 1] = 20; aRgba[i + 2] = 20; aRgba[i + 3] = 128; }
    }
  }
  const litAlpha = renderProjectPNG(ap, { width: 128, height: 128, view: 'back', mode: 'lit', grid: false, texture: { width: 16, height: 16, rgba: aRgba }, texture_filter: 'nearest' });
  const mid = (64 * 128 + 64) * 4;
  assert.ok(litAlpha.rgba[mid] > 40 && litAlpha.rgba[mid + 2] > 40, `expected blended purple pixel, got RGB(${litAlpha.rgba[mid]},${litAlpha.rgba[mid + 1]},${litAlpha.rgba[mid + 2]})`);
});

test('Part 2B: optional Blender tier — missing, fake success, fake failure, fake timeout, CLI engine fields', async () => {
  const bot = parseAnyBedrockJSON(JSON.parse(readFileSync('examples/guardian_bot.geo.json', 'utf8')));
  const ws = mkdtempSync(join(tmpdir(), 'bb-blender-test-'));
  const origEnv = process.env.BEDROCK_BLENDER_BIN;
  const tinyPng = encodePNG(2, 2, new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]));
  const tinyPngPath = join(ws, 'sample.png');
  writeFileSync(tinyPngPath, tinyPng);

  try {
    // 1. Missing binary -> structured blender_not_found
    process.env.BEDROCK_BLENDER_BIN = join(ws, 'nonexistent-blender');
    assert.equal(detectBlender({ force: true }).blender_available, false);
    await assert.rejects(
      () => renderProjectWithBlender(bot, { width: 128, height: 128 }),
      (err) => err.renderError?.error === 'blender_not_found' && Boolean(err.renderError?.fix)
    );

    // 2. CLI engine reports blender fields + honest rust_accelerator_active: false
    const eng = spawnSync(process.execPath, ['bin/bedrock-bb.js', 'engine'], { encoding: 'utf8', env: { ...process.env } });
    assert.equal(eng.status, 0);
    const engJson = JSON.parse(eng.stdout);
    assert.equal(engJson.engine, 'node');
    assert.equal(engJson.rust_accelerator_active, false);
    assert.equal(engJson.blender_available, false);
    assert.ok('blender_path' in engJson && 'blender_version' in engJson);

    // 3. Fake success binary records argv and copies tiny PNG to --output
    const argsLog = join(ws, 'args.json');
    const fakeOk = join(ws, 'fake-blender-ok.js');
    writeFileSync(fakeOk, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('Blender 4.2.1 LTS'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
const outIdx = args.indexOf('--output');
if (outIdx >= 0 && args[outIdx + 1]) fs.copyFileSync(${JSON.stringify(tinyPngPath)}, args[outIdx + 1]);
process.exit(0);
`);
    chmodSync(fakeOk, 0o755);
    process.env.BEDROCK_BLENDER_BIN = fakeOk;
    assert.equal(detectBlender({ force: true }).blender_version, '4.2.1');
    const okRes = await renderProjectWithBlender(bot, { width: 160, height: 120, view: 'front', samples: 16, transparent: true });
    assert.equal(okRes.render_engine, 'blender');
    assert.equal(okRes.blender_version, '4.2.1');
    assert.deepEqual(okRes.png, tinyPng);
    const recorded = JSON.parse(readFileSync(argsLog, 'utf8'));
    assert.ok(recorded.includes('--background') && recorded.includes('--factory-startup'));
    assert.ok(recorded.includes('--samples') && recorded[recorded.indexOf('--samples') + 1] === '16');
    assert.ok(recorded.includes('--transparent') && recorded[recorded.indexOf('--transparent') + 1] === '1');

    // 4. Fake failing binary -> structured blender_failed with stderr tail
    const fakeFail = join(ws, 'fake-blender-fail.js');
    writeFileSync(fakeFail, `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('Blender 4.2.0'); process.exit(0); }
console.error('Boom: Cycles device error');
process.exit(2);
`);
    chmodSync(fakeFail, 0o755);
    process.env.BEDROCK_BLENDER_BIN = fakeFail;
    detectBlender({ force: true });
    await assert.rejects(
      () => renderProjectWithBlender(bot, { width: 128, height: 128 }),
      (err) => err.renderError?.error === 'blender_failed' && err.renderError?.fix.includes('Cycles device error')
    );

    // 5. Fake timeout binary -> killed & structured blender_timeout
    const fakeSlow = join(ws, 'fake-blender-slow.js');
    writeFileSync(fakeSlow, `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('Blender 4.2.0'); process.exit(0); }
setTimeout(() => process.exit(0), 10000);
`);
    chmodSync(fakeSlow, 0o755);
    process.env.BEDROCK_BLENDER_BIN = fakeSlow;
    detectBlender({ force: true });
    await assert.rejects(
      () => renderProjectWithBlender(bot, { width: 128, height: 128, timeoutMs: 1000 }),
      (err) => err.renderError?.error === 'blender_timeout'
    );
  } finally {
    if (origEnv === undefined) delete process.env.BEDROCK_BLENDER_BIN;
    else process.env.BEDROCK_BLENDER_BIN = origEnv;
    detectBlender({ force: true });
    rmSync(ws, { recursive: true, force: true });
  }
});

test('Part 2B: real Blender smoke render (skips gracefully when absent)', {
  skip: !detectBlender({ force: true }).blender_available && 'blender not installed in sandbox',
}, async () => {
  const bot = parseAnyBedrockJSON(JSON.parse(readFileSync('examples/guardian_bot.geo.json', 'utf8')));
  const res = await renderProjectWithBlender(bot, { width: 256, height: 256, samples: 8 });
  assert.equal(res.render_engine, 'blender');
  assert.ok(res.png.length > 500);
});
