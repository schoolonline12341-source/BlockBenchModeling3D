/**
 * Whole-pack Minecraft Bedrock RP+BP validator (P0 #6).
 * Validates cross-file integrity across manifests, UUID dependencies, client/behavior identifiers,
 * geometry, textures, animations, controllers, scripts.animate aliases, materials, sounds,
 * particles, loot tables, spawn rules, target format versions, and performance budgets.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseJSONWithComments } from './json-safe.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VANILLA_MATERIALS = new Set([
  'entity', 'entity_alphatest', 'entity_alphablend', 'entity_emissive', 'entity_emissive_alpha',
  'entity_nocull', 'entity_alphatest_glint', 'entity_alphatest_change_color', 'entity_multitexture',
  'spider', 'iron_golem', 'enderman', 'slime', 'slime_outer', 'guardian', 'armor', 'armor_enchanted',
  'particles_alpha', 'particles_opaque', 'particles_add',
]);

function compareSemver(a, b) {
  const pa = String(a).split(/[.,]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[.,]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function readDirToMap(dir) {
  const map = {};
  const walk = (abs) => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = join(abs, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const rel = relative(dir, full).split(sep).join('/');
        map[rel] = readFileSync(full);
      }
    }
  };
  walk(dir);
  return map;
}

function parseJsonSafe(raw, rel, issues) {
  try {
    const str = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    return parseJSONWithComments(str);
  } catch (err) {
    issues.push({ check: 'invalid_json', severity: 'error', file: rel, message: `Invalid JSON: ${err.message}` });
    return null;
  }
}

/**
 * Validate a complete RP + BP pack (either a `{ [relPath]: string|Buffer }` artifact map
 * OR a directory path on disk).
 */
export function validateFullPack(filesOrDir, opts = {}) {
  const targetVersion = opts.targetVersion || '1.21.0';
  const budgets = {
    maxCubesPerGeo: Number(opts.maxCubesPerGeo ?? 250),
    maxBonesPerGeo: Number(opts.maxBonesPerGeo ?? 100),
    maxTextureDim: Number(opts.maxTextureDim ?? 1024),
    maxRuntimeFiles: Number(opts.maxRuntimeFiles ?? 500),
  };

  let rawMap = {};
  if (typeof filesOrDir === 'string') {
    if (!existsSync(filesOrDir) || !statSync(filesOrDir).isDirectory()) {
      throw new Error(`Not a directory: ${filesOrDir}`);
    }
    rawMap = readDirToMap(filesOrDir);
  } else {
    rawMap = filesOrDir || {};
  }

  // Split RP vs BP entries cleanly whether stored under `behavior_pack/...`, `<name>_rp/` + `<name>_bp/`, or root RP
  const rpFiles = {};
  const bpFiles = {};
  for (const [k, v] of Object.entries(rawMap)) {
    const rel = String(k).replace(/\\/g, '/').replace(/^\/+/, '');
    if (rel.startsWith('source/') || rel.startsWith('exports/') || rel.startsWith('previews/') || rel.toLowerCase().endsWith('.bbmodel')) {
      continue;
    }
    if (rel.startsWith('behavior_pack/')) {
      bpFiles[rel.slice('behavior_pack/'.length)] = v;
    } else if (/^[^/]+_bp\//.test(rel)) {
      bpFiles[rel.replace(/^[^/]+_bp\//, '')] = v;
    } else if (/^[^/]+_rp\//.test(rel)) {
      rpFiles[rel.replace(/^[^/]+_rp\//, '')] = v;
    } else {
      rpFiles[rel] = v;
    }
  }

  const issues = [];
  const geoIds = new Set();
  const animIds = new Set();
  const ctrlIds = new Set();
  const rcIds = new Set();
  const particleIds = new Set();
  const soundKeys = new Set();
  const customMaterials = new Set();
  const texRefs = new Set();
  const particleTexRefs = [];
  const clientEntities = [];
  const bpEntities = [];
  const spawnRuleIds = new Set();
  const lootPaths = new Set();

  let rpManifest = null;
  let bpManifest = null;

  // Performance budget: runtime file count
  const totalRuntimeFiles = Object.keys(rpFiles).length + Object.keys(bpFiles).length;
  if (totalRuntimeFiles > budgets.maxRuntimeFiles) {
    issues.push({
      check: 'budget_file_count',
      severity: 'warning',
      message: `Runtime pack contains ${totalRuntimeFiles} files (budget: ${budgets.maxRuntimeFiles}).`,
    });
  }

  // 1. Index RP files
  for (const [rel, raw] of Object.entries(rpFiles)) {
    const low = rel.toLowerCase();
    if (low.endsWith('.png')) {
      texRefs.add(rel.slice(0, -4));
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        if (w > budgets.maxTextureDim || h > budgets.maxTextureDim) {
          issues.push({
            check: 'budget_texture_size',
            severity: 'warning',
            file: rel,
            message: `Texture ${w}x${h} exceeds budget (${budgets.maxTextureDim}px).`,
          });
        }
      }
      continue;
    }
    if (low === 'materials/entity.material') {
      const m = parseJsonSafe(raw, rel, issues);
      for (const k of Object.keys(m?.materials || {})) {
        if (k === 'version') continue;
        customMaterials.add(k.split(':')[0]);
      }
      continue;
    }
    if (!low.endsWith('.json')) continue;
    const j = parseJsonSafe(raw, rel, issues);
    if (!j || typeof j !== 'object') continue;

    if (rel === 'manifest.json') {
      rpManifest = j;
      if (!UUID_RE.test(j.header?.uuid || '')) {
        issues.push({ check: 'manifest_uuid', severity: 'error', file: 'manifest.json', message: 'RP manifest header.uuid is missing or invalid.' });
      }
      continue;
    }
    if (Array.isArray(j['minecraft:geometry'])) {
      for (const g of j['minecraft:geometry']) {
        const gid = g?.description?.identifier;
        if (gid) geoIds.add(gid);
        const bones = g?.bones || [];
        const cubes = bones.reduce((sum, b) => sum + (b.cubes?.length || 0), 0);
        if (bones.length > budgets.maxBonesPerGeo) {
          issues.push({ check: 'budget_bones', severity: 'warning', file: rel, message: `Geometry '${gid}' has ${bones.length} bones (budget: ${budgets.maxBonesPerGeo}).` });
        }
        if (cubes > budgets.maxCubesPerGeo) {
          issues.push({ check: 'budget_cubes', severity: 'warning', file: rel, message: `Geometry '${gid}' has ${cubes} cubes (budget: ${budgets.maxCubesPerGeo}).` });
        }
      }
      if (j.format_version && compareSemver(j.format_version, targetVersion) > 0) {
        issues.push({ check: 'format_version_newer', severity: 'warning', file: rel, message: `Geometry format_version '${j.format_version}' is newer than target '${targetVersion}'.` });
      }
    }
    for (const k of Object.keys(j)) {
      if (k.startsWith('geometry.')) geoIds.add(k);
    }
    if (j.animations && typeof j.animations === 'object' && !Array.isArray(j.animations)) {
      for (const k of Object.keys(j.animations)) animIds.add(k);
    }
    if (j.animation_controllers && typeof j.animation_controllers === 'object' && !Array.isArray(j.animation_controllers)) {
      for (const k of Object.keys(j.animation_controllers)) ctrlIds.add(k);
    }
    const rcMap = j.render_controllers || j['minecraft:render_controllers'];
    if (rcMap && typeof rcMap === 'object' && !Array.isArray(rcMap)) {
      for (const k of Object.keys(rcMap)) rcIds.add(k);
    }
    if (j.particle_effect?.description?.identifier) {
      particleIds.add(j.particle_effect.description.identifier);
      const pt = j.particle_effect.description.basic_render_parameters?.texture;
      if (pt) {
        particleTexRefs.push({ file: rel, id: j.particle_effect.description.identifier, tex: pt.replace(/\.png$/i, '') });
      }
    }
    if (j.sound_definitions && typeof j.sound_definitions === 'object') {
      for (const k of Object.keys(j.sound_definitions)) soundKeys.add(k);
    }
    if (j['minecraft:client_entity']?.description) {
      clientEntities.push({ file: rel, desc: j['minecraft:client_entity'].description });
    }
  }

  // 2. Index BP files
  for (const [rel, raw] of Object.entries(bpFiles)) {
    const low = rel.toLowerCase();
    if (!low.endsWith('.json')) continue;
    if (low.startsWith('loot_tables/')) lootPaths.add(rel);
    const j = parseJsonSafe(raw, `behavior_pack/${rel}`, issues);
    if (!j || typeof j !== 'object') continue;
    if (rel === 'manifest.json') {
      bpManifest = j;
      if (!UUID_RE.test(j.header?.uuid || '')) {
        issues.push({ check: 'manifest_uuid', severity: 'error', file: 'behavior_pack/manifest.json', message: 'BP manifest header.uuid is missing or invalid.' });
      }
      continue;
    }
    if (j['minecraft:entity']?.description) {
      bpEntities.push({ file: `behavior_pack/${rel}`, entity: j['minecraft:entity'] });
    }
    if (j['minecraft:spawn_rules']?.description?.identifier) {
      spawnRuleIds.add(j['minecraft:spawn_rules'].description.identifier);
    }
  }

  // 3. Manifest cross-pack UUID dependency check + deferred particle texture check
  for (const pt of particleTexRefs) {
    if (!texRefs.has(pt.tex)) {
      issues.push({ check: 'missing_particle_texture', severity: 'error', file: pt.file, message: `Particle '${pt.id}' references missing texture '${pt.tex}'.` });
    }
  }
  if (!rpManifest && Object.keys(rpFiles).length > 0) {
    issues.push({ check: 'missing_rp_manifest', severity: 'error', message: 'Resource pack is missing manifest.json.' });
  }
  if (Object.keys(bpFiles).length > 0) {
    if (!bpManifest) {
      issues.push({ check: 'missing_bp_manifest', severity: 'error', message: 'Behavior pack is missing manifest.json.' });
    } else if (rpManifest?.header?.uuid) {
      const deps = Array.isArray(bpManifest.dependencies) ? bpManifest.dependencies : [];
      if (!deps.some((d) => d.uuid === rpManifest.header.uuid)) {
        issues.push({
          check: 'manifest_dependency_mismatch',
          severity: 'error',
          file: 'behavior_pack/manifest.json',
          message: `BP manifest dependencies do not reference RP header UUID '${rpManifest.header.uuid}'.`,
        });
      }
    }
  }

  // 4. Client Entity reference verification
  const ceIds = new Set();
  for (const { file, desc } of clientEntities) {
    const cid = desc.identifier;
    ceIds.add(cid);
    const animAliases = new Set(Object.keys(desc.animations || {}));
    for (const [slot, val] of Object.entries(desc.geometry || {})) {
      if (!geoIds.has(val)) {
        issues.push({ check: 'missing_geometry', severity: 'error', file, message: `Client entity '${cid}' geometry.${slot} -> '${val}' not found in RP.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.textures || {})) {
      if (!texRefs.has(String(val).replace(/\.png$/i, ''))) {
        issues.push({ check: 'missing_texture', severity: 'error', file, message: `Client entity '${cid}' textures.${slot} -> '${val}' not found in RP.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.materials || {})) {
      if (!VANILLA_MATERIALS.has(val) && !customMaterials.has(val)) {
        issues.push({ check: 'missing_material', severity: 'warning', file, message: `Client entity '${cid}' materials.${slot} -> '${val}' is not a known vanilla or custom material.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.animations || {})) {
      if (String(val).startsWith('controller.animation.')) {
        if (!ctrlIds.has(val)) issues.push({ check: 'missing_controller', severity: 'error', file, message: `Client entity '${cid}' animations.${slot} -> '${val}' not found in RP.` });
      } else if (!animIds.has(val)) {
        issues.push({ check: 'missing_animation', severity: 'error', file, message: `Client entity '${cid}' animations.${slot} -> '${val}' not found in RP.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.particle_effects || {})) {
      if (!particleIds.has(val)) {
        issues.push({ check: 'missing_particle', severity: 'warning', file, message: `Client entity '${cid}' particle_effects.${slot} -> '${val}' not defined in particles/.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.sound_effects || {})) {
      if (!soundKeys.has(val)) {
        issues.push({ check: 'missing_sound', severity: 'warning', file, message: `Client entity '${cid}' sound_effects.${slot} -> '${val}' not defined in sounds/sound_definitions.json.` });
      }
    }
    for (const rcEntry of desc.render_controllers || []) {
      const rcName = typeof rcEntry === 'string' ? rcEntry : Object.keys(rcEntry || {})[0];
      if (rcName && !rcIds.has(rcName)) {
        issues.push({ check: 'missing_render_controller', severity: 'error', file, message: `Client entity '${cid}' references missing render controller '${rcName}'.` });
      }
    }
    // scripts.animate aliases must exist in description.animations
    const scriptAnims = Array.isArray(desc.scripts?.animate) ? desc.scripts.animate : [];
    for (const item of scriptAnims) {
      const slot = typeof item === 'string' ? item : Object.keys(item || {})[0];
      if (slot && !animAliases.has(slot)) {
        issues.push({ check: 'missing_script_animate_alias', severity: 'error', file, message: `scripts.animate references alias '${slot}' not declared in description.animations.` });
      }
    }
  }

  // 5. BP <-> RP identifier match + loot table + spawn rule checks
  for (const { file, entity } of bpEntities) {
    const bid = entity.description?.identifier;
    if (ceIds.size > 0 && !ceIds.has(bid)) {
      issues.push({ check: 'entity_id_mismatch', severity: 'error', file, message: `BP entity '${bid}' has no matching client entity in RP (${[...ceIds].join(', ')}).` });
    }
    const lootTbl = entity.components?.['minecraft:loot']?.table;
    if (lootTbl && !lootPaths.has(lootTbl)) {
      issues.push({ check: 'missing_loot_table', severity: 'error', file, message: `BP entity '${bid}' loot table '${lootTbl}' not found in BP.` });
    }
    if (spawnRuleIds.size > 0 && !spawnRuleIds.has(bid)) {
      issues.push({ check: 'spawn_rule_id_mismatch', severity: 'warning', file, message: `BP entity '${bid}' has no matching spawn rule identifier.` });
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  return {
    valid: errors === 0,
    target_version: targetVersion,
    summary: {
      errors,
      warnings,
      total: issues.length,
      rp_files: Object.keys(rpFiles).length,
      bp_files: Object.keys(bpFiles).length,
      client_entities: clientEntities.length,
      bp_entities: bpEntities.length,
      geometries: geoIds.size,
      animations: animIds.size,
      controllers: ctrlIds.size,
      textures: texRefs.size,
      particles: particleIds.size,
      sounds: soundKeys.size,
    },
    issues,
  };
}
