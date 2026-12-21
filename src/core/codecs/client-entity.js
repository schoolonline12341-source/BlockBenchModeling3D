/**
 * Clean-room Minecraft Bedrock client entity (`.entity.json`) codec & link validator.
 * Reads description links and `scripts.pre_animation` for preview rendering without
 * ever leaking non-geometry fields into `.geo.json` or `.animation.json`.
 */

import { readFileSync } from 'node:fs';
import { parseJSONWithComments } from '../json-safe.js';

export function isClientEntity(json) {
  return Boolean(
    json
    && typeof json === 'object'
    && json['minecraft:client_entity']
    && typeof json['minecraft:client_entity'] === 'object',
  );
}

/**
 * Normalize a parsed `.entity.json` object into a cloned preview descriptor.
 */
export function parseClientEntity(json) {
  if (!isClientEntity(json)) {
    throw new Error('Input is not a Bedrock client entity file (expected `minecraft:client_entity` object)');
  }
  const desc = json['minecraft:client_entity'].description;
  if (!desc || typeof desc !== 'object') {
    throw new Error('Client entity file is missing `minecraft:client_entity.description`');
  }
  const geometry = structuredClone(desc.geometry || {});
  const render_controllers = Array.isArray(desc.render_controllers)
    ? structuredClone(desc.render_controllers)
    : (desc.render_controllers ? [structuredClone(desc.render_controllers)] : []);
  const scripts = {};
  if (desc.scripts?.initialize !== undefined) scripts.initialize = structuredClone(desc.scripts.initialize);
  scripts.pre_animation = desc.scripts?.pre_animation !== undefined ? structuredClone(desc.scripts.pre_animation) : null;
  scripts.scale = desc.scripts?.scale ?? null;
  scripts.animate = desc.scripts?.animate ? structuredClone(desc.scripts.animate) : [];
  if (desc.scripts?.variables !== undefined) scripts.variables = structuredClone(desc.scripts.variables);

  return {
    format_version: json.format_version || '1.10.0',
    identifier: String(desc.identifier || ''),
    // Canonical exporter-compatible keys:
    geometry,
    render_controllers,
    // Backward-compatible aliases kept for existing callers:
    geometries: structuredClone(geometry),
    renderControllers: structuredClone(render_controllers),
    textures: structuredClone(desc.textures || {}),
    materials: structuredClone(desc.materials || {}),
    animations: structuredClone(desc.animations || {}),
    scripts,
    ...(desc.particle_effects !== undefined ? { particle_effects: structuredClone(desc.particle_effects) } : {}),
    ...(desc.sound_effects !== undefined ? { sound_effects: structuredClone(desc.sound_effects) } : {}),
    ...(desc.spawn_egg !== undefined ? { spawn_egg: structuredClone(desc.spawn_egg) } : {}),
    ...(desc.enable_attachables !== undefined ? { enable_attachables: Boolean(desc.enable_attachables) } : {}),
    // Vanilla scripts.variables entries are visibility flags ('public'/'private'), not numeric values.
    scriptVariablesRaw: desc.scripts?.variables ? structuredClone(desc.scripts.variables) : null,
  };
}

/**
 * Read and parse a `.entity.json` file from disk using BOM/comment-safe JSONC parsing.
 */
export function loadClientEntityJSON(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  return parseClientEntity(parseJSONWithComments(raw));
}

/**
 * List `{ slot, condition }` entries from `scripts.animate` (array or object map forms).
 */
export function listClientEntityAnimationRefs(entityDesc) {
  const anims = entityDesc?.scripts?.animate;
  const out = [];
  if (Array.isArray(anims)) {
    for (const item of anims) {
      if (typeof item === 'string') {
        out.push({ slot: item, condition: null });
      } else if (item && typeof item === 'object') {
        const entries = Object.entries(item);
        for (const [k, v] of entries) {
          out.push({ slot: k, condition: v !== undefined && v !== null ? String(v) : null });
        }
      }
    }
  } else if (anims && typeof anims === 'object') {
    for (const [k, v] of Object.entries(anims)) {
      out.push({ slot: k, condition: v !== undefined && v !== null ? String(v) : null });
    }
  }
  return out;
}

/**
 * List `{ controller, condition }` entries from `description.render_controllers`.
 */
export function listClientEntityRenderControllers(entityDesc) {
  const list = entityDesc?.renderControllers;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') {
      out.push({ controller: item, condition: null });
    } else if (item && typeof item === 'object') {
      const entries = Object.entries(item);
      if (entries.length > 0) {
        out.push({ controller: entries[0][0], condition: String(entries[0][1]) });
      }
    }
  }
  return out;
}

/**
 * Non-throwing link checker for a parsed client entity descriptor.
 * Existence checks run only when caller supplies the corresponding `known.*` list.
 */
export function validateClientEntityLinks(entityDesc, known = {}) {
  const issues = [];
  const geoSet = Array.isArray(known.geometryIds) ? new Set(known.geometryIds) : null;
  const animSet = Array.isArray(known.animationIds) ? new Set(known.animationIds) : null;
  const ctrlSet = Array.isArray(known.controllerIds) ? new Set(known.controllerIds) : null;
  const texSet = Array.isArray(known.textureRefs) ? new Set(known.textureRefs) : null;

  for (const [slot, val] of Object.entries(entityDesc?.geometries || {})) {
    if (typeof val !== 'string') continue;
    if (!val.startsWith('geometry.')) {
      issues.push({
        check: 'ce_geometry_id_format',
        severity: 'warning',
        target: slot,
        message: `Geometry slot '${slot}' value '${val}' does not start with 'geometry.'.`,
      });
    } else if (geoSet && !geoSet.has(val)) {
      const hint = [...geoSet].slice(0, 5).join(', ');
      issues.push({
        check: 'ce_missing_geometry',
        severity: 'warning',
        target: val,
        message: `Geometry '${val}' (slot '${slot}') not found in known geometries${hint ? ` (e.g. ${hint})` : ''}.`,
      });
    }
  }

  for (const [slot, val] of Object.entries(entityDesc?.textures || {})) {
    if (typeof val !== 'string') continue;
    if (val.toLowerCase().endsWith('.png')) {
      issues.push({
        check: 'ce_texture_extension',
        severity: 'warning',
        target: slot,
        message: `Texture slot '${slot}' value '${val}' ends with '.png'; Bedrock client entity texture paths omit '.png'.`,
      });
    }
    if (texSet) {
      const norm = val.toLowerCase().endsWith('.png') ? val.slice(0, -4) : val;
      if (!texSet.has(norm)) {
        issues.push({
          check: 'ce_missing_texture',
          severity: 'warning',
          target: val,
          message: `Texture '${val}' (slot '${slot}') not found in known textures.`,
        });
      }
    }
  }

  for (const [slot, val] of Object.entries(entityDesc?.animations || {})) {
    if (typeof val !== 'string') continue;
    if (val.startsWith('controller.animation.')) {
      if (ctrlSet && !ctrlSet.has(val)) {
        issues.push({
          check: 'ce_broken_animation_ref',
          severity: 'warning',
          target: val,
          message: `Animation slot '${slot}' references unknown controller '${val}'.`,
        });
      }
    } else if (val.startsWith('animation.')) {
      if (animSet && !animSet.has(val)) {
        issues.push({
          check: 'ce_broken_animation_ref',
          severity: 'warning',
          target: val,
          message: `Animation slot '${slot}' references unknown animation '${val}'.`,
        });
      }
    }
  }

  return { issues };
}

/**
 * Build a full, customizable Bedrock client entity (`.entity.json`, `format_version: "1.10.0"`).
 * Supports multiple geometries/textures/materials (baby, variant, tamed, angry, emissive),
 * `scripts.initialize`/`pre_animation`/`animate`/`scale`/`variables`, sound/particle aliases,
 * and paired or custom spawn-egg definitions.
 */
export function buildClientEntityJSON(opts = {}) {
  const id = String(opts.name || opts.identifier || 'mob').replace(/^.*:/, '');
  const namespaceId = opts.identifier || `custom:${id}`;
  const desc = {
    identifier: namespaceId,
    materials: opts.materials && Object.keys(opts.materials).length > 0
      ? structuredClone(opts.materials)
      : { default: 'entity_alphatest' },
    textures: opts.textures && Object.keys(opts.textures).length > 0
      ? structuredClone(opts.textures)
      : { default: `textures/entity/${id}` },
    geometry: opts.geometry && Object.keys(opts.geometry).length > 0
      ? structuredClone(opts.geometry)
      : { default: `geometry.${id}` },
    render_controllers: Array.isArray(opts.render_controllers) && opts.render_controllers.length > 0
      ? structuredClone(opts.render_controllers)
      : [`controller.render.${id}`],
  };

  if (opts.animations && Object.keys(opts.animations).length > 0) {
    desc.animations = structuredClone(opts.animations);
  }
  if (opts.scripts && Object.keys(opts.scripts).length > 0) {
    desc.scripts = structuredClone(opts.scripts);
  }
  if (opts.particle_effects && Object.keys(opts.particle_effects).length > 0) {
    desc.particle_effects = structuredClone(opts.particle_effects);
  }
  if (opts.sound_effects && Object.keys(opts.sound_effects).length > 0) {
    desc.sound_effects = structuredClone(opts.sound_effects);
  }
  if (opts.enable_attachables !== undefined) {
    desc.enable_attachables = Boolean(opts.enable_attachables);
  }
  if (opts.spawn_egg) {
    desc.spawn_egg = structuredClone(opts.spawn_egg);
  }

  return {
    format_version: opts.format_version || '1.10.0',
    'minecraft:client_entity': { description: desc },
  };
}

/**
 * Build a full Bedrock render controller file (`format_version: "1.8.0"` or `"1.10.0"`).
 * Supports `arrays` (geometries/textures/materials by `query.variant`/`query.is_baby`/etc.),
 * `part_visibility` Molang rules (saddle, armor, hat, held item), `overlay_color`, and `ignore_lighting`.
 */
export function buildRenderControllerJSON(opts = {}) {
  const id = String(opts.name || 'mob').replace(/^controller\.render\./, '');
  const rcName = opts.controllerName || `controller.render.${id}`;
  const body = {};

  if (opts.arrays && Object.keys(opts.arrays).length > 0) {
    body.arrays = structuredClone(opts.arrays);
  }
  body.geometry = opts.geometry || 'Geometry.default';
  body.materials = Array.isArray(opts.materials) && opts.materials.length > 0
    ? structuredClone(opts.materials)
    : [{ '*': 'Material.default' }];
  body.textures = Array.isArray(opts.textures) && opts.textures.length > 0
    ? structuredClone(opts.textures)
    : ['Texture.default'];

  if (Array.isArray(opts.part_visibility) && opts.part_visibility.length > 0) {
    body.part_visibility = structuredClone(opts.part_visibility);
  }
  if (opts.overlay_color) body.overlay_color = structuredClone(opts.overlay_color);
  if (opts.on_fire_color) body.on_fire_color = structuredClone(opts.on_fire_color);
  if (opts.ignore_lighting !== undefined) body.ignore_lighting = Boolean(opts.ignore_lighting);
  if (opts.rebuild_animation_matrices !== undefined) body.rebuild_animation_matrices = Boolean(opts.rebuild_animation_matrices);

  return {
    format_version: opts.format_version || '1.8.0',
    render_controllers: {
      [rcName]: body,
    },
  };
}
