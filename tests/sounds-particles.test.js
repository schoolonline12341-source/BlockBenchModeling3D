import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { buildMobPack, createMobProject } from '../src/core/mob-project.js';
import { buildPlaceholderWAV, isSilentWAVBuffer, isValidAudioBuffer } from '../src/core/rp-assets.js';
import { validateFullPack } from '../src/core/pack-validator.js';
import { encodePNG } from '../src/core/png.js';
import { createBedrockServer } from '../src/server/http-server.js';
import { createCreatureTemplate } from '../src/core/creature-templates.js';

function makeMinimalOgg() {
  // Valid OggS capture pattern + minimal header bytes
  return Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.from([0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4])]);
}

function makeTinyPng(r = 255, g = 128, b = 32, a = 255) {
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return encodePNG(4, 4, rgba);
}

test('Part 1: default mob build emits ZERO sound or particle files and ZERO placeholders', () => {
  const mob = createMobProject({ name: 'quiet_fox', template: 'quadruped' });
  const built = buildMobPack(mob, { runtimeOnly: true });
  assert.equal(built.validation.valid, true, JSON.stringify(built.validation.issues));
  assert.deepEqual(built.placeholder_assets, []);
  const keys = Object.keys(built.artifacts);
  assert.ok(!keys.includes('sounds.json'));
  assert.ok(!keys.includes('sounds/sound_definitions.json'));
  assert.ok(!keys.some((k) => k.endsWith('.wav') || k.endsWith('.ogg')));
  assert.ok(!keys.some((k) => k.startsWith('particles/')));
  assert.ok(!keys.some((k) => k.startsWith('textures/particle/')));
  const ce = JSON.parse(built.artifacts['entity/quiet_fox.entity.json'])['minecraft:client_entity'].description;
  assert.equal(ce.sound_effects, undefined);
  assert.equal(ce.particle_effects, undefined);
});

test('Part 1: legacy sounds: true and sounds: "definitions" emit definitions ONLY; validator flags missing audio error', () => {
  for (const setting of [true, 'definitions']) {
    const mob = createMobProject({
      name: 'def_fox',
      template: 'quadruped',
      rpAssets: { sounds: setting, particles: [], materials: true, lang: true, icon: true, spawnEggTexture: true },
    });
    const built = buildMobPack(mob, { runtimeOnly: true });
    assert.ok(built.artifacts['sounds.json']);
    assert.ok(built.artifacts['sounds/sound_definitions.json']);
    assert.ok(!Object.keys(built.artifacts).some((k) => k.endsWith('.wav') || k.endsWith('.ogg')));
    assert.deepEqual(built.placeholder_assets, []);
    assert.equal(built.validation.valid, false);
    const missing = built.validation.issues.filter((i) => i.check === 'missing_sound_file');
    assert.ok(missing.length >= 1, 'expected missing_sound_file errors');
    assert.equal(missing[0].severity, 'error');
    assert.ok(missing[0].fix, 'expected fix hint');
  }
});

test('Part 1: user WAV/OGG audio copied verbatim; bad header & missing file throw structured errors', () => {
  const ws = mkdtempSync(join(tmpdir(), 'bb-snd-'));
  try {
    const audibleWav = buildPlaceholderWAV({ durationSec: 0.05, freqHz: 440 });
    const ogg = makeMinimalOgg();
    const bad = Buffer.from('NOT_AUDIO_DATA_AT_ALL');
    writeFileSync(join(ws, 'ambient.wav'), audibleWav);
    writeFileSync(join(ws, 'hurt.ogg'), ogg);
    writeFileSync(join(ws, 'bad.wav'), bad);

    assert.equal(isValidAudioBuffer(audibleWav, '.wav'), true);
    assert.equal(isValidAudioBuffer(ogg, '.ogg'), true);
    assert.equal(isValidAudioBuffer(bad, '.wav'), false);
    assert.equal(isSilentWAVBuffer(audibleWav), false);
    assert.equal(isSilentWAVBuffer(buildPlaceholderWAV({ durationSec: 0.05, freqHz: 0 })), true);

    const mob = createMobProject({
      name: 'audio_fox',
      template: 'quadruped',
      rpAssets: {
        sounds: [
          { event: 'ambient', file: 'ambient.wav' },
          { event: 'hurt', file: 'hurt.ogg' },
        ],
        particles: [],
      },
    });
    const built = buildMobPack(mob, { runtimeOnly: true, workspaceRoot: ws });
    assert.equal(built.validation.valid, true, JSON.stringify(built.validation.issues));
    assert.deepEqual(built.placeholder_assets, []);
    assert.deepEqual(built.artifacts['sounds/mob/audio_fox/ambient.wav'], audibleWav);
    assert.deepEqual(built.artifacts['sounds/mob/audio_fox/hurt.ogg'], ogg);
    assert.equal(built.validation.issues.filter((i) => i.check === 'placeholder_sound').length, 0);
    const ce = JSON.parse(built.artifacts['entity/audio_fox.entity.json'])['minecraft:client_entity'].description;
    assert.equal(ce.sound_effects.ambient, 'mob.audio_fox.ambient');
    assert.equal(ce.sound_effects.hurt, 'mob.audio_fox.hurt');

    // Corrupt header
    const badMob = createMobProject({
      name: 'bad_fox',
      template: 'quadruped',
      rpAssets: { sounds: [{ event: 'ambient', file: 'bad.wav' }], particles: [] },
    });
    assert.throws(() => buildMobPack(badMob, { runtimeOnly: true, workspaceRoot: ws }), (e) => e.code === 'invalid_audio_file' && Boolean(e.fix));

    // Missing audio path
    const missMob = createMobProject({
      name: 'miss_fox',
      template: 'quadruped',
      rpAssets: { sounds: [{ event: 'ambient', file: 'does_not_exist.wav' }], particles: [] },
    });
    assert.throws(() => buildMobPack(missMob, { runtimeOnly: true, workspaceRoot: ws }), (e) => e.code === 'missing_sound_file' && Boolean(e.fix));

    // Unapproved silent WAV triggers warning
    const silentWav = buildPlaceholderWAV({ durationSec: 0.05, freqHz: 0 });
    const unapproved = { ...built.artifacts, 'sounds/mob/audio_fox/ambient.wav': silentWav };
    const warnCheck = validateFullPack(unapproved, { allowPlaceholderSounds: false });
    assert.ok(warnCheck.issues.some((i) => i.check === 'placeholder_sound' && i.severity === 'warning'));
    const approvedCheck = validateFullPack(unapproved, { allowPlaceholderSounds: true });
    assert.ok(!approvedCheck.issues.some((i) => i.check === 'placeholder_sound'));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('Part 1: particles require texture unless placeholder_particles: true; custom .particle.json copied verbatim', () => {
  const ws = mkdtempSync(join(tmpdir(), 'bb-part-'));
  try {
    const sprite = makeTinyPng(100, 220, 255, 255);
    writeFileSync(join(ws, 'spark.png'), sprite);
    const customParticle = JSON.stringify({
      format_version: '1.10.0',
      particle_effect: {
        description: {
          identifier: 'vendor:custom_flare',
          basic_render_parameters: {
            material: 'particles_alpha',
            texture: 'textures/particle/vendor_flare',
          },
        },
        components: { 'minecraft:emitter_lifetime_once': { active_time: 1 } },
      },
    }, null, 2) + '\n';
    writeFileSync(join(ws, 'flare.particle.json'), customParticle);

    // Spec without texture throws particle_texture_required
    const noTexMob = createMobProject({
      name: 'p_fail',
      template: 'quadruped',
      rpAssets: { sounds: false, particles: [{ effect: 'spores', color: '#80e070' }] },
    });
    assert.throws(() => buildMobPack(noTexMob, { runtimeOnly: true, workspaceRoot: ws }), (e) => e.code === 'particle_texture_required' && Boolean(e.fix));

    // Spec WITH user texture copies verbatim, zero placeholders
    const texMob = createMobProject({
      name: 'p_ok',
      template: 'quadruped',
      rpAssets: { sounds: false, particles: [{ effect: 'spark', texture: 'spark.png' }] },
    });
    const okBuilt = buildMobPack(texMob, { runtimeOnly: true, workspaceRoot: ws });
    assert.equal(okBuilt.validation.valid, true, JSON.stringify(okBuilt.validation.issues));
    assert.deepEqual(okBuilt.placeholder_assets, []);
    assert.deepEqual(okBuilt.artifacts['textures/particle/p_ok_spark.png'], sprite);

    // Custom .particle.json copied byte-for-byte verbatim with optional user texture
    const customMob = createMobProject({
      name: 'p_custom',
      template: 'quadruped',
      rpAssets: { sounds: false, particles: [{ file: 'flare.particle.json', texture: 'spark.png', alias: 'flare' }] },
    });
    const cBuilt = buildMobPack(customMob, { runtimeOnly: true, workspaceRoot: ws });
    assert.equal(cBuilt.validation.valid, true, JSON.stringify(cBuilt.validation.issues));
    assert.deepEqual(cBuilt.placeholder_assets, []);
    assert.equal(Buffer.from(cBuilt.artifacts['particles/p_custom_custom_flare.particle.json']).toString('utf8'), customParticle);
    assert.deepEqual(cBuilt.artifacts['textures/particle/vendor_flare.png'], sprite);
    const ce = JSON.parse(cBuilt.artifacts['entity/p_custom.entity.json'])['minecraft:client_entity'].description;
    assert.equal(ce.particle_effects.flare, 'vendor:custom_flare');

    // Custom particle missing its declared texture fails pack validation with missing_particle_texture error
    const noTexCustom = createMobProject({
      name: 'p_miss',
      template: 'quadruped',
      rpAssets: { sounds: false, particles: [{ file: 'flare.particle.json', alias: 'flare' }] },
    });
    const mBuilt = buildMobPack(noTexCustom, { runtimeOnly: true, workspaceRoot: ws });
    assert.equal(mBuilt.validation.valid, false);
    assert.ok(mBuilt.validation.issues.some((i) => i.check === 'missing_particle_texture' && i.severity === 'error'));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('Part 1: CLI, HTTP API, and MCP enforce request-only placeholders & report placeholder_assets', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'bb-sp-surf-'));
  const srv = createBedrockServer({ host: '127.0.0.1', port: 0, workspace: ws, unsafeNoAuth: true });
  try {
    const model = createCreatureTemplate('quadruped', 'surf_fox');
    const modelPath = join(ws, 'fox.geo.json');
    writeFileSync(modelPath, JSON.stringify({ format_version: '1.12.0', 'minecraft:geometry': [{ description: { identifier: 'geometry.surf_fox', texture_width: 64, texture_height: 64 }, bones: [{ name: 'body', pivot: [0, 8, 0], cubes: [{ origin: [-3, 6, -4], size: [6, 6, 8], uv: [0, 0] }] }] }] }));
    const cfgPath = join(ws, 'mob.json');
    writeFileSync(cfgPath, JSON.stringify({ name: 'surf_fox', template: 'quadruped', rpAssets: { sounds: 'definitions', particles: [] } }));

    // CLI without --allow-placeholder-sounds fails validation (missing audio error)
    const cliFail = spawnSync(process.execPath, ['bin/bedrock-bb.js', 'mob-build', cfgPath], { encoding: 'utf8' });
    assert.equal(cliFail.status, 1);
    const failJson = JSON.parse(cliFail.stdout);
    assert.deepEqual(failJson.placeholder_assets, []);
    assert.ok(failJson.validation.issues.some((i) => i.check === 'missing_sound_file'));

    // CLI WITH --allow-placeholder-sounds succeeds and reports placeholder_assets
    const cliOk = spawnSync(process.execPath, ['bin/bedrock-bb.js', 'mob-build', cfgPath, '--allow-placeholder-sounds'], { encoding: 'utf8' });
    assert.equal(cliOk.status, 0, cliOk.stderr);
    const okJson = JSON.parse(cliOk.stdout);
    assert.deepEqual(okJson.placeholder_assets, ['sounds']);

    // HTTP POST /api/export-pack
    const { port } = await srv.listen();
    const res = await fetch(`http://127.0.0.1:${port}/api/export-pack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, out_dir: 'http_pack', include_assets: true, include_behavior_pack: true, sounds: 'definitions', placeholder_sounds: true }),
    });
    assert.equal(res.status, 200);
    const httpJson = await res.json();
    assert.deepEqual(httpJson.placeholder_assets, ['sounds']);
    assert.equal(httpJson.validation.valid, true);

    // MCP bedrock_export_pack via real stdio JSON-RPC
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'bedrock_export_pack',
          arguments: {
            model: JSON.parse(readFileSync(modelPath, 'utf8')),
            out_dir: 'mcp_pack',
            include_assets: true,
            include_behavior_pack: true,
            sounds: false,
            particles: [],
          },
        },
      }),
    ].join('\n') + '\n';
    const mcpProc = spawnSync(process.execPath, ['bin/bedrock-bb.js', 'mcp', '--workspace', ws], { input: rpcInput, encoding: 'utf8' });
    assert.equal(mcpProc.status, 0, mcpProc.stderr);
    const mcpLines = mcpProc.stdout.trim().split('\n').map((l) => JSON.parse(l));
    const mcpRes = mcpLines.find((m) => m.id === 2).result;
    const mcpJson = JSON.parse(mcpRes.content[0].text);
    assert.deepEqual(mcpJson.placeholder_assets, []);
    assert.equal(mcpJson.validation.valid, true);
    assert.ok(!mcpJson.files.some((f) => f.path.includes('sound_definitions')));
  } finally {
    await srv.close();
    rmSync(ws, { recursive: true, force: true });
  }
});
