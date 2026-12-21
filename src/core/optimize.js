/**
 * Clean-room same-bone hidden touching-face optimizer for blocky Bedrock entity cubes.
 * Opt-in only: never runs automatically during `.geo.json` compilation or UV packing.
 */

import { bakeBoxUVIntoFaces } from './uv.js';

const FACE_PLANE_SPECS = [
  {
    fn: 'north',
    plane: (a) => a.from[2],
    touches: (a, b) => Math.abs(b.to[2] - a.from[2]) < 1e-6,
    rect: (c) => ({ u0: c.from[0], u1: c.to[0], v0: c.from[1], v1: c.to[1] }),
  },
  {
    fn: 'south',
    plane: (a) => a.to[2],
    touches: (a, b) => Math.abs(b.from[2] - a.to[2]) < 1e-6,
    rect: (c) => ({ u0: c.from[0], u1: c.to[0], v0: c.from[1], v1: c.to[1] }),
  },
  {
    fn: 'east',
    plane: (a) => a.to[0],
    touches: (a, b) => Math.abs(b.from[0] - a.to[0]) < 1e-6,
    rect: (c) => ({ u0: c.from[2], u1: c.to[2], v0: c.from[1], v1: c.to[1] }),
  },
  {
    fn: 'west',
    plane: (a) => a.from[0],
    touches: (a, b) => Math.abs(b.to[0] - a.from[0]) < 1e-6,
    rect: (c) => ({ u0: c.from[2], u1: c.to[2], v0: c.from[1], v1: c.to[1] }),
  },
  {
    fn: 'up',
    plane: (a) => a.to[1],
    touches: (a, b) => Math.abs(b.from[1] - a.to[1]) < 1e-6,
    rect: (c) => ({ u0: c.from[0], u1: c.to[0], v0: c.from[2], v1: c.to[2] }),
  },
  {
    fn: 'down',
    plane: (a) => a.from[1],
    touches: (a, b) => Math.abs(b.to[1] - a.from[1]) < 1e-6,
    rect: (c) => ({ u0: c.from[0], u1: c.to[0], v0: c.from[2], v1: c.to[2] }),
  },
];

function isEligibleCube(c) {
  if (!c || c.export === false) return false;
  if (!(c.to[0] > c.from[0] && c.to[1] > c.from[1] && c.to[2] > c.from[2])) return false;
  if (Math.abs(Number(c.inflate) || 0) > 1e-7) return false;
  if ((c.rotation || []).some((v) => Math.abs(Number(v) || 0) > 1e-6)) return false;
  return true;
}

function isRectCoveredByUnion(target, coverRects) {
  if (coverRects.length === 0) return false;
  const { u0: au0, u1: au1, v0: av0, v1: av1 } = target;
  const clampRound = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v * 1e6) / 1e6));
  const xs = [...new Set([au0, au1, ...coverRects.flatMap((r) => [r.u0, r.u1])].map((v) => clampRound(v, au0, au1)))].sort((a, b) => a - b);
  const ys = [...new Set([av0, av1, ...coverRects.flatMap((r) => [r.v0, r.v1])].map((v) => clampRound(v, av0, av1)))].sort((a, b) => a - b);
  for (let i = 0; i < xs.length - 1; i++) {
    if (xs[i + 1] - xs[i] <= 1e-7) continue;
    const cx = (xs[i] + xs[i + 1]) * 0.5;
    for (let j = 0; j < ys.length - 1; j++) {
      if (ys[j + 1] - ys[j] <= 1e-7) continue;
      const cy = (ys[j] + ys[j + 1]) * 0.5;
      let covered = false;
      for (const r of coverRects) {
        if (r.u0 - 1e-7 <= cx && cx <= r.u1 + 1e-7 && r.v0 - 1e-7 <= cy && cy <= r.v1 + 1e-7) {
          covered = true;
          break;
        }
      }
      if (!covered) return false;
    }
  }
  return true;
}

/**
 * Disable completely hidden touching faces between unrotated zero-inflate cubes on the SAME bone.
 * Only disables faces on `box_uv: false` cubes (unless `opts.convert_box_uv === true`, which bakes
 * Box UV rects onto eligible target cubes via `bakeBoxUVIntoFaces` first).
 */
export function optimizeFaces(project, opts = {}) {
  const boneKeyOf = (c) => (c.bone ? String(c.bone).toLowerCase() : '__loose__');
  const convertBoxUv = opts.convert_box_uv === true;

  if (convertBoxUv) {
    for (const c of project.cubes || []) {
      if (isEligibleCube(c) && c.box_uv === true) {
        bakeBoxUVIntoFaces(c);
      }
    }
  }

  const byBone = new Map();
  for (const c of project.cubes || []) {
    if (!isEligibleCube(c)) continue;
    const bk = boneKeyOf(c);
    if (!byBone.has(bk)) byBone.set(bk, []);
    byBone.get(bk).push(c);
  }

  const details = [];
  for (const cubes of byBone.values()) {
    if (cubes.length < 2) continue;
    for (const cA of cubes) {
      if (cA.box_uv !== false) continue;
      for (const spec of FACE_PLANE_SPECS) {
        const face = cA.faces?.[spec.fn];
        if (!face || face.enabled === false) continue;
        const aRect = spec.rect(cA);
        const coverRects = [];
        for (const cB of cubes) {
          if (cB === cA || cB.uuid === cA.uuid) continue;
          if (!spec.touches(cA, cB)) continue;
          const bRect = spec.rect(cB);
          if (
            bRect.u0 < aRect.u1 - 1e-7
            && bRect.u1 > aRect.u0 + 1e-7
            && bRect.v0 < aRect.v1 - 1e-7
            && bRect.v1 > aRect.v0 + 1e-7
          ) {
            coverRects.push(bRect);
          }
        }
        if (isRectCoveredByUnion(aRect, coverRects)) {
          face.enabled = false;
          details.push({ cube: cA.name, cube_uuid: cA.uuid, face: spec.fn });
        }
      }
    }
  }

  return { faces_disabled: details.length, details };
}
