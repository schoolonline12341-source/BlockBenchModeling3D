/**
 * Minecraft Bedrock Edition animation controller codec (format_version 1.10.0).
 */

export function isBedrockAnimationController(json) {
  return Boolean(
    json &&
    typeof json === 'object' &&
    json.animation_controllers &&
    typeof json.animation_controllers === 'object',
  );
}

export function parseAnimationControllers(json) {
  if (!isBedrockAnimationController(json)) {
    throw new Error('Input is not a valid Bedrock animation controller file (missing `animation_controllers` object)');
  }
  const controllers = [];
  for (const [name, c] of Object.entries(json.animation_controllers)) {
    if (!c || typeof c !== 'object') continue;
    const states = [];
    for (const [stateName, s] of Object.entries(c.states || {})) {
      states.push({
        name: stateName,
        animations: Array.isArray(s.animations) ? structuredClone(s.animations) : [],
        transitions: Array.isArray(s.transitions) ? structuredClone(s.transitions) : [],
        on_entry: Array.isArray(s.on_entry) ? structuredClone(s.on_entry) : [],
        on_exit: Array.isArray(s.on_exit) ? structuredClone(s.on_exit) : [],
        sound_effects: Array.isArray(s.sound_effects) ? structuredClone(s.sound_effects) : [],
        particle_effects: Array.isArray(s.particle_effects) ? structuredClone(s.particle_effects) : [],
        blend_transition: typeof s.blend_transition === 'number' ? s.blend_transition : null,
        blend_via_shortest_path: typeof s.blend_via_shortest_path === 'boolean' ? s.blend_via_shortest_path : null,
        variables: s.variables && typeof s.variables === 'object' ? structuredClone(s.variables) : null,
      });
    }
    controllers.push({
      name,
      initial_state: c.initial_state || (c.states?.default ? 'default' : states[0]?.name || 'default'),
      states,
    });
  }
  return controllers;
}

export function compileAnimationControllers(controllers) {
  const map = {};
  for (const c of controllers) {
    const states = {};
    for (const s of c.states || []) {
      const obj = {};
      if (s.animations?.length) obj.animations = structuredClone(s.animations);
      if (s.transitions?.length) obj.transitions = structuredClone(s.transitions);
      if (s.on_entry?.length) obj.on_entry = structuredClone(s.on_entry);
      if (s.on_exit?.length) obj.on_exit = structuredClone(s.on_exit);
      if (s.sound_effects?.length) obj.sound_effects = structuredClone(s.sound_effects);
      if (s.particle_effects?.length) obj.particle_effects = structuredClone(s.particle_effects);
      if (typeof s.blend_transition === 'number') obj.blend_transition = s.blend_transition;
      if (typeof s.blend_via_shortest_path === 'boolean') obj.blend_via_shortest_path = s.blend_via_shortest_path;
      if (s.variables && typeof s.variables === 'object' && Object.keys(s.variables).length > 0) obj.variables = structuredClone(s.variables);
      states[s.name] = obj;
    }
    const outCtrlName = c.name && c.name.startsWith('controller.animation.') ? c.name : `controller.animation.${c.name || 'idle'}`;
    map[outCtrlName] = {
      initial_state: c.initial_state || 'default',
      states,
    };
  }
  return {
    format_version: '1.10.0',
    animation_controllers: map,
  };
}
