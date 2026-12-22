/**
 * Unified Mob Project v2 (P0 lossless import/edit/export).
 * Stores every raw file alongside the parsed canonical project graph (all geometries, textures,
 * animations, controllers, client entities, render controllers, BP entities incl. component_groups/events,
 * spawn rules, loot tables), re-exports untouched files byte-for-byte verbatim, and regenerates
 * only sections explicitly marked dirty.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { parseJSONWithComments } from './json-safe.js';
import { compileBedrockGeometry, parseBedrockGeometry, mergeIntoBedrockFile } from './codecs/bedrock.js';
import { compileBedrockAnimations, parseBedrockAnimations } from './codecs/animation.js';
import { compileAnimationControllers, parseAnimationControllers } from './codecs/animation-controller.js';
import { buildClientEntityJSON, parseClientEntity } from './codecs/client-entity.js';
import { createCreatureTemplate } from './creature-templates.js';
import { applyAnimationPreset, buildMobStateController } from './mob-presets.js';
import { applyProjectOp, buildBedrockPackArtifacts } from './ops.js';
import { validateFullPack } from './pack-validator.js';
import { buildMcaddonBuffer } from './zip.js';

/**
 * Create a new unified Mob Project from a creature template or existing project.
 */
export function createMobProject(config = {}) {
  const id = String(config.name || config.identifier || 'custom_mob').replace(/^.*:/, '').replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
  const namespace = config.namespace || 'custom';
  const entityIdentifier = config.entityIdentifier || `${namespace}:${id}`;
  const project = config.project || createCreatureTemplate(config.template || 'quadruped', id, config.params || {});

  if (Array.isArray(config.animationPresets)) {
    for (const preset of config.animationPresets) {
      applyAnimationPreset(project, typeof preset === 'string' ? { preset } : preset);
    }
  } else if (config.autoAnimate !== false) {
    const t = String(config.template || 'quadruped').toLowerCase();
    applyAnimationPreset(project, { preset: 'idle_breathe' });
    if (project.bones.some((b) => b.name.toLowerCase() === 'head')) applyAnimationPreset(project, { preset: 'head_look' });
    if (t === 'quadruped') {
      applyAnimationPreset(project, { preset: 'quadruped_walk' });
      applyAnimationPreset(project, { preset: 'tail_wag' });
      applyAnimationPreset(project, { preset: 'ear_twitch' });
    } else if (t === 'dragon' || t === 'bird') {
      applyAnimationPreset(project, { preset: 'fly_cycle' });
    } else if (t === 'fish') {
      applyAnimationPreset(project, { preset: 'swim_cycle' });
    } else if (t === 'small_biped') {
      applyAnimationPreset(project, { preset: 'walk_legs' });
    }
    applyAnimationPreset(project, { preset: 'death_fall' });
  }

  if (config.autoController !== false && (project.animations || []).length >= 2) {
    const moveSlot = (project.animations || []).some((a) => a.name.endsWith('.fly'))
      ? 'fly'
      : ((project.animations || []).some((a) => a.name.endsWith('.swim')) ? 'swim' : 'walk');
    buildMobStateController(project, { moveSlot });
  }

  const behavior = { ...(config.behavior || {}) };
  if (behavior.movement === undefined && config.movement !== undefined && config.movement !== null) {
    behavior.movement = config.movement;
  }

  return {
    version: 2,
    name: id,
    displayName: config.displayName || id.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    entityIdentifier,
    project,
    texturePng: config.texturePng || null,
    clientEntity: config.clientEntity || null,
    renderController: config.renderController || null,
    archetype: config.archetype || null,
    movement: behavior.movement ?? null,
    behavior,
    spawnRules: config.spawnRules || null,
    lootTable: config.lootTable || null,
    rpAssets: config.rpAssets || { sounds: false, particles: [], placeholder_sounds: false, placeholder_particles: false, materials: true, lang: true, icon: true, spawnEggTexture: true },
    includeTestFunction: Boolean(config.includeTestFunction),
    health: config.health,
    movementSpeed: config.movementSpeed,
    spawnEggBase: config.spawnEggBase,
    spawnEggOverlay: config.spawnEggOverlay,
    families: config.families,
  };
}

/**
 * Compile a unified Mob Project into a validated RP+BP artifact map + optional `.mcaddon` ZIP buffer.
 */
export function buildMobPack(mobProject, opts = {}) {
  const runtimeOnly = Boolean(opts.runtimeOnly);
  const metaOut = {};
  const rpCfg = mobProject.rpAssets === false
    ? false
    : {
      ...(mobProject.rpAssets || {}),
      ...(opts.placeholder_sounds === true ? { placeholder_sounds: true } : {}),
      ...(opts.placeholder_particles === true ? { placeholder_particles: true } : {}),
    };
  const artifacts = buildBedrockPackArtifacts(mobProject.project, {
    name: mobProject.name,
    displayName: mobProject.displayName,
    entityIdentifier: mobProject.entityIdentifier,
    texturePng: opts.texturePng ?? mobProject.texturePng,
    includeBehaviorPack: true,
    includeAssets: rpCfg !== false,
    rpAssets: rpCfg || {},
    workspaceRoot: opts.workspaceRoot,
    metaOut,
    clientEntity: mobProject.clientEntity,
    renderController: mobProject.renderController,
    archetype: mobProject.archetype,
    movement: mobProject.movement ?? undefined,
    behavior: mobProject.behavior,
    spawnRules: mobProject.spawnRules,
    lootTable: mobProject.lootTable,
    includeTestFunction: mobProject.includeTestFunction || opts.includeTestFunction,
    health: mobProject.health,
    movementSpeed: mobProject.movementSpeed,
    spawnEggBase: mobProject.spawnEggBase,
    spawnEggOverlay: mobProject.spawnEggOverlay,
    families: mobProject.families,
    includeExports: !runtimeOnly && opts.includeExports !== false,
    includeTurnaround: !runtimeOnly && opts.includeTurnaround !== false,
  });

  const placeholderAssets = Array.isArray(metaOut.placeholder_assets) ? metaOut.placeholder_assets : [];
  const allowPlaceholderSounds = Boolean(rpCfg && (rpCfg.placeholder_sounds === true || rpCfg.placeholderWav === true));
  const validation = validateFullPack(artifacts, {
    targetVersion: opts.targetVersion || '1.21.0',
    allowPlaceholderSounds,
  });
  let mcaddon = null;
  if (opts.buildMcaddon) {
    const rpFiles = {};
    const bpFiles = {};
    for (const [k, v] of Object.entries(artifacts)) {
      if (k.startsWith('behavior_pack/')) bpFiles[k.slice('behavior_pack/'.length)] = v;
      else rpFiles[k] = v;
    }
    mcaddon = buildMcaddonBuffer({ name: mobProject.name, rpFiles, bpFiles });
  }
  return { artifacts, validation, mcaddon, placeholder_assets: placeholderAssets };
}

/**
 * Save a pack artifact map to disk.
 */
export function savePackArtifacts(artifacts, outDir) {
  const written = [];
  for (const [rel, data] of Object.entries(artifacts)) {
    const dest = join(outDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    written.push({ path: rel, bytes: Buffer.byteLength(data) });
  }
  return written;
}

/**
 * Load an existing complete RP+BP mob folder losslessly into a MobProject v2 object.
 * Keeps every raw file byte-for-byte in `rawFiles`, indexes all geometries/textures/entities/
 * render controllers/BP entities (with component_groups, events, description flags), and tracks
 * dirty sections so untouched files round-trip verbatim.
 */
export function loadMobProjectFromDir(dir) {
  if (!existsSync(dir)) throw new Error(`Mob project directory not found: ${dir}`);
  const walk = (abs, acc = []) => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = join(abs, ent.name);
      if (ent.isDirectory()) walk(full, acc);
      else if (ent.isFile()) acc.push(relative(dir, full).split(sep).join('/'));
    }
    return acc;
  };
  const files = walk(dir).sort();
  const rawFiles = {};
  const geometries = [];
  const textures = {};
  const clientEntities = [];
  const renderControllers = {};
  const bpEntities = [];
  const spawnRulesMap = {};
  const lootTablesMap = {};
  const animations = [];
  const controllers = [];

  let primaryGeoFile = null;
  let primaryAnimFile = null;
  let primaryCtrlFile = null;
  let primaryCeFile = null;
  let primaryBpFile = null;
  let project = null;
  let texturePng = null;
  let clientEntity = null;
  let entityIdentifier = null;
  let name = 'mob';
  let behavior = {};
  let bpEntityFull = null;
  let spawnRules = null;
  let lootTable = null;

  for (const rel of files) {
    const low = rel.toLowerCase();
    const rpRel = low.replace(/^(resource_pack|rp|[^/]+_rp)\//, '');
    const bpMatch = low.match(/^(behavior_pack|bp|[^/]+_bp)\/(.*)$/);
    const bpRel = bpMatch ? bpMatch[2] : null;
    const full = join(dir, rel);
    const rawBuf = readFileSync(full);
    rawFiles[rel] = rawBuf;

    if (!bpRel && rpRel.startsWith('models/') && rpRel.endsWith('.json')) {
      const json = parseJSONWithComments(rawBuf.toString('utf8'));
      const geoEntries = Array.isArray(json['minecraft:geometry']) ? json['minecraft:geometry'] : [];
      for (const g of geoEntries) {
        const gid = g?.description?.identifier;
        if (gid) geometries.push({ file: rel, id: gid, parsed: parseBedrockGeometry(json, { identifier: gid }) });
      }
      if (!project) {
        project = geoEntries.length > 0
          ? parseBedrockGeometry(json, { identifier: geoEntries[0]?.description?.identifier })
          : parseBedrockGeometry(json);
        primaryGeoFile = rel;
        name = project.identifier || name;
      }
    } else if (!bpRel && rpRel.startsWith('textures/entity/') && rpRel.endsWith('.png')) {
      textures[rel] = rawBuf;
      if (!texturePng) texturePng = rawBuf;
    } else if (!bpRel && rpRel.startsWith('animations/') && rpRel.endsWith('.json')) {
      if (!primaryAnimFile) primaryAnimFile = rel;
      animations.push(...parseBedrockAnimations(parseJSONWithComments(rawBuf.toString('utf8'))));
    } else if (!bpRel && rpRel.startsWith('animation_controllers/') && rpRel.endsWith('.json')) {
      if (!primaryCtrlFile) primaryCtrlFile = rel;
      controllers.push(...parseAnimationControllers(parseJSONWithComments(rawBuf.toString('utf8'))));
    } else if (!bpRel && rpRel.startsWith('render_controllers/') && rpRel.endsWith('.json')) {
      const rcJson = parseJSONWithComments(rawBuf.toString('utf8'));
      renderControllers[rel] = rcJson;
    } else if (!bpRel && rpRel.startsWith('entity/') && rpRel.endsWith('.json')) {
      const ceJson = parseJSONWithComments(rawBuf.toString('utf8'));
      const parsed = parseClientEntity(ceJson);
      clientEntities.push({ file: rel, raw: ceJson, parsed });
      if (!clientEntity) {
        clientEntity = parsed;
        primaryCeFile = rel;
        entityIdentifier = parsed.identifier;
      }
    } else if (bpRel && bpRel.startsWith('entities/') && bpRel.endsWith('.json')) {
      const bpJson = parseJSONWithComments(rawBuf.toString('utf8'));
      const ent = bpJson['minecraft:entity'] || {};
      bpEntities.push({
        file: rel,
        description: structuredClone(ent.description || {}),
        components: structuredClone(ent.components || {}),
        component_groups: structuredClone(ent.component_groups || {}),
        events: structuredClone(ent.events || {}),
        format_version: bpJson.format_version || '1.20.80',
      });
      if (!bpEntityFull) {
        bpEntityFull = bpEntities[bpEntities.length - 1];
        behavior = structuredClone(ent.components || {});
        primaryBpFile = rel;
        if (!entityIdentifier) entityIdentifier = ent.description?.identifier || null;
      }
    } else if (bpRel && bpRel.startsWith('spawn_rules/') && bpRel.endsWith('.json')) {
      const srJson = parseJSONWithComments(rawBuf.toString('utf8'));
      spawnRulesMap[rel] = srJson;
      if (!spawnRules) spawnRules = srJson['minecraft:spawn_rules'] || null;
    } else if (bpRel && bpRel.startsWith('loot_tables/') && bpRel.endsWith('.json')) {
      const ltJson = parseJSONWithComments(rawBuf.toString('utf8'));
      lootTablesMap[rel] = ltJson;
      if (!lootTable) lootTable = ltJson;
    }
  }

  if (!project) throw new Error(`No models/*.geo.json found in '${dir}'`);
  project.animations = animations;
  project.animation_controllers = controllers;

  return {
    version: 2,
    name,
    entityIdentifier: entityIdentifier || `custom:${name}`,
    project,
    geometries,
    textures,
    texturePng,
    clientEntity,
    clientEntities,
    renderControllers,
    behavior,
    bpEntity: bpEntityFull,
    bpEntities,
    spawnRules,
    spawnRulesMap,
    lootTable,
    lootTablesMap,
    files,
    rawFiles,
    primaryFiles: {
      geometry: primaryGeoFile,
      animations: primaryAnimFile,
      controllers: primaryCtrlFile,
      clientEntity: primaryCeFile,
      bpEntity: primaryBpFile,
    },
    dirty: new Set(),
    validation: validateFullPack(rawFiles),
  };
}

/**
 * Mark a section of a loaded MobProject v2 as dirty so `exportMobProject` regenerates only that file.
 */
export function markMobDirty(mobProject, section) {
  if (!mobProject.dirty) mobProject.dirty = new Set();
  mobProject.dirty.add(section);
  return mobProject;
}

/**
 * Apply declarative geometry/animation/controller ops to a loaded MobProject v2 and mark only
 * the touched sections dirty (untouched files remain byte-for-byte identical on export).
 */
export function editMobProject(mobProject, ops = []) {
  const list = Array.isArray(ops) ? ops : [ops];
  const results = [];
  for (const op of list) {
    results.push(applyProjectOp(mobProject.project, op));
    const t = String(op.op || op.type || '');
    if (/anim|keyframe|easing|bake/.test(t) && !/controller/.test(t)) markMobDirty(mobProject, 'animations');
    else if (/controller|transition|state/.test(t)) markMobDirty(mobProject, 'controllers');
    else markMobDirty(mobProject, 'geometry');
  }
  return results;
}

/**
 * Export a loaded MobProject v2 losslessly: untouched files are emitted byte-for-byte verbatim
 * from `rawFiles`; only dirty sections are recompiled back into their original paths.
 */
export function exportMobProject(mobProject, opts = {}) {
  const out = {};
  for (const [rel, buf] of Object.entries(mobProject.rawFiles || {})) {
    out[rel] = Buffer.isBuffer(buf) ? Buffer.from(buf) : Buffer.from(buf);
  }
  const dirty = mobProject.dirty || new Set();
  const pf = mobProject.primaryFiles || {};

  if (dirty.has('geometry') && pf.geometry) {
    const rawGeoStr = mobProject.rawFiles[pf.geometry]?.toString('utf8') || '{}';
    const existingGeo = parseJSONWithComments(rawGeoStr);
    const updated = Array.isArray(existingGeo['minecraft:geometry']) && existingGeo['minecraft:geometry'].length > 1
      ? mergeIntoBedrockFile(existingGeo, mobProject.project)
      : compileBedrockGeometry(mobProject.project);
    out[pf.geometry] = Buffer.from(JSON.stringify(updated, null, 2) + '\n', 'utf8');
  }
  if (dirty.has('animations') && pf.animations) {
    out[pf.animations] = Buffer.from(JSON.stringify(compileBedrockAnimations(mobProject.project.animations || []), null, 2) + '\n', 'utf8');
  }
  if (dirty.has('controllers') && pf.controllers) {
    out[pf.controllers] = Buffer.from(JSON.stringify(compileAnimationControllers(mobProject.project.animation_controllers || []), null, 2) + '\n', 'utf8');
  }
  if (dirty.has('client_entity') && pf.clientEntity && mobProject.clientEntity) {
    const ce = mobProject.clientEntity;
    out[pf.clientEntity] = Buffer.from(JSON.stringify(buildClientEntityJSON({
      name: mobProject.name,
      identifier: ce.identifier || mobProject.entityIdentifier,
      format_version: ce.format_version,
      geometry: ce.geometry,
      textures: ce.textures,
      materials: ce.materials,
      animations: ce.animations,
      render_controllers: ce.render_controllers,
      scripts: ce.scripts,
      particle_effects: ce.particle_effects,
      sound_effects: ce.sound_effects,
      spawn_egg: ce.spawn_egg,
      enable_attachables: ce.enable_attachables,
    }), null, 2) + '\n', 'utf8');
  }
  if (dirty.has('bp_entity') && pf.bpEntity && mobProject.bpEntity) {
    const bp = mobProject.bpEntity;
    const entityDoc = {
      format_version: bp.format_version || '1.20.80',
      'minecraft:entity': {
        description: bp.description,
        components: bp.components,
        ...(Object.keys(bp.component_groups || {}).length > 0 ? { component_groups: bp.component_groups } : {}),
        ...(Object.keys(bp.events || {}).length > 0 ? { events: bp.events } : {}),
      },
    };
    out[pf.bpEntity] = Buffer.from(JSON.stringify(entityDoc, null, 2) + '\n', 'utf8');
  }

  return opts.validate ? { files: out, validation: validateFullPack(out, opts) } : out;
}
