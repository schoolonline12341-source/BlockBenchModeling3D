/**
 * Opt-in plugin: mc_text_generator (clean-room 5x7 pixel bitmap font).
 * Upstream plugin is marked Deprecated (SirJain 2.0.1). Zero upstream code copied.
 * Renders ASCII text either to a PNG banner or to extruded 3D Bedrock cubes.
 * Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createCube } from '../../src/core/model.js';
import { encodePNG } from '../../src/core/png.js';
import { parseColor } from '../../src/core/painter.js';

// Compact 5x7 clean-room bitmap glyphs for A-Z, 0-9, space, and punctuation
const FONT_5X7 = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#..##', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '.#.#.', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  0: ['.###.', '#..##', '#.#.#', '#.#.#', '#.#.#', '##..#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '####.', '#...#', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '..##.', '..#..', '.....', '..#..'],
};

function rasterizeTextRows(text, spacing = 1) {
  const chars = String(text || 'HI').toUpperCase().split('');
  const gap = '.'.repeat(Math.max(0, Math.floor(spacing)));
  const rows = Array.from({ length: 7 }, () => '');
  chars.forEach((ch, ci) => {
    const g = FONT_5X7[ch] || FONT_5X7['?'];
    for (let r = 0; r < 7; r++) rows[r] += g[r] + (ci < chars.length - 1 ? gap : '');
  });
  return rows;
}

export default {
  id: 'mc_text_generator',
  geometry_ops: {
    add_text_cubes(project, op) {
      const rows = rasterizeTextRows(op.text, op.spacing ?? 1);
      const name = op.name || 'text';
      const bone = op.bone || null;
      const origin = Array.isArray(op.origin) ? op.origin.map(Number) : [0, 0, 0];
      const cell = Math.max(0.25, Number(op.cell_size ?? 1));
      const thick = Math.max(0.25, Number(op.thickness ?? 1));
      let idx = 0;
      for (let r = 0; r < rows.length; r++) {
        const line = rows[r];
        let x = 0;
        while (x < line.length) {
          if (line[x] !== '#') { x++; continue; }
          let end = x + 1;
          while (end < line.length && line[end] === '#') end++;
          const yBot = origin[1] + (6 - r) * cell;
          project.cubes.push(createCube({
            name: `${name}_${idx++}`,
            bone,
            from: [roundNum(origin[0] + x * cell, 4), roundNum(yBot, 4), roundNum(origin[2] - thick / 2, 4)],
            to: [roundNum(origin[0] + end * cell, 4), roundNum(yBot + cell, 4), roundNum(origin[2] + thick / 2, 4)],
          }));
          x = end;
        }
      }
      return { text: String(op.text || 'HI'), cubes_added: idx, width_cells: rows[0].length, height_cells: 7 };
    },
  },
  actions: {
    render_text_png(input = {}) {
      const rows = rasterizeTextRows(input.text, input.spacing ?? 1);
      const scale = Math.max(1, Math.min(8, Math.floor(Number(input.scale ?? 2))));
      const fg = parseColor(input.color || '#ffffff');
      const bg = input.background ? parseColor(input.background) : [0, 0, 0, 0];
      const w = (rows[0].length + 2) * scale;
      const h = (rows.length + 2) * scale;
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = bg[0]; rgba[i * 4 + 1] = bg[1]; rgba[i * 4 + 2] = bg[2]; rgba[i * 4 + 3] = bg[3];
      }
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < rows[r].length; c++) {
          if (rows[r][c] !== '#') continue;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = (c + 1) * scale + sx;
              const py = (r + 1) * scale + sy;
              const i = (py * w + px) * 4;
              rgba[i] = fg[0]; rgba[i + 1] = fg[1]; rgba[i + 2] = fg[2]; rgba[i + 3] = fg[3];
            }
          }
        }
      }
      const png = encodePNG(w, h, rgba);
      return { text: String(input.text || 'HI'), width: w, height: h, bytes: png.length, png_base64: png.toString('base64') };
    },
  },
};
