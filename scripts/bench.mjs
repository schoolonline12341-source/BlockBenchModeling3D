#!/usr/bin/env node
/**
 * Benchmark Node.js engine vs optional Rust accelerator (`rust/bedrock-core`).
 * Usage:
 *   npm run bench
 *   BEDROCK_RUST_BIN=/path/to/bedrock-core node scripts/bench.mjs
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { parseBedrockGeometry } from '../src/core/codecs/bedrock.js';
import { triangulateProject } from '../src/core/codecs/exporters.js';
import { calculateVisibleBox } from '../src/core/model.js';
import { evalMolang } from '../src/core/molang.js';
import { renderProjectPNG } from '../src/core/renderer.js';
import { getRustBinaryPath, isRustAcceleratorAvailable, runRustAccelSafe } from '../src/core/rust-bridge.js';
import { packUVAtlas } from '../src/core/uv.js';
import { validateProject } from '../src/core/validator.js';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const GEO_PATH = resolve(ROOT, 'tests/fixtures/aegis_dragonling.geo.json');
const GEO_RAW = readFileSync(GEO_PATH, 'utf8');
const GEO_JSON = JSON.parse(GEO_RAW);

function benchMs(fn, iterations) {
  // Warmup
  fn();
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  return (performance.now() - t0) / iterations;
}

const nodeProject = parseBedrockGeometry(GEO_JSON);
const nodeRenderPayload = { model: GEO_JSON, width: 256, height: 256, yaw: 35, pitch: 25 };
const molangPayload = { expression: 'math.sin(q.anim_time * 360) * 30 + math.cos(q.anim_time * 180) * 15', env: { 'query.anim_time': 0.25 } };

const cases = [
  {
    name: 'visible-box',
    nodeIters: 200,
    rustIters: 10,
    nodeFn: () => calculateVisibleBox(parseBedrockGeometry(GEO_JSON)),
    rustCmd: 'visible-box',
    rustInput: GEO_JSON,
  },
  {
    name: 'validate',
    nodeIters: 200,
    rustIters: 10,
    nodeFn: () => validateProject(parseBedrockGeometry(GEO_JSON)),
    rustCmd: 'validate',
    rustInput: GEO_JSON,
  },
  {
    name: 'pack-uv',
    nodeIters: 100,
    rustIters: 10,
    nodeFn: () => packUVAtlas(structuredClone(nodeProject), { mode: 'box_uv', padding: 0 }),
    rustCmd: 'pack-uv',
    rustInput: GEO_JSON,
  },
  {
    name: 'triangulate',
    nodeIters: 200,
    rustIters: 10,
    nodeFn: () => triangulateProject(parseBedrockGeometry(GEO_JSON)),
    rustCmd: 'triangulate',
    rustInput: GEO_JSON,
  },
  {
    name: 'molang',
    nodeIters: 2000,
    rustIters: 10,
    nodeFn: () => evalMolang(molangPayload.expression, { query: { anim_time: 0.25 } }),
    rustCmd: 'molang',
    rustInput: molangPayload,
  },
  {
    name: 'render-rgba (256x256)',
    nodeIters: 10,
    rustIters: 5,
    nodeFn: () => renderProjectPNG(nodeProject, { width: 256, height: 256, yaw: 35, pitch: 25, mode: 'shaded', grid: false }),
    rustCmd: 'render-rgba',
    rustInput: nodeRenderPayload,
  },
];

const rustAvailable = isRustAcceleratorAvailable();
console.log(`bedrock-bb benchmark — fixture: aegis_dragonling.geo.json (${nodeProject.bones.length} bones, ${nodeProject.cubes.length} cubes)`);
console.log(`Node.js: ${process.version} | Rust binary present: ${rustAvailable} (${getRustBinaryPath()})\n`);

console.log('operation'.padEnd(24) + 'node (ms/op)'.padStart(14) + 'rust* (ms/op)'.padStart(16) + 'speedup'.padStart(11));
console.log('-'.repeat(65));

for (const c of cases) {
  const nodeMs = benchMs(c.nodeFn, c.nodeIters);
  let rustStr = 'n/a (no bin)';
  let spdStr = '—';
  if (rustAvailable) {
    const rustMs = benchMs(() => {
      const r = runRustAccelSafe(c.rustCmd, c.rustInput);
      if (r === null) throw new Error(`bedrock-core failed for ${c.rustCmd}`);
    }, c.rustIters);
    rustStr = rustMs.toFixed(3);
    spdStr = `${(nodeMs / rustMs).toFixed(2)}x`;
  }
  console.log(
    c.name.padEnd(24)
    + nodeMs.toFixed(3).padStart(14)
    + rustStr.padStart(16)
    + spdStr.padStart(11),
  );
}

if (!rustAvailable) {
  console.log('\n* Build & test the Rust accelerator locally with:');
  console.log('    npm run build:rust && npm run test:rust && npm run bench');
} else {
  console.log('\n* Note: Rust timings include subprocess spawn + stdin/stdout JSON round-trip per call.');
}
