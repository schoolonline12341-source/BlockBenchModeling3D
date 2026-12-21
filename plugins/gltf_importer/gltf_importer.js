/**
 * Opt-in plugin: gltf_importer.
 * Pure-JS glTF 2.0 JSON importer converting nodes/accessors into Bedrock bones & cubes.
 * Clean-room reimplementation (upstream MIT). Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createBone, createCube, createProject } from '../../src/core/model.js';

function decodeBufferUri(uri) {
  if (!uri || !String(uri).startsWith('data:')) return null;
  const comma = uri.indexOf(',');
  if (comma < 0) return null;
  return Buffer.from(uri.slice(comma + 1), 'base64');
}

function readAccessorBounds(gltf, accessorIdx) {
  const acc = gltf.accessors?.[accessorIdx];
  if (!acc) return null;
  if (Array.isArray(acc.min) && Array.isArray(acc.max) && acc.min.length === 3 && acc.max.length === 3) {
    return { min: acc.min.map(Number), max: acc.max.map(Number), count: acc.count || 0 };
  }
  const bv = gltf.bufferViews?.[acc.bufferView];
  const bufDef = bv && gltf.buffers?.[bv.buffer];
  const raw = bufDef && decodeBufferUri(bufDef.uri);
  if (!raw || acc.componentType !== 5126 || acc.type !== 'VEC3') return null;
  const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || 12;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < acc.count; i++) {
    const off = start + i * stride;
    if (off + 12 > raw.length) break;
    for (let k = 0; k < 3; k++) {
      const v = raw.readFloatLE(off + k * 4);
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return Number.isFinite(min[0]) ? { min, max, count: acc.count } : null;
}

export default {
  id: 'gltf_importer',
  actions: {
    import_gltf(input = {}) {
      const gltf = typeof input.gltf === 'string' ? JSON.parse(input.gltf) : input.gltf;
      if (!gltf || typeof gltf !== 'object') throw new Error('gltf_importer:import_gltf requires gltf JSON object');
      const name = String(input.name || 'gltf_import').replace(/[^a-z0-9_]/gi, '_');
      const scale = Number(input.scale ?? 16); // glTF 1m -> Bedrock 16 units
      const project = createProject({ identifier: name, format: 'bedrock', texture_width: 64, texture_height: 64 });

      const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
      const parentOf = new Map();
      for (let i = 0; i < nodes.length; i++) {
        for (const childIdx of nodes[i].children || []) parentOf.set(childIdx, i);
      }

      const boneNames = nodes.map((n, i) => (n.name ? String(n.name).replace(/\s+/g, '_') : `node_${i}`));
      let cubeCount = 0;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const parentIdx = parentOf.get(i);
        const t = Array.isArray(node.translation) ? node.translation.map((v) => roundNum(Number(v) * scale, 4)) : [0, 0, 0];
        project.bones.push(createBone({
          name: boneNames[i],
          parent: parentIdx !== undefined ? boneNames[parentIdx] : null,
          origin: t,
        }));
        if (node.mesh !== undefined && gltf.meshes?.[node.mesh]) {
          const mesh = gltf.meshes[node.mesh];
          (mesh.primitives || []).forEach((prim, pi) => {
            const posIdx = prim.attributes?.POSITION;
            const bounds = posIdx !== undefined ? readAccessorBounds(gltf, posIdx) : null;
            if (!bounds) return;
            const from = bounds.min.map((v, k) => roundNum(t[k] + v * scale, 4));
            const to = bounds.max.map((v, k) => roundNum(t[k] + v * scale, 4));
            // Avoid degenerate zero-thickness axes
            for (let k = 0; k < 3; k++) {
              if (Math.abs(to[k] - from[k]) < 0.05) to[k] = roundNum(from[k] + 0.5, 4);
            }
            project.cubes.push(createCube({
              name: `${boneNames[i]}_mesh_${pi}`,
              bone: boneNames[i],
              from,
              to,
              origin: t.slice(),
            }));
            cubeCount++;
          });
        }
      }

      return {
        identifier: project.identifier,
        scale,
        bones_imported: project.bones.length,
        cubes_imported: cubeCount,
        project,
      };
    },
  },
};
