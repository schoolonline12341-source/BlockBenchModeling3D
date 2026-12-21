/**
 * 3D math primitives matching Blockbench's Bedrock coordinate conventions.
 * Internal space uses right-handed Y-up with ZYX Euler rotation order (degrees).
 */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const EPS = 1e-6;

export function roundNum(v, decimals = 4) {
  if (!Number.isFinite(v)) return 0;
  const p = 10 ** decimals;
  const r = Math.round(v * p) / p;
  return Object.is(r, -0) ? 0 : r;
}

export function vec3(x = 0, y = 0, z = 0) {
  return [Number(x) || 0, Number(y) || 0, Number(z) || 0];
}

export function v3Clone(a) {
  return [a[0], a[1], a[2]];
}

export function v3Add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function v3Sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function v3Scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function v3Mul(a, b) {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

export function v3Dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function v3Cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function v3Len(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

export function v3Norm(a) {
  const l = v3Len(a);
  if (l < 1e-12) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function v3AllEqual(a, scalar, eps = EPS) {
  return Math.abs(a[0] - scalar) <= eps && Math.abs(a[1] - scalar) <= eps && Math.abs(a[2] - scalar) <= eps;
}

export function v3Round(a, decimals = 4) {
  return [roundNum(a[0], decimals), roundNum(a[1], decimals), roundNum(a[2], decimals)];
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Column-major 4x4 matrix helpers.
 */
export function m4Identity() {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

export function m4Mul(a, b) {
  const out = new Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export function m4Translate(x, y, z) {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1,
  ];
}

export function m4Scale(x, y, z) {
  return [
    x, 0, 0, 0,
    0, y, 0, 0,
    0, 0, z, 0,
    0, 0, 0, 1,
  ];
}

export function m4RotateX(deg) {
  const r = deg * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    1, 0, 0, 0,
    0, c, s, 0,
    0, -s, c, 0,
    0, 0, 0, 1,
  ];
}

export function m4RotateY(deg) {
  const r = deg * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1,
  ];
}

export function m4RotateZ(deg) {
  const r = deg * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

/**
 * Intrinsic ZYX Euler rotation matrix: R = Rz * Ry * Rx (matches Blockbench default Euler order 'ZYX').
 */
export function m4FromEulerZYX(rotDeg) {
  return m4Mul(m4Mul(m4RotateZ(rotDeg[2]), m4RotateY(rotDeg[1])), m4RotateX(rotDeg[0]));
}

/**
 * Compose local pivot transform: T(pivot) * Rz * Ry * Rx * S(scale) * T(-pivot)
 */
export function m4FromPivotTransform(pivot, rotDeg, scale = [1, 1, 1], translate = [0, 0, 0]) {
  let m = m4Translate(pivot[0] + translate[0], pivot[1] + translate[1], pivot[2] + translate[2]);
  m = m4Mul(m, m4FromEulerZYX(rotDeg));
  if (!v3AllEqual(scale, 1)) {
    m = m4Mul(m, m4Scale(scale[0], scale[1], scale[2]));
  }
  m = m4Mul(m, m4Translate(-pivot[0], -pivot[1], -pivot[2]));
  return m;
}

export function m4TransformPoint(m, p) {
  const x = p[0], y = p[1], z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

export function m4TransformDir(m, d) {
  const x = d[0], y = d[1], z = d[2];
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

export function box3Empty() {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

export function box3ExpandPoint(box, p) {
  if (p[0] < box.min[0]) box.min[0] = p[0];
  if (p[1] < box.min[1]) box.min[1] = p[1];
  if (p[2] < box.min[2]) box.min[2] = p[2];
  if (p[0] > box.max[0]) box.max[0] = p[0];
  if (p[1] > box.max[1]) box.max[1] = p[1];
  if (p[2] > box.max[2]) box.max[2] = p[2];
  return box;
}

export function cubeCorners(from, to, inflate = 0) {
  const x0 = from[0] - inflate, y0 = from[1] - inflate, z0 = from[2] - inflate;
  const x1 = to[0] + inflate, y1 = to[1] + inflate, z1 = to[2] + inflate;
  return [
    [x0, y0, z0],
    [x0, y0, z1],
    [x0, y1, z0],
    [x0, y1, z1],
    [x1, y0, z0],
    [x1, y0, z1],
    [x1, y1, z0],
    [x1, y1, z1],
  ];
}

/**
 * Catmull-Rom spline interpolation (matching Bedrock / Blockbench keyframe behavior).
 */
export function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

/**
 * Cubic bezier scalar evaluation at parameter u in [0,1].
 */
export function cubicBezier1D(p0, p1, p2, p3, u) {
  const m = 1 - u;
  return m * m * m * p0 + 3 * m * m * u * p1 + 3 * m * u * u * p2 + u * u * u * p3;
}

/**
 * Semver comparison (supports 3-part versions like "1.21.110" vs "1.12.0").
 */
export function compareVersions(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

/**
 * Convert between internal Blockbench X-handedness and Bedrock JSON X-handedness.
 * - Point/pivot: negate X
 * - Rotation (degrees): negate X and Y, keep Z
 */
export function flipPivotX(p) {
  return [roundNum(-p[0], 6), roundNum(p[1], 6), roundNum(p[2], 6)];
}

export function flipRotXY(r) {
  return [roundNum(-r[0], 6), roundNum(-r[1], 6), roundNum(r[2], 6)];
}

/**
 * Compute world transform matrices for every bone and optional pose overrides.
 * poseMap: { [boneName]: { position?: [x,y,z], rotation?: [x,y,z], scale?: [x,y,z] } }
 */
export function computeBoneWorldMatrices(project, poseMap = null) {
  const byName = new Map();
  for (const bone of project.bones) {
    byName.set(bone.name.toLowerCase(), bone);
  }
  const poseByLower = new Map();
  if (poseMap && typeof poseMap === 'object') {
    for (const [pk, pv] of Object.entries(poseMap)) {
      poseByLower.set(pk.toLowerCase(), pv);
    }
  }
  const cache = new Map();
  const visiting = new Set();

  function solve(bone) {
    const key = bone.name.toLowerCase();
    if (cache.has(key)) return cache.get(key);
    if (visiting.has(key)) return m4Identity();
    visiting.add(key);

    const pose = poseMap?.[bone.name] || poseByLower.get(key);
    const rot = pose?.rotation
      ? v3Add(bone.rotation, pose.rotation)
      : bone.rotation;
    const pos = pose?.position ? pose.position : [0, 0, 0];
    const scale = pose?.scale ? pose.scale : [1, 1, 1];

    const local = m4FromPivotTransform(bone.origin, rot, scale, pos);
    let world = local;
    if (bone.parent && byName.has(bone.parent.toLowerCase())) {
      const parentWorld = solve(byName.get(bone.parent.toLowerCase()));
      if (pose?.rotation_global === true) {
        // Keep bone pivot following parent transform, apply bone rotation in entity space around bone.origin
        const wp = m4TransformPoint(parentWorld, bone.origin);
        const shift = m4Translate(wp[0] - bone.origin[0], wp[1] - bone.origin[1], wp[2] - bone.origin[2]);
        world = m4Mul(shift, local);
      } else {
        world = m4Mul(parentWorld, local);
      }
    }
    visiting.delete(key);
    cache.set(key, world);
    return world;
  }

  for (const bone of project.bones) solve(bone);
  return cache;
}

/**
 * Compute world transform matrix of a cube under its parent bone matrix.
 */
export function computeCubeWorldMatrix(cube, boneWorld) {
  const parentMat = boneWorld || m4Identity();
  if (v3AllEqual(cube.rotation, 0)) {
    return parentMat;
  }
  const local = m4FromPivotTransform(cube.origin, cube.rotation);
  return m4Mul(parentMat, local);
}

/**
 * Compute world transform matrix of a cube including legacy `bind_pose_rotation`
 * applied ONLY to cubes owned directly by the bone carrying `bind_pose_rotation`
 * (child bones in legacy 1.8.0 models are already authored in post-bpr space).
 */
export function computeCubeRenderMatrix(project, cube, boneWorld) {
  const parentMat = boneWorld || m4Identity();
  let bprBone = null;
  if (cube.bone && project && Array.isArray(project.bones)) {
    const bl = String(cube.bone).toLowerCase();
    bprBone = project.bones.find((b) =>
      b.name.toLowerCase() === bl &&
      Array.isArray(b.bind_pose_rotation) &&
      b.bind_pose_rotation.some((v) => Number(v) !== 0),
    ) || null;
  }
  const localCube = v3AllEqual(cube.rotation, 0)
    ? m4Identity()
    : m4FromPivotTransform(cube.origin, cube.rotation);
  if (!bprBone) return m4Mul(parentMat, localCube);
  const localBpr = m4Mul(m4FromPivotTransform(bprBone.origin, bprBone.bind_pose_rotation), localCube);
  return m4Mul(parentMat, localBpr);
}
