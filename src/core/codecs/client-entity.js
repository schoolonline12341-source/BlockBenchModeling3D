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
  return {
    identifier: String(desc.identifier || ''),
    geometries: structuredClone(desc.geometry || {}),
    textures: structuredClone(desc.textures || {}),
    materials: structuredClone(desc.materials || {}),
    animations: structuredClone(desc.animations || {}),
    renderControllers: Array.isArray(desc.render_controllers)
      ? structuredClone(desc.render_controllers)
      : (desc.render_controllers ? [structuredClone(desc.render_controllers)] : []),
    scripts: {
      pre_animation: desc.scripts?.pre_animation !== undefined ? structuredClone(desc.scripts.pre_animation) : null,
      scale: desc.scripts?.scale ?? null,
      animate: desc.scripts?.animate
        ? structuredClone(desc.scripts.animate)
        : [],
    },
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
