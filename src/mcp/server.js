/**
 * Zero-dependency JSON-RPC 2.0 stdio MCP server exposing complete Bedrock 3D modeling,
 * procedural shapes, UV painting, animation & controller authoring, contact-sheet rendering,
 * inline vision image returns, and jailed workspace storage CRUD to AI coding agents.
 */

import readline from 'node:readline';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { cloneProject, createProject, getProjectSummary } from '../core/model.js';
import { applyTexturePreset } from '../core/texture-presets.js';
import { getCapabilities } from '../core/capabilities.js';
import { compileBedrockGeometry } from '../core/codecs/bedrock.js';
import { compileLegacyBedrockGeometry } from '../core/codecs/bedrock-old.js';
import { compileBedrockAnimations, parseBedrockAnimations, resolveAnimationByName, sampleAnimationPose, sampleAnimationStack } from '../core/codecs/animation.js';
import { buildPreviewEnv } from '../core/preview-env.js';
import { compileAnimationControllers, parseAnimationControllers } from '../core/codecs/animation-controller.js';
import { compileVoxelShape } from '../core/codecs/voxel-shape.js';
import { compileBBModel } from '../core/codecs/bbmodel.js';
import { exportGLTF, exportOBJ, exportSTL, generateMTL } from '../core/codecs/exporters.js';
import { evalMolang, validateMolang } from '../core/molang.js';
import {
  applyAnimationOp,
  applyControllerOp,
  applyProjectOp,
  attachEmbeddedTexturePNG,
  buildBedrockPackArtifacts,
  createPresetProject,
  diffProjects,
  extractEmbeddedTexturePNG,
  parseAnyBedrockJSON,
  serializeProjectForPath,
} from '../core/ops.js';
import { applyPaintOp, createTexture, describeCubeUVMap, inspectTexture, loadTextureFromFile, runPaintPipeline } from '../core/painter.js';
import {
  applyOpsWithPlugins,
  collectPreviewOverlays,
  normalizeEnabledPlugins,
  runPaintWithPlugins,
  runPluginAction,
} from '../core/plugins.js';
import { decodePNG, encodePNG } from '../core/png.js';
import { parseJSONWithComments } from '../core/json-safe.js';
import { renderContactSheetPNG, renderProjectPNG } from '../core/renderer.js';
import { renderProjectWithBlender } from '../core/blender-render.js';
import { isRustAcceleratorAvailable } from '../core/rust-bridge.js';
import { generateTemplateTexture, packUVAtlas } from '../core/uv.js';
import { validateProject } from '../core/validator.js';
import { validateFullPack } from '../core/pack-validator.js';
import { buildMcaddonBuffer } from '../core/zip.js';
import { resolveJailedPath } from '../server/security.js';

const ALLOWED_WORKSPACE_EXT = new Set(['.json', '.bbmodel', '.obj', '.mtl', '.stl', '.gltf', '.png']);

const TOOLS = [
  {
    name: 'bedrock_capabilities',
    description: 'Return the complete schema of all Bedrock geometry ops, procedural shape builders, paint ops, material styles, animation ops, display slots, camera presets, and workspace storage tools.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bedrock_list_files',
    description: 'List Bedrock project files, textures, animations, and exported meshes inside the jailed workspace directory.',
    inputSchema: {
      type: 'object',
      properties: {
        subdir: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_read_file',
    description: 'Read a jailed workspace file (.json, .bbmodel, .gltf, .obj, .mtl, .png, .stl). PNG/STL return base64.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_write_file',
    description: 'Write a jailed workspace file (.json, .bbmodel, .gltf, .obj, .mtl, .png, .stl), automatically creating parent directories.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string' },
        data: { type: 'object' },
        text: { type: 'string' },
        base64: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_delete_file',
    description: 'Delete a file inside the jailed workspace directory.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_preset_create',
    description: 'Create a starter Bedrock model or creature template (`empty`, `humanoid`, `crate`, `sword`, `block`, `quadruped`, `dragon`, `bird`, `fish`, `serpent`, `spider`, `small_biped`). Saves `.bbmodel` when output_path ends in `.bbmodel` or Bedrock `.geo.json` otherwise.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', enum: ['empty', 'humanoid', 'block', 'crate', 'sword', 'quadruped', 'dragon', 'bird', 'fish', 'serpent', 'spider', 'small_biped'] },
        identifier: { type: 'string' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_create',
    description: 'Build a complete Bedrock model from scratch in one shot (optional preset/creature template, declarative geometry/shape ops, auto UV pack, optional paint_ops). Saves `.bbmodel` (with embedded PNG + cube names) when output_path ends in `.bbmodel`.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', enum: ['empty', 'humanoid', 'block', 'crate', 'sword', 'quadruped', 'dragon', 'bird', 'fish', 'serpent', 'spider', 'small_biped'] },
        identifier: { type: 'string' },
        params: { type: 'object', description: 'Optional creature parameters: { scale, bodyScale, headScale, legLength, neckLength, wingspan, tailSegments, snapInt }.' },
        texture_preset: { type: 'string', enum: ['wolf', 'dragon', 'robin', 'ocean', 'spider', 'serpent', 'forest_spirit'], description: 'Optional automatic zone-aware creature texture painter preset.' },
        format: { type: 'string', enum: ['bedrock', 'bedrock_block'] },
        texture_width: { type: 'number' },
        texture_height: { type: 'number' },
        box_uv: { type: 'boolean' },
        ops: { type: 'array', items: { type: 'object' } },
        pack_uv: { type: 'boolean' },
        paint_ops: { type: 'array', items: { type: 'object' } },
        dry_run: { type: 'boolean', description: 'Return summary + validation without writing files.' },
        output_path: { type: 'string' },
        texture_output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_info',
    description: 'Inspect bones, cube names, locator names, embedded texture presence, animations, controllers, UV mode, and summary of a Bedrock model or `.bbmodel`.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
      },
    },
  },
  {
    name: 'bedrock_validate',
    description: 'Validate a Bedrock model, `.bbmodel`, animation, animation controller file, or an entire RP+BP pack directory via `pack_dir`.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        pack_dir: { type: 'string', description: 'Optional jailed RP+BP pack directory to run whole-pack validation.' },
        target_version: { type: 'string', description: 'Target Minecraft Bedrock version for pack validation (default 1.21.0).' },
      },
    },
  },
  {
    name: 'bedrock_edit',
    description: 'Apply declarative geometry, procedural shape (`add_shape`), recursive mirror/duplicate, UV, display transform, animation, or controller ops. Saves `.bbmodel` automatically when output_path ends in `.bbmodel`.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        ops: { type: 'array', items: { type: 'object' } },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Explicit opt-in plugin IDs to enable for this call.' },
        plugin_action: { type: 'object', description: 'Optional standalone plugin action { plugin, action, input } (requires plugin listed in plugins).' },
        pack_uv: { type: 'boolean' },
        dry_run: { type: 'boolean', description: 'Return diffProjects + validation without writing files.' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_pack_uv',
    description: 'Deterministically pack Box UV or per-face UV islands into a power-of-two texture atlas (preserves `.bbmodel` if output_path ends in `.bbmodel`).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        mode: { type: 'string', enum: ['box_uv', 'per_face'] },
        padding: { type: 'number' },
        texture_path: { type: 'string' },
        texture_output_path: { type: 'string' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_paint_texture',
    description: 'Paint a UV-aware pixel-art & procedural texture directly onto named cubes/wildcards/faces. Auto-loads embedded `.bbmodel` texture as base when available, can embed back into `.bbmodel` via `embed_into_path`, and supports `return_image: true`.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        base_texture_path: { type: 'string' },
        ops: { type: 'array', items: { type: 'object' } },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Explicit opt-in plugin IDs to enable for this call.' },
        output_path: { type: 'string' },
        embed_into_path: { type: 'string' },
        return_image: { type: 'boolean' },
      },
    },
  },
  {
    name: 'bedrock_texture_info',
    description: 'Return per-cube, per-face pixel coordinates and texture palette/UV-coverage inspection (auto-reads embedded `.bbmodel` texture).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        texture_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_texture_template',
    description: 'Generate a color-coded UV template PNG texture sheet for a Bedrock model.',
    inputSchema: {
      type: 'object',
      required: ['output_path'],
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        scale: { type: 'number' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_animate_edit',
    description: 'Create or edit Bedrock 1.8.0 animations declaratively inside either standalone `.animation.json` OR a `.bbmodel` project file.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        path: { type: 'string' },
        animations: { type: 'object' },
        ops: { type: 'array', items: { type: 'object' } },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Explicit opt-in plugin IDs to enable for this call.' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_controller_edit',
    description: 'Create or edit Bedrock 1.10.0 animation controllers declaratively (add/remove controller, add/update/remove state, add/remove transition, add/remove state animation) inside `.animation_controller.json` OR `.bbmodel`.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        path: { type: 'string' },
        controllers: { type: 'object' },
        ops: { type: 'array', items: { type: 'object' } },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_animate_sample',
    description: 'Sample bone poses from a Bedrock animation JSON or `.bbmodel` at a given timestamp.',
    inputSchema: {
      type: 'object',
      required: ['time'],
      properties: {
        path: { type: 'string' },
        animations: { type: 'object' },
        name: { type: 'string' },
        anim_stack: { type: 'array', description: 'Optional animation stack entries: [{ name, weight?, time? }] or animation name strings.' },
        time: { type: 'number' },
        entity_json_path: { type: 'string', description: 'Optional workspace path to a client_entity or attachable JSON to evaluate pre_animation.' },
        variable_placeholders: { type: 'string', description: 'Optional Blockbench variable_placeholders Molang script.' },
        env: { type: 'object' },
      },
    },
  },
  {
    name: 'bedrock_convert',
    description: 'Convert/export a Bedrock model or `.bbmodel` to bedrock, bedrock_old, voxel_shape, bbmodel, animation, animation_controller, obj (+ .mtl sidecar when textured), stl, or gltf (with embedded nearest-neighbor PNG texture).',
    inputSchema: {
      type: 'object',
      required: ['target'],
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        target: { type: 'string', enum: ['bedrock', 'bedrock_old', 'voxel_shape', 'bbmodel', 'animation', 'animation_controller', 'obj', 'stl', 'gltf'] },
        texture_path: { type: 'string' },
        output_path: { type: 'string' },
      },
    },
  },
  {
    name: 'bedrock_export_pack',
    description: 'Export a complete Bedrock asset pack into a jailed workspace folder (`.bbmodel`, `.geo.json`, `.png`, `.animation.json`, `.animation_controller.json`, `.gltf`, `.obj`+`.mtl`, `.stl`, and turnaround contact sheet PNG).',
    inputSchema: {
      type: 'object',
      required: ['out_dir'],
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        texture_path: { type: 'string' },
        out_dir: { type: 'string' },
        name: { type: 'string' },
        include_exports: { type: 'boolean' },
        include_turnaround: { type: 'boolean' },
        include_behavior_pack: { type: 'boolean', description: 'Also emit a matching Behavior Pack under behavior_pack/ (manifest, entities, loot table, spawn rules) and link spawn_egg.' },
        include_assets: { type: 'boolean', description: 'Also emit optional RP assets (custom materials, texts/en_US.lang, spawn-egg item texture, 64x64 pack_icon.png). Sounds and particles are request-only and produce no placeholders by default.' },
        sounds: { description: 'Sound config: false (default), "definitions", [{ event, file }], or legacy true (redefined to definitions-only without audio files).' },
        particles: { type: 'array', description: 'Requested particles: custom [{ file, texture?, alias? }] or spec [{ effect, texture?, ... }] (requires texture unless placeholder_particles: true).' },
        placeholder_sounds: { type: 'boolean', description: 'Explicitly opt in to silent placeholder WAV generation (reported in placeholder_assets).' },
        placeholder_particles: { type: 'boolean', description: 'Explicitly opt in to procedural placeholder particle sprite PNGs (reported in placeholder_assets).' },
        runtime_only: { type: 'boolean', description: 'Exclude source/*.bbmodel, exports/*, and previews/* so only runtime Bedrock files are emitted.' },
        mcaddon_path: { type: 'string', description: 'Optional jailed path to write a clean runtime-only .mcaddon ZIP archive.' },
        archetype: { type: 'string', description: 'Optional BP mob archetype: passive|neutral|hostile|mount|boss|flying_mob|aquatic_mob.' },
        movement: { type: 'string', description: 'Optional top-level BP movement preset (walk|fly|swim|climb|jump|amphibious|hover); overridden by behavior.movement when both are set.' },
        behavior: { type: 'object', description: 'Optional declarative BP behavior config (movement, attack, targetFamilies, breed, tame, anger, saddle, variants, boss, etc.).' },
        spawn_rules: { type: 'object', description: 'Optional spawn_rules config (biomes, brightness, weight, herd, surface/underground).' },
        loot_table: { type: 'object', description: 'Optional loot_table config (pools or drops[]).' },
        client_entity: { type: 'object', description: 'Optional client entity overrides (geometry, textures, materials, scripts, particle_effects, sound_effects).' },
        render_controller: { type: 'object', description: 'Optional render controller overrides (arrays, geometry, materials, textures, part_visibility, overlay_color).' },
        include_test_function: { type: 'boolean', description: 'Emit BP functions/test_<id>.mcfunction summon helper.' },
        entity_identifier: { type: 'string', description: 'Entity namespace identifier (default custom:<name>).' },
        health: { type: 'number', description: 'Behavior Pack minecraft:health max value (default 20).' },
        movement_speed: { type: 'number', description: 'Behavior Pack minecraft:movement value (default 0.25).' },
        spawn_egg_base: { type: 'string', description: 'Spawn egg base hex color (#RRGGBB).' },
        spawn_egg_overlay: { type: 'string', description: 'Spawn egg overlay hex color (#RRGGBB).' },
        show_locators: { type: 'boolean' },
        locators_xray: { type: 'boolean' },
      },
    },
  },
  {
    name: 'bedrock_render_png',
    description: 'Headlessly render a Bedrock model or `.bbmodel` (auto-uses embedded texture & animation when present) to a PNG file and optionally inline MCP image block (`return_image: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        texture_path: { type: 'string' },
        anim_path: { type: 'string' },
        anim_name: { type: 'string' },
        anim_stack: { type: 'array', description: 'Optional animation stack entries: [{ name, weight?, time? }] or animation name strings.' },
        time: { type: 'number' },
        entity_json_path: { type: 'string', description: 'Optional workspace path to a client_entity or attachable JSON to evaluate pre_animation.' },
        variable_placeholders: { type: 'string', description: 'Optional Blockbench variable_placeholders Molang script.' },
        env: { type: 'object' },
        life_sim: { type: 'object', description: 'Simulated Bedrock life queries merged into env: { time, ground_speed, is_baby, variant, has_rider, is_on_ground, ... }.' },
        output_path: { type: 'string' },
        view: { type: 'string', enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'] },
        yaw: { type: 'number' },
        pitch: { type: 'number' },
        mode: { type: 'string', enum: ['shaded', 'textured', 'lit', 'normals', 'wireframe', 'uv_heatmap'] },
        render_engine: { type: 'string', enum: ['software', 'blender'], description: 'Renderer tier: built-in fast software renderer (default) or optional external Blender beauty renderer.' },
        ssaa: { type: 'number', enum: [1, 2, 4], description: 'Software renderer supersampling factor (default 1).' },
        texture_filter: { type: 'string', enum: ['nearest', 'bilinear'], description: 'Software renderer texture filter (default bilinear for textured/lit, nearest for debug modes).' },
        perspective_correct: { type: 'boolean', description: 'Use 1/z perspective-correct UV interpolation in textured/lit modes (default true).' },
        blender_samples: { type: 'number', description: 'Blender Cycles samples (default 32).' },
        transparent: { type: 'boolean', description: 'Blender transparent film background (default false).' },
        blender_timeout: { type: 'number', description: 'Blender render timeout in ms (default 180000).' },
        wireframe: { type: 'boolean' },
        show_locators: { type: 'boolean' },
        locators_xray: { type: 'boolean' },
        show_bounds: { type: 'boolean', description: 'Draw visible_bounds (gold) and minecraft:collision_box (cyan) wireframe boxes.' },
        show_pivots: { type: 'boolean', description: 'Draw RGB axis gizmos at bone pivots and parent-child hierarchy connectors.' },
        pivots_xray: { type: 'boolean' },
        seat_position: { type: 'array', items: { type: 'number' }, description: 'Preview-only [x,y,z] seat marker in internal model coordinates.' },
        seat_locator: { type: 'string', description: 'Preview-only locator name for the seat marker crosshair.' },
        seat_xray: { type: 'boolean' },
        treadmill_speed: { type: 'number', description: 'Preview-only ground grid scroll speed (model units/sec).' },
        plugins: { type: 'array', items: { type: 'string' }, description: 'Explicit opt-in preview-class plugins (e.g. animated_platforms, reference_models, hitbox_guard).' },
        plugin_opts: { type: 'object', description: 'Optional per-plugin preview parameters.' },
        width: { type: 'number' },
        height: { type: 'number' },
        return_image: { type: 'boolean' },
      },
    },
  },
  {
    name: 'bedrock_render_sheet',
    description: 'Render a multi-angle turnaround contact sheet or multi-frame animation strip PNG (auto-uses embedded `.bbmodel` texture & animation) with optional inline MCP image block (`return_image: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        model: { type: 'object' },
        texture_path: { type: 'string' },
        views: { type: 'array', items: { type: 'string' } },
        anim_path: { type: 'string' },
        anim_name: { type: 'string' },
        frames: { type: 'number' },
        duration: { type: 'number' },
        cell_width: { type: 'number' },
        cell_height: { type: 'number' },
        cols: { type: 'number' },
        mode: { type: 'string', enum: ['shaded', 'textured', 'lit', 'normals', 'wireframe', 'uv_heatmap'] },
        ssaa: { type: 'number', enum: [1, 2, 4], description: 'Software renderer supersampling factor (default 1).' },
        texture_filter: { type: 'string', enum: ['nearest', 'bilinear'], description: 'Software renderer texture filter (default bilinear for textured/lit).' },
        perspective_correct: { type: 'boolean', description: 'Use 1/z perspective-correct UV interpolation (default true).' },
        entity_json_path: { type: 'string', description: 'Optional workspace path to a client_entity or attachable JSON to evaluate pre_animation.' },
        variable_placeholders: { type: 'string', description: 'Optional Blockbench variable_placeholders Molang script.' },
        env: { type: 'object' },
        life_sim: { type: 'object', description: 'Simulated Bedrock life queries merged into env: { time, ground_speed, is_baby, variant, has_rider, is_on_ground, ... }.' },
        show_locators: { type: 'boolean' },
        locators_xray: { type: 'boolean' },
        show_bounds: { type: 'boolean', description: 'Draw visible_bounds (gold) and minecraft:collision_box (cyan) wireframe boxes.' },
        show_pivots: { type: 'boolean', description: 'Draw RGB axis gizmos at bone pivots and parent-child hierarchy connectors.' },
        pivots_xray: { type: 'boolean' },
        seat_position: { type: 'array', items: { type: 'number' }, description: 'Preview-only [x,y,z] seat marker in internal model coordinates.' },
        seat_locator: { type: 'string', description: 'Preview-only locator name for the seat marker crosshair.' },
        seat_xray: { type: 'boolean' },
        treadmill_speed: { type: 'number', description: 'Preview-only ground grid scroll speed (model units/sec).' },
        output_path: { type: 'string' },
        return_image: { type: 'boolean' },
      },
    },
  },
  {
    name: 'bedrock_molang_eval',
    description: 'Safely parse, validate, and evaluate a Bedrock Molang expression (zero-eval AST).',
    inputSchema: {
      type: 'object',
      required: ['expression'],
      properties: {
        expression: { type: 'string' },
        env: { type: 'object' },
      },
    },
  },
  {
    name: 'bedrock_diff',
    description: 'Compute a structural diff between two Bedrock models or `.bbmodel` files.',
    inputSchema: {
      type: 'object',
      required: ['a_path', 'b_path'],
      properties: {
        a_path: { type: 'string' },
        b_path: { type: 'string' },
      },
    },
  },
];

function writeJailed(workspaceRoot, relPath, content) {
  const full = resolveJailedPath(workspaceRoot, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

function listWorkspaceFiles(root, dir = root, depth = 0, out = []) {
  if (depth > 4 || out.length >= 400) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target') continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      listWorkspaceFiles(root, full, depth + 1, out);
    } else if (e.isFile() && ALLOWED_WORKSPACE_EXT.has(extname(e.name).toLowerCase())) {
      const st = statSync(full);
      out.push({ path: relative(root, full).replace(/\\/g, '/'), size: st.size });
    }
  }
  return out;
}

function loadModelRaw(args, workspaceRoot) {
  if (args.model) return { raw: args.model, project: parseAnyBedrockJSON(args.model) };
  if (args.path) {
    const full = resolveJailedPath(workspaceRoot, args.path, { mustBeFile: true });
    const raw = parseJSONWithComments(readFileSync(full, 'utf8'));
    return { raw, project: parseAnyBedrockJSON(raw) };
  }
  throw new Error('Provide either `model` JSON object or jailed workspace `path`.');
}

function loadModel(args, workspaceRoot) {
  return loadModelRaw(args, workspaceRoot).project;
}

function wrapResult(data, pngBuffer = null) {
  const content = [{ type: 'text', text: JSON.stringify(data, null, 2) }];
  if (pngBuffer) {
    content.push({ type: 'image', data: pngBuffer.toString('base64'), mimeType: 'image/png' });
  }
  return { content };
}

async function callTool(name, args, workspaceRoot) {
  switch (name) {
    case 'bedrock_capabilities':
      return wrapResult(getCapabilities());
    case 'bedrock_list_files': {
      const base = args.subdir ? resolveJailedPath(workspaceRoot, args.subdir) : workspaceRoot;
      return wrapResult({ files: listWorkspaceFiles(workspaceRoot, base) });
    }
    case 'bedrock_read_file': {
      const full = resolveJailedPath(workspaceRoot, args.path, { mustBeFile: true });
      const ext = extname(full).toLowerCase();
      if (!ALLOWED_WORKSPACE_EXT.has(ext)) throw new Error(`Unsupported extension '${ext}'`);
      if (ext === '.png' || ext === '.stl') {
        const buf = readFileSync(full);
        return wrapResult({ path: args.path, bytes: buf.length, base64: buf.toString('base64') }, ext === '.png' ? buf : null);
      }
      const text = readFileSync(full, 'utf8');
      if (ext === '.obj' || ext === '.mtl') return wrapResult({ path: args.path, bytes: Buffer.byteLength(text), text });
      return wrapResult({ path: args.path, bytes: Buffer.byteLength(text), data: JSON.parse(text) });
    }
    case 'bedrock_write_file': {
      const ext = extname(args.path).toLowerCase();
      if (!ALLOWED_WORKSPACE_EXT.has(ext)) throw new Error(`Unsupported extension '${ext}'`);
      let buf;
      if (ext === '.png' || ext === '.stl') {
        if (typeof args.base64 !== 'string') throw new Error(`Writing '${ext}' requires string \`base64\``);
        buf = Buffer.from(args.base64, 'base64');
      } else if (args.data && typeof args.data === 'object') {
        buf = Buffer.from(JSON.stringify(args.data, null, 2) + '\n', 'utf8');
      } else if (typeof args.text === 'string') {
        buf = Buffer.from(args.text, 'utf8');
      } else {
        throw new Error('Provide `data` (JSON object), `text` (string), or `base64` (binary string).');
      }
      writeJailed(workspaceRoot, args.path, buf);
      return wrapResult({ saved: args.path, bytes: buf.length });
    }
    case 'bedrock_delete_file': {
      const full = resolveJailedPath(workspaceRoot, args.path, { mustBeFile: true });
      unlinkSync(full);
      return wrapResult({ deleted: args.path });
    }
    case 'bedrock_preset_create': {
      const project = createPresetProject(args.preset || 'humanoid', args.identifier || null);
      const compiled = serializeProjectForPath(project, args.output_path || '');
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({
        saved: args.output_path || null,
        format_saved: String(args.output_path || '').toLowerCase().endsWith('.bbmodel') ? 'bbmodel' : 'bedrock',
        summary: getProjectSummary(project),
        validation: validateProject(project),
        geometry: compiled,
      });
    }
    case 'bedrock_create': {
      const project = args.preset
        ? createPresetProject(args.preset, args.identifier || null, args.params || {})
        : createProject({
          format: args.format || 'bedrock',
          identifier: args.identifier || 'custom_model',
          texture_width: args.texture_width ?? 64,
          texture_height: args.texture_height ?? 64,
          box_uv: args.box_uv !== undefined ? Boolean(args.box_uv) : args.format !== 'bedrock_block',
        });
      if (args.identifier) project.identifier = String(args.identifier).replace(/^geometry\./, '');
      const results = (args.ops || []).map((op) => applyProjectOp(project, op));
      const atlas = args.pack_uv ? packUVAtlas(project) : null;
      let texInfo = null;
      if (args.texture_preset) {
        const paintedPreset = applyTexturePreset(project, { preset: args.texture_preset });
        attachEmbeddedTexturePNG(project, paintedPreset.png, `${project.identifier}.png`);
        if (args.texture_output_path) writeJailed(workspaceRoot, args.texture_output_path, paintedPreset.png);
        texInfo = { saved: args.texture_output_path || 'embedded', preset: paintedPreset.preset, ops_applied: paintedPreset.ops_applied, zones_painted: paintedPreset.zones_painted };
      }
      if (args.paint_ops) {
        const painted = runPaintPipeline(project, args.paint_ops);
        attachEmbeddedTexturePNG(project, painted.png, `${project.identifier}.png`);
        if (args.texture_output_path) writeJailed(workspaceRoot, args.texture_output_path, painted.png);
        texInfo = { saved: args.texture_output_path || 'embedded', ...inspectTexture(painted.texture, project) };
      }
      if (args.dry_run) {
        return wrapResult({
          dry_run: true,
          saved: null,
          ops_applied: results.length,
          atlas,
          texture: texInfo,
          summary: getProjectSummary(project),
          validation: validateProject(project),
        });
      }
      const compiled = serializeProjectForPath(project, args.output_path || '');
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({
        saved: args.output_path || null,
        format_saved: String(args.output_path || '').toLowerCase().endsWith('.bbmodel') ? 'bbmodel' : 'bedrock',
        ops_applied: results.length,
        atlas,
        texture: texInfo,
        summary: getProjectSummary(project),
        validation: validateProject(project),
        geometry: compiled,
      });
    }
    case 'bedrock_info': {
      const project = loadModel(args, workspaceRoot);
      return wrapResult({
        summary: getProjectSummary(project),
        has_embedded_texture: Boolean(extractEmbeddedTexturePNG(project)),
        bones: project.bones.map((b) => ({ name: b.name, parent: b.parent, pivot: b.origin, binding: b.binding })),
        cube_names: project.cubes.map((c) => c.name),
        locator_names: project.locators.map((l) => l.name),
        animations: (project.animations || []).map((a) => ({ name: a.name, length: a.length, loop: a.loop })),
        animation_controllers: (project.animation_controllers || []).map((c) => ({ name: c.name, initial_state: c.initial_state, states: (c.states || []).map((s) => s.name) })),
      });
    }
    case 'bedrock_validate': {
      if (args.pack_dir) {
        return wrapResult(validateFullPack(resolveJailedPath(workspaceRoot, args.pack_dir), { targetVersion: args.target_version || '1.21.0' }));
      }
      const project = loadModel(args, workspaceRoot);
      return wrapResult({ summary: getProjectSummary(project), validation: validateProject(project) });
    }
    case 'bedrock_edit': {
      if (args.plugin_action && typeof args.plugin_action === 'object') {
        const pa = args.plugin_action;
        const out = await runPluginAction(String(pa.plugin || ''), String(pa.action || ''), pa.input || {}, args.plugins || [], { workspaceRoot });
        return wrapResult(out);
      }
      const { raw: existingRaw, project } = loadModelRaw(args, workspaceRoot);
      const beforeProj = args.dry_run ? cloneProject(project) : null;
      const { results, enabled_plugins } = await applyOpsWithPlugins(project, args.ops || [], args.plugins, applyProjectOp, { workspaceRoot });
      const pluginEcho = enabled_plugins.length > 0 ? { enabled_plugins } : {};
      if (args.pack_uv) packUVAtlas(project);
      if (args.dry_run) {
        return wrapResult({
          dry_run: true,
          saved: null,
          ...pluginEcho,
          results,
          diff: diffProjects(beforeProj, project),
          summary: getProjectSummary(project),
          validation: validateProject(project),
        });
      }
      const outPath = args.output_path || args.path || '';
      const compiled = serializeProjectForPath(project, outPath, existingRaw);
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({
        saved: args.output_path || null,
        format_saved: String(outPath).toLowerCase().endsWith('.bbmodel') ? 'bbmodel' : 'bedrock',
        ...pluginEcho,
        results,
        summary: getProjectSummary(project),
        validation: validateProject(project),
        geometry: compiled,
      });
    }
    case 'bedrock_pack_uv': {
      const { raw: existingRaw, project } = loadModelRaw(args, workspaceRoot);
      const srcTex = args.texture_path
        ? loadTextureFromFile(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true }))
        : null;
      const atlas = packUVAtlas(project, { mode: args.mode, padding: args.padding, ...(srcTex ? { texture: srcTex } : {}) });
      if (atlas.texture && args.texture_output_path) {
        writeJailed(workspaceRoot, args.texture_output_path, encodePNG(atlas.texture.width, atlas.texture.height, atlas.texture.rgba));
      }
      const { texture: _dropped, ...atlasSummary } = atlas;
      const compiled = serializeProjectForPath(project, args.output_path || args.path || '', existingRaw);
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({ atlas: atlasSummary, saved: args.output_path || null, texture_saved: args.texture_output_path || null, geometry: compiled });
    }
    case 'bedrock_paint_texture': {
      const project = loadModel(args, workspaceRoot);
      const embeddedPng = extractEmbeddedTexturePNG(project);
      const baseTex = args.base_texture_path
        ? loadTextureFromFile(resolveJailedPath(workspaceRoot, args.base_texture_path, { mustBeFile: true }))
        : (embeddedPng ? decodePNG(embeddedPng) : null);
      const painted = await runPaintWithPlugins(
        project,
        args.ops || [],
        baseTex,
        args.plugins,
        { createTexture, applyPaintOp, encodePNG },
        { workspaceRoot }
      );
      const pluginEcho = painted.enabled_plugins.length > 0 ? { enabled_plugins: painted.enabled_plugins } : {};
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, painted.png);
      if (args.embed_into_path) {
        attachEmbeddedTexturePNG(project, painted.png, args.output_path ? basename(args.output_path) : `${project.identifier}.png`);
        writeJailed(workspaceRoot, args.embed_into_path, JSON.stringify(serializeProjectForPath(project, args.embed_into_path), null, 2) + '\n');
      }
      return wrapResult({
        saved: args.output_path || null,
        embedded_into: args.embed_into_path || null,
        ...pluginEcho,
        ops_applied: painted.results.length,
        bytes: painted.png.length,
        inspect: inspectTexture(painted.texture, project),
      }, args.return_image ? painted.png : null);
    }
    case 'bedrock_texture_info': {
      const project = loadModel(args, workspaceRoot);
      const embeddedPng = extractEmbeddedTexturePNG(project);
      const tex = args.texture_path
        ? loadTextureFromFile(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true }))
        : (embeddedPng ? decodePNG(embeddedPng) : null);
      return wrapResult({
        texture_size: [project.texture_width, project.texture_height],
        box_uv: project.box_uv,
        has_embedded_texture: Boolean(embeddedPng),
        uv_map: describeCubeUVMap(project),
        texture_inspect: tex ? inspectTexture(tex, project) : null,
      });
    }
    case 'bedrock_texture_template': {
      const project = loadModel(args, workspaceRoot);
      const tex = generateTemplateTexture(project, { scale: args.scale ?? 4, background: true });
      writeJailed(workspaceRoot, args.output_path, tex.png);
      return wrapResult({ saved: args.output_path, width: tex.width, height: tex.height, bytes: tex.png.length });
    }
    case 'bedrock_animate_edit': {
      let targetProj = null;
      let anims = [];
      if (args.animations) anims = parseBedrockAnimations(args.animations);
      else if (args.path) {
        const full = resolveJailedPath(workspaceRoot, args.path);
        if (existsSync(full)) {
          const raw = parseJSONWithComments(readFileSync(full, 'utf8'));
          if (args.path.toLowerCase().endsWith('.bbmodel')) {
            targetProj = parseAnyBedrockJSON(raw);
            anims = targetProj.animations || [];
          } else {
            anims = parseBedrockAnimations(raw);
          }
        }
      }
      const enabled = normalizeEnabledPlugins(args.plugins);
      const tempProj = targetProj || createProject({ identifier: 'animations' });
      tempProj.animations = anims;
      const { results } = await applyOpsWithPlugins(
        tempProj,
        args.ops || [],
        enabled,
        (_p, op) => {
          const r = applyAnimationOp(tempProj.animations, op);
          tempProj.animations = r.animations;
          return r.result;
        },
        { workspaceRoot }
      );
      anims = tempProj.animations;
      const pluginEcho = enabled.length > 0 ? { enabled_plugins: enabled } : {};
      const outBbmodel = typeof args.output_path === 'string' && args.output_path.toLowerCase().endsWith('.bbmodel');
      if (outBbmodel || (targetProj && !args.output_path)) {
        const proj = targetProj || createProject({ identifier: 'animations' });
        proj.animations = anims;
        const compiled = compileBBModel(proj);
        if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
        return wrapResult({ saved: args.output_path || null, embedded_in_bbmodel: true, ...pluginEcho, ops_applied: results.length, animations: anims.map((a) => ({ name: a.name, length: a.length, loop: a.loop })) });
      }
      const compiled = compileBedrockAnimations(anims);
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({ saved: args.output_path || null, ...pluginEcho, ops_applied: results.length, animations: compiled });
    }
    case 'bedrock_controller_edit': {
      let targetProj = null;
      let ctrls = [];
      if (args.controllers) ctrls = parseAnimationControllers(args.controllers);
      else if (args.path) {
        const full = resolveJailedPath(workspaceRoot, args.path);
        if (existsSync(full)) {
          const raw = parseJSONWithComments(readFileSync(full, 'utf8'));
          if (args.path.toLowerCase().endsWith('.bbmodel')) {
            targetProj = parseAnyBedrockJSON(raw);
            ctrls = targetProj.animation_controllers || [];
          } else {
            ctrls = parseAnimationControllers(raw);
          }
        }
      }
      const results = [];
      for (const op of args.ops || []) {
        const r = applyControllerOp(ctrls, op);
        ctrls = r.animation_controllers;
        results.push(r.result);
      }
      const outBbmodel = typeof args.output_path === 'string' && args.output_path.toLowerCase().endsWith('.bbmodel');
      if (outBbmodel || (targetProj && !args.output_path)) {
        const proj = targetProj || createProject({ identifier: 'controllers' });
        proj.animation_controllers = ctrls;
        const compiled = compileBBModel(proj);
        if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
        return wrapResult({ saved: args.output_path || null, embedded_in_bbmodel: true, ops_applied: results.length, animation_controllers: ctrls.map((c) => ({ name: c.name, initial_state: c.initial_state })) });
      }
      const compiled = compileAnimationControllers(ctrls);
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, JSON.stringify(compiled, null, 2) + '\n');
      return wrapResult({ saved: args.output_path || null, ops_applied: results.length, animation_controllers: compiled });
    }
    case 'bedrock_animate_sample': {
      const animProj = args.animations
        ? parseAnyBedrockJSON(args.animations)
        : parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.path, { mustBeFile: true }), 'utf8')));
      const atTime = Number(args.time) || 0;
      const baseEnv = args.env || {};
      const preAnim = args.entity_json_path
        ? (() => {
            const ent = parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.entity_json_path, { mustBeFile: true }), 'utf8'));
            return ent?.['minecraft:client_entity']?.description?.scripts?.pre_animation
              || ent?.['minecraft:attachable']?.description?.scripts?.pre_animation
              || null;
          })()
        : null;
      const built = buildPreviewEnv({
        baseEnv,
        variablePlaceholders: args.variable_placeholders ?? animProj.variable_placeholders ?? null,
        preAnimation: preAnim,
        overrideVariables: baseEnv.variable || baseEnv.v || null,
        time: atTime,
      });
      if (Array.isArray(args.anim_stack) && args.anim_stack.length > 0) {
        const stackEntries = args.anim_stack.map((item) => {
          const nm = typeof item === 'string' ? item : item.name;
          const anim = resolveAnimationByName(animProj.animations, nm);
          if (!anim) throw new Error(`Animation '${nm}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
          return { animation: anim, weight: typeof item === 'object' ? item.weight : undefined, time: typeof item === 'object' ? item.time : undefined };
        });
        return wrapResult({ stack: args.anim_stack, ...sampleAnimationStack(stackEntries, atTime, built.env) });
      }
      const anim = resolveAnimationByName(animProj.animations, args.name);
      if (args.name && !anim) {
        throw new Error(`Animation '${args.name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
      }
      if (!anim) throw new Error('Animation not found');
      return wrapResult({ animation: anim.name, ...sampleAnimationPose(anim, atTime, built.env) });
    }
    case 'bedrock_convert': {
      const project = loadModel(args, workspaceRoot);
      const texPng = args.texture_path
        ? readFileSync(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true }))
        : extractEmbeddedTexturePNG(project);
      const t = args.target;
      let content;
      let mtlPath = null;
      if (t === 'bedrock') content = JSON.stringify(compileBedrockGeometry(project), null, 2) + '\n';
      else if (t === 'bedrock_old') content = JSON.stringify(compileLegacyBedrockGeometry(project), null, 2) + '\n';
      else if (t === 'voxel_shape') content = JSON.stringify(compileVoxelShape(project), null, 2) + '\n';
      else if (t === 'bbmodel') content = JSON.stringify(compileBBModel(project), null, 2) + '\n';
      else if (t === 'animation') content = JSON.stringify(compileBedrockAnimations(project.animations), null, 2) + '\n';
      else if (t === 'animation_controller') content = JSON.stringify(compileAnimationControllers(project.animation_controllers), null, 2) + '\n';
      else if (t === 'obj') {
        if (args.output_path && texPng) {
          mtlPath = args.output_path.replace(/\.obj$/i, '') + '.mtl';
          content = exportOBJ(project, { mtlName: basename(mtlPath) });
          writeJailed(workspaceRoot, mtlPath, generateMTL(`${project.identifier || 'model'}_mat`, args.texture_path ? basename(args.texture_path) : `${project.identifier}.png`));
        } else {
          content = exportOBJ(project);
        }
      } else if (t === 'stl') content = exportSTL(project);
      else if (t === 'gltf') content = JSON.stringify(exportGLTF(project, { texturePng: texPng }), null, 2) + '\n';
      else throw new Error(`Unknown export target '${t}'`);
      if (args.output_path) {
        writeJailed(workspaceRoot, args.output_path, content);
        return wrapResult({ saved: args.output_path, mtl: mtlPath, target: t, embedded_texture: Boolean(texPng && t === 'gltf'), bytes: Buffer.byteLength(content) });
      }
      return wrapResult({ target: t, bytes: Buffer.byteLength(content), preview: Buffer.isBuffer(content) ? content.subarray(0, 128).toString('base64') : content.slice(0, 4000) });
    }
    case 'bedrock_export_pack': {
      const project = loadModel(args, workspaceRoot);
      const texPng = args.texture_path
        ? readFileSync(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true }))
        : null;
      resolveJailedPath(workspaceRoot, args.out_dir);
      const metaOut = {};
      const rpCfg = {};
      if (args.sounds !== undefined) rpCfg.sounds = args.sounds;
      if (args.particles !== undefined) rpCfg.particles = args.particles;
      if (args.placeholder_sounds === true) rpCfg.placeholder_sounds = true;
      if (args.placeholder_particles === true) rpCfg.placeholder_particles = true;
      const hasRpOverrides = Object.keys(rpCfg).length > 0;
      const artifacts = buildBedrockPackArtifacts(project, {
        name: args.name || project.identifier,
        texturePng: texPng,
        runtimeOnly: Boolean(args.runtime_only),
        workspaceRoot,
        metaOut,
        includeExports: !args.runtime_only && args.include_exports !== false,
        includeTurnaround: !args.runtime_only && args.include_turnaround !== false,
        includeBehaviorPack: Boolean(args.include_behavior_pack || args.mcaddon_path || args.archetype || args.behavior || args.movement),
        includeAssets: Boolean(args.include_assets || args.mcaddon_path || hasRpOverrides),
        rpAssets: hasRpOverrides ? rpCfg : undefined,
        archetype: args.archetype,
        movement: args.movement,
        behavior: args.behavior,
        spawnRules: args.spawn_rules,
        lootTable: args.loot_table,
        clientEntity: args.client_entity,
        renderController: args.render_controller,
        includeTestFunction: Boolean(args.include_test_function),
        entityIdentifier: args.entity_identifier,
        health: args.health,
        movementSpeed: args.movement_speed,
        spawnEggBase: args.spawn_egg_base,
        spawnEggOverlay: args.spawn_egg_overlay,
        showLocators: Boolean(args.show_locators),
        locatorsXray: Boolean(args.locators_xray),
      });
      const written = [];
      for (const [rel, data] of Object.entries(artifacts)) {
        const targetRel = join(args.out_dir, rel).replace(/\\/g, '/');
        writeJailed(workspaceRoot, targetRel, data);
        written.push({ path: targetRel, bytes: Buffer.byteLength(data) });
      }
      let mcaddon = null;
      if (args.mcaddon_path) {
        const rpFiles = {};
        const bpFiles = {};
        for (const [k, v] of Object.entries(artifacts)) {
          if (k.startsWith('behavior_pack/')) bpFiles[k.slice('behavior_pack/'.length)] = v;
          else rpFiles[k] = v;
        }
        const mcBuf = buildMcaddonBuffer({ name: args.name || project.identifier, rpFiles, bpFiles });
        writeJailed(workspaceRoot, args.mcaddon_path, mcBuf);
        mcaddon = { path: args.mcaddon_path, bytes: mcBuf.length };
      }
      const validation = validateFullPack(artifacts, { allowPlaceholderSounds: rpCfg.placeholder_sounds === true });
      return wrapResult({ out_dir: args.out_dir, mcaddon, placeholder_assets: metaOut.placeholder_assets || [], validation, files: written });
    }
    case 'bedrock_render_png': {
      const project = loadModel(args, workspaceRoot);
      const embeddedPng = extractEmbeddedTexturePNG(project);
      const texture = args.texture_path
        ? decodePNG(readFileSync(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true })))
        : (embeddedPng ? decodePNG(embeddedPng) : null);
      const atTime = Number(args.time ?? 0);
      const baseEnv = args.env || {};
      const preAnim = args.entity_json_path
        ? (() => {
            const ent = parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.entity_json_path, { mustBeFile: true }), 'utf8'));
            return ent?.['minecraft:client_entity']?.description?.scripts?.pre_animation
              || ent?.['minecraft:attachable']?.description?.scripts?.pre_animation
              || null;
          })()
        : null;
      const built = buildPreviewEnv({
        baseEnv,
        lifeSim: args.life_sim || null,
        variablePlaceholders: args.variable_placeholders ?? project.variable_placeholders ?? null,
        preAnimation: preAnim,
        overrideVariables: baseEnv.variable || baseEnv.v || null,
        time: atTime,
      });
      let pose = null;
      if (Array.isArray(args.anim_stack) && args.anim_stack.length > 0) {
        const animProj = args.anim_path
          ? parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.anim_path, { mustBeFile: true }), 'utf8')))
          : project;
        const stackEntries = args.anim_stack.map((item) => {
          const nm = typeof item === 'string' ? item : item.name;
          const anim = resolveAnimationByName(animProj.animations, nm);
          if (!anim) {
            throw new Error(`Animation '${nm}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
          }
          return { animation: anim, weight: typeof item === 'object' ? item.weight : undefined, time: typeof item === 'object' ? item.time : undefined };
        });
        pose = sampleAnimationStack(stackEntries, atTime, built.env).pose;
      } else if (args.anim_path) {
        const animProj = parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.anim_path, { mustBeFile: true }), 'utf8')));
        const anim = resolveAnimationByName(animProj.animations, args.anim_name);
        if (args.anim_name && !anim) {
          throw new Error(`Animation '${args.anim_name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        }
        if (anim) pose = sampleAnimationPose(anim, atTime, built.env).pose;
      } else if (args.anim_name) {
        const anim = resolveAnimationByName(project.animations, args.anim_name);
        if (!anim) {
          throw new Error(`Animation '${args.anim_name}' not found. Available: ${(project.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        }
        pose = sampleAnimationPose(anim, atTime, built.env).pose;
      }
      const previewInfo = args.plugins
        ? await collectPreviewOverlays(project, args.plugins, { ...(args.plugin_opts || {}), time: atTime })
        : { enabled_plugins: [], cubes: [], overlays: [] };
      const renderProj = previewInfo.cubes.length > 0
        ? (() => { const cp = cloneProject(project); cp.cubes.push(...previewInfo.cubes); return cp; })()
        : project;
      const renderEngine = String(args.render_engine || 'software').toLowerCase();
      const rendered = renderEngine === 'blender'
        ? await renderProjectWithBlender(renderProj, {
            view: args.view || 'iso',
            yaw: args.yaw,
            pitch: args.pitch,
            width: args.width ?? 512,
            height: args.height ?? 512,
            samples: args.blender_samples ?? 32,
            transparent: Boolean(args.transparent),
            timeoutMs: args.blender_timeout ?? 180_000,
            texturePng: texture ? encodePNG(texture.width, texture.height, texture.rgba) : null,
            pose,
          })
        : renderProjectPNG(renderProj, {
            view: args.view || 'iso',
            yaw: args.yaw,
            pitch: args.pitch,
            mode: args.mode || (texture ? 'textured' : 'shaded'),
            ssaa: args.ssaa ?? 1,
            texture_filter: args.texture_filter,
            perspective_correct: args.perspective_correct,
            wireframe: Boolean(args.wireframe),
            showLocators: Boolean(args.show_locators),
            locatorsXray: Boolean(args.locators_xray),
            showBounds: Boolean(args.show_bounds),
            showPivots: Boolean(args.show_pivots),
            pivotsXray: args.pivots_xray !== false,
            seatPosition: args.seat_locator || args.seat_position || undefined,
            seatMarkerXray: Boolean(args.seat_xray),
            ...(args.treadmill_speed !== undefined ? { treadmillOffset: atTime * Number(args.treadmill_speed || 0) } : {}),
            width: args.width ?? 512,
            height: args.height ?? 512,
            texture,
            pose,
          });
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, rendered.png);
      return wrapResult({
        saved: args.output_path || null,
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
      }, args.return_image ? rendered.png : null);
    }
    case 'bedrock_render_sheet': {
      const project = loadModel(args, workspaceRoot);
      const embeddedPng = extractEmbeddedTexturePNG(project);
      const texture = args.texture_path
        ? decodePNG(readFileSync(resolveJailedPath(workspaceRoot, args.texture_path, { mustBeFile: true })))
        : (embeddedPng ? decodePNG(embeddedPng) : null);
      let frames = [];
      if (args.anim_path || args.anim_name) {
        const animProj = args.anim_path
          ? parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.anim_path, { mustBeFile: true }), 'utf8')))
          : project;
        const anim = resolveAnimationByName(animProj.animations, args.anim_name);
        if (args.anim_name && !anim) {
          throw new Error(`Animation '${args.anim_name}' not found. Available: ${(animProj.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        }
        if (!anim) throw new Error('Animation not found');
        const count = Math.max(2, Math.min(16, Number(args.frames ?? 6)));
        const duration = Number(args.duration ?? (anim.length > 0 ? anim.length : 1));
        const baseEnv = args.env || {};
        const preAnim = args.entity_json_path
          ? (() => {
              const ent = parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.entity_json_path, { mustBeFile: true }), 'utf8'));
              return ent?.['minecraft:client_entity']?.description?.scripts?.pre_animation
                || ent?.['minecraft:attachable']?.description?.scripts?.pre_animation
                || null;
            })()
          : null;
        for (let i = 0; i < count; i++) {
          const ft = (duration * i) / count;
          const built = buildPreviewEnv({
            baseEnv,
            lifeSim: args.life_sim || null,
            variablePlaceholders: args.variable_placeholders ?? project.variable_placeholders ?? null,
            preAnimation: preAnim,
            overrideVariables: baseEnv.variable || baseEnv.v || null,
            time: ft,
          });
          frames.push({
            view: args.view || 'iso',
            pose: sampleAnimationPose(anim, ft, built.env).pose,
            ...(args.treadmill_speed !== undefined ? { treadmillOffset: ft * Number(args.treadmill_speed || 0) } : {}),
          });
        }
      } else {
        const views = Array.isArray(args.views) && args.views.length > 0 ? args.views : ['iso', 'front', 'right', 'back'];
        frames = views.map((v) => ({ view: v }));
      }
      const sheet = renderContactSheetPNG(project, {
        cellWidth: args.cell_width ?? 256,
        cellHeight: args.cell_height ?? 256,
        cols: args.cols,
        frames,
        mode: args.mode || (texture ? 'textured' : 'shaded'),
        ssaa: args.ssaa ?? 1,
        texture_filter: args.texture_filter,
        perspective_correct: args.perspective_correct,
        wireframe: Boolean(args.wireframe),
        showLocators: Boolean(args.show_locators),
        locatorsXray: Boolean(args.locators_xray),
        showBounds: Boolean(args.show_bounds),
        showPivots: Boolean(args.show_pivots),
        pivotsXray: args.pivots_xray !== false,
        seatPosition: args.seat_locator || args.seat_position || undefined,
        seatMarkerXray: Boolean(args.seat_xray),
        texture,
      });
      if (args.output_path) writeJailed(workspaceRoot, args.output_path, sheet.png);
      return wrapResult({
        saved: args.output_path || null,
        width: sheet.width,
        height: sheet.height,
        cols: sheet.cols,
        rows: sheet.rows,
        frames: sheet.frames,
        render_engine: sheet.render_engine,
        engine: sheet.engine,
        mode: sheet.mode,
        ssaa: sheet.ssaa,
        texture_filter: sheet.texture_filter,
        perspective_correct: sheet.perspective_correct,
        duration_ms: sheet.duration_ms,
        bytes: sheet.png.length,
      }, args.return_image ? sheet.png : null);
    }
    case 'bedrock_molang_eval': {
      const check = validateMolang(args.expression);
      if (!check.ok) throw new Error(check.error);
      return wrapResult({
        ok: true,
        value: evalMolang(args.expression, args.env || {}),
        symbols: check.symbols,
        unknown_math_functions: check.unknown_math_functions,
        unknown_calls: check.unknown_calls,
        unknown_namespaces: check.unknown_namespaces,
      });
    }
    case 'bedrock_diff': {
      const a = parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.a_path, { mustBeFile: true }), 'utf8')));
      const b = parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, args.b_path, { mustBeFile: true }), 'utf8')));
      return wrapResult(diffProjects(a, b));
    }
    default:
      throw new Error(`Unknown MCP tool '${name}'`);
  }
}

export function startMcpStdioServer(workspaceRoot = process.cwd()) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  function write(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n');
  }

  // Serialize stdin requests so pipelined JSON-RPC lines execute strictly in order.
  let queue = Promise.resolve();
  async function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }

    const { id, method, params } = req;
    if (method === 'notifications/initialized') return;

    try {
      if (method === 'initialize') {
        write({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: {
              name: 'bedrock-bb',
              version: '1.9.0',
              engine: 'node',
            },
          },
        });
      } else if (method === 'ping') {
        write({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        const resObj = await callTool(params?.name, params?.arguments || {}, workspaceRoot);
        write({ jsonrpc: '2.0', id, result: resObj });
      } else {
        write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      write({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{
            type: 'text',
            text: err.pluginError
              ? JSON.stringify(err.pluginError)
              : err.renderError
                ? JSON.stringify(err.renderError)
                : (err.code && err.fix ? JSON.stringify({ error: err.code, message: err.message, fix: err.fix }) : String(err.message || err)),
          }],
        },
      });
    }
  }
  rl.on('line', (line) => {
    queue = queue.then(() => handleLine(line));
  });
}
