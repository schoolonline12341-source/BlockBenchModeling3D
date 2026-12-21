/**
 * Unified Mob Project model (P0 #7).
 * Connects geometry + texture + animations + controllers + client entity + render controller +
 * BP entity + spawn rules + loot table + RP assets (sounds/particles/materials/lang/icon/spawn_egg)
 * into one loadable, editable, validatable, `.mcaddon`-packageable object.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { parseJSONWithComments } from './json-safe.js';
import { parseBedrockGeometry } from './codecs/bedrock.js';
import { parseBedrockAnimations } from './codecs/animation.js';
import { parseAnimationControllers } from './codecs/animation-controller.js';
import { parseClientEntity } from './codecs/client-entity.js';
import { createCreatureTemplate } from './creature-templates.js';
import { applyAnimationPreset, buildMobStateController } from './mob-presets.js';
import { buildBedrockPackArtifacts } from './ops.js';
import { validateFullPack } from './pack-validator.js';
import { buildMcaddonBuffer } from './zip.js';

/**
 * Create a unified Mob Project from a creature template or existing project, with sensible
 * animation presets, state controller, RP assets, and BP archetype defaults ready for export.
 */
export function createMobProject(config = {}) {
  const id = String(config.name || config.identifier || 'custom_mob').replace(/^.*:/, '').replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
  const namespace = config.namespace || 'custom';
  const entityIdentifier = config.entityIdentifier || `${namespace}:${id}`;
  const project = config.project || createCreatureTemplate(config.template || 'quadruped', id);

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
    rpAssets: config.rpAssets || { sounds: true, particles: [], materials: true, lang: true, icon: true, spawnEggTexture: true },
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
  const artifacts = buildBedrockPackArtifacts(mobProject.project, {
    name: mobProject.name,
    displayName: mobProject.displayName,
    entityIdentifier: mobProject.entityIdentifier,
    texturePng: opts.texturePng ?? mobProject.texturePng,
    includeBehaviorPack: true,
    includeAssets: mobProject.rpAssets !== false,
    rpAssets: mobProject.rpAssets || {},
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

  const validation = validateFullPack(artifacts, { targetVersion: opts.targetVersion || '1.21.0' });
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
  return { artifacts, validation, mcaddon };
}

/**
 * Save a pack artifact map (and optional `.mcaddon`) to disk.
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
 * Load an existing complete RP+BP mob folder into a single unified Mob Project object.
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
  let project = null;
  let texturePng = null;
  let clientEntity = null;
  let entityIdentifier = null;
  let name = 'mob';
  let behavior = {};
  let spawnRules = null;
  let lootTable = null;
  const animations = [];
  const controllers = [];

  for (const rel of files) {
    const low = rel.toLowerCase();
    const full = join(dir, rel);
    if (low.startsWith('models/') && low.endsWith('.json') && !project) {
      project = parseBedrockGeometry(parseJSONWithComments(readFileSync(full, 'utf8')));
      name = project.identifier || name;
    } else if (low.startsWith('textures/entity/') && low.endsWith('.png') && !texturePng) {
      texturePng = readFileSync(full);
    } else if (low.startsWith('animations/') && low.endsWith('.json')) {
      animations.push(...parseBedrockAnimations(parseJSONWithComments(readFileSync(full, 'utf8'))));
    } else if (low.startsWith('animation_controllers/') && low.endsWith('.json')) {
      controllers.push(...parseAnimationControllers(parseJSONWithComments(readFileSync(full, 'utf8'))));
    } else if (low.startsWith('entity/') && low.endsWith('.json') && !clientEntity) {
      const ce = parseJSONWithComments(readFileSync(full, 'utf8'));
      clientEntity = parseClientEntity(ce);
      entityIdentifier = clientEntity.identifier;
    } else if ((low.startsWith('behavior_pack/entities/') || low.includes('_bp/entities/')) && low.endsWith('.json')) {
      const bp = parseJSONWithComments(readFileSync(full, 'utf8'));
      behavior = bp['minecraft:entity']?.components || {};
      if (!entityIdentifier) entityIdentifier = bp['minecraft:entity']?.description?.identifier || null;
    } else if ((low.startsWith('behavior_pack/spawn_rules/') || low.includes('_bp/spawn_rules/')) && low.endsWith('.json')) {
      spawnRules = parseJSONWithComments(readFileSync(full, 'utf8'))['minecraft:spawn_rules'] || null;
    } else if ((low.startsWith('behavior_pack/loot_tables/') || low.includes('_bp/loot_tables/')) && low.endsWith('.json')) {
      lootTable = parseJSONWithComments(readFileSync(full, 'utf8'));
    }
  }

  if (!project) throw new Error(`No models/*.geo.json found in '${dir}'`);
  project.animations = animations;
  project.animation_controllers = controllers;
  return {
    name,
    entityIdentifier: entityIdentifier || `custom:${name}`,
    project,
    texturePng,
    clientEntity,
    behavior,
    spawnRules,
    lootTable,
    files,
    validation: validateFullPack(dir),
  };
}
