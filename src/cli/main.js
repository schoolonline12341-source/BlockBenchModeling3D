/**
 * Headless CLI for bedrock-bb (clean-room Blockbench Bedrock Model Engine).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { cloneProject, calculateVisibleBox, createProject, getProjectSummary } from '../core/model.js';
import { applyTexturePreset } from '../core/texture-presets.js';
import { getCapabilities } from '../core/capabilities.js';
import { compileBedrockGeometry, isModernBedrockGeo, listGeometries } from '../core/codecs/bedrock.js';
import { compileLegacyBedrockGeometry } from '../core/codecs/bedrock-old.js';
import { compileBedrockAnimations, parseBedrockAnimations, resolveAnimationByName, sampleAnimationPose, sampleAnimationStack } from '../core/codecs/animation.js';
import { buildPreviewEnv } from '../core/preview-env.js';
import { compileAnimationControllers } from '../core/codecs/animation-controller.js';
import { isClientEntity, parseClientEntity } from '../core/codecs/client-entity.js';
import { compileVoxelShape } from '../core/codecs/voxel-shape.js';
import { compileBBModel } from '../core/codecs/bbmodel.js';
import { exportGLTF, exportOBJ, exportSTL, generateMTL } from '../core/codecs/exporters.js';
import { evalMolang, validateMolang } from '../core/molang.js';
import {
  applyAnimationOp,
  applyProjectOp,
  attachEmbeddedTexturePNG,
  buildBedrockPackArtifacts,
  createPresetProject,
  diffProjects,
  extractEmbeddedTexturePNG,
  parseAnyBedrockJSON,
  serializeProjectForPath,
} from '../core/ops.js';
import { validateFullPack } from '../core/pack-validator.js';
import { buildMcaddonBuffer } from '../core/zip.js';
import { createCreatureTemplate } from '../core/creature-templates.js';
import { buildMobPack, createMobProject, savePackArtifacts } from '../core/mob-project.js';
import { applyPaintOp, createTexture, describeCubeUVMap, inspectTexture, loadTextureFromFile, parseColor, runPaintPipeline } from '../core/painter.js';
import {
  applyOpsWithPlugins,
  collectPreviewOverlays,
  getPluginCapabilities,
  normalizeEnabledPlugins,
  runPaintWithPlugins,
  runPluginAction,
} from '../core/plugins.js';
import { buildBehaviorPackArtifacts } from '../core/behavior-pack.js';
import { stitchTextures } from '../core/texture-stitch.js';
import { bakeAnimation } from '../core/bake.js';
import { parseVox, voxToProject } from '../core/vox.js';
import { indexResourcePack } from '../core/rp-index.js';
import { decodePNG, encodePNG } from '../core/png.js';
import { parseJSONWithComments } from '../core/json-safe.js';
import { renderContactSheetPNG, renderProjectPNG } from '../core/renderer.js';
import { detectBlender, renderProjectWithBlender } from '../core/blender-render.js';
import { getRustBinaryPath, isRustAcceleratorAvailable } from '../core/rust-bridge.js';
import { generateTemplateTexture, packUVAtlas } from '../core/uv.js';
import { validateProject } from '../core/validator.js';
import { startMcpStdioServer } from '../mcp/server.js';
import { createBedrockServer } from '../server/http-server.js';

const NEG_NUM_RE = /^-\d+(?:\.\d+)?$/;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && (!next.startsWith('-') || NEG_NUM_RE.test(next))) {
          if (flags[key] === undefined) flags[key] = next;
          else if (Array.isArray(flags[key])) flags[key].push(next);
          else flags[key] = [flags[key], next];
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (a === '-o' || a === '-i') {
      flags[a === '-o' ? 'out' : 'in'] = argv[++i];
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function readJsonFile(path) {
  return parseJSONWithComments(readFileSync(resolve(path), 'utf8'));
}

function writeFileEnsureDir(path, content) {
  const abs = resolve(path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function collectOps(flags) {
  const ops = [];
  if (flags['ops-file']) {
    const fileOps = readJsonFile(flags['ops-file']);
    if (Array.isArray(fileOps)) ops.push(...fileOps);
    else if (Array.isArray(fileOps.ops)) ops.push(...fileOps.ops);
    else ops.push(fileOps);
  }
  if (flags.op) {
    const list = Array.isArray(flags.op) ? flags.op : [flags.op];
    for (const item of list) ops.push(JSON.parse(item));
  }
  return ops;
}

function compileProjectByTarget(project, target, opts = {}) {
  if (target === 'bedrock') return compileBedrockGeometry(project);
  if (target === 'bedrock_old') return compileLegacyBedrockGeometry(project);
  if (target === 'voxel_shape') return compileVoxelShape(project);
  if (target === 'bbmodel') return compileBBModel(project);
  if (target === 'animation') return compileBedrockAnimations(project.animations);
  if (target === 'animation_controller') return compileAnimationControllers(project.animation_controllers);
  return compileBedrockGeometry(project);
}

function printHelp() {
  process.stdout.write(`bedrock-bb — Headless Bedrock Model Engine (Clean-room Blockbench recreation)

Usage:
  bedrock-bb capabilities
  bedrock-bb preset <empty|humanoid|block|crate|sword|quadruped|dragon|bird|fish|serpent|spider|small_biped> [--identifier NAME] [-o out.geo.json] (block is for bedrock_block; others are entity bedrock models)
  bedrock-bb create [--preset empty|humanoid|block|crate|sword|quadruped|dragon|bird|fish|serpent|spider|small_biped] [--params JSON] [--texture-preset NAME] [--identifier NAME] [--format bedrock|bedrock_block] [--texture-size WxH] [--ops-file ops.json] [--op '<json>'] [--pack-uv] [--paint-file paint.json --paint-out tex.png] [--dry-run] [-o out.geo.json]
  bedrock-bb info <file.json> [--geometry NAME | --geo-index N]
  bedrock-bb validate <file.json> [--strict] [--json]
  bedrock-bb edit <file.json> [--geometry NAME | --geo-index N] [--ops-file ops.json] [--op '<json>'] [--pack-uv] [--dry-run] [-o out.geo.json]
  bedrock-bb paint <file.json|.bbmodel> [--base tex.png] [--ops-file paint.json] [--op '<json>'] [--embed-into model.bbmodel] -o out.png
  bedrock-bb texture-info <file.json|.bbmodel> [--texture tex.png]
  bedrock-bb pack-uv <file.json|.bbmodel> [--mode box_uv|per_face] [--padding N] [--texture tex.png] [--texture-out out.png] [--no-remap-texture] [-o out.geo.json|out.bbmodel]
  bedrock-bb stitch-textures <in.geo.json|.bbmodel> --manifest stitch.json --out-geo out.geo.json --out-atlas out.png [--out-bbmodel out.bbmodel]
  bedrock-bb bake-animation <in.geo.json|in.animation.json> [--anim-name NAME] [--fps N] [--length SEC] [--name outAnim] -o out.animation.json
  bedrock-bb import-vox <input.vox> [--out-geo out.geo.json] [--texture out.png] [--name geometryId] [--bone root] [--scale N] [--model-index N]
  bedrock-bb index-rp <rp-dir> [--links] [-o manifest.json]
  bedrock-bb texture-template <file.json|.bbmodel> -o sheet.png [--scale N]
  bedrock-bb animate-edit [--in anim.json|model.bbmodel] [--ops-file ops.json] [--op '<json>'] -o out.animation.json|out.bbmodel
  bedrock-bb animate <anim.json|model.bbmodel> [--name NAME | --anim-stack a:1,b:0.5] [--time SEC] [--entity-json entity.json] [--life-sim '{}'] [--env '{}']
  bedrock-bb convert <file.json|.bbmodel> --to <bedrock|bedrock_old|voxel_shape|bbmodel|animation|animation_controller|obj|stl|gltf> [--geometry NAME | --geo-index N] [--texture tex.png] [--pack-uv] [--ascii] [-o out]
  bedrock-bb export-pack <file.json|.bbmodel> --out-dir <dir> [--name NAME] [--texture tex.png] [--with-bp] [--with-assets] [--allow-placeholder-sounds] [--allow-placeholder-particles] [--runtime-only] [--mcaddon out.mcaddon] [--with-test-fn] [--archetype passive|neutral|hostile|mount|boss|flying_mob|aquatic_mob] [--movement walk|fly|swim|climb|jump|amphibious|hover] [--mob-config config.json] [--entity-id ns:name] [--health N] [--speed N] [--egg-base #RRGGBB] [--egg-overlay #RRGGBB] [--no-exports] [--no-turnaround] [--show-locators]
  bedrock-bb export-bp <file.json|.bbmodel> --out-dir <dir> [--name NAME] [--archetype passive|neutral|hostile|mount|boss|flying_mob|aquatic_mob] [--movement walk|fly|swim|climb|jump|amphibious|hover] [--entity-id ns:name] [--health N] [--speed N] [--egg-base #RRGGBB] [--egg-overlay #RRGGBB] [--with-test-fn]
  bedrock-bb validate-pack <dir> [--target-version 1.21.0] [--allow-placeholder-sounds]
  bedrock-bb create-creature <quadruped|dragon|bird|fish|serpent|spider|small_biped> [--identifier NAME] [--params JSON] [--texture-preset NAME] [--texture-out tex.png] -o out.geo.json|.bbmodel
  bedrock-bb mob-build <config.json> [--out-dir <dir>] [--mcaddon out.mcaddon] [--runtime-only] [--allow-placeholder-sounds] [--allow-placeholder-particles]
  bedrock-bb render <file.json> -o preview.png [--texture tex.png] [--view iso|front|back|left|right|top|bottom] [--yaw DEG] [--pitch DEG] [--mode shaded|textured|lit|normals|wireframe|uv_heatmap] [--render-engine software|blender] [--ssaa 1|2|4] [--texture-filter nearest|bilinear] [--no-perspective-correct] [--blender-samples 32] [--transparent] [--blender-timeout 180000] [--size WxH] [--wireframe] [--show-locators] [--show-bounds] [--show-pivots] [--seat-marker x,y,z|locatorName] [--reference-geo ref.geo.json] [--reference-offset x,y,z] [--reference-tint #RRGGBB] [--treadmill-speed N] [--no-grid] [--anim anim.json --anim-name NAME | --anim-stack a:1,b:0.5] [--entity-json entity.json] [--life-sim '{}'] [--env '{}'] [--rp-root dir] [--texture-slot slot] [--time SEC]
  bedrock-bb render-sheet <file.json> -o sheet.png [--texture tex.png] [--views iso,front,right,back] [--anim anim.json --anim-name NAME --frames 6 --duration SEC] [--entity-json entity.json] [--life-sim '{}'] [--env '{}'] [--rp-root dir] [--texture-slot slot] [--seat-marker x,y,z|locatorName] [--reference-geo ref.geo.json] [--reference-offset x,y,z] [--reference-tint #RRGGBB] [--treadmill-speed N] [--cell WxH] [--cols N] [--mode shaded|textured|lit|normals|wireframe|uv_heatmap] [--ssaa 1|2|4] [--texture-filter nearest|bilinear] [--no-perspective-correct] [--wireframe] [--show-locators] [--show-bounds] [--show-pivots] [--no-grid]
  bedrock-bb molang "<expr>" [--env '{"anim_time":0.5}']
  bedrock-bb diff <a.json> <b.json>
  bedrock-bb plugins
  bedrock-bb plugin-run <plugin_id> <action> --plugin <plugin_id> [--input JSON|@file] [--out file]
  bedrock-bb serve [--host 127.0.0.1|0.0.0.0] [--port 8080] [--auth-token TOKEN | --token-file FILE | --generate-token | --unsafe-no-auth] [--allowed-hosts a,b] [--allowed-origins a,b] [--workspace DIR] [--api-only] [--rate-limit N]
  bedrock-bb mcp [--workspace DIR]
  bedrock-bb engine
`);
}

export async function runCLI(argv = process.argv.slice(2)) {
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return 0;
  }

  if (cmd === 'capabilities') {
    process.stdout.write(JSON.stringify(getCapabilities(), null, 2) + '\n');
    return 0;
  }

  if (cmd === 'plugins') {
    process.stdout.write(JSON.stringify({ enabled_by_default: false, available_plugins: getPluginCapabilities() }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'plugin-run') {
    const pluginId = positionals[1];
    const action = positionals[2];
    if (!pluginId || !action) throw new Error('Usage: bedrock-bb plugin-run <plugin_id> <action> --plugin <plugin_id> [--input JSON|@file] [--out file]');
    const rawPlugins = flags.plugin ? (Array.isArray(flags.plugin) ? flags.plugin : [flags.plugin]) : [];
    let input = {};
    if (flags.input) {
      const s = String(flags.input);
      input = s.startsWith('@') ? readJsonFile(s.slice(1)) : parseJSONWithComments(s);
    }
    const out = await runPluginAction(pluginId, action, input, rawPlugins, { workspaceRoot: process.cwd() });
    if (flags.out) writeFileEnsureDir(flags.out, JSON.stringify(out.result, null, 2) + '\n');
    process.stdout.write(JSON.stringify(flags.out ? { saved: flags.out, plugin: out.plugin, action: out.action, kind: out.kind, enabled_plugins: out.enabled_plugins } : out, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'engine') {
    const blender = detectBlender();
    process.stdout.write(JSON.stringify({
      name: 'bedrock-bb',
      version: '1.9.0',
      engine: 'node',
      node: process.version,
      rust_accelerator_active: false,
      rust_binary_present: isRustAcceleratorAvailable(),
      rust_binary: getRustBinaryPath(),
      ...blender,
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'preset') {
    const preset = positionals[1] || 'humanoid';
    const project = createPresetProject(preset, flags.identifier || null);
    const geo = compileBedrockGeometry(project);
    const json = JSON.stringify(geo, null, 2) + '\n';
    if (flags.out) {
      writeFileEnsureDir(flags.out, json);
      process.stdout.write(JSON.stringify({ saved: flags.out, summary: getProjectSummary(project) }, null, 2) + '\n');
    } else {
      process.stdout.write(json);
    }
    return 0;
  }

  if (cmd === 'create') {
    let project;
    const params = flags.params ? JSON.parse(String(flags.params)) : {};
    if (flags.preset) {
      project = createPresetProject(String(flags.preset), flags.identifier || null, params);
    } else {
      let tw = 64, th = 64;
      if (typeof flags['texture-size'] === 'string' && flags['texture-size'].includes('x')) {
        const [w, h] = flags['texture-size'].split('x').map(Number);
        if (w > 0 && h > 0) { tw = w; th = h; }
      }
      project = createProject({
        format: flags.format || 'bedrock',
        identifier: flags.identifier || 'custom_model',
        texture_width: tw,
        texture_height: th,
        box_uv: flags['per-face'] ? false : (flags.format !== 'bedrock_block'),
      });
    }
    if (flags.format) project.format = flags.format;
    if (flags.identifier) project.identifier = String(flags.identifier).replace(/^geometry\./, '');
    const ops = collectOps(flags);
    const results = ops.map((op) => applyProjectOp(project, op));
    let atlas = null;
    if (flags['pack-uv']) atlas = packUVAtlas(project);
    let paintSummary = null;
    if (flags['paint-file']) {
      const pOps = readJsonFile(flags['paint-file']);
      const painted = runPaintPipeline(project, Array.isArray(pOps) ? pOps : (pOps.ops || [pOps]));
      attachEmbeddedTexturePNG(project, painted.png, `${project.identifier}.png`);
      if (flags['paint-out']) {
        writeFileEnsureDir(flags['paint-out'], painted.png);
      }
      paintSummary = { saved: flags['paint-out'] || 'embedded', ...inspectTexture(painted.texture, project) };
    }
    if (flags['texture-preset']) {
      const paintedPreset = applyTexturePreset(project, { preset: String(flags['texture-preset']) });
      attachEmbeddedTexturePNG(project, paintedPreset.png, `${project.identifier}.png`);
      if (flags['paint-out']) writeFileEnsureDir(flags['paint-out'], paintedPreset.png);
      paintSummary = { saved: flags['paint-out'] || 'embedded', preset: paintedPreset.preset, ops_applied: paintedPreset.ops_applied, zones_painted: paintedPreset.zones_painted };
    }
    const compiled = serializeProjectForPath(project, flags.out || '');
    const report = validateProject(project);
    if (flags['dry-run']) {
      process.stdout.write(JSON.stringify({
        dry_run: true,
        ops_applied: results.length,
        atlas,
        paint: paintSummary,
        summary: getProjectSummary(project),
        validation: report,
      }, null, 2) + '\n');
      return 0;
    }
    if (flags.out) {
      writeFileEnsureDir(flags.out, JSON.stringify(compiled, null, 2) + '\n');
      process.stdout.write(JSON.stringify({
        saved: flags.out,
        format_saved: String(flags.out).toLowerCase().endsWith('.bbmodel') ? 'bbmodel' : 'bedrock',
        ops_applied: results.length,
        atlas,
        paint: paintSummary,
        summary: getProjectSummary(project),
        validation: report.summary,
      }, null, 2) + '\n');
    } else {
      process.stdout.write(JSON.stringify(compiled, null, 2) + '\n');
    }
    return 0;
  }

  if (cmd === 'info') {
    const file = positionals[1];
    if (!file) throw new Error('Missing input file');
    const raw = readJsonFile(file);
    const parseOpts = {};
    if (flags.geometry) parseOpts.identifier = String(flags.geometry);
    else if (flags['geo-index'] !== undefined) parseOpts.index = Number(flags['geo-index']);
    const project = parseAnyBedrockJSON(raw, parseOpts);
    const out = {
      file,
      summary: getProjectSummary(project),
      geometries: listGeometries(raw),
      visible_box: calculateVisibleBox(project, true),
      bones: project.bones.map((b) => ({ name: b.name, parent: b.parent, pivot: b.origin, binding: b.binding })),
      cube_names: project.cubes.map((c) => c.name),
      locator_names: project.locators.map((l) => l.name),
    };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'validate') {
    const file = positionals[1];
    if (!file) throw new Error('Missing input file');
    const raw = readJsonFile(file);
    const project = parseAnyBedrockJSON(raw);
    const report = validateProject(project);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (flags.strict) {
      return (report.summary.errors > 0 || report.summary.warnings > 0) ? 1 : 0;
    }
    return report.valid ? 0 : 1;
  }

  if (cmd === 'edit') {
    const file = positionals[1];
    if (!file) throw new Error('Missing input file');
    const existingRaw = readJsonFile(file);
    const parseOpts = {};
    if (flags.geometry) parseOpts.identifier = String(flags.geometry);
    else if (flags['geo-index'] !== undefined) parseOpts.index = Number(flags['geo-index']);
    const project = parseAnyBedrockJSON(existingRaw, parseOpts);
    const beforeProj = flags['dry-run'] ? cloneProject(project) : null;
    const ops = collectOps(flags);
    const cliPlugins = flags.plugin ? (Array.isArray(flags.plugin) ? flags.plugin : [flags.plugin]) : [];
    const { results, enabled_plugins } = await applyOpsWithPlugins(project, ops, cliPlugins, applyProjectOp, { workspaceRoot: process.cwd() });
    const pluginEcho = enabled_plugins.length > 0 ? { enabled_plugins } : {};
    let atlas = null;
    if (flags['pack-uv']) {
      const srcTex = flags.texture ? loadTextureFromFile(resolve(flags.texture)) : null;
      atlas = packUVAtlas(project, {
        ...(srcTex ? { texture: srcTex } : {}),
        ...(flags['no-remap-texture'] ? { remapTexture: false } : {}),
      });
      if (atlas.texture && flags['texture-out']) {
        writeFileEnsureDir(flags['texture-out'], encodePNG(atlas.texture.width, atlas.texture.height, atlas.texture.rgba));
      }
    }
    const outPath = flags.out || '';
    if (flags['dry-run']) {
      process.stdout.write(JSON.stringify({
        dry_run: true,
        ...pluginEcho,
        results,
        atlas,
        diff: diffProjects(beforeProj, project),
        summary: getProjectSummary(project),
        validation: validateProject(project),
      }, null, 2) + '\n');
      return 0;
    }
    const compiled = serializeProjectForPath(project, outPath, existingRaw);
    if (flags.out) {
      writeFileEnsureDir(flags.out, JSON.stringify(compiled, null, 2) + '\n');
      process.stdout.write(JSON.stringify({ saved: flags.out, ...pluginEcho, results, atlas, summary: getProjectSummary(project) }, null, 2) + '\n');
    } else {
      process.stdout.write(JSON.stringify(compiled, null, 2) + '\n');
    }
    return 0;
  }

  if (cmd === 'paint') {
    const file = positionals[1];
    if (!file || (!flags.out && !flags['embed-into'])) throw new Error('Usage: bedrock-bb paint <file.json|.bbmodel> [--ops-file paint.json] [--op \'<json>\'] [--embed-into model.bbmodel] -o out.png');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const baseTex = flags.base ? loadTextureFromFile(resolve(flags.base)) : (embeddedPng ? decodePNG(embeddedPng) : null);
    const ops = collectOps(flags);
    const cliPlugins = flags.plugin ? (Array.isArray(flags.plugin) ? flags.plugin : [flags.plugin]) : [];
    const painted = await runPaintWithPlugins(project, ops, baseTex, cliPlugins, { createTexture, applyPaintOp, encodePNG }, { workspaceRoot: process.cwd() });
    const pluginEcho = painted.enabled_plugins.length > 0 ? { enabled_plugins: painted.enabled_plugins } : {};
    if (flags.out) writeFileEnsureDir(flags.out, painted.png);
    if (flags['embed-into']) {
      attachEmbeddedTexturePNG(project, painted.png, flags.out ? basename(flags.out) : `${project.identifier}.png`);
      writeFileEnsureDir(flags['embed-into'], JSON.stringify(serializeProjectForPath(project, flags['embed-into']), null, 2) + '\n');
    }
    process.stdout.write(JSON.stringify({
      saved: flags.out || null,
      embedded_into: flags['embed-into'] || null,
      ...pluginEcho,
      ops_applied: painted.results.length,
      bytes: painted.png.length,
      inspect: inspectTexture(painted.texture, project),
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'texture-info') {
    const file = positionals[1];
    if (!file) throw new Error('Usage: bedrock-bb texture-info <file.json|.bbmodel> [--texture tex.png]');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const out = {
      texture_size: [project.texture_width, project.texture_height],
      box_uv: project.box_uv,
      has_embedded_texture: Boolean(extractEmbeddedTexturePNG(project)),
      uv_map: describeCubeUVMap(project),
    };
    const embeddedPng = extractEmbeddedTexturePNG(project);
    if (flags.texture) {
      const tex = loadTextureFromFile(resolve(flags.texture));
      out.texture_inspect = inspectTexture(tex, project);
    } else if (embeddedPng) {
      out.texture_inspect = inspectTexture(decodePNG(embeddedPng), project);
    }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'pack-uv') {
    const file = positionals[1];
    if (!file) throw new Error('Missing input file');
    const raw = readJsonFile(file);
    const parseOpts = {};
    if (flags.geometry) parseOpts.identifier = String(flags.geometry);
    else if (flags['geo-index'] !== undefined) parseOpts.index = Number(flags['geo-index']);
    const project = parseAnyBedrockJSON(raw, parseOpts);
    const srcTex = flags.texture ? loadTextureFromFile(resolve(flags.texture)) : null;
    const atlas = packUVAtlas(project, {
      mode: flags.mode,
      padding: flags.padding !== undefined ? Number(flags.padding) : 0,
      ...(srcTex ? { texture: srcTex } : {}),
      ...(flags['no-remap-texture'] ? { remapTexture: false } : {}),
    });
    if (atlas.texture && flags['texture-out']) {
      writeFileEnsureDir(flags['texture-out'], encodePNG(atlas.texture.width, atlas.texture.height, atlas.texture.rgba));
    }
    const compiled = serializeProjectForPath(project, flags.out || '', raw);
    if (flags.out) {
      writeFileEnsureDir(flags.out, JSON.stringify(compiled, null, 2) + '\n');
    }
    process.stdout.write(JSON.stringify({
      atlas: { ...atlas, texture: undefined },
      texture_saved: (atlas.texture && flags['texture-out']) ? flags['texture-out'] : null,
      saved: flags.out || null,
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'animate-edit') {
    const inPath = flags.in ? resolve(flags.in) : null;
    const isOutBbmodel = typeof flags.out === 'string' && flags.out.toLowerCase().endsWith('.bbmodel');
    let targetProj = null;
    let anims = [];
    if (inPath && existsSync(inPath)) {
      const raw = readJsonFile(inPath);
      if (inPath.toLowerCase().endsWith('.bbmodel')) {
        targetProj = parseAnyBedrockJSON(raw);
        anims = targetProj.animations || [];
      } else {
        anims = parseBedrockAnimations(raw);
      }
    }
    const ops = collectOps(flags);
    const cliPlugins = flags.plugin ? (Array.isArray(flags.plugin) ? flags.plugin : [flags.plugin]) : [];
    const enabled = normalizeEnabledPlugins(cliPlugins);
    const tempProj = targetProj || createProject({ identifier: 'animations' });
    tempProj.animations = anims;
    const { results } = await applyOpsWithPlugins(
      tempProj,
      ops,
      enabled,
      (_p, op) => {
        const res = applyAnimationOp(tempProj.animations, op);
        tempProj.animations = res.animations;
        return res.result;
      },
      { workspaceRoot: process.cwd() }
    );
    anims = tempProj.animations;
    const pluginEcho = enabled.length > 0 ? { enabled_plugins: enabled } : {};
    if (isOutBbmodel || (targetProj && !flags.out)) {
      const proj = targetProj || createProject({ identifier: 'animations' });
      proj.animations = anims;
      const json = JSON.stringify(serializeProjectForPath(proj, flags.out || 'out.bbmodel'), null, 2) + '\n';
      if (flags.out) {
        writeFileEnsureDir(flags.out, json);
        process.stdout.write(JSON.stringify({ saved: flags.out, embedded_in_bbmodel: true, ...pluginEcho, animations: anims.map((a) => ({ name: a.name, length: a.length, loop: a.loop })), ops_applied: results.length }, null, 2) + '\n');
      } else {
        process.stdout.write(json);
      }
    } else {
      const compiled = compileBedrockAnimations(anims);
      const json = JSON.stringify(compiled, null, 2) + '\n';
      if (flags.out) {
        writeFileEnsureDir(flags.out, json);
        process.stdout.write(JSON.stringify({ saved: flags.out, ...pluginEcho, animations: anims.map((a) => ({ name: a.name, length: a.length, loop: a.loop })), ops_applied: results.length }, null, 2) + '\n');
      } else {
        process.stdout.write(json);
      }
    }
    return 0;
  }

  if (cmd === 'validate-pack') {
    const dir = positionals[1];
    if (!dir) throw new Error('Usage: bedrock-bb validate-pack <dir> [--target-version 1.21.0] [--allow-placeholder-sounds]');
    const report = validateFullPack(resolve(dir), {
      targetVersion: flags['target-version'] || '1.21.0',
      allowPlaceholderSounds: Boolean(flags['allow-placeholder-sounds']),
    });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.valid ? 0 : 1;
  }

  if (cmd === 'create-creature') {
    const template = positionals[1];
    if (!template) throw new Error('Usage: bedrock-bb create-creature <quadruped|dragon|bird|fish|serpent|spider|small_biped> [--params JSON] [--texture-preset NAME] [-o out.geo.json|.bbmodel]');
    const params = flags.params ? JSON.parse(String(flags.params)) : {};
    const proj = createCreatureTemplate(template, flags.identifier || null, params);
    let paintSummary = null;
    if (flags['texture-preset']) {
      const painted = applyTexturePreset(proj, { preset: String(flags['texture-preset']) });
      attachEmbeddedTexturePNG(proj, painted.png, `${proj.identifier}.png`);
      if (flags['texture-out']) writeFileEnsureDir(flags['texture-out'], painted.png);
      paintSummary = { preset: painted.preset, ops_applied: painted.ops_applied, zones_painted: painted.zones_painted };
    }
    const outObj = serializeProjectForPath(proj, flags.out || '');
    const outJson = JSON.stringify(outObj, null, 2) + '\n';
    if (flags.out) {
      writeFileEnsureDir(flags.out, outJson);
      process.stdout.write(JSON.stringify({ saved: flags.out, template, params, paint: paintSummary, summary: getProjectSummary(proj) }, null, 2) + '\n');
    } else {
      process.stdout.write(outJson);
    }
    return 0;
  }

  if (cmd === 'mob-build') {
    const cfgPath = positionals[1];
    if (!cfgPath) throw new Error('Usage: bedrock-bb mob-build <config.json> [--out-dir <dir>] [--mcaddon out.mcaddon] [--runtime-only] [--allow-placeholder-sounds] [--allow-placeholder-particles]');
    const cfg = readJsonFile(cfgPath);
    const mob = createMobProject(cfg);
    const built = buildMobPack(mob, {
      runtimeOnly: Boolean(flags['runtime-only']),
      buildMcaddon: Boolean(flags.mcaddon),
      workspaceRoot: process.cwd(),
      placeholder_sounds: Boolean(flags['allow-placeholder-sounds']),
      placeholder_particles: Boolean(flags['allow-placeholder-particles']),
    });
    const written = flags['out-dir'] ? savePackArtifacts(built.artifacts, resolve(flags['out-dir'])) : [];
    if (flags.mcaddon && built.mcaddon) {
      writeFileEnsureDir(resolve(flags.mcaddon), built.mcaddon);
    }
    process.stdout.write(JSON.stringify({
      name: mob.name,
      entity_identifier: mob.entityIdentifier,
      out_dir: flags['out-dir'] || null,
      mcaddon: flags.mcaddon ? { path: flags.mcaddon, bytes: built.mcaddon?.length || 0 } : null,
      placeholder_assets: built.placeholder_assets,
      validation: built.validation,
      files: written,
    }, null, 2) + '\n');
    return built.validation.valid ? 0 : 1;
  }

  if (cmd === 'export-pack') {
    const file = positionals[1];
    const outDir = flags['out-dir'] || flags.out;
    if (!file || (!outDir && !flags.mcaddon)) throw new Error('Usage: bedrock-bb export-pack <file.json|.bbmodel> --out-dir <dir> [--mcaddon out.mcaddon]');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const texPng = flags.texture ? readFileSync(resolve(flags.texture)) : null;
    const mobCfg = flags['mob-config'] ? readJsonFile(flags['mob-config']) : {};
    const effectiveMovement = flags.movement ?? mobCfg.behavior?.movement ?? mobCfg.movement;
    const runtimeOnly = Boolean(flags['runtime-only']);
    const metaOut = {};
    const allowPlaceholderSounds = Boolean(flags['allow-placeholder-sounds'] || mobCfg.rpAssets?.placeholder_sounds);
    const allowPlaceholderParticles = Boolean(flags['allow-placeholder-particles'] || mobCfg.rpAssets?.placeholder_particles);
    const mergedRpAssets = {
      ...(typeof mobCfg.rpAssets === 'object' && mobCfg.rpAssets ? mobCfg.rpAssets : {}),
      ...(allowPlaceholderSounds ? { placeholder_sounds: true } : {}),
      ...(allowPlaceholderParticles ? { placeholder_particles: true } : {}),
    };
    const artifacts = buildBedrockPackArtifacts(project, {
      name: flags.name || mobCfg.name || project.identifier,
      displayName: mobCfg.displayName,
      texturePng: texPng,
      runtimeOnly,
      workspaceRoot: process.cwd(),
      metaOut,
      includeExports: !runtimeOnly && !flags['no-exports'],
      includeTurnaround: !runtimeOnly && !flags['no-turnaround'],
      showLocators: Boolean(flags['show-locators']),
      locatorsXray: Boolean(flags['locators-xray']),
      includeBehaviorPack: Boolean(flags['with-bp'] || flags.mcaddon || flags.archetype || flags.movement || mobCfg.behavior || mobCfg.movement),
      includeAssets: Boolean(flags['with-assets'] || flags.mcaddon || mobCfg.rpAssets),
      rpAssets: mergedRpAssets,
      clientEntity: mobCfg.clientEntity,
      renderController: mobCfg.renderController,
      archetype: flags.archetype || mobCfg.archetype,
      movement: effectiveMovement,
      behavior: { ...(mobCfg.behavior || {}), ...(effectiveMovement !== undefined ? { movement: effectiveMovement } : {}) },
      spawnRules: mobCfg.spawnRules,
      lootTable: mobCfg.lootTable,
      includeTestFunction: Boolean(flags['with-test-fn'] || mobCfg.includeTestFunction),
      entityIdentifier: flags['entity-id'] || mobCfg.entityIdentifier,
      health: flags.health !== undefined ? Number(flags.health) : mobCfg.health,
      movementSpeed: flags.speed !== undefined ? Number(flags.speed) : mobCfg.movementSpeed,
      spawnEggBase: flags['egg-base'] || mobCfg.spawnEggBase,
      spawnEggOverlay: flags['egg-overlay'] || mobCfg.spawnEggOverlay,
    });
    const written = outDir ? savePackArtifacts(artifacts, resolve(outDir)) : [];
    let mcaddonInfo = null;
    if (flags.mcaddon) {
      const rpFiles = {};
      const bpFiles = {};
      for (const [k, v] of Object.entries(artifacts)) {
        if (k.startsWith('behavior_pack/')) bpFiles[k.slice('behavior_pack/'.length)] = v;
        else rpFiles[k] = v;
      }
      const mcBuf = buildMcaddonBuffer({ name: flags.name || project.identifier, rpFiles, bpFiles });
      writeFileEnsureDir(resolve(flags.mcaddon), mcBuf);
      mcaddonInfo = { path: flags.mcaddon, bytes: mcBuf.length };
    }
    const validation = validateFullPack(artifacts, { allowPlaceholderSounds });
    process.stdout.write(JSON.stringify({ out_dir: outDir || null, mcaddon: mcaddonInfo, placeholder_assets: metaOut.placeholder_assets || [], validation, files: written }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'export-bp') {
    const file = positionals[1];
    const outDir = flags['out-dir'] || flags.out;
    if (!file || !outDir) throw new Error('Usage: bedrock-bb export-bp <file.json|.bbmodel> --out-dir <dir>');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const bp = buildBehaviorPackArtifacts(project, {
      name: flags.name || project.identifier,
      entityIdentifier: flags['entity-id'],
      archetype: flags.archetype,
      behavior: flags.movement ? { movement: flags.movement } : undefined,
      includeTestFunction: Boolean(flags['with-test-fn']),
      health: flags.health !== undefined ? Number(flags.health) : undefined,
      movementSpeed: flags.speed !== undefined ? Number(flags.speed) : undefined,
      spawnEggBase: flags['egg-base'],
      spawnEggOverlay: flags['egg-overlay'],
    });
    const written = [];
    for (const [rel, data] of Object.entries(bp.files)) {
      writeFileEnsureDir(resolve(outDir, rel), data);
      written.push({ path: rel, bytes: Buffer.byteLength(data) });
    }
    process.stdout.write(JSON.stringify({
      out_dir: outDir,
      entity_identifier: bp.entityIdentifier,
      collision_box: bp.collision_box,
      spawn_egg: bp.spawnEgg,
      has_rideable_seat: bp.has_rideable_seat,
      movement: bp.movement,
      archetype: bp.archetype,
      component_groups: bp.component_groups,
      events: bp.events,
      files: written,
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'convert') {
    const file = positionals[1];
    const target = String(flags.to || 'bedrock').toLowerCase();
    if (!file) throw new Error('Missing input file');
    const rawInput = readJsonFile(file);
    const parseOpts = {};
    if (flags.geometry) parseOpts.identifier = String(flags.geometry);
    else if (flags['geo-index'] !== undefined) parseOpts.index = Number(flags['geo-index']);
    const project = parseAnyBedrockJSON(rawInput, parseOpts);
    let texturePng = flags.texture ? readFileSync(resolve(flags.texture)) : extractEmbeddedTexturePNG(project);
    if (flags['pack-uv']) {
      const srcTex = texturePng ? decodePNG(texturePng) : null;
      const atlas = packUVAtlas(project, {
        ...(srcTex ? { texture: srcTex } : {}),
        ...(flags['no-remap-texture'] ? { remapTexture: false } : {}),
      });
      if (atlas.texture) {
        texturePng = encodePNG(atlas.texture.width, atlas.texture.height, atlas.texture.rgba);
        if (flags['texture-out']) writeFileEnsureDir(flags['texture-out'], texturePng);
      }
    }

    let output;
    let mtlSidecar = null;
    if (['bedrock', 'bedrock_old', 'voxel_shape', 'bbmodel', 'animation', 'animation_controller'].includes(target)) {
      const compiledObj = target === 'bedrock'
        ? serializeProjectForPath(project, flags.out || 'out.geo.json', rawInput)
        : compileProjectByTarget(project, target);
      output = JSON.stringify(compiledObj, null, 2) + '\n';
    } else if (target === 'obj') {
      if (texturePng && flags.out) {
        const mtlFile = flags.out.replace(/\.obj$/i, '') + '.mtl';
        const mtlName = basename(mtlFile);
        output = exportOBJ(project, { mtlName });
        const texFile = flags.texture ? basename(flags.texture) : `${project.identifier || 'model'}.png`;
        mtlSidecar = { path: mtlFile, content: generateMTL(`${project.identifier || 'model'}_mat`, texFile) };
      } else {
        output = exportOBJ(project);
      }
    } else if (target === 'stl') {
      output = exportSTL(project, { ascii: Boolean(flags.ascii) });
    } else if (target === 'gltf') {
      output = JSON.stringify(exportGLTF(project, { texturePng }), null, 2) + '\n';
    } else {
      throw new Error(`Unsupported export format '${target}'`);
    }

    if (flags.out) {
      writeFileEnsureDir(flags.out, output);
      if (mtlSidecar) writeFileEnsureDir(mtlSidecar.path, mtlSidecar.content);
      process.stdout.write(JSON.stringify({
        saved: flags.out,
        target,
        mtl: mtlSidecar ? mtlSidecar.path : null,
        embedded_texture: Boolean(texturePng && target === 'gltf'),
        bytes: Buffer.byteLength(output),
      }) + '\n');
    } else {
      process.stdout.write(output);
    }
    return 0;
  }

  if (cmd === 'texture-template') {
    const file = positionals[1];
    if (!file || !flags.out) throw new Error('Usage: bedrock-bb texture-template <file.json> -o sheet.png');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const tex = generateTemplateTexture(project, {
      scale: flags.scale !== undefined ? Number(flags.scale) : 4,
      background: !flags['no-bg'],
    });
    writeFileEnsureDir(flags.out, tex.png);
    process.stdout.write(JSON.stringify({ saved: flags.out, width: tex.width, height: tex.height, bytes: tex.png.length }) + '\n');
    return 0;
  }

  if (cmd === 'render') {
    const file = positionals[1];
    if (!file || !flags.out) throw new Error('Usage: bedrock-bb render <file.json> -o preview.png');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    let width = 512, height = 512;
    if (typeof flags.size === 'string' && flags.size.includes('x')) {
      const [w, h] = flags.size.split('x').map(Number);
      if (w > 0 && h > 0) { width = w; height = h; }
    }
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const parseSeatFlag = (val) => {
      if (val === undefined || val === null || val === true) return undefined;
      const s = String(val);
      if (s.includes(',')) {
        const parts = s.split(',').map((n) => Number(n.trim()));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) return parts;
      }
      return s;
    };
    const loadRefOption = () => {
      if (!flags['reference-geo']) return undefined;
      const refProj = parseAnyBedrockJSON(readJsonFile(flags['reference-geo']));
      const off = typeof flags['reference-offset'] === 'string'
        ? flags['reference-offset'].split(',').map((n) => Number(n.trim()))
        : [24, 0, 0];
      const tint = typeof flags['reference-tint'] === 'string'
        ? parseColor(flags['reference-tint'])
        : undefined;
      return { project: refProj, offset: off, ...(tint ? { tint } : {}) };
    };
    const entRaw = flags['entity-json'] ? readJsonFile(flags['entity-json']) : null;
    const entityDesc = entRaw && isClientEntity(entRaw) ? parseClientEntity(entRaw) : null;
    const preAnim = entityDesc
      ? entityDesc.scripts.pre_animation
      : (entRaw?.['minecraft:attachable']?.description?.scripts?.pre_animation || null);
    let texture = flags.texture
      ? decodePNG(readFileSync(resolve(flags.texture)))
      : (embeddedPng ? decodePNG(embeddedPng) : null);
    if (!texture && entityDesc && flags['rp-root']) {
      const slotKey = flags['texture-slot'] || 'default';
      const texRel = entityDesc.textures[slotKey] || Object.values(entityDesc.textures)[0];
      if (texRel) {
        const texFile = resolve(flags['rp-root'], texRel.endsWith('.png') ? texRel : `${texRel}.png`);
        if (existsSync(texFile)) texture = decodePNG(readFileSync(texFile));
      }
    }
    const resolveWithEntity = (list, reqName) => {
      const direct = resolveAnimationByName(list, reqName);
      if (direct || !reqName || !entityDesc) return direct;
      const mapped = entityDesc.animations[reqName];
      return mapped ? resolveAnimationByName(list, mapped) : null;
    };
    const baseEnv = flags.env ? JSON.parse(flags.env) : {};
    const lifeSim = flags['life-sim'] ? JSON.parse(String(flags['life-sim'])) : null;
    const atTime = Number(flags.time ?? 0);
    const built = buildPreviewEnv({
      baseEnv,
      lifeSim,
      variablePlaceholders: project.variable_placeholders || null,
      preAnimation: preAnim,
      overrideVariables: baseEnv.variable || baseEnv.v || null,
      time: atTime,
    });
    let pose = null;
    if (flags['anim-stack']) {
      const animProj = flags.anim ? parseAnyBedrockJSON(readJsonFile(flags.anim)) : project;
      const stackEntries = String(flags['anim-stack']).split(',').map((s) => s.trim()).filter(Boolean).map((tok) => {
        const idx = tok.lastIndexOf(':');
        const name = idx > 0 ? tok.slice(0, idx) : tok;
        const weight = idx > 0 ? Number(tok.slice(idx + 1)) : 1;
        const anim = resolveWithEntity(animProj.animations, name);
        if (!anim) throw new Error(`Animation '${name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        return { animation: anim, weight };
      });
      pose = sampleAnimationStack(stackEntries, atTime, built.env).pose;
    } else if (flags.anim) {
      const animProj = parseAnyBedrockJSON(readJsonFile(flags.anim));
      const anim = resolveWithEntity(animProj.animations, flags['anim-name']);
      if (flags['anim-name'] && !anim) {
        throw new Error(`Animation '${flags['anim-name']}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
      }
      if (anim) {
        pose = sampleAnimationPose(anim, atTime, built.env).pose;
      }
    } else if (flags['anim-name']) {
      const anim = resolveWithEntity(project.animations, flags['anim-name']);
      if (!anim) {
        throw new Error(`Animation '${flags['anim-name']}' not found. Available: ${(project.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
      }
      pose = sampleAnimationPose(anim, atTime, built.env).pose;
    }
    const treadmillSpeed = flags['treadmill-speed'] !== undefined ? Number(flags['treadmill-speed']) : 0;
    const cliPlugins = flags.plugin ? (Array.isArray(flags.plugin) ? flags.plugin : [flags.plugin]) : [];
    const previewInfo = cliPlugins.length > 0
      ? await collectPreviewOverlays(project, cliPlugins, { time: atTime })
      : { enabled_plugins: [], cubes: [], overlays: [] };
    const renderProj = previewInfo.cubes.length > 0
      ? (() => { const cp = cloneProject(project); cp.cubes.push(...previewInfo.cubes); return cp; })()
      : project;
    const renderEngine = String(flags['render-engine'] || 'software').toLowerCase();
    const rendered = renderEngine === 'blender'
      ? await renderProjectWithBlender(renderProj, {
          width,
          height,
          view: flags.view || 'iso',
          yaw: flags.yaw !== undefined ? Number(flags.yaw) : undefined,
          pitch: flags.pitch !== undefined ? Number(flags.pitch) : undefined,
          samples: flags['blender-samples'] !== undefined ? Number(flags['blender-samples']) : 32,
          transparent: Boolean(flags.transparent),
          timeoutMs: flags['blender-timeout'] !== undefined ? Number(flags['blender-timeout']) : 180_000,
          texturePng: texture ? encodePNG(texture.width, texture.height, texture.rgba) : null,
          pose,
        })
      : renderProjectPNG(renderProj, {
          width,
          height,
          view: flags.view || 'iso',
          yaw: flags.yaw !== undefined ? Number(flags.yaw) : undefined,
          pitch: flags.pitch !== undefined ? Number(flags.pitch) : undefined,
          mode: flags.mode || (texture ? 'textured' : 'shaded'),
          ssaa: flags.ssaa !== undefined ? Number(flags.ssaa) : 1,
          texture_filter: flags['texture-filter'],
          perspective_correct: flags['no-perspective-correct'] ? false : undefined,
          wireframe: Boolean(flags.wireframe),
          showLocators: Boolean(flags['show-locators']),
          locatorsXray: Boolean(flags['locators-xray']),
          showBounds: Boolean(flags['show-bounds']),
          showPivots: Boolean(flags['show-pivots']),
          pivotsXray: flags['pivots-xray'] !== false,
          grid: !flags['no-grid'],
          seatPosition: parseSeatFlag(flags['seat-marker']),
          seatMarkerXray: Boolean(flags['seat-xray']),
          reference: loadRefOption(),
          treadmillOffset: treadmillSpeed ? atTime * treadmillSpeed : 0,
          texture,
          pose,
        });
    writeFileEnsureDir(flags.out, rendered.png);
    process.stdout.write(JSON.stringify({
      saved: flags.out,
      width: rendered.width,
      height: rendered.height,
      triangles: rendered.triangles ?? null,
      reference_triangles: rendered.reference_triangles ?? 0,
      textured: Boolean(texture),
      render_engine: rendered.render_engine,
      engine: rendered.engine,
      ...(rendered.mode ? { mode: rendered.mode } : {}),
      ...(rendered.ssaa ? { ssaa: rendered.ssaa } : {}),
      ...(rendered.texture_filter ? { texture_filter: rendered.texture_filter } : {}),
      ...(rendered.perspective_correct !== undefined ? { perspective_correct: rendered.perspective_correct } : {}),
      ...(rendered.blender_version ? { blender_version: rendered.blender_version } : {}),
      ...(rendered.samples ? { samples: rendered.samples } : {}),
      duration_ms: rendered.duration_ms,
      bytes: rendered.png.length,
      ...(previewInfo.enabled_plugins.length > 0 ? { enabled_plugins: previewInfo.enabled_plugins, preview_overlays: previewInfo.overlays } : {}),
    }) + '\n');
    return 0;
  }

  if (cmd === 'render-sheet') {
    const file = positionals[1];
    if (!file || !flags.out) throw new Error('Usage: bedrock-bb render-sheet <file.json> -o sheet.png');
    const project = parseAnyBedrockJSON(readJsonFile(file));
    let cellWidth = 256, cellHeight = 256;
    if (typeof flags.cell === 'string' && flags.cell.includes('x')) {
      const [w, h] = flags.cell.split('x').map(Number);
      if (w > 0 && h > 0) { cellWidth = w; cellHeight = h; }
    }
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const parseSeatFlag = (val) => {
      if (val === undefined || val === null || val === true) return undefined;
      const s = String(val);
      if (s.includes(',')) {
        const parts = s.split(',').map((n) => Number(n.trim()));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) return parts;
      }
      return s;
    };
    const entRaw = flags['entity-json'] ? readJsonFile(flags['entity-json']) : null;
    const entityDesc = entRaw && isClientEntity(entRaw) ? parseClientEntity(entRaw) : null;
    const entPre = entityDesc
      ? entityDesc.scripts.pre_animation
      : (entRaw?.['minecraft:attachable']?.description?.scripts?.pre_animation || null);
    let texture = flags.texture
      ? decodePNG(readFileSync(resolve(flags.texture)))
      : (embeddedPng ? decodePNG(embeddedPng) : null);
    if (!texture && entityDesc && flags['rp-root']) {
      const slotKey = flags['texture-slot'] || 'default';
      const texRel = entityDesc.textures[slotKey] || Object.values(entityDesc.textures)[0];
      if (texRel) {
        const texFile = resolve(flags['rp-root'], texRel.endsWith('.png') ? texRel : `${texRel}.png`);
        if (existsSync(texFile)) texture = decodePNG(readFileSync(texFile));
      }
    }
    const resolveWithEntity = (list, reqName) => {
      const direct = resolveAnimationByName(list, reqName);
      if (direct || !reqName || !entityDesc) return direct;
      const mapped = entityDesc.animations[reqName];
      return mapped ? resolveAnimationByName(list, mapped) : null;
    };
    const treadmillSpeed = flags['treadmill-speed'] !== undefined ? Number(flags['treadmill-speed']) : 0;
    const refOpt = flags['reference-geo']
      ? {
          project: parseAnyBedrockJSON(readJsonFile(flags['reference-geo'])),
          offset: typeof flags['reference-offset'] === 'string'
            ? flags['reference-offset'].split(',').map((n) => Number(n.trim()))
            : [24, 0, 0],
          ...(typeof flags['reference-tint'] === 'string' ? { tint: parseColor(flags['reference-tint']) } : {}),
        }
      : undefined;
    let frames = [];
    if (flags.anim || flags['anim-name']) {
      const animProj = flags.anim ? parseAnyBedrockJSON(readJsonFile(flags.anim)) : project;
      const anim = resolveWithEntity(animProj.animations, flags['anim-name']);
      if (flags['anim-name'] && !anim) {
        throw new Error(`Animation '${flags['anim-name']}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
      }
      if (!anim) throw new Error('No animation found in animation source');
      const count = Math.max(2, Math.min(16, Number(flags.frames ?? 6)));
      const duration = Number(flags.duration ?? (anim.length > 0 ? anim.length : 1));
      const baseEnv = flags.env ? JSON.parse(flags.env) : {};
      const lifeSim = flags['life-sim'] ? JSON.parse(String(flags['life-sim'])) : null;
      for (let i = 0; i < count; i++) {
        const t = (duration * i) / count;
        const built = buildPreviewEnv({
          baseEnv,
          lifeSim,
          variablePlaceholders: project.variable_placeholders || null,
          preAnimation: entPre,
          overrideVariables: baseEnv.variable || baseEnv.v || null,
          time: t,
        });
        frames.push({
          view: flags.view || 'iso',
          pose: sampleAnimationPose(anim, t, built.env).pose,
          ...(treadmillSpeed ? { treadmillOffset: t * treadmillSpeed } : {}),
        });
      }
    } else {
      const views = typeof flags.views === 'string'
        ? flags.views.split(',').map((s) => s.trim()).filter(Boolean)
        : ['iso', 'front', 'right', 'back'];
      frames = views.map((v) => ({ view: v }));
    }

    const sheet = renderContactSheetPNG(project, {
      cellWidth,
      cellHeight,
      cols: flags.cols !== undefined ? Number(flags.cols) : undefined,
      frames,
      mode: flags.mode || (texture ? 'textured' : 'shaded'),
      ssaa: flags.ssaa !== undefined ? Number(flags.ssaa) : 1,
      texture_filter: flags['texture-filter'],
      perspective_correct: flags['no-perspective-correct'] ? false : undefined,
      wireframe: Boolean(flags.wireframe),
      showLocators: Boolean(flags['show-locators']),
      locatorsXray: Boolean(flags['locators-xray']),
      showBounds: Boolean(flags['show-bounds']),
      showPivots: Boolean(flags['show-pivots']),
      pivotsXray: flags['pivots-xray'] !== false,
      seatPosition: parseSeatFlag(flags['seat-marker']),
      seatMarkerXray: Boolean(flags['seat-xray']),
      reference: refOpt,
      grid: !flags['no-grid'],
      texture,
    });
    writeFileEnsureDir(flags.out, sheet.png);
    process.stdout.write(JSON.stringify({
      saved: flags.out,
      width: sheet.width,
      height: sheet.height,
      cols: sheet.cols,
      rows: sheet.rows,
      frames: sheet.frames,
      triangles: sheet.triangles,
      render_engine: sheet.render_engine,
      engine: sheet.engine,
      mode: sheet.mode,
      ssaa: sheet.ssaa,
      texture_filter: sheet.texture_filter,
      perspective_correct: sheet.perspective_correct,
      duration_ms: sheet.duration_ms,
      bytes: sheet.png.length,
    }) + '\n');
    return 0;
  }

  if (cmd === 'molang') {
    const expr = positionals[1] ?? '';
    const env = flags.env ? JSON.parse(flags.env) : {};
    const check = validateMolang(expr);
    if (!check.ok) {
      process.stdout.write(JSON.stringify({ ok: false, error: check.error }) + '\n');
      return 1;
    }
    const value = evalMolang(expr, env);
    process.stdout.write(JSON.stringify({
      ok: true,
      value,
      symbols: check.symbols,
      unknown_math_functions: check.unknown_math_functions,
      unknown_calls: check.unknown_calls,
      unknown_namespaces: check.unknown_namespaces,
    }) + '\n');
    return 0;
  }

  if (cmd === 'animate') {
    const file = positionals[1];
    if (!file) throw new Error('Missing animation file');
    const animProj = parseAnyBedrockJSON(readJsonFile(file));
    const atTime = Number(flags.time ?? 0);
    const baseEnv = flags.env ? JSON.parse(flags.env) : {};
    const entPre = flags['entity-json']
      ? (() => {
          const ent = readJsonFile(flags['entity-json']);
          return ent?.['minecraft:client_entity']?.description?.scripts?.pre_animation
            || ent?.['minecraft:attachable']?.description?.scripts?.pre_animation
            || null;
        })()
      : null;
    const lifeSim = flags['life-sim'] ? JSON.parse(String(flags['life-sim'])) : null;
    const built = buildPreviewEnv({
      baseEnv,
      lifeSim,
      variablePlaceholders: animProj.variable_placeholders || null,
      preAnimation: entPre,
      overrideVariables: baseEnv.variable || baseEnv.v || null,
      time: atTime,
    });
    if (flags['anim-stack']) {
      const stackEntries = String(flags['anim-stack']).split(',').map((s) => s.trim()).filter(Boolean).map((tok) => {
        const idx = tok.lastIndexOf(':');
        const name = idx > 0 ? tok.slice(0, idx) : tok;
        const weight = idx > 0 ? Number(tok.slice(idx + 1)) : 1;
        const anim = resolveAnimationByName(animProj.animations, name);
        if (!anim) throw new Error(`Animation '${name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        return { animation: anim, weight };
      });
      const sampled = sampleAnimationStack(stackEntries, atTime, built.env);
      process.stdout.write(JSON.stringify({ stack: flags['anim-stack'], ...sampled }, null, 2) + '\n');
      return 0;
    }
    const anim = resolveAnimationByName(animProj.animations, flags.name);
    if (flags.name && !anim) {
      throw new Error(`Animation '${flags.name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
    }
    if (!anim) throw new Error('No animation found');
    const sampled = sampleAnimationPose(anim, atTime, built.env);
    process.stdout.write(JSON.stringify({ animation: anim.name, ...sampled }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'diff') {
    const [fileA, fileB] = [positionals[1], positionals[2]];
    if (!fileA || !fileB) throw new Error('Usage: bedrock-bb diff <a.json> <b.json>');
    const a = parseAnyBedrockJSON(readJsonFile(fileA));
    const b = parseAnyBedrockJSON(readJsonFile(fileB));
    process.stdout.write(JSON.stringify(diffProjects(a, b), null, 2) + '\n');
    return 0;
  }

  if (cmd === 'mcp') {
    startMcpStdioServer(resolve(flags.workspace || process.cwd()));
    return 0;
  }

  if (cmd === 'serve') {
    let authToken = flags['auth-token'] ? String(flags['auth-token']) : null;
    if (!authToken && flags['token-file']) {
      authToken = readFileSync(resolve(flags['token-file']), 'utf8').trim();
    }
    const srv = createBedrockServer({
      host: flags.host || '127.0.0.1',
      port: flags.port !== undefined ? Number(flags.port) : 8080,
      workspace: flags.workspace || process.cwd(),
      authToken,
      generateToken: Boolean(flags['generate-token']),
      unsafeNoAuth: Boolean(flags['unsafe-no-auth']),
      apiOnly: Boolean(flags['api-only']),
      rateLimitPerMin: flags['rate-limit'] !== undefined ? Number(flags['rate-limit']) : 120,
      allowedHosts: typeof flags['allowed-hosts'] === 'string'
        ? flags['allowed-hosts'].split(',').map((s) => s.trim()).filter(Boolean)
        : undefined,
      allowedOrigins: typeof flags['allowed-origins'] === 'string'
        ? flags['allowed-origins'].split(',').map((s) => s.trim()).filter(Boolean)
        : undefined,
    });

    const addr = await srv.listen();
    process.stdout.write(`bedrock-bb listening on http://${addr.host}:${addr.port}\n`);
    if (srv.authToken && flags['generate-token']) {
      process.stdout.write(`Generated Bearer token (save securely): ${srv.authToken}\n`);
    }
    if (srv.unsafeNoAuth) {
      process.stderr.write(`WARNING: Running on ${addr.host}:${addr.port} WITHOUT authentication (--unsafe-no-auth). Do not expose to untrusted networks!\n`);
    }

    const shutdown = () => {
      srv.close().then(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return new Promise(() => {}); // keep alive until signal
  }

  if (cmd === 'stitch-textures') {
    const file = positionals[1];
    const manifestPath = flags.manifest;
    const outGeo = flags['out-geo'];
    const outAtlas = flags['out-atlas'];
    if (!file || !manifestPath || !outGeo || !outAtlas) {
      throw new Error('Usage: bedrock-bb stitch-textures <in.geo.json|.bbmodel> --manifest stitch.json --out-geo out.geo.json --out-atlas out.png [--out-bbmodel out.bbmodel]');
    }
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const manifestDir = dirname(resolve(manifestPath));
    const manifest = readJsonFile(manifestPath);
    const sources = (manifest.sources || []).map((s) => {
      const raw = s.source ?? s.path;
      return typeof raw === 'string' ? { ...s, source: resolve(manifestDir, raw) } : s;
    });
    const res = stitchTextures(project, sources, {
      padding: flags.padding !== undefined ? Number(flags.padding) : manifest.padding,
      maxWidth: flags['max-width'] !== undefined ? Number(flags['max-width']) : manifest.maxWidth,
      powerOfTwo: manifest.powerOfTwo,
    });
    writeFileEnsureDir(outGeo, JSON.stringify(compileBedrockGeometry(project), null, 2) + '\n');
    const atlasBuf = encodePNG(res.texture.width, res.texture.height, res.texture.rgba);
    writeFileEnsureDir(outAtlas, atlasBuf);
    if (flags['out-bbmodel']) {
      attachEmbeddedTexturePNG(project, atlasBuf, basename(outAtlas));
      writeFileEnsureDir(flags['out-bbmodel'], JSON.stringify(compileBBModel(project), null, 2) + '\n');
    }
    process.stdout.write(JSON.stringify({
      out_geo: outGeo,
      out_atlas: outAtlas,
      atlas_width: res.atlasWidth,
      atlas_height: res.atlasHeight,
      placements: res.placements,
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'bake-animation') {
    const file = positionals[1];
    if (!file || !flags.out) {
      throw new Error('Usage: bedrock-bb bake-animation <in.geo.json|in.animation.json> [--anim-name NAME] [--fps N] [--length SEC] [--name outAnim] -o out.animation.json');
    }
    const project = parseAnyBedrockJSON(readJsonFile(file));
    const srcAnim = resolveAnimationByName(project.animations || [], flags['anim-name'] || flags.anim);
    if (!srcAnim) {
      throw new Error(`Animation '${flags['anim-name'] || flags.anim || ''}' not found. Available: ${(project.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
    }
    const fps = flags.fps !== undefined ? Number(flags.fps) : 20;
    const res = bakeAnimation(project, {
      animation: srcAnim,
      fps,
      length: flags.length !== undefined ? Number(flags.length) : undefined,
      name: flags.name,
    });
    const compiled = compileBedrockAnimations([res.animation], { fps });
    writeFileEnsureDir(flags.out, JSON.stringify(compiled, null, 2) + '\n');
    process.stdout.write(JSON.stringify({
      saved: flags.out,
      name: res.animation.name,
      length: res.animation.length,
      baked_keys: res.baked_keys,
      bones_baked: res.bones_baked,
    }) + '\n');
    return 0;
  }

  if (cmd === 'import-vox') {
    const file = positionals[1];
    if (!file) {
      throw new Error('Usage: bedrock-bb import-vox <input.vox> [--out-geo out.geo.json] [--texture out.png] [--name geometryId] [--bone root] [--scale N] [--model-index N]');
    }
    const stem = basename(file, extname(file));
    const outGeo = flags['out-geo'] || `${stem}.geo.json`;
    const outPng = flags.texture || `${stem}.png`;
    const parsed = parseVox(readFileSync(resolve(file)), {
      modelIndex: flags['model-index'] !== undefined ? Number(flags['model-index']) : 0,
    });
    const { project, texture, stats } = voxToProject(parsed, {
      name: flags.name || stem,
      bone: flags.bone || 'root',
      scale: flags.scale !== undefined ? Number(flags.scale) : 1,
    });
    writeFileEnsureDir(outGeo, JSON.stringify(compileBedrockGeometry(project), null, 2) + '\n');
    writeFileEnsureDir(outPng, encodePNG(texture.width, texture.height, texture.rgba));
    process.stdout.write(JSON.stringify({
      out_geo: outGeo,
      out_texture: outPng,
      texture_width: texture.width,
      texture_height: texture.height,
      ...stats,
      warnings: parsed.warnings,
    }, null, 2) + '\n');
    return 0;
  }

  if (cmd === 'index-rp') {
    const rpDir = positionals[1];
    if (!rpDir) {
      throw new Error('Usage: bedrock-bb index-rp <rp-dir> [--links] [-o manifest.json]');
    }
    const manifest = indexResourcePack(resolve(rpDir), { includeLinks: Boolean(flags.links) });
    const text = JSON.stringify(manifest, null, 2) + '\n';
    if (flags.out) {
      writeFileEnsureDir(flags.out, text);
      process.stdout.write(JSON.stringify({ saved: flags.out, counts: manifest.counts }) + '\n');
    } else {
      process.stdout.write(text);
    }
    return 0;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'bedrock-bb help' for usage.`);
}
