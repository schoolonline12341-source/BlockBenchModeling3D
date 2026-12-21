/**
 * Clean-room closed-form easing curve library for offline keyframe baking.
 * These functions are evaluated in JS and baked into vanilla `linear` keyframes —
 * never emitted as non-vanilla `lerp_mode` strings or unmeasured Molang names.
 */

const BACK_S = 1.70158;
const BACK_C2 = BACK_S * 1.525;

const inBack = (u) => (1 + BACK_S) * u * u * u - BACK_S * u * u;
const outBack = (u) => 1 - inBack(1 - u);
const inOutBack = (u) => (
  u < 0.5
    ? (Math.pow(2 * u, 2) * ((BACK_C2 + 1) * 2 * u - BACK_C2)) / 2
    : (Math.pow(2 * u - 2, 2) * ((BACK_C2 + 1) * (u * 2 - 2) + BACK_C2) + 2) / 2
);

const outElastic = (u) => (
  u === 0 ? 0
    : u === 1 ? 1
      : Math.pow(2, -10 * u) * Math.sin((u - 0.075) * ((2 * Math.PI) / 0.3)) + 1
);
const inElastic = (u) => 1 - outElastic(1 - u);
const inOutElastic = (u) => (
  u === 0 ? 0
    : u === 1 ? 1
      : u < 0.5 ? 0.5 * inElastic(2 * u)
        : 0.5 * (1 + outElastic(2 * u - 1))
);

export const EASINGS = {
  linear: (u) => u,
  in_quad: (u) => u * u,
  out_quad: (u) => 1 - (1 - u) * (1 - u),
  in_out_quad: (u) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2),
  in_cubic: (u) => u * u * u,
  out_cubic: (u) => 1 - Math.pow(1 - u, 3),
  in_out_cubic: (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2),
  in_sine: (u) => 1 - Math.cos((u * Math.PI) / 2),
  out_sine: (u) => Math.sin((u * Math.PI) / 2),
  in_out_sine: (u) => -(Math.cos(Math.PI * u) - 1) / 2,
  in_expo: (u) => (u === 0 ? 0 : Math.pow(2, 10 * u - 10)),
  out_expo: (u) => (u === 1 ? 1 : 1 - Math.pow(2, -10 * u)),
  in_circ: (u) => 1 - Math.sqrt(Math.max(0, 1 - u * u)),
  out_circ: (u) => Math.sqrt(Math.max(0, 1 - Math.pow(u - 1, 2))),
  in_back: inBack,
  out_back: outBack,
  in_out_back: inOutBack,
  in_elastic: inElastic,
  out_elastic: outElastic,
  in_out_elastic: inOutElastic,
};

export function getEasing(name) {
  const key = String(name || 'linear');
  const fn = EASINGS[key];
  if (!fn) {
    throw new Error(`Unknown easing '${key}'. Available: ${Object.keys(EASINGS).join(', ')}`);
  }
  return (u) => fn(Math.min(1, Math.max(0, Number(u) || 0)));
}
