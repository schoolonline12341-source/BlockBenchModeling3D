/**
 * Opt-in plugin: meshy (Bedrock poly_mesh exporter, clean-room).
 * Upstream reference: Shadowkitten47/Meshy (GPL-3.0). Zero upstream code copied —
 * 100% clean-room implementation targeting Bedrock format_version >= 1.21.0.
 * Zero side effects on import.
 */

import { roundNum } from '../../src/core/math.js';

function parseSemver(v) {
  const m = String(v || '1.21.0').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

function assertMinVersion(targetVersion) {
  const [maj, min] = parseSemver(targetVersion);
  if (maj < 1 || (maj === 1 && min < 21)) {
    throw new Error(`meshy requires target_version >= 1.21.0 for Bedrock poly_mesh output (got '${targetVersion}')`);
  }
}

function cubeToPolyMesh(cube, texW, texH, { normalizeUVs = true, skipNormals = false } = {}) {
  const [x0, y0, z0] = cube.from;
  const [x1, y1, z1] = cube.to;
  const positions = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ].map((p) => p.map((n) => roundNum(n, 4)));
  const normals = skipNormals ? undefined : [
    [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0],
  ];
  const uvs = [
    [0, 0], [1, 0], [1, 1], [0, 1],
  ].map(([u, v]) => normalizeUVs ? [u, v] : [u * texW, v * texH]);
  const quadFaces = [
    [0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7],
    [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0],
  ];
  const polys = quadFaces.map((q, fi) => q.map((pi, vi) => (skipNormals ? [pi, vi] : [pi, fi, vi])));
  const mesh = { normalized_uvs: normalizeUVs, positions, uvs, polys };
  if (!skipNormals) mesh.normals = normals;
  return mesh;
}

export default {
  id: 'meshy',
  actions: {
    export_poly_mesh(input = {}) {
      const targetVersion = String(input.target_version || '1.21.0');
      assertMinVersion(targetVersion);
      const project = input.project;
      if (!project) throw new Error('meshy:export_poly_mesh requires `project`');
      const texW = Number(project.texture_width || 64);
      const texH = Number(project.texture_height || 64);
      const normalizeUVs = input.normalize_uvs !== false;
      const skipNormals = Boolean(input.skip_normals);

      const bonesOut = (project.bones || []).map((b) => {
        const boneCubes = (project.cubes || []).filter((c) => c.bone === b.name);
        return {
          name: b.name,
          parent: b.parent || undefined,
          pivot: (b.origin || [0, 0, 0]).slice(),
          rotation: (b.rotation || [0, 0, 0]).slice(),
          ...(boneCubes.length > 0 ? { poly_mesh: cubeToPolyMesh(boneCubes[0], texW, texH, { normalizeUVs, skipNormals }) } : {}),
        };
      });
      return {
        warning: 'Bedrock poly_mesh is supported for targeted pack versions >= 1.21.0 and expects a single stitched texture atlas.',
        geo: {
          format_version: targetVersion,
          'minecraft:geometry': [{
            description: { identifier: `geometry.${project.identifier || 'meshy_model'}`, texture_width: texW, texture_height: texH },
            bones: bonesOut,
          }],
        },
      };
    },

    obj_to_poly_mesh(input = {}) {
      const targetVersion = String(input.target_version || '1.21.0');
      assertMinVersion(targetVersion);
      const obj = String(input.obj || '');
      const scale = Number(input.scale ?? 16);
      const normalizeUVs = input.normalize_uvs !== false;
      const skipNormals = Boolean(input.skip_normals);
      const positions = [];
      const uvs = [];
      const normals = [];
      const polys = [];
      for (const raw of obj.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('v ')) positions.push(line.split(/\s+/).slice(1, 4).map((n) => roundNum(Number(n) * scale, 4)));
        else if (line.startsWith('vt ')) uvs.push(line.split(/\s+/).slice(1, 3).map((n) => roundNum(Number(n), 4)));
        else if (line.startsWith('vn ')) normals.push(line.split(/\s+/).slice(1, 4).map((n) => roundNum(Number(n), 4)));
        else if (line.startsWith('f ')) {
          const verts = line.split(/\s+/).slice(1).map((tok) => {
            const [vi, vti, vni] = tok.split('/').map((s) => (s ? parseInt(s, 10) - 1 : 0));
            return skipNormals ? [vi, vti || 0] : [vi, vni || 0, vti || 0];
          });
          if (verts.length >= 3) polys.push(verts);
        }
      }
      if (positions.length === 0 || polys.length === 0) throw new Error('meshy:obj_to_poly_mesh found no geometry');
      if (uvs.length === 0) uvs.push([0, 0]);
      if (!skipNormals && normals.length === 0) normals.push([0, 1, 0]);
      const name = String(input.name || 'obj_mesh').replace(/[^a-z0-9_]/gi, '_');
      return {
        vertices: positions.length,
        faces: polys.length,
        geo: {
          format_version: targetVersion,
          'minecraft:geometry': [{
            description: { identifier: `geometry.${name}`, texture_width: 64, texture_height: 64 },
            bones: [{
              name: 'root',
              pivot: [0, 0, 0],
              poly_mesh: {
                normalized_uvs: normalizeUVs,
                positions,
                uvs,
                ...(skipNormals ? {} : { normals }),
                polys,
              },
            }],
          }],
        },
      };
    },
  },
};
