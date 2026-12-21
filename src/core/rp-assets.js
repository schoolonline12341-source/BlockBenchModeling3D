/**
 * Minecraft Bedrock Resource Pack asset generators (P0 #3).
 * Clean-room, zero-dependency generators for sounds, sound_definitions, particle emitters & sprites,
 * custom materials, texts/en_US.lang, spawn-egg item texture, pack_icon.png, and attachables.
 */

import { encodePNG, decodePNG } from './png.js';
import { renderProjectPNG } from './renderer.js';

function sanitize(raw) {
  return String(raw || 'mob').replace(/^geometry\./, '').replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
}

function titleCase(id) {
  return String(id || 'mob')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Generate a minimal valid mono 16-bit PCM WAV file (soft click/tone or silence placeholder).
 */
export function buildPlaceholderWAV({ durationSec = 0.25, sampleRate = 16000, freqHz = 0, gain = 0.08 } = {}) {
  const numSamples = Math.max(16, Math.round(sampleRate * durationSec));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  if (freqHz > 0) {
    for (let i = 0; i < numSamples; i++) {
      const env = Math.sin(Math.PI * (i / numSamples));
      const s = Math.sin(2 * Math.PI * freqHz * (i / sampleRate)) * gain * env;
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2);
    }
  }
  return buf;
}

/**
 * Build `sounds.json` + `sounds/sound_definitions.json` + optional WAV placeholders.
 */
export function buildSoundAssets(opts = {}) {
  const id = sanitize(opts.name || 'mob');
  const ns = opts.namespace || 'custom';
  const entityId = opts.entityIdentifier || `${ns}:${id}`;
  const events = Array.isArray(opts.events) && opts.events.length > 0
    ? opts.events
    : ['ambient', 'hurt', 'death', 'step', 'attack'];
  const includePlaceholders = opts.includePlaceholderWav !== false;

  const entityEvents = {};
  const definitions = {};
  const files = {};
  const eventFreq = { ambient: 330, hurt: 220, death: 140, step: 110, attack: 440, baby: 520, angry: 200, eat: 280 };

  for (const ev of events) {
    const defKey = `mob.${id}.${ev}`;
    entityEvents[ev] = { sound: defKey, volume: 0.9, pitch: ev === 'baby' ? [1.25, 1.5] : [0.9, 1.1] };
    const wavRel = `sounds/mob/${id}/${ev}.wav`;
    const wavRef = `sounds/mob/${id}/${ev}`;
    definitions[defKey] = {
      category: 'neutral',
      sounds: [{ name: wavRef, volume: 0.9 }],
    };
    if (includePlaceholders) {
      files[wavRel] = buildPlaceholderWAV({ durationSec: 0.2, freqHz: opts.audiblePlaceholders ? (eventFreq[ev] || 300) : 0 });
    }
  }

  files['sounds.json'] = JSON.stringify({
    entity_sounds: {
      entities: {
        [entityId]: {
          events: entityEvents,
          pitch: [0.9, 1.1],
          volume: 1.0,
        },
      },
    },
  }, null, 2) + '\n';

  files['sounds/sound_definitions.json'] = JSON.stringify({
    format_version: '1.14.0',
    sound_definitions: definitions,
  }, null, 2) + '\n';

  return { files, soundEvents: entityEvents, definitionKeys: Object.keys(definitions) };
}

function parseHexRGB(hex, fallback = [180, 220, 140]) {
  if (typeof hex !== 'string') return fallback;
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/**
 * Generate a 16x16 soft radial particle sprite PNG.
 */
export function buildParticleSpritePNG(colorHex = '#8cd870') {
  const [cr, cg, cb] = parseHexRGB(colorHex);
  const w = 16;
  const h = 16;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5) / w - 0.5;
      const dy = (y + 0.5) / h - 0.5;
      const dist = Math.sqrt(dx * dx + dy * dy) * 2;
      const alpha = Math.max(0, Math.min(1, 1 - dist * dist));
      const idx = (y * w + x) * 4;
      rgba[idx] = cr;
      rgba[idx + 1] = cg;
      rgba[idx + 2] = cb;
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodePNG(w, h, rgba);
}

/**
 * Build a valid Bedrock `.particle.json` (`format_version: "1.10.0"`) + sprite PNG.
 */
export function buildParticleAsset(opts = {}) {
  const id = sanitize(opts.name || 'mob');
  const ns = opts.namespace || 'custom';
  const effectName = sanitize(opts.effect || 'sparkle');
  const identifier = opts.identifier || `${ns}:${id}_${effectName}`;
  const texPath = `textures/particle/${id}_${effectName}`;
  const color = opts.color || '#7ad9ff';

  const particleJson = {
    format_version: '1.10.0',
    particle_effect: {
      description: {
        identifier,
        basic_render_parameters: {
          material: opts.material || 'particles_alpha',
          texture: texPath,
        },
      },
      components: {
        'minecraft:emitter_rate_instant': { num_particles: Number(opts.count ?? 8) },
        'minecraft:emitter_lifetime_once': { active_time: Number(opts.activeTime ?? 0.5) },
        'minecraft:emitter_shape_sphere': { radius: Number(opts.radius ?? 0.4), direction: 'outwards' },
        'minecraft:particle_lifetime_expression': { max_lifetime: Number(opts.maxLifetime ?? 0.8) },
        'minecraft:particle_initial_speed': Number(opts.speed ?? 1.5),
        'minecraft:particle_motion_dynamic': { linear_acceleration: [0, Number(opts.gravity ?? 0.5), 0] },
        'minecraft:particle_appearance_billboard': {
          size: [Number(opts.size ?? 0.16), Number(opts.size ?? 0.16)],
          facing_camera_mode: 'rotate_xyz',
        },
        'minecraft:particle_appearance_tinting': { color: [color, '#ffffff'] },
      },
    },
  };

  return {
    identifier,
    textureRef: texPath,
    files: {
      [`particles/${id}_${effectName}.particle.json`]: JSON.stringify(particleJson, null, 2) + '\n',
      [`${texPath}.png`]: buildParticleSpritePNG(color),
    },
  };
}

/**
 * Build custom entity materials (`materials/entity.material`).
 */
export function buildCustomMaterials(opts = {}) {
  const id = sanitize(opts.name || 'mob');
  const extra = Array.isArray(opts.materials) ? opts.materials : [];
  const defs = { version: '1.0.0' };
  for (const m of extra) {
    const mName = typeof m === 'string' ? m : m.name;
    const base = typeof m === 'string' ? 'entity_alphatest' : (m.base || 'entity_alphatest');
    defs[`${mName}:${base}`] = typeof m === 'object' && m.states ? { '+states': m.states } : {};
  }
  if (Object.keys(defs).length === 1) {
    defs[`${id}_emissive:entity_emissive_alpha`] = { '+states': ['Blending'] };
    defs[`${id}_translucent:entity_alphablend`] = { '+states': ['Blending', 'DisableCulling'] };
  }
  return {
    files: {
      'materials/entity.material': JSON.stringify({ materials: defs }, null, 2) + '\n',
    },
    materialNames: Object.keys(defs).filter((k) => k !== 'version').map((k) => k.split(':')[0]),
  };
}

/**
 * Build `texts/en_US.lang` and `texts/languages.json`.
 */
export function buildLangAssets(opts = {}) {
  const id = sanitize(opts.name || 'mob');
  const entityId = opts.entityIdentifier || `custom:${id}`;
  const displayName = opts.displayName || titleCase(id);
  const lines = [
    `entity.${entityId}.name=${displayName}`,
    `item.spawn_egg.entity.${entityId}.name=Spawn ${displayName}`,
  ];
  if (opts.extraEntries && typeof opts.extraEntries === 'object') {
    for (const [k, v] of Object.entries(opts.extraEntries)) lines.push(`${k}=${v}`);
  }
  return {
    files: {
      'texts/en_US.lang': lines.join('\n') + '\n',
      'texts/languages.json': JSON.stringify(['en_US'], null, 2) + '\n',
    },
  };
}

/**
 * Build a crisp 16x16 spawn egg PNG matching `base_color` / `overlay_color` + `textures/item_texture.json`.
 */
export function buildSpawnEggItemAsset(opts = {}) {
  const id = sanitize(opts.name || 'mob');
  const [br, bg, bb] = parseHexRGB(opts.baseColor || '#4d8a55');
  const [or, og, ob] = parseHexRGB(opts.overlayColor || '#c9e890');
  const w = 16;
  const h = 16;
  const rgba = new Uint8Array(w * h * 4);
  const spots = new Set(['6,5', '7,5', '9,7', '10,7', '6,9', '7,10', '9,10', '8,4']);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ny = (y - 8.2) / 6.2;
      const rx = 4.6 - Math.max(0, 7 - y) * 0.25;
      const nx = (x - 7.5) / Math.max(2.0, rx);
      if (nx * nx + ny * ny <= 1.0) {
        const edge = nx * nx + ny * ny > 0.72;
        const spot = spots.has(`${x},${y}`);
        const shade = edge ? 0.65 : (nx < -0.25 && ny < -0.15 ? 1.12 : 1.0);
        const col = spot ? [or, og, ob] : [br, bg, bb];
        const idx = (y * w + x) * 4;
        rgba[idx] = Math.min(255, Math.round(col[0] * shade));
        rgba[idx + 1] = Math.min(255, Math.round(col[1] * shade));
        rgba[idx + 2] = Math.min(255, Math.round(col[2] * shade));
        rgba[idx + 3] = 255;
      }
    }
  }
  const texKey = `${id}_spawn_egg`;
  const texPath = `textures/items/${texKey}`;
  return {
    textureKey: texKey,
    texturePath: texPath,
    files: {
      [`${texPath}.png`]: encodePNG(w, h, rgba),
      'textures/item_texture.json': JSON.stringify({
        resource_pack_name: opts.packName || id,
        texture_name: 'atlas.items',
        texture_data: {
          [texKey]: { textures: texPath },
        },
      }, null, 2) + '\n',
    },
  };
}

/**
 * Render a 64x64 `pack_icon.png` from the model using our built-in software rasterizer.
 */
export function buildPackIconPNG(project, { texturePng = null, size = 64 } = {}) {
  if (project && (project.cubes || []).length > 0) {
    const tex = texturePng ? decodePNG(texturePng) : null;
    const out = renderProjectPNG(project, {
      width: size,
      height: size,
      mode: tex ? 'textured' : 'shaded',
      texture: tex,
      view: 'iso',
      background: [26, 34, 46, 255],
    });
    return out.png;
  }
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = 44; rgba[i * 4 + 1] = 110; rgba[i * 4 + 2] = 88; rgba[i * 4 + 3] = 255;
  }
  return encodePNG(size, size, rgba);
}

/**
 * Build a complete Bedrock attachable JSON (`minecraft:attachable`) for armor or held items.
 */
export function buildAttachableJSON(opts = {}) {
  const id = sanitize(opts.name || 'item');
  const entityId = opts.entityIdentifier || `custom:${id}`;
  const desc = {
    identifier: entityId,
    materials: opts.materials || { default: 'entity_alphatest', enchanted: 'entity_alphatest_glint' },
    textures: opts.textures || { default: `textures/models/armor/${id}`, enchanted: 'textures/misc/enchanted_item_glint' },
    geometry: opts.geometry || { default: `geometry.${id}` },
    scripts: opts.scripts || { parent_setup: 'v.chest_layer_visible = 0.0;' },
    render_controllers: opts.renderControllers || ['controller.render.armor'],
  };
  if (opts.animations) desc.animations = opts.animations;
  return {
    format_version: '1.10.0',
    'minecraft:attachable': { description: desc },
  };
}
