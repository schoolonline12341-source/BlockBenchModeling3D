/**
 * Template-aware Bedrock creature texture painter (P1).
 * Automatically classifies cubes into anatomical zones (body, head, ears, snout, legs, wings, tail, fins)
 * from bone/cube names, paints zone-appropriate materials (`fur`, `scales`, `fabric`, `noise`, etc.)
 * via `painter.js`, brightens undersides (`down` face), and paints crisp eyes + snout/mouth pixels
 * onto the head cube's `north` front face.
 */

import { runPaintPipeline, parseColor } from './painter.js';
import { getCubeSize } from './model.js';

export const TEXTURE_PRESETS = {
  wolf: {
    material: 'fur',
    body: '#8b867e',
    belly: '#cdc6b8',
    head: '#948f87',
    snout: '#5b5650',
    ears: '#6f6a63',
    legs: '#78736b',
    tail: '#8f8980',
    wings: '#7e7a72',
    eye: '#20242a',
    eyeGlint: '#f0f4ff',
  },
  dragon: {
    material: 'scales',
    body: '#3b6d52',
    belly: '#9ec18c',
    head: '#437c5d',
    snout: '#2f5641',
    ears: '#c9a653',
    legs: '#325d45',
    tail: '#2e5740',
    wings: '#589c78',
    eye: '#ffd447',
    eyeGlint: '#1b1b1b',
  },
  robin: {
    material: 'fabric',
    body: '#5c4b41',
    belly: '#cf643a',
    head: '#4d3d35',
    snout: '#e3a83b',
    ears: '#4d3d35',
    legs: '#d89b45',
    tail: '#4a3d36',
    wings: '#69574c',
    eye: '#181818',
    eyeGlint: '#ffffff',
  },
  ocean: {
    material: 'scales',
    body: '#2f7fa3',
    belly: '#8fd5e5',
    head: '#3b95bd',
    snout: '#64b9d1',
    ears: '#f0944d',
    legs: '#e88b42',
    tail: '#f0944d',
    wings: '#f0944d',
    eye: '#141a21',
    eyeGlint: '#ffffff',
  },
  spider: {
    material: 'noise',
    body: '#3b3238',
    belly: '#554751',
    head: '#342b31',
    snout: '#9e262e',
    ears: '#52454e',
    legs: '#2c252a',
    tail: '#453841',
    wings: '#3b3238',
    eye: '#e03131',
    eyeGlint: '#ff9999',
  },
  serpent: {
    material: 'scales',
    body: '#4e8a45',
    belly: '#b8d984',
    head: '#3d7236',
    snout: '#c74b4b',
    ears: '#3d7236',
    legs: '#3d7236',
    tail: '#7fb363',
    wings: '#4e8a45',
    eye: '#f0c419',
    eyeGlint: '#111111',
  },
  forest_spirit: {
    material: 'fabric',
    body: '#4b7a5d',
    belly: '#c5e0b4',
    head: '#e6e1d3',
    snout: '#d1b594',
    ears: '#6ea375',
    legs: '#465e4c',
    tail: '#6ea375',
    wings: '#88c996',
    eye: '#38d9a9',
    eyeGlint: '#ffffff',
  },
};

function classifyZone(cube) {
  const b = String(cube.bone || '').toLowerCase();
  const n = String(cube.name || '').toLowerCase();
  if (n.includes('snout') || n.includes('beak') || n.includes('jaw')) return 'snout';
  if (b.includes('ear') || n.includes('ear')) return 'ears';
  if (b.includes('wing') || n.includes('wing')) return 'wings';
  if (b.includes('fin') || n.includes('fin')) return 'wings';
  if (b.includes('tail') || n.includes('tail')) return 'tail';
  if (b.includes('leg') || b.includes('arm') || n.includes('leg') || n.includes('arm')) return 'legs';
  if (b.includes('head') || n.includes('skull') || n.includes('head')) return 'head';
  return 'body';
}

function darkenHex(hex, factor = 0.85) {
  const [r, g, b] = parseColor(hex);
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v * factor))).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Paint a Bedrock creature model automatically using a named preset (`wolf`, `dragon`, `robin`,
 * `ocean`, `spider`, `serpent`, `forest_spirit`) or custom `{ palette, material }`.
 * Returns `{ png, texture, ops_applied, preset, zones_painted }`.
 */
export function applyTexturePreset(project, opts = {}) {
  const presetName = String(opts.preset || 'dragon').toLowerCase();
  const base = TEXTURE_PRESETS[presetName] || TEXTURE_PRESETS.dragon;
  const pal = { ...base, ...(opts.palette || {}) };
  const mat = opts.material || pal.material || 'noise';
  const ops = [{ type: 'fill_canvas', color: pal.body }];
  const zones = {};
  let headCube = null;

  for (const cube of project.cubes || []) {
    const zone = classifyZone(cube);
    zones[zone] = (zones[zone] || 0) + 1;
    const col = pal[zone] || pal.body;
    const col2 = darkenHex(col, zone === 'wings' ? 0.82 : 0.88);
    ops.push({
      type: 'material',
      cube: cube.name,
      face: 'all',
      material: zone === 'snout' || zone === 'ears' ? 'noise' : mat,
      color: col,
      color2: col2,
      amount: zone === 'wings' ? 0.35 : 0.25,
    });
    // Lighter underside on body/head/tail
    if (zone === 'body' || zone === 'head' || zone === 'tail') {
      ops.push({ type: 'fill_face', cube: cube.name, face: 'down', color: pal.belly });
    }
    if ((zone === 'head' || String(cube.bone || '').toLowerCase().includes('head')) && (!headCube || String(cube.name).includes('skull'))) {
      headCube = cube;
    }
  }

  // Paint crisp eyes + nose/mouth pixels onto head front (`north`) face
  if (headCube) {
    const [hw, hh] = getCubeSize(headCube).map((v) => Math.max(1, Math.round(v)));
    const ey = Math.max(0, Math.min(hh - 1, Math.floor(hh * 0.45)));
    const lx = Math.max(0, Math.min(hw - 1, Math.floor(hw * 0.25)));
    const rx = Math.max(0, Math.min(hw - 1, hw - 1 - lx));
    ops.push({ type: 'set_pixel', cube: headCube.name, face: 'north', x: lx, y: ey, color: pal.eye });
    ops.push({ type: 'set_pixel', cube: headCube.name, face: 'north', x: rx, y: ey, color: pal.eye });
    if (hw >= 6 && hh >= 4) {
      ops.push({ type: 'set_pixel', cube: headCube.name, face: 'north', x: Math.min(hw - 1, lx + 1), y: ey, color: pal.eyeGlint });
      ops.push({ type: 'set_pixel', cube: headCube.name, face: 'north', x: Math.max(0, rx - 1), y: ey, color: pal.eyeGlint });
    }
    if (hh >= 4) {
      const my = Math.min(hh - 1, ey + 1);
      const mx = Math.floor(hw / 2);
      ops.push({ type: 'set_pixel', cube: headCube.name, face: 'north', x: mx, y: my, color: pal.snout });
    }
  }

  ops.push({ type: 'auto_shade', strength: 0.18, edge_ao: 0.12 });
  const painted = runPaintPipeline(project, ops, opts.baseTexture || null);
  return {
    preset: TEXTURE_PRESETS[presetName] ? presetName : 'custom',
    ops_applied: painted.results.length,
    zones_painted: zones,
    png: painted.png,
    texture: painted.texture,
  };
}
