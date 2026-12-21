import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseJSONWithComments } from '../src/core/json-safe.js';
import { compileBedrockGeometry, listGeometries, parseBedrockGeometry } from '../src/core/codecs/bedrock.js';
import { isClientEntity, parseClientEntity, validateClientEntityLinks } from '../src/core/codecs/client-entity.js';
import { parseBedrockAnimations, compileBedrockAnimations, sampleAnimationStack } from '../src/core/codecs/animation.js';
import { parseAnimationControllers, compileAnimationControllers } from '../src/core/codecs/animation-controller.js';
import { buildBedrockPackArtifacts } from '../src/core/ops.js';
import { indexResourcePack } from '../src/core/rp-index.js';
import { renderProjectPNG } from '../src/core/renderer.js';
import { validateProject } from '../src/core/validator.js';
import { encodePNG } from '../src/core/png.js';

test('interop: realistic multi-file Bedrock add-on RP fixture (JSONC, BOM, multi-geo, bindings, per-face UV rotation, effects, controllers) round-trips to paired RP+BP and renders PNG', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bb-addon-interop-'));
  try {
    for (const dir of [
      'models/entity',
      'animations',
      'animation_controllers',
      'entity',
      'render_controllers',
      'textures/entity',
    ]) {
      mkdirSync(join(tmp, dir), { recursive: true });
    }

    // Community add-on-style multi-geometry JSONC file with BOM, comments, trailing commas,
    // X-flipped mirrored limbs, item binding, seat locator, and rotated per-face UVs.
    const geoJsonc = `\uFEFF{
      // Synthetic community-style Bedrock add-on geometry fixture (MIT clean-room)
      "format_version": "1.21.0",
      "minecraft:geometry": [
        {
          "description": {
            "identifier": "geometry.moss_strider",
            "texture_width": 64,
            "texture_height": 64,
            "visible_bounds_width": 3,
            "visible_bounds_height": 3,
            "visible_bounds_offset": [0, 1.5, 0],
          },
          "bones": [
            { "name": "root", "pivot": [0, 0, 0] },
            {
              "name": "body",
              "parent": "root",
              "pivot": [0, 12, 0],
              "locators": { "seat": [0, 18, 0] },
              "cubes": [
                {
                  "origin": [-5, 10, -4],
                  "size": [10, 8, 8],
                  "uv": {
                    "north": { "uv": [0, 0], "uv_size": [10, 8] },
                    "south": { "uv": [10, 0], "uv_size": [10, 8], "uv_rotation": 90 },
                    "east": { "uv": [20, 0], "uv_size": [8, 8] },
                    "west": { "uv": [28, 0], "uv_size": [8, 8] },
                    "up": { "uv": [10, 8], "uv_size": [-10, -8] },
                    "down": { "uv": [20, 8], "uv_size": [-10, -8] },
                  },
                },
              ],
            },
            {
              "name": "rightArm",
              "parent": "body",
              "pivot": [-6, 16, 0],
              "cubes": [{ "origin": [-8, 8, -2], "size": [3, 8, 4], "uv": [0, 16] }],
            },
            {
              "name": "rightItem",
              "parent": "rightArm",
              "pivot": [-7, 9, 0],
              "binding": "q.item_slot_to_bone_name(c.item_slot)",
            },
            {
              "name": "leftArm",
              "parent": "body",
              "pivot": [6, 16, 0],
              "mirror": true,
              "cubes": [{ "origin": [5, 8, -2], "size": [3, 8, 4], "uv": [0, 16] }],
            },
          ],
        },
        {
          "description": { "identifier": "geometry.moss_strider_baby", "texture_width": 32, "texture_height": 32 },
          "bones": [{ "name": "body", "pivot": [0, 4, 0], "cubes": [{ "origin": [-3, 0, -3], "size": [6, 6, 6], "uv": [0, 0] }] }],
        },
      ],
    }`;

    const animJsonc = `// Add-on animations with effects, step holds, and Molang
    {
      "format_version": "1.8.0",
      "animations": {
        "animation.moss_strider.idle": {
          "loop": true,
          "animation_length": 2.0,
          "bones": {
            "body": { "position": [0, "math.sin(q.anim_time * 180) * 0.5", 0] },
          },
          "particle_effects": { "0.0": { "effect": "spores", "locator": "seat" } },
        },
        "animation.moss_strider.stride": {
          "loop": true,
          "animation_length": 1.0,
          "bones": {
            "rightArm": {
              "rotation": {
                "0.0": { "post": [15, 0, 0], "lerp_mode": "linear" },
                "0.5": { "post": [-15, 0, 0], "lerp_mode": "catmullrom" },
                "1.0": [15, 0, 0],
              },
            },
          },
          "sound_effects": { "0.5": { "effect": "step" } },
        },
      },
    }`;

    const ctrlJson = {
      format_version: '1.10.0',
      animation_controllers: {
        'controller.animation.moss_strider.move': {
          initial_state: 'idle',
          states: {
            idle: { animations: ['idle'], transitions: [{ moving: 'q.modified_move_speed > 0.05' }] },
            moving: { animations: ['stride'], transitions: [{ idle: 'q.modified_move_speed <= 0.05' }], blend_transition: 0.2 },
          },
        },
      },
    };

    const ceJson = {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'demo:moss_strider',
          materials: { default: 'entity_alphatest' },
          geometry: { default: 'geometry.moss_strider' },
          textures: { default: 'textures/entity/moss_strider' },
          animations: {
            idle: 'animation.moss_strider.idle',
            stride: 'animation.moss_strider.stride',
            ctrl_move: 'controller.animation.moss_strider.move',
          },
          scripts: { animate: ['ctrl_move'], pre_animation: ['v.stride_speed = q.modified_move_speed;'] },
          render_controllers: ['controller.render.moss_strider'],
        },
      },
    };

    const rcJson = {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.moss_strider': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    };

    const texRgba = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i++) {
      texRgba[i * 4] = 56; texRgba[i * 4 + 1] = 128; texRgba[i * 4 + 2] = 74; texRgba[i * 4 + 3] = 255;
    }
    const texPng = encodePNG(64, 64, texRgba);

    writeFileSync(join(tmp, 'models/entity/moss_strider.geo.json'), geoJsonc);
    writeFileSync(join(tmp, 'animations/moss_strider.animation.json'), animJsonc);
    writeFileSync(join(tmp, 'animation_controllers/moss_strider.animation_controller.json'), JSON.stringify(ctrlJson, null, 2));
    writeFileSync(join(tmp, 'entity/moss_strider.entity.json'), JSON.stringify(ceJson, null, 2));
    writeFileSync(join(tmp, 'render_controllers/moss_strider.render_controllers.json'), JSON.stringify(rcJson, null, 2));
    writeFileSync(join(tmp, 'textures/entity/moss_strider.png'), texPng);

    // 1. Index the whole pack deterministically with zero warnings
    const idx = indexResourcePack(tmp, { includeLinks: true });
    assert.equal(idx.warnings.length, 0);
    assert.equal(idx.counts.geometries, 2);
    assert.equal(idx.counts.animations, 2);
    assert.equal(idx.counts.controllers, 1);
    assert.equal(idx.counts.entities, 1);
    assert.equal(idx.counts.render_controllers, 1);
    assert.equal(idx.counts.textures, 1);

    // 2. Parse, validate links, and round-trip geometry + animations + controllers
    const rawGeo = parseJSONWithComments(readFileSync(join(tmp, 'models/entity/moss_strider.geo.json'), 'utf8'));
    assert.equal(listGeometries(rawGeo).length, 2);
    const project = parseBedrockGeometry(rawGeo, { identifier: 'geometry.moss_strider' });
    project.animations = parseBedrockAnimations(parseJSONWithComments(readFileSync(join(tmp, 'animations/moss_strider.animation.json'), 'utf8')));
    project.animation_controllers = parseAnimationControllers(ctrlJson);

    assert.equal(isClientEntity(ceJson), true);
    const ceDesc = parseClientEntity(ceJson);
    const linkReport = validateClientEntityLinks(ceDesc, {
      geometryIds: idx.geometries.map((g) => g.id),
      animationIds: [...idx.animations.map((a) => a.id), ...idx.controllers.map((c) => c.id)],
      renderControllerIds: idx.render_controllers.map((r) => r.id),
      texturePaths: idx.textures.map((t) => t.path),
    });
    assert.equal(linkReport.issues.filter((i) => i.severity === 'error').length, 0);

    const val = validateProject(project);
    assert.equal(val.valid, true, `unexpected errors: ${JSON.stringify(val.issues)}`);

    // Round-trip preserves rotated per-face UV and item binding
    const recompiledGeo = compileBedrockGeometry(project);
    const reBody = recompiledGeo['minecraft:geometry'][0].bones.find((b) => b.name === 'body');
    assert.equal(reBody.cubes[0].uv.south.uv_rotation, 90);
    assert.equal(recompiledGeo['minecraft:geometry'][0].bones.find((b) => b.name === 'rightItem').binding, 'q.item_slot_to_bone_name(c.item_slot)');
    assert.ok(compileBedrockAnimations(project.animations).animations['animation.moss_strider.stride'].sound_effects['0.5']);
    assert.ok(compileAnimationControllers(project.animation_controllers).animation_controllers['controller.animation.moss_strider.move'].states.moving);

    // 3. Export paired RP + Behavior Pack skeleton and verify rideable seat + RP UUID dependency link
    const bundle = buildBedrockPackArtifacts(project, {
      name: 'moss_strider',
      entityIdentifier: 'demo:moss_strider',
      texturePng: texPng,
      includeBehaviorPack: true,
      includeExports: false,
      includeTurnaround: false,
      health: 26,
    });
    const rpMan = JSON.parse(bundle['manifest.json']);
    const bpMan = JSON.parse(bundle['behavior_pack/manifest.json']);
    const bpEnt = JSON.parse(bundle['behavior_pack/entities/moss_strider.json']);
    assert.equal(bpMan.dependencies[0].uuid, rpMan.header.uuid);
    assert.equal(bpEnt['minecraft:entity'].components['minecraft:health'].max, 26);
    assert.ok(bpEnt['minecraft:entity'].components['minecraft:rideable'], 'seat locator must auto-wire minecraft:rideable');

    // 4. Sample animation stack + render textured PNG preview cleanly
    const sampled = sampleAnimationStack(
      project.animations.map((a) => ({ animation: a, weight: 1 })),
      0.25,
      { query: { anim_time: 0.25, modified_move_speed: 0.4 } },
    );
    const rendered = renderProjectPNG(project, {
      width: 192,
      height: 192,
      mode: 'textured',
      texture: { width: 64, height: 64, rgba: texRgba },
      pose: sampled.pose,
      showBounds: true,
      showPivots: true,
    });
    assert.ok(rendered.triangles > 0 && rendered.png.length > 500);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
