/**
 * Opt-in plugin: gltf_to_minecraft.
 * Triangle-mesh (OBJ / glTF JSON) voxelizer -> greedy-merged Bedrock cubes,
 * plus texture/UV space remapper (folds mesh_to_cube_converter & modded_entity_texture_remapper).
 * Clean-room reimplementation. Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';
import { createBone, createCube, createProject } from '../../src/core/model.js';

function parseObjVerticesAndFaces(objText) {
  const verts = [];
  const faces = [];
  for (const rawLine of String(objText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length >= 3 && p.every(Number.isFinite)) verts.push([p[0], p[1], p[2]]);
    } else if (line.startsWith('f ')) {
      const idxs = line.split(/\s+/).slice(1).map((tok) => {
        const i = parseInt(tok.split('/')[0], 10);
        return i < 0 ? verts.length + i : i - 1;
      }).filter((i) => i >= 0 && i < verts.length);
      for (let k = 1; k + 1 < idxs.length; k++) {
        faces.push([idxs[0], idxs[k], idxs[k + 1]]);
      }
    }
  }
  return { verts, faces };
}

function voxelizeTrianglesToCubes(verts, faces, { scale = 16, voxelSize = 1, maxCubes = 256, bone = 'root', name = 'mesh' } = {}) {
  const occ = new Set();
  const vs = Math.max(0.25, Number(voxelSize));
  const addPoint = (x, y, z) => {
    const ix = Math.floor((x * scale) / vs);
    const iy = Math.floor((y * scale) / vs);
    const iz = Math.floor((z * scale) / vs);
    occ.add(`${ix},${iy},${iz}`);
  };
  for (const [a, b, c] of faces) {
    const va = verts[a], vb = verts[b], vc = verts[c];
    const samples = 5;
    for (let u = 0; u <= samples; u++) {
      for (let v = 0; v <= samples - u; v++) {
        const fu = u / samples;
        const fv = v / samples;
        const fw = 1 - fu - fv;
        addPoint(
          va[0] * fw + vb[0] * fu + vc[0] * fv,
          va[1] * fw + vb[1] * fu + vc[1] * fv,
          va[2] * fw + vb[2] * fu + vc[2] * fv,
        );
      }
    }
  }
  if (occ.size === 0) {
    for (const v of verts) addPoint(v[0], v[1], v[2]);
  }
  // Greedy merge along X runs
  const rows = new Map();
  for (const key of occ) {
    const [ix, iy, iz] = key.split(',').map(Number);
    const rk = `${iy},${iz}`;
    if (!rows.has(rk)) rows.set(rk, []);
    rows.get(rk).push(ix);
  }
  const cubes = [];
  let idx = 0;
  for (const [rk, xs] of rows.entries()) {
    const [iy, iz] = rk.split(',').map(Number);
    xs.sort((a, b) => a - b);
    let start = xs[0], prev = xs[0];
    const flush = () => {
      if (cubes.length >= maxCubes) return;
      cubes.push(createCube({
        name: `${name}_${idx++}`,
        bone,
        from: [roundNum(start * vs, 4), roundNum(iy * vs, 4), roundNum(iz * vs, 4)],
        to: [roundNum((prev + 1) * vs, 4), roundNum((iy + 1) * vs, 4), roundNum((iz + 1) * vs, 4)],
      }));
    };
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] === prev + 1) prev = xs[i];
      else { flush(); start = xs[i]; prev = xs[i]; }
    }
    flush();
  }
  return { voxel_count: occ.size, cubes };
}

function readGltfTriangles(gltf) {
  const verts = [];
  const faces = [];
  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const posAcc = gltf.accessors?.[prim.attributes?.POSITION];
      if (!posAcc) continue;
      if (Array.isArray(posAcc.min) && Array.isArray(posAcc.max)) {
        const [x0, y0, z0] = posAcc.min.map(Number);
        const [x1, y1, z1] = posAcc.max.map(Number);
        const base = verts.length;
        verts.push([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
        faces.push([base, base + 1, base + 2], [base, base + 2, base + 3], [base + 4, base + 5, base + 6], [base + 4, base + 6, base + 7]);
      }
    }
  }
  return { verts, faces };
}

export default {
  id: 'gltf_to_minecraft',
  actions: {
    obj_to_cubes(input = {}) {
      const { verts, faces } = parseObjVerticesAndFaces(input.obj);
      if (verts.length === 0) throw new Error('gltf_to_minecraft:obj_to_cubes found no vertices');
      const name = String(input.name || 'obj_model').replace(/[^a-z0-9_]/gi, '_');
      const project = createProject({ identifier: name, format: 'bedrock' });
      project.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
      const vox = voxelizeTrianglesToCubes(verts, faces, { scale: input.scale ?? 16, voxelSize: input.voxel_size ?? 1, maxCubes: input.max_cubes ?? 256, bone: 'root', name });
      project.cubes.push(...vox.cubes);
      return { vertices: verts.length, triangles: faces.length, voxels: vox.voxel_count, cubes_created: vox.cubes.length, project };
    },

    gltf_to_cubes(input = {}) {
      const gltf = typeof input.gltf === 'string' ? JSON.parse(input.gltf) : input.gltf;
      if (!gltf || typeof gltf !== 'object') throw new Error('gltf_to_minecraft:gltf_to_cubes requires gltf JSON');
      const { verts, faces } = readGltfTriangles(gltf);
      const name = String(input.name || 'gltf_model').replace(/[^a-z0-9_]/gi, '_');
      const project = createProject({ identifier: name, format: 'bedrock' });
      project.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
      const vox = voxelizeTrianglesToCubes(verts, faces, { scale: input.scale ?? 16, voxelSize: input.voxel_size ?? 1, maxCubes: input.max_cubes ?? 256, bone: 'root', name });
      project.cubes.push(...vox.cubes);
      return { vertices: verts.length, triangles: faces.length, voxels: vox.voxel_count, cubes_created: vox.cubes.length, project };
    },

    remap_texture_uvs(input = {}) {
      const project = structuredClone(input.project);
      if (!project) throw new Error('gltf_to_minecraft:remap_texture_uvs requires `project`');
      const oldW = Number(input.old_width ?? project.texture_width ?? 64);
      const oldH = Number(input.old_height ?? project.texture_height ?? 64);
      const newW = Number(input.new_width ?? oldW);
      const newH = Number(input.new_height ?? oldH);
      const [ox, oy] = Array.isArray(input.offset) ? input.offset.map(Number) : [0, 0];
      const sx = newW / oldW;
      const sy = newH / oldH;
      for (const c of project.cubes || []) {
        if (Array.isArray(c.uv_offset)) c.uv_offset = [roundNum(c.uv_offset[0] * sx + ox, 3), roundNum(c.uv_offset[1] * sy + oy, 3)];
        for (const f of Object.values(c.faces || {})) {
          if (Array.isArray(f.uv)) f.uv = [roundNum(f.uv[0] * sx + ox, 3), roundNum(f.uv[1] * sy + oy, 3)];
          if (Array.isArray(f.uv_size)) f.uv_size = [roundNum(f.uv_size[0] * sx, 3), roundNum(f.uv_size[1] * sy, 3)];
        }
      }
      project.texture_width = newW;
      project.texture_height = newH;
      return { old_size: [oldW, oldH], new_size: [newW, newH], cubes_remapped: (project.cubes || []).length, project };
    },
  },
};
