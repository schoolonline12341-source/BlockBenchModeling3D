/**
 * Preview-only Molang environment builder (multi-animation placeholders & entity scripts.pre_animation).
 * Never written back to `.geo.json` or `.animation.json`.
 */

import { evalMolangScript } from './molang.js';
import { buildLifeSimulationEnv } from './mob-presets.js';

export function buildPreviewEnv({
  baseEnv = {},
  lifeSim = null,
  variablePlaceholders = null,
  preAnimation = null,
  overrideVariables = null,
  time = undefined,
} = {}) {
  const t = time !== undefined ? (Number(time) || 0) : (Number(lifeSim?.time) || 0);
  const sim = lifeSim && typeof lifeSim === 'object' ? buildLifeSimulationEnv({ ...lifeSim, time: t }) : null;
  const query = {
    modified_distance_moved: 1.5,
    modified_move_speed: 0.2,
    ...(sim?.query || {}),
    ...(baseEnv.query || baseEnv.q || {}),
    anim_time: t,
  };
  let vars = {
    gliding_speed_value: 1,
    ...(sim?.variable || {}),
    ...(baseEnv.variable || baseEnv.v || {}),
  };
  const warnings = [];

  if (variablePlaceholders) {
    if (typeof variablePlaceholders === 'string' || Array.isArray(variablePlaceholders)) {
      const r = evalMolangScript(variablePlaceholders, { ...baseEnv, anim_time: t, query, variable: vars });
      vars = { ...vars, ...r.variable };
      if (r.error) warnings.push(`variable_placeholders: ${r.error}`);
    } else if (typeof variablePlaceholders === 'object') {
      for (const [k, v] of Object.entries(variablePlaceholders)) {
        vars[k.toLowerCase()] = Number(v) || 0;
      }
    }
  }

  if (preAnimation) {
    const r = evalMolangScript(preAnimation, { ...baseEnv, anim_time: t, query, variable: vars });
    vars = { ...vars, ...r.variable };
    if (r.error) warnings.push(`pre_animation: ${r.error}`);
  }

  if (overrideVariables && typeof overrideVariables === 'object') {
    for (const [k, v] of Object.entries(overrideVariables)) {
      vars[k.toLowerCase()] = Number(v) || 0;
    }
  }

  return {
    env: {
      ...baseEnv,
      anim_time: t,
      query,
      variable: vars,
    },
    warnings,
  };
}
