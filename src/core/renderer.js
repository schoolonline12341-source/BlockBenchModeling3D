/**
 * Pure zero-dependency Z-buffered software 3D rasterizer for headless Bedrock model previews.
 * Outputs PNG buffers for isometric / front / back / left / right / top / custom orbit cameras,
 * supporting texture sampling, face-color shading, animated poses, wireframe, and ground grid.
 */

import { clamp, computeBoneWorldMatrices, m4TransformPoint, v3Cross, v3Dot, v3Len, v3Norm, v3Sub } from './math.js';
import { calculateVisibleBox } from './model.js';
import { computeCollisionBox } from './behavior-pack.js';
import { triangulateProject } from './codecs/exporters.js';
import { encodePNG } from './png.js';
import { FACE_COLORS, findUVIssues, generateTemplateTexture } from './uv.js';

export const CAMERA_PRESETS = {
  iso: { yaw: 145, pitch: 22 },
  front: { yaw: 180, pitch: 0 },
  back: { yaw: 0, pitch: 0 },
  right: { yaw: 90, pitch: 0 },
  left: { yaw: -90, pitch: 0 },
  top: { yaw: 180, pitch: 89 },
  bottom: { yaw: 180, pitch: -89 },
};

function computeCameraBasis(eye, target) {
  const forward = v3Norm(v3Sub(target, eye));
  const worldUp = Math.abs(forward[1]) > 0.98 ? [0, 0, -1] : [0, 1, 0];
  const right = v3Norm(v3Cross(forward, worldUp));
  const up = v3Cross(right, forward);
  return { eye, forward, right, up };
}

function drawLine(rgba, depth, width, height, x0, y0, z0, x1, y1, z1, color, zBias = 0.05) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
  if (steps > width * 2 + height * 2) return;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round(x0 + dx * t);
    const y = Math.round(y0 + dy * t);
    const z = z0 + (z1 - z0) * t;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const pIdx = y * width + x;
    if (z <= depth[pIdx] + zBias) {
      const a = color[3] / 255;
      const o = pIdx * 4;
      rgba[o] = Math.round(rgba[o] * (1 - a) + color[0] * a);
      rgba[o + 1] = Math.round(rgba[o + 1] * (1 - a) + color[1] * a);
      rgba[o + 2] = Math.round(rgba[o + 2] * (1 - a) + color[2] * a);
      rgba[o + 3] = 255;
    }
  }
}

function sampleNearest(tex, u, v) {
  const tx = clamp(Math.floor(u * tex.width), 0, tex.width - 1);
  const ty = clamp(Math.floor(v * tex.height), 0, tex.height - 1);
  const to = (ty * tex.width + tx) * 4;
  return [tex.rgba[to], tex.rgba[to + 1], tex.rgba[to + 2], tex.rgba[to + 3]];
}

function sampleBilinear(tex, u, v) {
  const fx = clamp(u * tex.width - 0.5, 0, tex.width - 1);
  const fy = clamp(v * tex.height - 0.5, 0, tex.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(tex.width - 1, x0 + 1);
  const y1 = Math.min(tex.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * tex.width + x0) * 4;
  const i10 = (y0 * tex.width + x1) * 4;
  const i01 = (y1 * tex.width + x0) * 4;
  const i11 = (y1 * tex.width + x1) * 4;
  const out = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = tex.rgba[i00 + c] * (1 - tx) + tex.rgba[i10 + c] * tx;
    const bot = tex.rgba[i01 + c] * (1 - tx) + tex.rgba[i11 + c] * tx;
    out[c] = top * (1 - ty) + bot * ty;
  }
  return out;
}

function hasTranslucentPixels(tex) {
  if (!tex?.rgba) return false;
  for (let i = 3; i < tex.rgba.length; i += 4) {
    if (tex.rgba[i] >= 16 && tex.rgba[i] < 255) return true;
  }
  return false;
}

function boxDownscaleRGBA(src, sw, sh, factor) {
  const dw = Math.floor(sw / factor);
  const dh = Math.floor(sh / factor);
  const dst = new Uint8Array(dw * dh * 4);
  const inv = 1 / (factor * factor);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      const sy0 = y * factor;
      const sx0 = x * factor;
      for (let ky = 0; ky < factor; ky++) {
        const rowOff = (sy0 + ky) * sw * 4;
        for (let kx = 0; kx < factor; kx++) {
          const si = rowOff + (sx0 + kx) * 4;
          r += src[si]; g += src[si + 1]; b += src[si + 2]; a += src[si + 3];
        }
      }
      const di = (y * dw + x) * 4;
      dst[di] = Math.round(r * inv);
      dst[di + 1] = Math.round(g * inv);
      dst[di + 2] = Math.round(b * inv);
      dst[di + 3] = Math.round(a * inv);
    }
  }
  return dst;
}

function downsampleDepthMin(srcDepth, sw, sh, factor) {
  const dw = Math.floor(sw / factor);
  const dh = Math.floor(sh / factor);
  const dst = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let m = Infinity;
      for (let ky = 0; ky < factor; ky++) {
        const rowOff = (y * factor + ky) * sw;
        for (let kx = 0; kx < factor; kx++) {
          const v = srcDepth[rowOff + x * factor + kx];
          if (v < m) m = v;
        }
      }
      dst[y * dw + x] = m;
    }
  }
  return dst;
}

/**
 * Render a Bedrock project headlessly to { width, height, rgba, png, render_engine, ... }.
 *
 * Legacy compatibility: pass `{ mode: 'textured', texture_filter: 'nearest', perspective_correct: true, ssaa: 1 }`
 * (or `{ mode: 'shaded', ssaa: 1 }`) for byte-identical legacy output.
 */
export function renderProjectPNG(project, opts = {}) {
  const tStart = performance.now();
  const outWidth = clamp(Math.floor(Number(opts.width ?? 512)), 32, 2048);
  const outHeight = clamp(Math.floor(Number(opts.height ?? 512)), 32, 2048);
  const rawSsaa = Math.floor(Number(opts.ssaa ?? 1));
  const ssaa = rawSsaa === 4 ? 4 : rawSsaa === 2 ? 2 : 1;
  const width = outWidth * ssaa;
  const height = outHeight * ssaa;

  const preset = CAMERA_PRESETS[opts.view] || CAMERA_PRESETS.iso;
  const yaw = ((opts.yaw !== undefined ? Number(opts.yaw) : preset.yaw) * Math.PI) / 180;
  const pitch = (clamp(opts.pitch !== undefined ? Number(opts.pitch) : preset.pitch, -89.5, 89.5) * Math.PI) / 180;
  const mode = opts.mode || 'shaded'; // 'shaded' | 'textured' | 'lit' | 'wireframe' | 'normals' | 'uv_heatmap'
  const isTexturedMode = mode === 'textured' || mode === 'lit';
  const reqFilter = opts.texture_filter ?? opts.textureFilter;
  const textureFilter = isTexturedMode
    ? (reqFilter === 'nearest' ? 'nearest' : 'bilinear')
    : 'nearest';
  const reqPersp = opts.perspective_correct ?? opts.perspectiveCorrect;
  const perspectiveCorrect = isTexturedMode
    ? (reqPersp === undefined ? true : Boolean(reqPersp))
    : true;

  const showGrid = opts.grid !== false;
  const showWire = Boolean(opts.wireframe) || mode === 'wireframe';
  const showLocators = Boolean(opts.showLocators);
  const showBounds = Boolean(opts.showBounds);
  const showPivots = Boolean(opts.showPivots);
  const uvIssues = mode === 'uv_heatmap' ? findUVIssues(project) : null;

  const tris = triangulateProject(project, {
    pose: opts.pose || null,
    texture: opts.texture || null,
    textures: opts.textures || null,
  });
  const mainTriCount = tris.length;

  // Preview-only reference model (never pushed into triangulateProject/OBJ/STL/glTF exports)
  if (opts.reference && opts.reference.project) {
    const off = Array.isArray(opts.reference.offset) ? opts.reference.offset : [24, 0, 0];
    const tint = opts.reference.tint !== undefined ? opts.reference.tint : [160, 175, 205, 255];
    const refTris = triangulateProject(opts.reference.project, { pose: opts.reference.pose || null });
    for (const rt of refTris) {
      tris.push({
        cube: `ref:${rt.cube}`,
        bone: rt.bone,
        face: rt.face,
        positions: rt.positions.map((p) => [p[0] + off[0], p[1] + off[1], p[2] + off[2]]),
        uvs: rt.uvs,
        normal: rt.normal,
        ...(tint ? { color: tint } : {}),
        forceSolid: true,
      });
    }
  }

  // Compute bounding sphere for auto-framing
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const t of tris) {
    for (const p of t.positions) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -8; minY = 0; minZ = -8; maxX = 8; maxY = 16; maxZ = 8;
  }
  const target = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const radius = Math.max(8, v3Len([maxX - minX, maxY - minY, maxZ - minZ]) * 0.55);
  const dist = opts.distance ? Number(opts.distance) : radius * 2.8;

  const eye = [
    target[0] + Math.sin(yaw) * Math.cos(pitch) * dist,
    target[1] + Math.sin(pitch) * dist,
    target[2] + Math.cos(yaw) * Math.cos(pitch) * dist,
  ];
  const cam = computeCameraBasis(eye, target);
  const fov = (40 * Math.PI) / 180;
  const focalBase = (height * 0.5) / Math.tan(fov * 0.5);
  const focalOut = (outHeight * 0.5) / Math.tan(fov * 0.5);

  const rgbaHi = new Uint8Array(width * height * 4);
  const depthHi = new Float32Array(width * height);
  depthHi.fill(Infinity);

  // Studio gradient background (Blockbench dark theme aesthetic)
  for (let y = 0; y < height; y++) {
    const t = y / Math.max(1, height - 1);
    const r = Math.round(28 + t * 14);
    const g = Math.round(33 + t * 16);
    const b = Math.round(42 + t * 20);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      rgbaHi[o] = r;
      rgbaHi[o + 1] = g;
      rgbaHi[o + 2] = b;
      rgbaHi[o + 3] = 255;
    }
  }

  function makeProjector(w, h, focal) {
    return (p) => {
      const rel = v3Sub(p, cam.eye);
      const cx = v3Dot(rel, cam.right);
      const cy = v3Dot(rel, cam.up);
      const cz = v3Dot(rel, cam.forward);
      if (cz <= 0.1) return null;
      return [w * 0.5 + (cx * focal) / cz, h * 0.5 - (cy * focal) / cz, cz];
    };
  }
  const projectPointHi = makeProjector(width, height, focalBase);
  const projectPoint = ssaa === 1 ? projectPointHi : makeProjector(outWidth, outHeight, focalOut);

  // Optional ground grid at Y = 0
  if (showGrid) {
    const half = 16;
    const step = 4;
    const span = 2 * half;
    const treadmillOffset = Number(opts.treadmillOffset || 0);
    const shift = ((treadmillOffset % span) + span) % span;
    for (let i = -half; i <= half; i += step) {
      const isAxis = i === 0;
      const colZ = isAxis ? [90, 145, 255, 190] : [70, 80, 96, 120];
      const colX = (shift === 0 && isAxis) ? [255, 95, 95, 190] : [70, 80, 96, 120];
      const p1 = projectPointHi([i, 0, -half]);
      const p2 = projectPointHi([i, 0, half]);
      if (p1 && p2) drawLine(rgbaHi, depthHi, width, height, p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], colZ);
      const zPos = shift === 0 ? i : (-half + ((((i + half - shift) % span) + span) % span));
      const p3 = projectPointHi([-half, 0, zPos]);
      const p4 = projectPointHi([half, 0, zPos]);
      if (p3 && p4) drawLine(rgbaHi, depthHi, width, height, p3[0], p3[1], p3[2], p4[0], p4[1], p4[2], colX);
    }
  }

  // Optional texture buffer
  let tex = opts.texture || null;
  if (!tex && (mode === 'textured' || mode === 'lit')) {
    tex = generateTemplateTexture(project, { scale: 2, background: false });
  }

  const lightDir = v3Norm([0.45, 0.85, 0.6]);
  const sampleTex = textureFilter === 'bilinear' ? sampleBilinear : sampleNearest;
  const blendAlpha = mode === 'lit' && hasTranslucentPixels(tex);
  const translucentQueue = blendAlpha ? [] : null;

  function computeLitRGB(baseR, baseG, baseB, n) {
    const ndl = v3Dot(n, lightDir);
    const diff = Math.max(0, ndl) * 0.72 + Math.max(0, -ndl) * 0.16;
    const hemi = n[1] * 0.5 + 0.5;
    const ar = 0.28 * (1 - hemi) + 0.58 * hemi;
    const ag = 0.24 * (1 - hemi) + 0.66 * hemi;
    const ab = 0.22 * (1 - hemi) + 0.80 * hemi;
    return [
      baseR * (ar + diff * 0.78),
      baseG * (ag + diff * 0.76),
      baseB * (ab + diff * 0.70),
    ];
  }

  function rasterizeTri(tri, pass) {
    const p0 = projectPointHi(tri.positions[0]);
    const p1 = projectPointHi(tri.positions[1]);
    const p2 = projectPointHi(tri.positions[2]);
    if (!p0 || !p1 || !p2) return;

    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    if (Math.abs(area) < 1e-4) return;
    if (mode === 'wireframe') return;

    const minPx = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
    const maxPx = Math.min(width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    const minPy = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
    const maxPy = Math.min(height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

    const ndotl = Math.abs(v3Dot(tri.normal, lightDir));
    const shade = 0.42 + 0.58 * ndotl;
    const baseColor = tri.color || FACE_COLORS[tri.face] || [190, 200, 215, 255];

    const invZ0 = 1 / p0[2];
    const invZ1 = 1 / p1[2];
    const invZ2 = 1 / p2[2];
    const cu = (tri.uvs[0][0] + tri.uvs[1][0] + tri.uvs[2][0]) / 3;
    const cv = (tri.uvs[0][1] + tri.uvs[1][1] + tri.uvs[2][1]) / 3;
    let sawTranslucent = false;

    for (let y = minPy; y <= maxPy; y++) {
      for (let x = minPx; x <= maxPx; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((p1[0] - px) * (p2[1] - py) - (p2[0] - px) * (p1[1] - py)) / area;
        const w1 = ((p2[0] - px) * (p0[1] - py) - (p0[0] - px) * (p2[1] - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

        const invZ = w0 * invZ0 + w1 * invZ1 + w2 * invZ2;
        const z = 1 / invZ;
        const idx = y * width + x;
        if (z >= depthHi[idx]) continue;

        let r, g, b, a = 255;
        if (mode === 'uv_heatmap' && !tri.forceSolid) {
          const fKey = `${tri.cube}.${tri.face}`;
          const hc = uvIssues.overlappingFaces.has(fKey)
            ? [255, 42, 42]
            : (uvIssues.mirroredFaces.has(fKey) ? [255, 165, 30] : [98, 110, 128]);
          r = Math.round(hc[0] * shade);
          g = Math.round(hc[1] * shade);
          b = Math.round(hc[2] * shade);
        } else if (mode === 'normals') {
          r = Math.round((tri.normal[0] * 0.5 + 0.5) * 255);
          g = Math.round((tri.normal[1] * 0.5 + 0.5) * 255);
          b = Math.round((tri.normal[2] * 0.5 + 0.5) * 255);
        } else if (tex && !tri.forceSolid) {
          let u, v;
          if (perspectiveCorrect) {
            u = (w0 * tri.uvs[0][0] * invZ0 + w1 * tri.uvs[1][0] * invZ1 + w2 * tri.uvs[2][0] * invZ2) * z;
            v = (w0 * tri.uvs[0][1] * invZ0 + w1 * tri.uvs[1][1] * invZ1 + w2 * tri.uvs[2][1] * invZ2) * z;
          } else {
            u = w0 * tri.uvs[0][0] + w1 * tri.uvs[1][0] + w2 * tri.uvs[2][0];
            v = w0 * tri.uvs[0][1] + w1 * tri.uvs[1][1] + w2 * tri.uvs[2][1];
          }
          // Bias slightly toward face UV center to prevent neighbor pixel bleed on mirrored faces
          u += (cu - u) * 1e-4;
          v += (cv - v) * 1e-4;
          const samp = sampleTex(tex, u, v);
          a = samp[3];
          if (a < 16) continue;
          if (pass === 'opaque' && blendAlpha && a < 255) {
            sawTranslucent = true;
            continue;
          }
          if (pass === 'translucent' && a >= 255) continue;
          if (mode === 'lit') {
            [r, g, b] = computeLitRGB(samp[0], samp[1], samp[2], tri.normal);
            r = Math.round(r); g = Math.round(g); b = Math.round(b);
          } else {
            r = Math.round(samp[0] * shade);
            g = Math.round(samp[1] * shade);
            b = Math.round(samp[2] * shade);
          }
        } else if (mode === 'lit') {
          [r, g, b] = computeLitRGB(baseColor[0], baseColor[1], baseColor[2], tri.normal);
          r = Math.round(r); g = Math.round(g); b = Math.round(b);
        } else {
          r = Math.round(baseColor[0] * shade);
          g = Math.round(baseColor[1] * shade);
          b = Math.round(baseColor[2] * shade);
        }

        const o = idx * 4;
        if (pass === 'translucent') {
          const sa = a / 255;
          rgbaHi[o] = clamp(Math.round(rgbaHi[o] * (1 - sa) + r * sa), 0, 255);
          rgbaHi[o + 1] = clamp(Math.round(rgbaHi[o + 1] * (1 - sa) + g * sa), 0, 255);
          rgbaHi[o + 2] = clamp(Math.round(rgbaHi[o + 2] * (1 - sa) + b * sa), 0, 255);
          rgbaHi[o + 3] = 255;
        } else {
          depthHi[idx] = z;
          rgbaHi[o] = clamp(r, 0, 255);
          rgbaHi[o + 1] = clamp(g, 0, 255);
          rgbaHi[o + 2] = clamp(b, 0, 255);
          rgbaHi[o + 3] = 255;
        }
      }
    }

    if (pass === 'opaque' && sawTranslucent) {
      translucentQueue.push({ tri, avgZ: (p0[2] + p1[2] + p2[2]) / 3 });
    }
  }

  for (let ti = 0; ti < tris.length; ti++) {
    rasterizeTri(tris[ti], 'opaque');
  }
  if (translucentQueue && translucentQueue.length > 0) {
    translucentQueue.sort((a, b) => b.avgZ - a.avgZ); // back-to-front painter's order
    for (const item of translucentQueue) rasterizeTri(item.tri, 'translucent');
  }

  // Downscale supersampled color + depth so wireframe & debug overlays draw crisp 1px at final resolution
  const rgba = ssaa === 1 ? rgbaHi : boxDownscaleRGBA(rgbaHi, width, height, ssaa);
  const depth = ssaa === 1 ? depthHi : downsampleDepthMin(depthHi, width, height, ssaa);

  if (showWire) {
    const wireCol = mode === 'wireframe' ? [120, 215, 255, 255] : [18, 22, 28, 215];
    const bias = mode === 'wireframe' ? Infinity : 0.35;
    for (let ti = 0; ti < tris.length; ti++) {
      const tri = tris[ti];
      const p0 = projectPoint(tri.positions[0]);
      const p1 = projectPoint(tri.positions[1]);
      const p2 = projectPoint(tri.positions[2]);
      if (!p0 || !p1 || !p2) continue;
      if ((ti & 1) === 0) {
        drawLine(rgba, depth, outWidth, outHeight, p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], wireCol, bias);
        drawLine(rgba, depth, outWidth, outHeight, p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], wireCol, bias);
        if (mode === 'wireframe') {
          drawLine(rgba, depth, outWidth, outHeight, p2[0], p2[1], p2[2], p0[0], p0[1], p0[2], wireCol, bias);
        }
      } else {
        drawLine(rgba, depth, outWidth, outHeight, p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], wireCol, bias);
        drawLine(rgba, depth, outWidth, outHeight, p2[0], p2[1], p2[2], p0[0], p0[1], p0[2], wireCol, bias);
      }
    }
  }

  // Optional 3D crosshair markers for locators so AI agents can visually verify attachment points
  if (showLocators && project.locators?.length) {
    const boneMats = computeBoneWorldMatrices(project, opts.pose || null);
    const arm = 1.6;
    const locCol = [255, 230, 50, 255];
    const locBias = opts.locatorsXray ? Infinity : 0.35;
    for (const loc of project.locators) {
      const bm = loc.bone ? boneMats.get(loc.bone.toLowerCase()) : null;
      const wp = bm ? m4TransformPoint(bm, loc.position) : loc.position;
      for (const delta of [[arm, 0, 0], [0, arm, 0], [0, 0, arm]]) {
        const pa = projectPoint([wp[0] - delta[0], wp[1] - delta[1], wp[2] - delta[2]]);
        const pb = projectPoint([wp[0] + delta[0], wp[1] + delta[1], wp[2] + delta[2]]);
        if (pa && pb) drawLine(rgba, depth, outWidth, outHeight, pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], locCol, locBias);
      }
    }
  }

  // Preview-only riding seat marker crosshair (never emitted into .geo.json)
  if (opts.seatPosition !== undefined && opts.seatPosition !== null) {
    const seatMats = computeBoneWorldMatrices(project, opts.pose || null);
    let wp;
    if (typeof opts.seatPosition === 'string') {
      const locs = project.locators || [];
      const exact = locs.find((l) => l.name === opts.seatPosition);
      const loc = exact || locs.find((l) => l.name.toLowerCase() === opts.seatPosition.toLowerCase());
      if (!loc) throw new Error(`Seat locator '${opts.seatPosition}' not found`);
      const bm = loc.bone ? seatMats.get(String(loc.bone).toLowerCase()) : null;
      wp = bm ? m4TransformPoint(bm, loc.position) : loc.position;
    } else if (Array.isArray(opts.seatPosition) && opts.seatPosition.length === 3) {
      const pos = [Number(opts.seatPosition[0]), Number(opts.seatPosition[1]), Number(opts.seatPosition[2])];
      if (opts.seatBone) {
        const bmS = seatMats.get(String(opts.seatBone).toLowerCase());
        wp = bmS ? m4TransformPoint(bmS, pos) : pos;
      } else {
        wp = pos;
      }
    }
    if (wp) {
      const arm = 2.5;
      const seatCol = Array.isArray(opts.seatColor) ? opts.seatColor : [255, 70, 210, 255];
      const seatBias = opts.seatMarkerXray ? Infinity : 0.35;
      for (const delta of [[arm, 0, 0], [0, arm, 0], [0, 0, arm]]) {
        const pa = projectPoint([wp[0] - delta[0], wp[1] - delta[1], wp[2] - delta[2]]);
        const pb = projectPoint([wp[0] + delta[0], wp[1] + delta[1], wp[2] + delta[2]]);
        if (pa && pb) drawLine(rgba, depth, outWidth, outHeight, pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], seatCol, seatBias);
      }
    }
  }

  // Preview-only visible_bounds + collision_box wireframe overlay
  if (showBounds) {
    const drawBox = (x0, y0, z0, x1, y1, z1, col, bias = Infinity) => {
      const c = [
        [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
        [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
      ];
      const edges = [
        [0, 1], [1, 2], [2, 3], [3, 0],
        [4, 5], [5, 6], [6, 7], [7, 4],
        [0, 4], [1, 5], [2, 6], [3, 7],
      ];
      for (const [i, j] of edges) {
        const pa = projectPoint(c[i]);
        const pb = projectPoint(c[j]);
        if (pa && pb) drawLine(rgba, depth, outWidth, outHeight, pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], col, bias);
      }
    };
    const vb = calculateVisibleBox(project, true);
    const hw = Math.max(8, (Number(vb[0]) || 1) * 8);
    const bh = Math.max(16, (Number(vb[1]) || 1) * 16);
    const cy = (Number(vb[2]) || 0) * 16;
    drawBox(-hw, cy - bh * 0.5, -hw, hw, cy + bh * 0.5, hw, [255, 210, 60, 185], Infinity);

    const colBox = opts.collisionBox || computeCollisionBox(project);
    const chw = Math.max(1.6, Number(colBox.width) * 8);
    const ch = Math.max(3.2, Number(colBox.height) * 16);
    drawBox(-chw, 0, -chw, chw, ch, chw, [50, 225, 255, 215], Infinity);
  }

  // Preview-only bone pivot RGB axis gizmos + parent-child hierarchy connectors
  if (showPivots && project.bones?.length) {
    const boneMats = computeBoneWorldMatrices(project, opts.pose || null);
    const worldPivots = new Map();
    for (const b of project.bones) {
      const bm = boneMats.get(b.name.toLowerCase());
      const orig = Array.isArray(b.origin) ? b.origin : [0, 0, 0];
      const wp = bm ? m4TransformPoint(bm, orig) : orig;
      worldPivots.set(b.name.toLowerCase(), wp);
    }
    const pivBias = opts.pivotsXray === false ? 0.35 : Infinity;
    for (const b of project.bones) {
      if (b.parent && worldPivots.has(String(b.parent).toLowerCase())) {
        const pa = projectPoint(worldPivots.get(String(b.parent).toLowerCase()));
        const pb = projectPoint(worldPivots.get(b.name.toLowerCase()));
        if (pa && pb) drawLine(rgba, depth, outWidth, outHeight, pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], [220, 232, 255, 190], pivBias);
      }
    }
    const arm = 2.6;
    const axes = [
      [[arm, 0, 0], [255, 75, 75, 255]],
      [[0, arm, 0], [85, 235, 105, 255]],
      [[0, 0, arm], [80, 155, 255, 255]],
    ];
    for (const wp of worldPivots.values()) {
      const p0 = projectPoint(wp);
      if (!p0) continue;
      for (const [d, col] of axes) {
        const p1 = projectPoint([wp[0] + d[0], wp[1] + d[1], wp[2] + d[2]]);
        if (p1) drawLine(rgba, depth, outWidth, outHeight, p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], col, pivBias);
      }
    }
  }

  return {
    width: outWidth,
    height: outHeight,
    rgba,
    triangles: mainTriCount,
    reference_triangles: tris.length - mainTriCount,
    render_engine: 'software',
    engine: 'node',
    mode,
    ssaa,
    texture_filter: textureFilter,
    perspective_correct: perspectiveCorrect,
    duration_ms: Math.round((performance.now() - tStart) * 100) / 100,
    png: encodePNG(outWidth, outHeight, rgba),
  };
}

/**
 * Render a multi-cell contact sheet PNG (either multi-angle turnaround views OR animation frame strip).
 */
export function renderContactSheetPNG(project, opts = {}) {
  const tStart = performance.now();
  const cellW = clamp(Math.floor(Number(opts.cellWidth ?? 256)), 64, 1024);
  const cellH = clamp(Math.floor(Number(opts.cellHeight ?? 256)), 64, 1024);
  const frames = Array.isArray(opts.frames) && opts.frames.length > 0
    ? opts.frames
    : [
      { view: 'iso' },
      { view: 'front' },
      { view: 'right' },
      { view: 'back' },
    ];
  const cols = clamp(Math.floor(Number(opts.cols ?? (frames.length <= 2 ? frames.length : (frames.length <= 4 ? 2 : Math.ceil(Math.sqrt(frames.length)))))), 1, 8);
  const rows = Math.ceil(frames.length / cols);
  const outW = cols * cellW;
  const outH = rows * cellH;
  const sheet = new Uint8Array(outW * outH * 4);

  // Fill divider background
  for (let i = 0; i < outW * outH; i++) {
    sheet[i * 4] = 16;
    sheet[i * 4 + 1] = 20;
    sheet[i * 4 + 2] = 28;
    sheet[i * 4 + 3] = 255;
  }

  let totalTris = 0;
  let lastMeta = null;
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi];
    const col = fi % cols;
    const row = Math.floor(fi / cols);
    const rendered = renderProjectPNG(project, {
      ...opts,
      ...f,
      width: cellW,
      height: cellH,
    });
    totalTris = rendered.triangles;
    lastMeta = rendered;
    const dstX = col * cellW;
    const dstY = row * cellH;
    for (let y = 0; y < cellH; y++) {
      const srcOff = y * cellW * 4;
      const dstOff = ((dstY + y) * outW + dstX) * 4;
      sheet.set(rendered.rgba.subarray(srcOff, srcOff + cellW * 4), dstOff);
    }
    // Crisp 1px cell border
    for (let x = 0; x < cellW; x++) {
      const top = (dstY * outW + dstX + x) * 4;
      const bot = ((dstY + cellH - 1) * outW + dstX + x) * 4;
      sheet[top] = sheet[bot] = 52;
      sheet[top + 1] = sheet[bot + 1] = 62;
      sheet[top + 2] = sheet[bot + 2] = 78;
    }
    for (let y = 0; y < cellH; y++) {
      const left = ((dstY + y) * outW + dstX) * 4;
      const right = ((dstY + y) * outW + dstX + cellW - 1) * 4;
      sheet[left] = sheet[right] = 52;
      sheet[left + 1] = sheet[right + 1] = 62;
      sheet[left + 2] = sheet[right + 2] = 78;
    }
  }

  return {
    width: outW,
    height: outH,
    cols,
    rows,
    frames: frames.length,
    triangles: totalTris,
    render_engine: 'software',
    engine: 'node',
    mode: lastMeta?.mode || opts.mode || 'shaded',
    ssaa: lastMeta?.ssaa || 1,
    texture_filter: lastMeta?.texture_filter || 'nearest',
    perspective_correct: lastMeta?.perspective_correct ?? true,
    duration_ms: Math.round((performance.now() - tStart) * 100) / 100,
    rgba: sheet,
    png: encodePNG(outW, outH, sheet),
  };
}
