/**
 * Whole-pack Minecraft Bedrock RP+BP validator (P0 #6 + P2 deeper cross-reference checks & fix hints).
 * Validates manifests, UUID dependencies, client/behavior identifiers, geometry/texture/animation/
 * controller/material/sound/particle/loot/spawn-rule links, scripts.animate aliases, controller state
 * aliases, render-controller slots & part_visibility bones, BP event<->component_group refs, locator
 * refs in animation effects, empty spawn/loot warnings, target versions, and performance budgets.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseJSONWithComments } from './json-safe.js';
import { isSilentWAVBuffer } from './rp-assets.js';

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

function wildcardToRegExp(pattern) {
  const esc = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}

function readDirToMap(dir) {
  const map = {};
  const walk = (abs) => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = join(abs, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        map[relative(dir, full).split(sep).join('/')] = readFileSync(full);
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
    issues.push({
      check: 'invalid_json',
      severity: 'error',
      file: rel,
      message: `Invalid JSON: ${err.message}`,
      fix: 'Fix JSON syntax (brackets, quotes, or commas) in this file.',
    });
    return null;
  }
}

/**
 * Validate a complete RP + BP pack (artifact map or directory path on disk).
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

  const rpFiles = {};
  const bpFiles = {};
  for (const [k, v] of Object.entries(rawMap)) {
    const rel = String(k).replace(/\\/g, '/').replace(/^\/+/, '');
    if (rel.startsWith('source/') || rel.startsWith('exports/') || rel.startsWith('previews/') || rel.toLowerCase().endsWith('.bbmodel')) {
      continue;
    }
    if (rel.startsWith('behavior_pack/')) bpFiles[rel.slice('behavior_pack/'.length)] = v;
    else if (rel.startsWith('resource_pack/')) rpFiles[rel.slice('resource_pack/'.length)] = v;
    else if (/^bp\//i.test(rel)) bpFiles[rel.replace(/^bp\//i, '')] = v;
    else if (/^rp\//i.test(rel)) rpFiles[rel.replace(/^rp\//i, '')] = v;
    else if (/^[^/]+_bp\//i.test(rel)) bpFiles[rel.replace(/^[^/]+_bp\//i, '')] = v;
    else if (/^[^/]+_rp\//i.test(rel)) rpFiles[rel.replace(/^[^/]+_rp\//i, '')] = v;
    else rpFiles[rel] = v;
  }

  const issues = [];
  const geoIds = new Set();
  const geoBones = new Map();
  const geoLocators = new Map();
  const animIds = new Set();
  const animDocs = [];
  const ctrlIds = new Set();
  const ctrlDocs = new Map();
  const rcIds = new Set();
  const rcDocs = new Map();
  const particleIds = new Set();
  const particleTexRefs = [];
  const soundKeys = new Set();
  const soundFileRefs = [];
  const audioPaths = new Set();
  const placeholderSoundFiles = [];
  const customMaterials = new Set();
  const texRefs = new Set();
  const clientEntities = [];
  const bpEntities = [];
  const spawnRuleIds = new Set();
  const lootPaths = new Set();

  let rpManifest = null;
  let bpManifest = null;

  const totalRuntimeFiles = Object.keys(rpFiles).length + Object.keys(bpFiles).length;
  if (totalRuntimeFiles > budgets.maxRuntimeFiles) {
    issues.push({
      check: 'budget_file_count',
      severity: 'warning',
      message: `Runtime pack contains ${totalRuntimeFiles} files (budget: ${budgets.maxRuntimeFiles}).`,
      fix: 'Use runtimeOnly / exclude dev assets before packaging .mcaddon.',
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
            fix: `Downscale '${rel}' to <= ${budgets.maxTextureDim}px per side.`,
          });
        }
      }
      continue;
    }
    if (low.endsWith('.wav') || low.endsWith('.ogg')) {
      audioPaths.add(rel.replace(/\.(wav|ogg)$/i, ''));
      audioPaths.add(rel);
      if (low.endsWith('.wav')) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (isSilentWAVBuffer(buf)) {
          placeholderSoundFiles.push(rel);
          if (!opts.allowPlaceholderSounds) {
            issues.push({
              check: 'placeholder_sound',
              severity: 'warning',
              file: rel,
              message: `Audio file '${rel}' is all-silent PCM WAV (looks like a placeholder sound).`,
              fix: 'Replace with real recorded audio or explicitly approve placeholder_sounds: true (CLI: --allow-placeholder-sounds).',
            });
          }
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
        issues.push({ check: 'manifest_uuid', severity: 'error', file: 'manifest.json', message: 'RP manifest header.uuid is missing or invalid.', fix: 'Assign a valid v4 UUID string to header.uuid.' });
      }
      continue;
    }
    if (Array.isArray(j['minecraft:geometry'])) {
      for (const g of j['minecraft:geometry']) {
        const gid = g?.description?.identifier;
        if (gid) {
          geoIds.add(gid);
          const bSet = new Set();
          const lSet = new Set();
          for (const b of g?.bones || []) {
            if (b?.name) bSet.add(b.name);
            if (b?.locators && typeof b.locators === 'object') {
              for (const ln of Object.keys(b.locators)) lSet.add(ln);
            }
          }
          geoBones.set(gid, bSet);
          geoLocators.set(gid, lSet);
        }
        const bones = g?.bones || [];
        const cubes = bones.reduce((sum, b) => sum + (b.cubes?.length || 0), 0);
        if (bones.length > budgets.maxBonesPerGeo) {
          issues.push({ check: 'budget_bones', severity: 'warning', file: rel, message: `Geometry '${gid}' has ${bones.length} bones (budget: ${budgets.maxBonesPerGeo}).`, fix: 'Merge unused helper bones or split geometry.' });
        }
        if (cubes > budgets.maxCubesPerGeo) {
          issues.push({ check: 'budget_cubes', severity: 'warning', file: rel, message: `Geometry '${gid}' has ${cubes} cubes (budget: ${budgets.maxCubesPerGeo}).`, fix: 'Simplify geometry or merge adjacent cubes.' });
        }
      }
      if (j.format_version && compareSemver(j.format_version, targetVersion) > 0) {
        issues.push({ check: 'format_version_newer', severity: 'warning', file: rel, message: `Geometry format_version '${j.format_version}' is newer than target '${targetVersion}'.`, fix: `Lower format_version or raise targetVersion to '${j.format_version}'.` });
      }
    }
    for (const k of Object.keys(j)) {
      if (k.startsWith('geometry.')) geoIds.add(k);
    }
    if (j.animations && typeof j.animations === 'object' && !Array.isArray(j.animations)) {
      for (const [k, def] of Object.entries(j.animations)) {
        animIds.add(k);
        animDocs.push({ file: rel, id: k, def });
      }
    }
    if (j.animation_controllers && typeof j.animation_controllers === 'object' && !Array.isArray(j.animation_controllers)) {
      for (const [k, def] of Object.entries(j.animation_controllers)) {
        ctrlIds.add(k);
        ctrlDocs.set(k, { file: rel, def });
      }
    }
    const rcMap = j.render_controllers || j['minecraft:render_controllers'];
    if (rcMap && typeof rcMap === 'object' && !Array.isArray(rcMap)) {
      for (const [k, def] of Object.entries(rcMap)) {
        rcIds.add(k);
        rcDocs.set(k, { file: rel, def });
      }
    }
    if (j.particle_effect?.description?.identifier) {
      particleIds.add(j.particle_effect.description.identifier);
      const pt = j.particle_effect.description.basic_render_parameters?.texture;
      if (pt) particleTexRefs.push({ file: rel, id: j.particle_effect.description.identifier, tex: pt.replace(/\.png$/i, '') });
    }
    if (j.sound_definitions && typeof j.sound_definitions === 'object') {
      for (const [k, def] of Object.entries(j.sound_definitions)) {
        soundKeys.add(k);
        for (const sEntry of Array.isArray(def?.sounds) ? def.sounds : []) {
          const sPath = typeof sEntry === 'string' ? sEntry : sEntry?.name;
          if (sPath) soundFileRefs.push({ file: rel, key: k, ref: String(sPath).replace(/\.(wav|ogg)$/i, '') });
        }
      }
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
        issues.push({ check: 'manifest_uuid', severity: 'error', file: 'behavior_pack/manifest.json', message: 'BP manifest header.uuid is missing or invalid.', fix: 'Assign a valid v4 UUID string to behavior_pack/manifest.json header.uuid.' });
      }
      continue;
    }
    if (j['minecraft:entity']?.description) {
      bpEntities.push({ file: `behavior_pack/${rel}`, entity: j['minecraft:entity'] });
    }
    if (j['minecraft:spawn_rules']?.description?.identifier) {
      spawnRuleIds.add(j['minecraft:spawn_rules'].description.identifier);
      const conds = j['minecraft:spawn_rules'].conditions;
      if (!Array.isArray(conds) || conds.length === 0) {
        issues.push({
          check: 'empty_spawn_conditions',
          severity: 'warning',
          file: `behavior_pack/${rel}`,
          message: `Spawn rule '${j['minecraft:spawn_rules'].description.identifier}' has empty conditions[]; mob will never spawn naturally.`,
          fix: 'Add at least one spawn condition (biome_filter, brightness_filter, weight, herd) in spawnRules.',
        });
      }
    }
    if (low.startsWith('loot_tables/') && (!Array.isArray(j.pools) || j.pools.length === 0)) {
      issues.push({
        check: 'empty_loot_pools',
        severity: 'warning',
        file: `behavior_pack/${rel}`,
        message: `Loot table '${rel}' has empty pools[]; mob will drop nothing on death.`,
        fix: 'Add lootTable.drops[] or pools[] entries if drops are desired.',
      });
    }
  }

  // 3. Deferred particle texture, audio file & manifest cross-pack UUID dependency checks
  for (const sf of soundFileRefs) {
    if (!audioPaths.has(sf.ref)) {
      issues.push({
        check: 'missing_sound_file',
        severity: 'error',
        file: sf.file,
        message: `Sound definition '${sf.key}' references missing audio file '${sf.ref}.wav' (or .ogg).`,
        fix: `Supply '${sf.ref}.wav' / '.ogg', set rpAssets.sounds: false, or explicitly pass placeholder_sounds: true.`,
      });
    }
  }
  for (const pt of particleTexRefs) {
    if (!texRefs.has(pt.tex)) {
      issues.push({
        check: 'missing_particle_texture',
        severity: 'error',
        file: pt.file,
        message: `Particle '${pt.id}' references missing texture '${pt.tex}'.`,
        fix: `Add '${pt.tex}.png' or update basic_render_parameters.texture.`,
      });
    }
  }
  if (!rpManifest && Object.keys(rpFiles).length > 0) {
    issues.push({ check: 'missing_rp_manifest', severity: 'error', message: 'Resource pack is missing manifest.json.', fix: 'Add a valid format_version 2 resource pack manifest.json.' });
  }
  if (Object.keys(bpFiles).length > 0) {
    if (!bpManifest) {
      issues.push({ check: 'missing_bp_manifest', severity: 'error', message: 'Behavior pack is missing manifest.json.', fix: 'Add a valid format_version 2 behavior pack manifest.json.' });
    } else if (rpManifest?.header?.uuid) {
      const deps = Array.isArray(bpManifest.dependencies) ? bpManifest.dependencies : [];
      if (!deps.some((d) => d.uuid === rpManifest.header.uuid)) {
        issues.push({
          check: 'manifest_dependency_mismatch',
          severity: 'error',
          file: 'behavior_pack/manifest.json',
          message: `BP manifest dependencies do not reference RP header UUID '${rpManifest.header.uuid}'.`,
          fix: `Add { "uuid": "${rpManifest.header.uuid}", "version": [1,0,0] } to behavior_pack/manifest.json dependencies.`,
        });
      }
    }
  }

  // 4. Client Entity deep verification (aliases, render controller slots/bones, effects, locators)
  const ceIds = new Set();
  for (const { file, desc } of clientEntities) {
    const cid = desc.identifier;
    ceIds.add(cid);
    const animAliases = new Set(Object.keys(desc.animations || {}));
    const geoSlots = new Set(Object.keys(desc.geometry || {}));
    const texSlots = new Set(Object.keys(desc.textures || {}));
    const matSlots = new Set(Object.keys(desc.materials || {}));
    const particleAliases = desc.particle_effects || {};
    const soundAliases = desc.sound_effects || {};

    const linkedBones = new Set();
    const linkedLocators = new Set();
    for (const [slot, val] of Object.entries(desc.geometry || {})) {
      if (!geoIds.has(val)) {
        issues.push({ check: 'missing_geometry', severity: 'error', file, message: `Client entity '${cid}' geometry.${slot} -> '${val}' not found in RP.`, fix: `Export '${val}' into models/entity/ or fix description.geometry.${slot}.` });
      } else {
        for (const bn of geoBones.get(val) || []) linkedBones.add(bn);
        for (const ln of geoLocators.get(val) || []) linkedLocators.add(ln);
      }
    }
    for (const [slot, val] of Object.entries(desc.textures || {})) {
      if (!texRefs.has(String(val).replace(/\.png$/i, ''))) {
        issues.push({ check: 'missing_texture', severity: 'error', file, message: `Client entity '${cid}' textures.${slot} -> '${val}' not found in RP.`, fix: `Add '${String(val).replace(/\.png$/i, '')}.png' to the resource pack.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.materials || {})) {
      if (!VANILLA_MATERIALS.has(val) && !customMaterials.has(val)) {
        issues.push({ check: 'missing_material', severity: 'warning', file, message: `Client entity '${cid}' materials.${slot} -> '${val}' is not a known vanilla or custom material.`, fix: `Define '${val}' in materials/entity.material or use a vanilla material such as 'entity_alphatest'.` });
      }
    }
    for (const [slot, val] of Object.entries(desc.animations || {})) {
      if (String(val).startsWith('controller.animation.')) {
        if (!ctrlIds.has(val)) {
          issues.push({ check: 'missing_controller', severity: 'error', file, message: `Client entity '${cid}' animations.${slot} -> '${val}' not found in RP.`, fix: `Add controller '${val}' to animation_controllers/.` });
        } else {
          // Verify controller state animation aliases exist in client entity
          const cDoc = ctrlDocs.get(val)?.def;
          for (const [stateName, st] of Object.entries(cDoc?.states || {})) {
            for (const aRef of st?.animations || []) {
              const alias = typeof aRef === 'string' ? aRef : Object.keys(aRef || {})[0];
              if (alias && !animAliases.has(alias)) {
                issues.push({
                  check: 'controller_state_missing_alias',
                  severity: 'warning',
                  file: ctrlDocs.get(val).file,
                  message: `Controller '${val}' state '${stateName}' references alias '${alias}' missing from client entity '${cid}' description.animations.`,
                  fix: `Add "${alias}": "animation.<id>.${alias}" to description.animations in '${file}'.`,
                });
              }
            }
          }
        }
      } else if (!animIds.has(val)) {
        issues.push({ check: 'missing_animation', severity: 'error', file, message: `Client entity '${cid}' animations.${slot} -> '${val}' not found in RP.`, fix: `Add animation '${val}' to animations/.` });
      }
    }
    for (const [slot, val] of Object.entries(particleAliases)) {
      if (!particleIds.has(val)) {
        issues.push({ check: 'missing_particle', severity: 'warning', file, message: `Client entity '${cid}' particle_effects.${slot} -> '${val}' not defined in particles/.`, fix: `Generate particle '${val}' under particles/.` });
      }
    }
    for (const [slot, val] of Object.entries(soundAliases)) {
      if (!soundKeys.has(val)) {
        issues.push({ check: 'missing_sound', severity: 'warning', file, message: `Client entity '${cid}' sound_effects.${slot} -> '${val}' not defined in sounds/sound_definitions.json.`, fix: `Define '${val}' in sounds/sound_definitions.json.` });
      }
    }
    // Check render controller slots & part_visibility bones
    for (const rcEntry of desc.render_controllers || []) {
      const rcName = typeof rcEntry === 'string' ? rcEntry : Object.keys(rcEntry || {})[0];
      if (!rcName) continue;
      if (!rcIds.has(rcName)) {
        issues.push({ check: 'missing_render_controller', severity: 'error', file, message: `Client entity '${cid}' references missing render controller '${rcName}'.`, fix: `Define '${rcName}' in render_controllers/.` });
        continue;
      }
      const rcObj = rcDocs.get(rcName);
      const rcDef = rcObj?.def;
      const checkSlotExpr = (expr, kind, knownSet) => {
        if (typeof expr !== 'string') return;
        const re = new RegExp(`\\b${kind}\\.([a-zA-Z0-9_]+)\\b`, 'gi');
        let m;
        while ((m = re.exec(expr)) !== null) {
          if (!knownSet.has(m[1])) {
            issues.push({
              check: 'rc_missing_slot',
              severity: 'warning',
              file: rcObj.file,
              message: `Render controller '${rcName}' references ${kind}.${m[1]} missing from client entity '${cid}'.`,
              fix: `Add slot '${m[1]}' to description.${kind.toLowerCase()} in '${file}'.`,
            });
          }
        }
      };
      checkSlotExpr(rcDef?.geometry, 'Geometry', geoSlots);
      for (const texExpr of rcDef?.textures || []) checkSlotExpr(texExpr, 'Texture', texSlots);
      for (const matMap of rcDef?.materials || []) {
        for (const mExpr of Object.values(matMap || {})) checkSlotExpr(mExpr, 'Material', matSlots);
      }
      for (const arrGroup of Object.values(rcDef?.arrays || {})) {
        for (const items of Object.values(arrGroup || {})) {
          for (const item of items || []) {
            checkSlotExpr(item, 'Geometry', geoSlots);
            checkSlotExpr(item, 'Texture', texSlots);
            checkSlotExpr(item, 'Material', matSlots);
          }
        }
      }
      if (linkedBones.size > 0 && Array.isArray(rcDef?.part_visibility)) {
        for (const rule of rcDef.part_visibility) {
          for (const pat of Object.keys(rule || {})) {
            if (pat === '*') continue;
            const re = wildcardToRegExp(pat);
            if (![...linkedBones].some((bn) => re.test(bn))) {
              issues.push({
                check: 'rc_missing_part_bone',
                severity: 'warning',
                file: rcObj.file,
                message: `Render controller '${rcName}' part_visibility pattern '${pat}' matches no bones in '${cid}' geometry.`,
                fix: `Rename the pattern to match one of: ${[...linkedBones].slice(0, 6).join(', ')}.`,
              });
            }
          }
        }
      }
    }

    // scripts.animate aliases must exist in description.animations
    const scriptAnims = Array.isArray(desc.scripts?.animate) ? desc.scripts.animate : [];
    for (const item of scriptAnims) {
      const slot = typeof item === 'string' ? item : Object.keys(item || {})[0];
      if (slot && !animAliases.has(slot)) {
        issues.push({
          check: 'missing_script_animate_alias',
          severity: 'error',
          file,
          message: `scripts.animate references alias '${slot}' not declared in description.animations.`,
          fix: `Add "${slot}" to description.animations in '${file}'.`,
        });
      }
    }

    // Check animation effect defs & locator refs for animations bound to this entity
    const boundAnimIds = new Set(Object.values(desc.animations || {}).filter((v) => !String(v).startsWith('controller.')));
    for (const ad of animDocs) {
      if (!boundAnimIds.has(ad.id)) continue;
      for (const effList of Object.values(ad.def?.particle_effects || {})) {
        const items = Array.isArray(effList) ? effList : [effList];
        for (const item of items) {
          if (item?.effect && !(item.effect in particleAliases) && !particleIds.has(item.effect)) {
            issues.push({ check: 'anim_missing_effect_def', severity: 'warning', file: ad.file, message: `Animation '${ad.id}' particle effect '${item.effect}' is not defined in client entity particle_effects or particles/.`, fix: `Add "${item.effect}" to description.particle_effects in '${file}'.` });
          }
          if (item?.locator && !linkedLocators.has(item.locator)) {
            issues.push({ check: 'anim_missing_locator', severity: 'warning', file: ad.file, message: `Animation '${ad.id}' particle effect references missing locator '${item.locator}'.`, fix: `Add locator '${item.locator}' to geometry using add_locator.` });
          }
        }
      }
      for (const effList of Object.values(ad.def?.sound_effects || {})) {
        const items = Array.isArray(effList) ? effList : [effList];
        for (const item of items) {
          if (item?.effect && !(item.effect in soundAliases) && !soundKeys.has(item.effect)) {
            issues.push({ check: 'anim_missing_effect_def', severity: 'warning', file: ad.file, message: `Animation '${ad.id}' sound effect '${item.effect}' is not defined in client entity sound_effects or sound_definitions.json.`, fix: `Add "${item.effect}" to description.sound_effects in '${file}'.` });
          }
        }
      }
    }
  }

  // 5. BP <-> RP identifier match + loot table + spawn rule + event<->component_group cross-refs
  for (const { file, entity } of bpEntities) {
    const bid = entity.description?.identifier;
    if (ceIds.size > 0 && !ceIds.has(bid)) {
      issues.push({ check: 'entity_id_mismatch', severity: 'error', file, message: `BP entity '${bid}' has no matching client entity in RP (${[...ceIds].join(', ')}).`, fix: `Set BP description.identifier to match the client entity identifier.` });
    }
    const lootTbl = entity.components?.['minecraft:loot']?.table;
    if (lootTbl && !lootPaths.has(lootTbl)) {
      issues.push({ check: 'missing_loot_table', severity: 'error', file, message: `BP entity '${bid}' loot table '${lootTbl}' not found in BP.`, fix: `Create 'behavior_pack/${lootTbl}' or remove minecraft:loot.` });
    }
    if (spawnRuleIds.size > 0 && !spawnRuleIds.has(bid)) {
      issues.push({ check: 'spawn_rule_id_mismatch', severity: 'warning', file, message: `BP entity '${bid}' has no matching spawn rule identifier.`, fix: `Align spawn_rules description.identifier with '${bid}'.` });
    }

    const definedGroups = new Set(Object.keys(entity.component_groups || {}));
    const referencedGroups = new Set();
    const visitEventAction = (act, evName) => {
      if (!act || typeof act !== 'object') return;
      for (const bucket of [act.add, act.remove]) {
        for (const gn of bucket?.component_groups || []) {
          referencedGroups.add(gn);
          if (!definedGroups.has(gn)) {
            issues.push({
              check: 'bp_undefined_component_group',
              severity: 'error',
              file,
              message: `BP event '${evName}' references undefined component_group '${gn}'.`,
              fix: `Define '${gn}' under component_groups in '${file}'.`,
            });
          }
        }
      }
      if (Array.isArray(act.randomize)) act.randomize.forEach((sub) => visitEventAction(sub, evName));
      if (Array.isArray(act.sequence)) act.sequence.forEach((sub) => visitEventAction(sub, evName));
    };
    for (const [evName, evDef] of Object.entries(entity.events || {})) {
      visitEventAction(evDef, evName);
    }
    for (const gn of definedGroups) {
      if (!referencedGroups.has(gn)) {
        issues.push({
          check: 'bp_orphan_component_group',
          severity: 'warning',
          file,
          message: `BP component_group '${gn}' is never referenced by any event.`,
          fix: `Add an event adding/removing '${gn}' or remove the unused group.`,
        });
      }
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
      audio_files: audioPaths.size / 2,
      placeholder_sounds: placeholderSoundFiles.length,
    },
    issues,
  };
}
