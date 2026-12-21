/**
 * Opt-in plugin: minecraft_entity_wizard (headless, clean-room).
 * Scaffolds a complete Bedrock RP + BP entity package using bedrock-bb's own
 * creature templates and builders (zero upstream/Mojang code or preset data copied).
 * Zero side effects on import.
 */

import { buildMobPack, createMobProject } from '../../src/core/mob-project.js';
import { validateFullPack } from '../../src/core/pack-validator.js';

export default {
  id: 'minecraft_entity_wizard',
  actions: {
    scaffold_entity(input = {}) {
      const name = String(input.name || '').trim();
      if (!name) throw new Error('minecraft_entity_wizard:scaffold_entity requires `name`');
      const template = input.template || 'quadruped';
      const mob = createMobProject({
        name,
        namespace: input.namespace || 'custom',
        template,
        archetype: input.archetype || 'passive',
        movement: input.movement || 'walk',
        texturePreset: input.texture_preset || undefined,
        behavior: {
          health: input.health !== undefined ? Number(input.health) : undefined,
        },
        params: input.scale !== undefined ? { scale: Number(input.scale) } : {},
      });
      const pack = buildMobPack(mob);
      const validation = validateFullPack(pack.artifacts);
      return {
        name: mob.name,
        identifier: mob.entityIdentifier,
        template,
        archetype: mob.archetype,
        movement: mob.movement,
        files: Object.keys(pack.artifacts),
        file_count: Object.keys(pack.artifacts).length,
        valid: validation.valid,
        issue_count: validation.issues.length,
        artifacts: input.include_artifacts ? Object.fromEntries(
          Object.entries(pack.artifacts).map(([k, v]) => [k, Buffer.isBuffer(v) ? { encoding: 'base64', bytes: v.length, data: v.toString('base64') } : String(v)])
        ) : undefined,
      };
    },
  },
};
