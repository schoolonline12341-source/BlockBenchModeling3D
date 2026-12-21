/**
 * Opt-in plugin loader & approval gate for `bedrock-bb`.
 *
 * Design invariants:
 * - Zero plugins are enabled by default.
 * - Built-in core modules never import or execute plugin code unless the caller
 *   explicitly passes `plugins: ["<id>", ...]` (CLI: `--plugin <id>`).
 * - Metadata returned by `getPluginCapabilities()` is purely static — listing
 *   available plugins never executes plugin modules.
 * - Unknown plugin IDs throw a structured `{ error: 'unknown_plugin', ... }`.
 * - Calling an opt-in plugin op/action without enabling its plugin throws
 *   `{ error: 'plugin_not_enabled', plugin, fix }`.
 * - `enabled_plugins` is echoed in API/CLI/MCP responses only — never written
 *   into `.geo.json`, `.animation.json`, `.bbmodel`, or exported packs.
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGINS_DIR = path.resolve(__dirname, '../../plugins');

/**
 * Static read-only catalog of every opt-in plugin shipped under repo-root `plugins/<id>/`.
 * Zero runtime execution until dynamically imported on explicit approval.
 */
export const PLUGIN_CATALOG = [
  {
    id: 'minecraft_entity_wizard',
    name: 'Minecraft Entity Wizard (Headless)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Clean-room Bedrock entity scaffolding wizard (RP + BP + geo + animations + spawn egg + icon) from creature archetypes.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/minecraft_entity_wizard',
      author: 'JannisX11 & Mojang Studios',
      version: '1.8.3',
      license: 'No per-plugin license file in upstream folder (clean-room concept reimplementation; zero upstream code or Mojang preset data copied)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['scaffold_entity'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      scaffold_entity: {
        required: ['name'],
        properties: {
          name: { type: 'string' },
          namespace: { type: 'string' },
          template: { enum: ['quadruped', 'dragon', 'bird', 'fish', 'serpent', 'spider', 'small_biped', 'humanoid'] },
          archetype: { enum: ['passive', 'neutral', 'hostile', 'mount', 'boss', 'flying_mob', 'aquatic_mob'] },
          movement: { enum: ['walk', 'fly', 'swim', 'climb', 'jump', 'amphibious', 'hover'] },
          texture_preset: { type: 'string' },
          health: { type: 'number' },
          scale: { type: 'number' },
        },
      },
    },
  },
  {
    id: 'two_bone_ik',
    name: 'IK Tools Extension (FABRIK, Aim, Spline, Blend)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Extends built-in 2-bone IK with FABRIK multi-bone chains, aim/look-at IK, cubic spline IK, IK/FK blending, and frame-range baking.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/two_bone_ik',
      author: 'dh',
      version: '2.6.1',
      license: 'No per-plugin license file in upstream folder (clean-room concept reimplementation)',
    },
    geometry_ops: {},
    animation_ops: {
      solve_fabrik_ik: ['animation', 'bones (string[])', 'target ([x,y,z])', 'time?', 'iterations?', 'tolerance?', 'blend? (0..1)'],
      solve_aim_ik: ['animation', 'bone', 'target ([x,y,z])', 'time?', 'forward_axis?', 'blend? (0..1)'],
      solve_spline_ik: ['animation', 'bones (string[])', 'points ([[x,y,z],...])', 'time?', 'blend? (0..1)'],
      bake_ik_range: ['animation', 'mode (fabrik|aim|spline)', 'bones?', 'bone?', 'target?', 'points?', 'start_time?', 'end_time?', 'fps?', 'blend?'],
    },
    paint_ops: {},
    actions: [],
    op_schemas: {
      solve_fabrik_ik: { type: 'object', required: ['type', 'animation', 'bones', 'target'], properties: { type: { const: 'solve_fabrik_ik' }, animation: { type: 'string' }, bones: { type: 'array', items: { type: 'string' } }, target: { type: 'array', items: { type: 'number' } }, time: { type: 'number' }, iterations: { type: 'integer' }, tolerance: { type: 'number' }, blend: { type: 'number' } } },
      solve_aim_ik: { type: 'object', required: ['type', 'animation', 'bone', 'target'], properties: { type: 'object' } },
      solve_spline_ik: { type: 'object', required: ['type', 'animation', 'bones', 'points'], properties: { type: { const: 'solve_spline_ik' }, animation: { type: 'string' }, bones: { type: 'array' }, points: { type: 'array' }, time: { type: 'number' }, blend: { type: 'number' } } },
      bake_ik_range: { type: 'object', required: ['type', 'animation', 'mode'], properties: { type: { const: 'bake_ik_range' }, animation: { type: 'string' }, mode: { enum: ['fabrik', 'aim', 'spline'] }, start_time: { type: 'number' }, end_time: { type: 'number' }, fps: { type: 'number' }, blend: { type: 'number' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'gltf_importer',
    name: 'glTF 2.0 Importer',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Pure-JS glTF 2.0 JSON importer converting node hierarchy into Bedrock bones and bounding-box or voxelized cubes with scale conversion.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_importer',
      author: '0x13F',
      version: '1.2.1',
      license: 'MIT (LICENSE.MD present upstream; clean-room pure-JS implementation)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['import_gltf'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      import_gltf: {
        required: ['gltf'],
        properties: { gltf: { type: 'object' }, name: { type: 'string' }, scale: { type: 'number' }, mode: { enum: ['bbox', 'voxelize'] }, voxel_size: { type: 'number' } },
      },
    },
  },
  {
    id: 'gltf_to_minecraft',
    name: 'glTF/OBJ to Minecraft Cube Converter',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Converts glTF JSON or OBJ triangle meshes into greedy-merged Bedrock cubes (folds mesh_to_cube_converter and modded_entity_texture_remapper concepts).',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_to_minecraft',
      author: 'MopicMP (plus mesh_to_cube_converter: Ewan Howell; modded_entity_texture_remapper: Globox_Z)',
      version: '0.1.2',
      license: 'MIT (gltf_to_minecraft, modded_entity_texture_remapper); no license file in mesh_to_cube_converter folder (clean-room implementation)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['obj_to_cubes', 'gltf_to_cubes', 'remap_texture_uvs'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      obj_to_cubes: { required: ['obj'], properties: { obj: { type: 'string' }, name: { type: 'string' }, scale: { type: 'number' }, voxel_size: { type: 'number' }, max_cubes: { type: 'integer' } } },
      gltf_to_cubes: { required: ['gltf'], properties: { gltf: { type: 'object' }, name: { type: 'string' }, scale: { type: 'number' }, voxel_size: { type: 'number' } } },
      remap_texture_uvs: { required: ['project', 'new_width', 'new_height'], properties: { old_width: { type: 'integer' }, old_height: { type: 'integer' }, new_width: { type: 'integer' }, new_height: { type: 'integer' }, offset: { type: 'array' } } },
    },
  },
  {
    id: 'meshy',
    name: 'Meshy (Bedrock Poly-Mesh Exporter)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Clean-room Bedrock poly_mesh generator and OBJ-to-poly_mesh converter gated on format_version >= 1.21.0.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/meshy',
      author: 'Shadowkitten47',
      version: '1.0.5',
      license: 'GPL-3.0 upstream (100% clean-room reimplementation of the Bedrock poly_mesh concept; zero upstream code copied)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['export_poly_mesh', 'obj_to_poly_mesh'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      export_poly_mesh: { required: ['project'], properties: { target_version: { type: 'string' }, normalize_uvs: { type: 'boolean' }, skip_normals: { type: 'boolean' } } },
      obj_to_poly_mesh: { required: ['obj'], properties: { name: { type: 'string' }, target_version: { type: 'string' }, normalize_uvs: { type: 'boolean' }, skip_normals: { type: 'boolean' }, scale: { type: 'number' } } },
    },
  },
  {
    id: 'palette_swap',
    name: 'Palette Swap',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Clean-room HSL hue-family clustering & deterministic palette recoloring for Bedrock PNG textures.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/palette_swap',
      author: 'Cmetanochkaa (Cmetanochka Creations)',
      version: '2.2.0',
      license: 'Custom Cmetanochka Creations license (clean-room reimplementation; zero upstream code copied; credited per license)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {
      palette_swap: ['hue_shift?', 'saturation_scale?', 'lightness_scale?', 'map? ({hexFrom:hexTo})', 'hue_families? ([{hue,range,target_hue,sat_scale?,light_scale?}])'],
    },
    actions: ['analyze_palette'],
    op_schemas: {},
    paint_op_schemas: {
      palette_swap: { type: 'object', required: ['type'], properties: { type: { const: 'palette_swap' }, hue_shift: { type: 'number' }, saturation_scale: { type: 'number' }, lightness_scale: { type: 'number' }, map: { type: 'object' }, hue_families: { type: 'array' } } },
    },
    action_schemas: { analyze_palette: { required: ['texture_base64'], properties: { max_families: { type: 'integer' } } } },
  },
  {
    id: 'repeat_it',
    name: 'Repeat It',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Duplicates cubes or bones in linear, radial, or 3D grid arrays with incremental offset and rotation.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/repeat_it.js',
      author: 'Ocraftyone',
      version: '0.0.1',
      license: 'No per-plugin license file upstream (clean-room concept reimplementation)',
    },
    geometry_ops: {
      repeat_it: ['target', 'target_type? (cube|bone)', 'mode? (linear|radial|grid)', 'count?', 'counts? ([x,y,z])', 'offset? ([x,y,z])', 'rotation_step? ([x,y,z])', 'axis? (x|y|z)', 'radius?', 'angle_span?', 'center?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      repeat_it: { type: 'object', required: ['type', 'target'], properties: { type: { const: 'repeat_it' }, target: { type: 'string' }, target_type: { enum: ['cube', 'bone'] }, mode: { enum: ['linear', 'radial', 'grid'] }, count: { type: 'integer' }, offset: { type: 'array' }, rotation_step: { type: 'array' }, axis: { enum: ['x', 'y', 'z'] }, radius: { type: 'number' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'true_mirror',
    name: 'True Mirror',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Exact cross-plane mirror across X, Y, or Z for selected bones/cubes with pivot/rotation reflection, UV flip, and paired naming.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/true_mirror',
      author: 'Kegoscho',
      version: '1.0.0',
      license: 'MIT (LICENSE.MD present upstream; clean-room implementation)',
    },
    geometry_ops: {
      true_mirror: ['targets (string[])', 'axis? (x|y|z)', 'plane? (number)', 'mirror_uv? (boolean)', 'replace_left_right? (boolean)', 'suffix?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      true_mirror: { type: 'object', required: ['type', 'targets'], properties: { type: { const: 'true_mirror' }, targets: { type: 'array', items: { type: 'string' } }, axis: { enum: ['x', 'y', 'z'] }, plane: { type: 'number' }, mirror_uv: { type: 'boolean' }, suffix: { type: 'string' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'animated_platforms',
    name: 'Animated Platforms (Preview-Only)',
    version: '1.0.0',
    kind: 'preview',
    summary: 'Preview-only moving treadmill/ground plane overlay for testing walk/run/swim/fly cycles. Never written to exported assets.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/animated_platforms',
      author: 'Cazfps',
      version: '1.0.0',
      license: 'No per-plugin license file in upstream folder (clean-room preview concept)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['build_preview_overlay'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      build_preview_overlay: { required: [], properties: { mode: { enum: ['walk', 'run', 'swim', 'fly'] }, speed: { type: 'number' }, time: { type: 'number' }, size: { type: 'number' } } },
    },
  },
  {
    id: 'reference_models',
    name: 'Reference Models (Preview-Only)',
    version: '1.0.0',
    kind: 'preview',
    summary: 'Preview-only scale-reference silhouettes (player, block, horse, door) with optional animated idle bob (folds animated_reference_models). Never exported.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/reference_models',
      author: 'JannisX11 (animated_reference_models: Muta & ChatGPT)',
      version: '1.1.0',
      license: 'No per-plugin license file in upstream folder (clean-room preview concept)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['build_preview_overlay'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      build_preview_overlay: { required: [], properties: { preset: { enum: ['player', 'block', 'horse', 'door'] }, offset: { type: 'array' }, animated: { type: 'boolean' }, time: { type: 'number' } } },
    },
  },
  {
    id: 'hitbox_guard',
    name: 'Hitbox Guard (Preview-Only)',
    version: '1.0.0',
    kind: 'preview',
    summary: 'Preview-only visual wireframe overlay comparing entity collision_box against visible cube bounds. Never written to exported assets.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/hitbox_guard',
      author: 'Dedou3D',
      version: '1.0.0',
      license: 'No per-plugin license file in upstream folder (clean-room preview concept)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['build_preview_overlay', 'check_bounds'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      build_preview_overlay: { required: [], properties: { width: { type: 'number' }, height: { type: 'number' } } },
      check_bounds: { required: [], properties: { width: { type: 'number' }, height: { type: 'number' } } },
    },
  },
  {
    id: 'baked_ambient_occlusion',
    name: 'Baked Ambient Occlusion',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Ray-free cube-proximity ambient occlusion baker darkening crevices and ground-contact edges directly on the texture atlas.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/baked_ambient_occlusion',
      author: 'Kai Salmon',
      version: '1.0.0',
      license: 'MIT (LICENSE.MD present upstream; clean-room implementation)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {
      bake_ao: ['strength? (0..1)', 'radius? (model units)', 'ground_ao? (0..1)'],
    },
    actions: [],
    op_schemas: {},
    paint_op_schemas: {
      bake_ao: { type: 'object', required: ['type'], properties: { type: { const: 'bake_ao' }, strength: { type: 'number' }, radius: { type: 'number' }, ground_ao: { type: 'number' } } },
    },
    action_schemas: {},
  },
  {
    id: 'batch_group_rename',
    name: 'Batch Group & Duplicate Renamer',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Batch prefix, suffix, literal find/replace, and sequential numbering for bones/cubes plus duplicate-name disambiguation (folds duplicate_renamer).',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/batch_group_rename',
      author: 'zzz1999 (duplicate_renamer: Gecko)',
      version: '1.3.0',
      license: 'No per-plugin license file upstream (clean-room concept reimplementation)',
    },
    geometry_ops: {
      batch_rename: ['target_type? (bones|cubes|all)', 'prefix?', 'suffix?', 'find?', 'replace?', 'pattern?', 'start_index?', 'names? (string[])'],
      resolve_duplicates: ['target_type? (bones|cubes|all)', 'separator?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      batch_rename: { type: 'object', required: ['type'], properties: { type: { const: 'batch_rename' }, target_type: { enum: ['bones', 'cubes', 'all'] }, prefix: { type: 'string' }, suffix: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' }, start_index: { type: 'integer' } } },
      resolve_duplicates: { type: 'object', required: ['type'], properties: { type: { const: 'resolve_duplicates' }, target_type: { enum: ['bones', 'cubes', 'all'] }, separator: { type: 'string' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'texture_downscaler',
    name: 'Texture Downscaler',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Integer nearest-neighbor or box-average texture downscaler with synchronized project UV & resolution scaling.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/texture_downscaler',
      author: '0x13F',
      version: '1.0.0',
      license: 'MIT (LICENSE.MD present upstream; clean-room implementation)',
    },
    geometry_ops: {
      scale_uv_space: ['factor? (0.5, 0.25, etc.)', 'target_width?', 'target_height?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: ['downscale_texture'],
    op_schemas: {
      scale_uv_space: { type: 'object', required: ['type'], properties: { type: { const: 'scale_uv_space' }, factor: { type: 'number' }, target_width: { type: 'integer' }, target_height: { type: 'integer' } } },
    },
    paint_op_schemas: {},
    action_schemas: {
      downscale_texture: { required: ['texture_base64'], properties: { factor: { type: 'integer' }, method: { enum: ['nearest', 'box'] }, project: { type: 'object' } } },
    },
  },
  {
    id: 'noise_composite',
    name: 'Noise Composite & Gradients',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Deterministic seeded value/fBm noise, subtle pixel-art grain, and multi-stop gradients (folds let_there_be_noise and colour_gradient_generator).',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/noise_composite',
      author: 'the0dll (let_there_be_noise: Momoko; colour_gradient_generator: Ewan Howell)',
      version: '1.0.0',
      license: 'No per-plugin license file in upstream folders (clean-room concept reimplementation)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {
      noise_composite: ['cube?', 'face?', 'mode? (value|fbm|grain)', 'amount?', 'scale?', 'octaves?', 'seed?', 'blend? (add|multiply|mix)'],
      multi_gradient: ['cube?', 'face?', 'stops ([color,...])', 'axis? (vertical|horizontal|radial)', 'blend? (mix|multiply)'],
    },
    actions: [],
    op_schemas: {},
    paint_op_schemas: {
      noise_composite: { type: 'object', required: ['type'], properties: { type: { const: 'noise_composite' }, cube: { type: 'string' }, face: { type: 'string' }, mode: { enum: ['value', 'fbm', 'grain'] }, amount: { type: 'number' }, scale: { type: 'number' }, octaves: { type: 'integer' }, seed: { type: 'integer' } } },
      multi_gradient: { type: 'object', required: ['type', 'stops'], properties: { type: { const: 'multi_gradient' }, cube: { type: 'string' }, face: { type: 'string' }, stops: { type: 'array' }, axis: { enum: ['vertical', 'horizontal', 'radial'] } } },
    },
    action_schemas: {},
  },
  {
    id: 'outline_creator',
    name: 'Outline Creator',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Generates inverted-hull silhouette outline cubes via positive inflate and optional negative-scale flag metadata.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/outline_creator.js',
      author: 'Wither',
      version: '1.2.1',
      license: 'No per-plugin license file upstream (clean-room concept reimplementation)',
    },
    geometry_ops: {
      create_outline: ['targets? (string[])', 'thickness?', 'suffix?', 'bone?', 'negative_inflate_hint?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      create_outline: { type: 'object', required: ['type'], properties: { type: { const: 'create_outline' }, targets: { type: 'array', items: { type: 'string' } }, thickness: { type: 'number' }, suffix: { type: 'string' }, bone: { type: 'string' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'shape_generator',
    name: 'Shape Generator (Gap Shapes)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Adds 6 procedural Bedrock shapes missing from built-in shapes.js: sphere, torus, cone, stairs, prism, and spiral.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/shape_generator.js',
      author: 'dragonmaster95',
      version: '0.0.4',
      license: 'No per-plugin license file upstream (clean-room concept reimplementation)',
    },
    geometry_ops: {
      add_extra_shape: ['shape (sphere|torus|cone|stairs|prism|spiral)', 'name?', 'bone?', 'center?', 'radius?', 'inner_radius?', 'height?', 'segments?', 'layers?', 'sides?', 'turns?', 'steps?', 'width?', 'depth?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      add_extra_shape: { type: 'object', required: ['type', 'shape'], properties: { type: { const: 'add_extra_shape' }, shape: { enum: ['sphere', 'torus', 'cone', 'stairs', 'prism', 'spiral'] }, name: { type: 'string' }, bone: { type: 'string' }, center: { type: 'array' }, radius: { type: 'number' }, inner_radius: { type: 'number' }, height: { type: 'number' }, segments: { type: 'integer' }, layers: { type: 'integer' }, sides: { type: 'integer' }, turns: { type: 'number' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'asset_browser',
    name: 'Asset Browser (Headless)',
    version: '1.0.0',
    kind: 'utility',
    summary: 'Headless local workspace/RP asset indexer and query tool covering .geo.json, .animation.json, .bbmodel, and .png files.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/asset_browser',
      author: 'Ewan Howell',
      version: '1.2.2',
      license: 'No per-plugin license file in upstream folder (clean-room headless index)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {},
    actions: ['search_assets'],
    op_schemas: {},
    paint_op_schemas: {},
    action_schemas: {
      search_assets: { required: [], properties: { dir: { type: 'string' }, query: { type: 'string' }, type: { enum: ['all', 'geo', 'animation', 'controller', 'bbmodel', 'png'] }, limit: { type: 'integer' } } },
    },
  },
  {
    id: 'simplify',
    name: 'Simplify Cubes',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Merges contiguous axis-aligned matching cubes sharing bone/rotation/UV-mode and prunes zero-volume duplicates.',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/simplify.js',
      author: 'ThePinkHacker',
      version: '1.0.0',
      license: 'No per-plugin license file upstream (clean-room concept reimplementation)',
    },
    geometry_ops: {
      simplify_cubes: ['tolerance?', 'prune_zero_volume?', 'prune_duplicates?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: [],
    op_schemas: {
      simplify_cubes: { type: 'object', required: ['type'], properties: { type: { const: 'simplify_cubes' }, tolerance: { type: 'number' }, prune_zero_volume: { type: 'boolean' }, prune_duplicates: { type: 'boolean' } } },
    },
    paint_op_schemas: {},
    action_schemas: {},
  },
  {
    id: 'brush_extras',
    name: 'Brush Extras (Clone, Smudge, Scatter)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Adds headless clone_brush, smudge_brush, and scatter_brush paint ops (folds clone_brush, smudge_brush, and brush_tuna).',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/smudge_brush',
      author: 'JannisX11 (clone_brush, smudge_brush); SnaveSutit & Embody Games (brush_tuna)',
      version: '1.0.0 / 1.1.1 / 1.0.6',
      license: 'GPL-3.0 upstream for smudge_brush; no license file for clone_brush/brush_tuna (100% clean-room reimplementation; zero upstream code copied)',
    },
    geometry_ops: {},
    animation_ops: {},
    paint_ops: {
      clone_brush: ['sx', 'sy', 'dx', 'dy', 'radius?', 'opacity?'],
      smudge_brush: ['x0', 'y0', 'x1', 'y1', 'radius?', 'strength?'],
      scatter_brush: ['cube?', 'face?', 'color', 'cx?', 'cy?', 'radius?', 'count?', 'seed?'],
    },
    actions: [],
    op_schemas: {},
    paint_op_schemas: {
      clone_brush: { type: 'object', required: ['type', 'sx', 'sy', 'dx', 'dy'], properties: { type: { const: 'clone_brush' }, sx: { type: 'integer' }, sy: { type: 'integer' }, dx: { type: 'integer' }, dy: { type: 'integer' }, radius: { type: 'integer' }, opacity: { type: 'number' } } },
      smudge_brush: { type: 'object', required: ['type', 'x0', 'y0', 'x1', 'y1'], properties: { type: { const: 'smudge_brush' }, x0: { type: 'integer' }, y0: { type: 'integer' }, x1: { type: 'integer' }, y1: { type: 'integer' }, radius: { type: 'integer' }, strength: { type: 'number' } } },
      scatter_brush: { type: 'object', required: ['type', 'color'], properties: { type: { const: 'scatter_brush' }, cube: { type: 'string' }, face: { type: 'string' }, color: { type: ['string', 'array'] }, radius: { type: 'number' }, count: { type: 'integer' }, seed: { type: 'integer' } } },
    },
    action_schemas: {},
  },
  {
    id: 'mc_text_generator',
    name: 'MC Text Generator (Bitmap & 3D Cubes)',
    version: '1.0.0',
    kind: 'edit',
    summary: 'Clean-room 5x7 pixel-font generator producing either RGBA PNG banners or extruded 3D Bedrock cubes (upstream marked Deprecated).',
    upstream: {
      repo: 'https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/mc_text_generator.js',
      author: 'SirJain',
      version: '2.0.1 (Deprecated upstream)',
      license: 'No per-plugin license file upstream (clean-room 5x7 bitmap font)',
    },
    geometry_ops: {
      add_text_cubes: ['text', 'name?', 'bone?', 'origin?', 'cell_size?', 'thickness?', 'spacing?'],
    },
    animation_ops: {},
    paint_ops: {},
    actions: ['render_text_png'],
    op_schemas: {
      add_text_cubes: { type: 'object', required: ['type', 'text'], properties: { type: { const: 'add_text_cubes' }, text: { type: 'string' }, name: { type: 'string' }, bone: { type: 'string' }, origin: { type: 'array' }, cell_size: { type: 'number' }, thickness: { type: 'number' }, spacing: { type: 'integer' } } },
    },
    paint_op_schemas: {},
    action_schemas: {
      render_text_png: { required: ['text'], properties: { text: { type: 'string' }, color: { type: 'string' }, background: { type: 'string' }, scale: { type: 'integer' } } },
    },
  },
];

const CATALOG_BY_ID = new Map(PLUGIN_CATALOG.map((p) => [p.id, p]));
const MODULE_CACHE = new Map();

export function listAvailablePlugins() {
  return PLUGIN_CATALOG.map((p) => p.id);
}

export function getPluginMeta(id) {
  return CATALOG_BY_ID.get(String(id)) || null;
}

export function getPluginCapabilities() {
  return PLUGIN_CATALOG.map((p) => ({
    id: p.id,
    name: p.name,
    version: p.version,
    kind: p.kind,
    enabled_by_default: false,
    summary: p.summary,
    upstream: p.upstream,
    geometry_ops: p.geometry_ops,
    animation_ops: p.animation_ops,
    paint_ops: p.paint_ops,
    actions: p.actions,
    op_schemas: p.op_schemas,
    paint_op_schemas: p.paint_op_schemas,
    action_schemas: p.action_schemas,
    enable_hint: `Pass plugins:["${p.id}"] (CLI: --plugin ${p.id})`,
  }));
}

export function createPluginError(payload) {
  const err = new Error(
    payload.error === 'plugin_not_enabled'
      ? `Plugin '${payload.plugin}' is not enabled. ${payload.fix}`
      : `Unknown plugin '${payload.plugin}'. Available plugins: ${(payload.available_plugins || []).join(', ')}`
  );
  err.pluginError = payload;
  err.code = payload.error;
  err.statusCode = 400;
  return err;
}

export function normalizeEnabledPlugins(requested) {
  if (!requested) return [];
  const raw = Array.isArray(requested) ? requested : [requested];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item || '').trim();
    if (!id) continue;
    if (!CATALOG_BY_ID.has(id)) {
      throw createPluginError({
        error: 'unknown_plugin',
        plugin: id,
        available_plugins: listAvailablePlugins(),
        fix: `Use one of: ${listAvailablePlugins().join(', ')}`,
      });
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export async function loadPluginModule(id) {
  if (!CATALOG_BY_ID.has(id)) {
    throw createPluginError({
      error: 'unknown_plugin',
      plugin: id,
      available_plugins: listAvailablePlugins(),
      fix: `Use one of: ${listAvailablePlugins().join(', ')}`,
    });
  }
  if (!MODULE_CACHE.has(id)) {
    const modPath = path.join(PLUGINS_DIR, id, `${id}.js`);
    const mod = await import(pathToFileURL(modPath).href);
    MODULE_CACHE.set(id, mod.default || mod);
  }
  return MODULE_CACHE.get(id);
}

export function findPluginForOp(opType, bucket = 'geometry_ops') {
  for (const p of PLUGIN_CATALOG) {
    if (p[bucket] && Object.prototype.hasOwnProperty.call(p[bucket], opType)) {
      return p.id;
    }
  }
  return null;
}

export function findPluginForAnyProjectOp(opType) {
  return findPluginForOp(opType, 'geometry_ops') || findPluginForOp(opType, 'animation_ops');
}

export function requirePluginEnabled(pluginId, enabledList, opName = null) {
  if (!CATALOG_BY_ID.has(pluginId)) {
    throw createPluginError({
      error: 'unknown_plugin',
      plugin: pluginId,
      available_plugins: listAvailablePlugins(),
      fix: `Use one of: ${listAvailablePlugins().join(', ')}`,
    });
  }
  const enabled = normalizeEnabledPlugins(enabledList);
  if (!enabled.includes(pluginId)) {
    const payload = {
      error: 'plugin_not_enabled',
      plugin: pluginId,
      fix: `Re-send the request with plugins:["${pluginId}"] (CLI: --plugin ${pluginId}).`,
    };
    if (opName) payload.op = opName;
    throw createPluginError(payload);
  }
  return enabled;
}

export async function applyPluginProjectOp(project, op, enabledPlugins = [], ctx = {}) {
  const opType = op?.type || op?.op;
  const pluginId = findPluginForAnyProjectOp(opType);
  if (!pluginId) return { handled: false };
  const enabled = requirePluginEnabled(pluginId, enabledPlugins, opType);
  const mod = await loadPluginModule(pluginId);
  const fn = mod.geometry_ops?.[opType] || mod.animation_ops?.[opType];
  if (typeof fn !== 'function') {
    throw new Error(`Plugin '${pluginId}' missing handler for op '${opType}'`);
  }
  const result = await fn(project, op, ctx);
  return { handled: true, plugin: pluginId, enabled_plugins: enabled, result };
}

export async function applyPluginPaintOp(rgba, width, height, op, project, enabledPlugins = [], ctx = {}) {
  const opType = op?.type || op?.op;
  const pluginId = findPluginForOp(opType, 'paint_ops');
  if (!pluginId) return { handled: false };
  const enabled = requirePluginEnabled(pluginId, enabledPlugins, opType);
  const mod = await loadPluginModule(pluginId);
  const fn = mod.paint_ops?.[opType];
  if (typeof fn !== 'function') {
    throw new Error(`Plugin '${pluginId}' missing handler for paint op '${opType}'`);
  }
  const result = await fn(rgba, width, height, op, project, ctx);
  return { handled: true, plugin: pluginId, enabled_plugins: enabled, result };
}

export async function runPluginAction(pluginId, action, input = {}, enabledPlugins = [], ctx = {}) {
  const enabled = requirePluginEnabled(pluginId, enabledPlugins, action);
  const meta = getPluginMeta(pluginId);
  if (!meta.actions.includes(action)) {
    throw new Error(`Plugin '${pluginId}' does not expose action '${action}'. Available: ${meta.actions.join(', ') || '(none)'}`);
  }
  const mod = await loadPluginModule(pluginId);
  const fn = mod.actions?.[action];
  if (typeof fn !== 'function') {
    throw new Error(`Plugin '${pluginId}' missing handler for action '${action}'`);
  }
  const result = await fn(input, ctx);
  return { plugin: pluginId, action, kind: meta.kind, enabled_plugins: enabled, result };
}

/**
 * Collect preview-only overlay cubes from any enabled `preview`-class plugins.
 * Clones are rendered only — the caller's project & exports are NEVER mutated.
 */
export async function collectPreviewOverlays(project, enabledPlugins = [], opts = {}) {
  const enabled = normalizeEnabledPlugins(enabledPlugins);
  const overlays = [];
  const meta = [];
  for (const id of enabled) {
    const info = getPluginMeta(id);
    if (!info || info.kind !== 'preview') continue;
    const mod = await loadPluginModule(id);
    if (typeof mod.actions?.build_preview_overlay === 'function') {
      const ov = await mod.actions.build_preview_overlay(opts[id] || opts, { project });
      if (ov?.cubes?.length) overlays.push(...ov.cubes);
      meta.push({ plugin: id, kind: 'preview', summary: ov?.summary || {} });
    }
  }
  return { enabled_plugins: enabled, cubes: overlays, overlays: meta };
}

/**
 * Shared mixed built-in + opt-in plugin edit pipeline.
 * Returns `{ results, enabled_plugins }` and never writes `enabled_plugins` into the project.
 */
export async function applyOpsWithPlugins(project, ops, enabledPlugins, applyBuiltIn, ctx = {}) {
  const enabled = normalizeEnabledPlugins(enabledPlugins);
  const results = [];
  for (const op of ops || []) {
    const opType = op?.type || op?.op;
    const pluginId = findPluginForAnyProjectOp(opType);
    if (pluginId) {
      const res = await applyPluginProjectOp(project, op, enabled, ctx);
      results.push({ op: opType, plugin: pluginId, ...res.result });
    } else {
      results.push(applyBuiltIn(project, op));
    }
  }
  return { results, enabled_plugins: enabled };
}

/**
 * Shared mixed built-in + opt-in plugin paint pipeline.
 * Delegates straight to `runPaintPipeline` when no plugins are enabled and no op belongs to a plugin.
 */
export async function runPaintWithPlugins(project, ops, baseTexture, enabledPlugins, { createTexture, applyPaintOp, encodePNG }, ctx = {}) {
  const enabled = normalizeEnabledPlugins(enabledPlugins);
  const width = baseTexture ? baseTexture.width : Number(project.texture_width || 64);
  const height = baseTexture ? baseTexture.height : Number(project.texture_height || 64);
  const tex = baseTexture
    ? { width, height, rgba: new Uint8Array(baseTexture.rgba) }
    : createTexture(width, height);
  const results = [];
  for (const op of ops || []) {
    const opType = op?.type || op?.op;
    const pluginId = findPluginForOp(opType, 'paint_ops');
    if (pluginId) {
      const res = await applyPluginPaintOp(tex.rgba, tex.width, tex.height, op, project, enabled, ctx);
      results.push({ op: opType, plugin: pluginId, ...res.result });
    } else {
      results.push(applyPaintOp(project, tex, op));
    }
  }
  return { texture: tex, png: encodePNG(tex.width, tex.height, tex.rgba), results, enabled_plugins: enabled };
}
