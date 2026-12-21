/**
 * Pure mesh triangulation and 3D exporters (Wavefront OBJ, Binary/ASCII STL, embedded glTF 2.0).
 * Supports animated pose overrides via computeBoneWorldMatrices().
 */

import {
  computeBoneWorldMatrices,
  computeCubeRenderMatrix,
  m4FromPivotTransform,
  m4Identity,
  m4Mul,
  m4TransformDir,
  m4TransformPoint,
  roundNum,
  v3Cross,
  v3Norm,
  v3Sub,
} from '../math.js';
import { decodePNG } from '../png.js';
import { computeBoxUVRects } from '../uv.js';

/**
 * Extract world-space quads/triangles for every exported cube face.
 * Vertex winding is counter-clockwise (outward-facing normals).
 */
export function triangulateProject(project, opts = {}) {
  const pose = opts.pose || null;
  const boneMats = computeBoneWorldMatrices(project, pose);
  const texW = Math.max(1, project.texture_width || 16);
  const texH = Math.max(1, project.texture_height || 16);
  const triangles = [];

  for (const cube of project.cubes) {
    if (cube.export === false) continue;
    const boneMat = cube.bone ? boneMats.get(cube.bone.toLowerCase()) : null;
    const worldMat = computeCubeRenderMatrix(project, cube, boneMat);
    const inf = cube.inflate || 0;
    const x0 = cube.from[0] - inf;
    const y0 = cube.from[1] - inf;
    const z0 = cube.from[2] - inf;
    const x1 = cube.to[0] + inf;
    const y1 = cube.to[1] + inf;
    const z1 = cube.to[2] + inf;

    // 6 faces with CCW outward winding (in Blockbench internal right-handed space)
    const faceDefs = {
      north: {
        verts: [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
        normal: [0, 0, -1],
      },
      south: {
        verts: [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
        normal: [0, 0, 1],
      },
      east: {
        verts: [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
        normal: [1, 0, 0],
      },
      west: {
        verts: [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
        normal: [-1, 0, 0],
      },
      up: {
        verts: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
        normal: [0, 1, 0],
      },
      down: {
        verts: [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]],
        normal: [0, -1, 0],
      },
    };

    const boxRects = cube.box_uv ? computeBoxUVRects(cube, false) : null;

    for (const [faceName, def] of Object.entries(faceDefs)) {
      const f = cube.faces?.[faceName];
      if (!cube.box_uv && (!f || f.enabled === false)) continue;

      let rect;
      let uvRot = 0;
      if (cube.box_uv) {
        rect = boxRects[faceName];
      } else {
        rect = [f.uv[0], f.uv[1], f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]];
        uvRot = ((Number(f.rotation) || 0) % 360 + 360) % 360;
      }

      const [u0, v0, u1, v1] = rect;
      // Normalized UV corners [TL, TR, BR, BL]
      let uvs = [
        [u0 / texW, v0 / texH],
        [u1 / texW, v0 / texH],
        [u1 / texW, v1 / texH],
        [u0 / texW, v1 / texH],
      ];
      const shifts = Math.round(uvRot / 90) % 4;
      for (let s = 0; s < shifts; s++) {
        uvs = [uvs[3], uvs[0], uvs[1], uvs[2]];
      }

      const worldVerts = def.verts.map((v) => m4TransformPoint(worldMat, v));
      const worldNormal = v3Norm(m4TransformDir(worldMat, def.normal));

      // Two triangles: (0,1,2) and (0,2,3)
      for (const [ia, ib, ic] of [[0, 1, 2], [0, 2, 3]]) {
        triangles.push({
          cube: cube.name,
          bone: cube.bone || 'bb_main',
          face: faceName,
          positions: [worldVerts[ia], worldVerts[ib], worldVerts[ic]],
          uvs: [uvs[ia], uvs[ib], uvs[ic]],
          normal: worldNormal,
        });
      }
    }
  }

  // Emit clean-room 1-unit texel-extruded slabs for Bedrock `texture_meshes` (spear/bow/crossbow)
  function resolveTextureForMesh(tm) {
    if (opts.textures && tm.texture_name && opts.textures[tm.texture_name]?.rgba) {
      return opts.textures[tm.texture_name];
    }
    if (opts.texture?.rgba && opts.texture.width && opts.texture.height) {
      return opts.texture;
    }
    const embedded = (project.textures || []).find((t) => typeof t?.source === 'string' && t.source.startsWith('data:image/png;base64,'));
    if (embedded) {
      try {
        return decodePNG(Buffer.from(embedded.source.slice('data:image/png;base64,'.length), 'base64'));
      } catch {
        return null;
      }
    }
    return null;
  }

  function pushMeshQuad(out, label, boneName, faceName, pts, uvs, normal, worldMat, flipWinding) {
    const wp = pts.map((p) => m4TransformPoint(worldMat, p));
    const wnRaw = v3Norm(m4TransformDir(worldMat, normal));
    const wn = flipWinding ? [-wnRaw[0], -wnRaw[1], -wnRaw[2]] : wnRaw;
    const trisIdx = flipWinding ? [[0, 2, 1], [0, 3, 2]] : [[0, 1, 2], [0, 2, 3]];
    for (const [ia, ib, ic] of trisIdx) {
      out.push({
        cube: label,
        bone: boneName,
        face: faceName,
        positions: [wp[ia], wp[ib], wp[ic]],
        uvs: [uvs[ia], uvs[ib], uvs[ic]],
        normal: wn,
      });
    }
  }

  for (const tm of project.texture_meshes || []) {
    if (tm.export === false) continue;
    const boneMat = (tm.bone ? boneMats.get(tm.bone.toLowerCase()) : null) || m4Identity();
    const scale = Array.isArray(tm.scale) ? tm.scale : [1, 1, 1];
    const lp = Array.isArray(tm.local_pivot) ? tm.local_pivot : [0, 0, 0];
    const ox = tm.origin?.[0] || 0;
    const oy = tm.origin?.[1] || 0;
    const oz = tm.origin?.[2] || 0;
    const flipWinding = ((Number(scale[0]) || 1) * (Number(scale[1]) || 1) * (Number(scale[2]) || 1)) < 0;
    const localMat = m4FromPivotTransform(
      [ox + lp[0], oy + lp[1], oz + lp[2]],
      tm.rotation || [0, 0, 0],
      scale,
      [0, 0, 0],
    );
    const worldMat = m4Mul(boneMat, localMat);
    const label = tm.name || tm.texture_name || 'texture_mesh';
    const boneName = tm.bone || 'bb_main';
    const img = resolveTextureForMesh(tm);

    if (img && img.rgba && img.width > 0 && img.height > 0 && img.width <= 128 && img.height <= 128) {
      const iw = img.width;
      const ih = img.height;
      const halfW = iw * 0.5;
      const isOpaque = (px, py) => {
        if (px < 0 || px >= iw || py < 0 || py >= ih) return false;
        return img.rgba[(py * iw + px) * 4 + 3] > 16;
      };
      let emitted = 0;
      for (let py = 0; py < ih; py++) {
        for (let px = 0; px < iw; px++) {
          if (!isOpaque(px, py)) continue;
          const x0 = ox - halfW + px;
          const x1 = x0 + 1;
          const y1 = oy + ih - py;
          const y0 = y1 - 1;
          const z0 = oz - 0.5;
          const z1 = oz + 0.5;
          const u0 = px / iw;
          const u1 = (px + 1) / iw;
          const v0 = py / ih;
          const v1 = (py + 1) / ih;
          // Inset side-wall UVs to avoid collinear texel-edge sawtooth bleed
          const su0 = (px + 0.15) / iw;
          const su1 = (px + 0.85) / iw;
          const sv0 = (py + 0.15) / ih;
          const sv1 = (py + 0.85) / ih;
          const sideUvs = [[su0, sv0], [su1, sv0], [su1, sv1], [su0, sv1]];

          // Front (+Z) & Back (-Z)
          pushMeshQuad(triangles, label, boneName, 'south', [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], [[u0, v0], [u1, v0], [u1, v1], [u0, v1]], [0, 0, 1], worldMat, flipWinding);
          pushMeshQuad(triangles, label, boneName, 'north', [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], [[u1, v0], [u0, v0], [u0, v1], [u1, v1]], [0, 0, -1], worldMat, flipWinding);
          // Neighbor-culled extrusion edges
          if (!isOpaque(px - 1, py)) {
            pushMeshQuad(triangles, label, boneName, 'west', [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], sideUvs, [-1, 0, 0], worldMat, flipWinding);
          }
          if (!isOpaque(px + 1, py)) {
            pushMeshQuad(triangles, label, boneName, 'east', [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], sideUvs, [1, 0, 0], worldMat, flipWinding);
          }
          if (!isOpaque(px, py - 1)) {
            pushMeshQuad(triangles, label, boneName, 'up', [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], sideUvs, [0, 1, 0], worldMat, flipWinding);
          }
          if (!isOpaque(px, py + 1)) {
            pushMeshQuad(triangles, label, boneName, 'down', [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]], sideUvs, [0, -1, 0], worldMat, flipWinding);
          }
          emitted++;
        }
      }
      if (emitted > 0) continue;
    }

    // Fallback 12-triangle unit-thick slab when no pixel alpha map is available
    const halfW = (project.texture_width || 16) * 0.5;
    const height = project.texture_height || 16;
    const x0 = ox - halfW;
    const x1 = ox + halfW;
    const y0 = oy;
    const y1 = oy + height;
    const z0 = oz - 0.5;
    const z1 = oz + 0.5;
    const q = [[0, 0], [1, 0], [1, 1], [0, 1]];
    pushMeshQuad(triangles, label, boneName, 'south', [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], q, [0, 0, 1], worldMat, flipWinding);
    pushMeshQuad(triangles, label, boneName, 'north', [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], q, [0, 0, -1], worldMat, flipWinding);
    pushMeshQuad(triangles, label, boneName, 'west', [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], q, [-1, 0, 0], worldMat, flipWinding);
    pushMeshQuad(triangles, label, boneName, 'east', [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], q, [1, 0, 0], worldMat, flipWinding);
    pushMeshQuad(triangles, label, boneName, 'up', [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], q, [0, 1, 0], worldMat, flipWinding);
    pushMeshQuad(triangles, label, boneName, 'down', [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]], q, [0, -1, 0], worldMat, flipWinding);
  }

  return triangles;
}

/**
 * Export project to Wavefront OBJ string.
 */
export function exportOBJ(project, opts = {}) {
  const scale = Number(opts.scale ?? 1 / 16);
  const tris = triangulateProject(project, opts);
  const lines = [
    `# Exported by bedrock-bb (Clean-room Bedrock Model Engine)`,
    `# Model: geometry.${project.identifier}`,
  ];
  if (opts.mtlName) {
    lines.push(`mtllib ${opts.mtlName}`);
  }
  lines.push(`o ${project.identifier || 'model'}`);
  if (opts.mtlName) {
    lines.push(`usemtl ${project.identifier || 'model'}_mat`);
  }

  let vIdx = 1;
  let lastGroup = null;
  for (const t of tris) {
    if (t.bone !== lastGroup) {
      lines.push(`g ${t.bone}`);
      lastGroup = t.bone;
    }
    for (const p of t.positions) {
      lines.push(`v ${roundNum(p[0] * scale, 6)} ${roundNum(p[1] * scale, 6)} ${roundNum(p[2] * scale, 6)}`);
    }
    for (const uv of t.uvs) {
      // OBJ V origin is bottom-left
      lines.push(`vt ${roundNum(uv[0], 6)} ${roundNum(1 - uv[1], 6)}`);
    }
    lines.push(`vn ${roundNum(t.normal[0], 6)} ${roundNum(t.normal[1], 6)} ${roundNum(t.normal[2], 6)}`);
    lines.push(`f ${vIdx}/${vIdx}/${Math.ceil(vIdx / 3)} ${vIdx + 1}/${vIdx + 1}/${Math.ceil(vIdx / 3)} ${vIdx + 2}/${vIdx + 2}/${Math.ceil(vIdx / 3)}`);
    vIdx += 3;
  }
  return lines.join('\n') + '\n';
}

/**
 * Export project to Binary STL Buffer (or ASCII string when opts.ascii = true).
 */
export function exportSTL(project, opts = {}) {
  const scale = Number(opts.scale ?? 1 / 16);
  const tris = triangulateProject(project, opts);
  if (opts.ascii) {
    const lines = [`solid ${project.identifier || 'model'}`];
    for (const t of tris) {
      const [a, b, c] = t.positions;
      const n = v3Norm(v3Cross(v3Sub(b, a), v3Sub(c, a)));
      lines.push(`  facet normal ${roundNum(n[0], 6)} ${roundNum(n[1], 6)} ${roundNum(n[2], 6)}`);
      lines.push('    outer loop');
      for (const p of t.positions) {
        lines.push(`      vertex ${roundNum(p[0] * scale, 6)} ${roundNum(p[1] * scale, 6)} ${roundNum(p[2] * scale, 6)}`);
      }
      lines.push('    endloop');
      lines.push('  endfacet');
    }
    lines.push(`endsolid ${project.identifier || 'model'}`);
    return Buffer.from(lines.join('\n') + '\n', 'utf8');
  }

  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(`bedrock-bb: geometry.${project.identifier || 'model'}`.slice(0, 80), 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let off = 84;
  for (const t of tris) {
    const [a, b, c] = t.positions;
    const n = v3Norm(v3Cross(v3Sub(b, a), v3Sub(c, a)));
    buf.writeFloatLE(n[0], off); off += 4;
    buf.writeFloatLE(n[1], off); off += 4;
    buf.writeFloatLE(n[2], off); off += 4;
    for (const p of t.positions) {
      buf.writeFloatLE(p[0] * scale, off); off += 4;
      buf.writeFloatLE(p[1] * scale, off); off += 4;
      buf.writeFloatLE(p[2] * scale, off); off += 4;
    }
    buf.writeUInt16LE(0, off); off += 2;
  }
  return buf;
}

export function generateMTL(materialName, textureFilename) {
  return [
    `# Material generated by bedrock-bb`,
    `newmtl ${materialName}`,
    `Ka 1.000 1.000 1.000`,
    `Kd 1.000 1.000 1.000`,
    `Ks 0.000 0.000 0.000`,
    `d 1.0`,
    `illum 1`,
    `map_Kd ${textureFilename}`,
    '',
  ].join('\n');
}

/**
 * Export project to self-contained glTF 2.0 JSON (base64 data URI buffer,
 * plus optional embedded nearest-neighbor PNG pixel-art material).
 */
export function exportGLTF(project, opts = {}) {
  const scale = Number(opts.scale ?? 1 / 16);
  const tris = triangulateProject(project, opts);
  const vertexCount = tris.length * 3;
  const posArr = new Float32Array(vertexCount * 3);
  const normArr = new Float32Array(vertexCount * 3);
  const uvArr = new Float32Array(vertexCount * 2);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let vi = 0;
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      const x = t.positions[k][0] * scale;
      const y = t.positions[k][1] * scale;
      const z = t.positions[k][2] * scale;
      posArr[vi * 3] = x;
      posArr[vi * 3 + 1] = y;
      posArr[vi * 3 + 2] = z;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;

      normArr[vi * 3] = t.normal[0];
      normArr[vi * 3 + 1] = t.normal[1];
      normArr[vi * 3 + 2] = t.normal[2];
      uvArr[vi * 2] = t.uvs[k][0];
      uvArr[vi * 2 + 1] = t.uvs[k][1];
      vi++;
    }
  }
  if (vertexCount === 0) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  const posBuf = Buffer.from(posArr.buffer);
  const normBuf = Buffer.from(normArr.buffer);
  const uvBuf = Buffer.from(uvArr.buffer);
  const merged = Buffer.concat([posBuf, normBuf, uvBuf]);

  const primitive = {
    attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
    mode: 4,
  };

  const gltf = {
    asset: { version: '2.0', generator: 'bedrock-bb' },
    scene: 0,
    scenes: [{ name: project.identifier || 'model', nodes: [0] }],
    nodes: [{ name: project.identifier || 'model', mesh: 0 }],
    meshes: [{
      name: project.identifier || 'model',
      primitives: [primitive],
    }],
    buffers: [{
      byteLength: merged.length,
      uri: `data:application/octet-stream;base64,${merged.toString('base64')}`,
    }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length, byteLength: normBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length + normBuf.length, byteLength: uvBuf.length, target: 34962 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: vertexCount, type: 'VEC2' },
    ],
  };

  if (opts.texturePng) {
    const pngBuf = Buffer.isBuffer(opts.texturePng) ? opts.texturePng : Buffer.from(opts.texturePng);
    gltf.samplers = [{
      magFilter: 9728, // NEAREST for crisp pixel art
      minFilter: 9728,
      wrapS: 33071, // CLAMP_TO_EDGE
      wrapT: 33071,
    }];
    gltf.images = [{
      mimeType: 'image/png',
      uri: `data:image/png;base64,${pngBuf.toString('base64')}`,
    }];
    gltf.textures = [{ sampler: 0, source: 0 }];
    gltf.materials = [{
      name: `${project.identifier || 'model'}_mat`,
      alphaMode: 'MASK',
      alphaCutoff: 0.5,
      doubleSided: true,
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicFactor: 0.0,
        roughnessFactor: 0.9,
      },
    }];
    primitive.material = 0;
  }

  return gltf;
}
