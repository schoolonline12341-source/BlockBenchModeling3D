/**
 * Clean-room procedural Bedrock creature templates (P1 #4).
 * Generates Box-UV-packed, zero-error Bedrock rigs with standard bone naming conventions
 * for quadrupeds, flying dragons, birds, fish, serpents, spiders, and small bipeds.
 */

import { createBone, createCube, createLocator, createProject } from './model.js';
import { packUVAtlas } from './uv.js';

export const CREATURE_TEMPLATES = [
  'quadruped',
  'dragon',
  'bird',
  'fish',
  'serpent',
  'spider',
  'small_biped',
];

function addBox(proj, bone, name, from, to, origin = null, mirror = false) {
  proj.cubes.push(createCube({
    name,
    bone,
    from,
    to,
    origin: origin || [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2],
    box_uv: true,
    mirror_uv: mirror,
  }));
}

/**
 * Create a clean, Box-UV-packed Bedrock creature rig from a template name.
 */
export function createCreatureTemplate(template, identifier = null) {
  const t = String(template || '').toLowerCase();
  if (!CREATURE_TEMPLATES.includes(t)) {
    throw new Error(`Unknown creature template '${template}'. Valid: ${CREATURE_TEMPLATES.join(', ')}`);
  }
  const id = String(identifier || t).replace(/^geometry\./, '');
  const proj = createProject({ identifier: id, format: 'bedrock', box_uv: true, texture_width: 64, texture_height: 64 });

  if (t === 'quadruped') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 10, 0] }),
      createBone({ name: 'head', parent: 'body', origin: [0, 12, -7] }),
      createBone({ name: 'earL', parent: 'head', origin: [-2.5, 16, -9] }),
      createBone({ name: 'earR', parent: 'head', origin: [2.5, 16, -9] }),
      createBone({ name: 'tail', parent: 'body', origin: [0, 12, 7] }),
      createBone({ name: 'frontLeftLeg', parent: 'body', origin: [-3, 7, -5] }),
      createBone({ name: 'frontRightLeg', parent: 'body', origin: [3, 7, -5] }),
      createBone({ name: 'backLeftLeg', parent: 'body', origin: [-3, 7, 5] }),
      createBone({ name: 'backRightLeg', parent: 'body', origin: [3, 7, 5] }),
    );
    addBox(proj, 'body', 'torso', [-4, 7, -7], [4, 14, 7]);
    addBox(proj, 'head', 'skull', [-3.5, 9.5, -13], [3.5, 16, -7]);
    addBox(proj, 'head', 'snout', [-2, 9.5, -16], [2, 12.5, -13]);
    addBox(proj, 'earL', 'ear_l', [-3.5, 16, -10], [-1.5, 18.5, -9]);
    addBox(proj, 'earR', 'ear_r', [1.5, 16, -10], [3.5, 18.5, -9], null, true);
    addBox(proj, 'tail', 'tail_main', [-1, 11, 7], [1, 13, 14]);
    addBox(proj, 'frontLeftLeg', 'fl_leg', [-4, 0, -6.5], [-2, 7, -3.5]);
    addBox(proj, 'frontRightLeg', 'fr_leg', [2, 0, -6.5], [4, 7, -3.5], null, true);
    addBox(proj, 'backLeftLeg', 'bl_leg', [-4, 0, 3.5], [-2, 7, 6.5]);
    addBox(proj, 'backRightLeg', 'br_leg', [2, 0, 3.5], [4, 7, 6.5], null, true);
    proj.locators.push(createLocator({ name: 'seat', bone: 'body', position: [0, 14.5, 0] }));
  } else if (t === 'dragon') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 14, 0] }),
      createBone({ name: 'neck', parent: 'body', origin: [0, 16, -9] }),
      createBone({ name: 'head', parent: 'neck', origin: [0, 19, -15] }),
      createBone({ name: 'jaw', parent: 'head', origin: [0, 17.5, -17] }),
      createBone({ name: 'leftWing', parent: 'body', origin: [-5, 18, -3] }),
      createBone({ name: 'leftWingTip', parent: 'leftWing', origin: [-19, 19, -3] }),
      createBone({ name: 'rightWing', parent: 'body', origin: [5, 18, -3] }),
      createBone({ name: 'rightWingTip', parent: 'rightWing', origin: [19, 19, -3] }),
      createBone({ name: 'tail', parent: 'body', origin: [0, 14, 9] }),
      createBone({ name: 'tail1', parent: 'tail', origin: [0, 14, 17] }),
      createBone({ name: 'frontLeftLeg', parent: 'body', origin: [-4, 10, -6] }),
      createBone({ name: 'frontRightLeg', parent: 'body', origin: [4, 10, -6] }),
      createBone({ name: 'backLeftLeg', parent: 'body', origin: [-4.5, 10, 6] }),
      createBone({ name: 'backRightLeg', parent: 'body', origin: [4.5, 10, 6] }),
    );
    addBox(proj, 'body', 'torso', [-5, 10, -9], [5, 19, 9]);
    addBox(proj, 'neck', 'neck_seg', [-3, 14, -15], [3, 20, -9]);
    addBox(proj, 'head', 'skull', [-4, 17, -23], [4, 23, -15]);
    addBox(proj, 'jaw', 'lower_jaw', [-3, 16, -24], [3, 18, -17]);
    addBox(proj, 'leftWing', 'l_wing_inner', [-19, 18, -5], [-5, 20, 4]);
    addBox(proj, 'leftWingTip', 'l_wing_outer', [-31, 18.5, -4], [-19, 19.5, 3]);
    addBox(proj, 'rightWing', 'r_wing_inner', [5, 18, -5], [19, 20, 4], null, true);
    addBox(proj, 'rightWingTip', 'r_wing_outer', [19, 18.5, -4], [31, 19.5, 3], null, true);
    addBox(proj, 'tail', 'tail_base', [-3, 12, 9], [3, 16, 17]);
    addBox(proj, 'tail1', 'tail_tip', [-2, 12.5, 17], [2, 15.5, 25]);
    addBox(proj, 'frontLeftLeg', 'fl_leg', [-5.5, 0, -7.5], [-2.5, 10, -4.5]);
    addBox(proj, 'frontRightLeg', 'fr_leg', [2.5, 0, -7.5], [5.5, 10, -4.5], null, true);
    addBox(proj, 'backLeftLeg', 'bl_leg', [-6, 0, 4.5], [-3, 10, 7.5]);
    addBox(proj, 'backRightLeg', 'br_leg', [3, 0, 4.5], [6, 10, 7.5], null, true);
    proj.locators.push(createLocator({ name: 'seat', bone: 'body', position: [0, 19.5, 0] }));
    proj.locators.push(createLocator({ name: 'breath', bone: 'head', position: [0, 18, -24] }));
  } else if (t === 'bird') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 6, 0] }),
      createBone({ name: 'head', parent: 'body', origin: [0, 9, -2] }),
      createBone({ name: 'leftWing', parent: 'body', origin: [-2.5, 7.5, 0] }),
      createBone({ name: 'rightWing', parent: 'body', origin: [2.5, 7.5, 0] }),
      createBone({ name: 'tail', parent: 'body', origin: [0, 6, 3] }),
      createBone({ name: 'leftLeg', parent: 'root', origin: [-1.5, 4, 0] }),
      createBone({ name: 'rightLeg', parent: 'root', origin: [1.5, 4, 0] }),
    );
    addBox(proj, 'body', 'torso', [-2.5, 4, -3], [2.5, 9, 3]);
    addBox(proj, 'head', 'skull', [-2, 8.5, -5], [2, 12.5, -1]);
    addBox(proj, 'head', 'beak', [-1, 9.5, -7], [1, 10.5, -5]);
    addBox(proj, 'leftWing', 'l_wing', [-4, 4.5, -2.5], [-2.5, 8.5, 2.5]);
    addBox(proj, 'rightWing', 'r_wing', [2.5, 4.5, -2.5], [4, 8.5, 2.5], null, true);
    addBox(proj, 'tail', 'tail_feathers', [-2, 5.5, 3], [2, 6.5, 7]);
    addBox(proj, 'leftLeg', 'l_leg', [-2, 0, -0.5], [-1, 4, 0.5]);
    addBox(proj, 'rightLeg', 'r_leg', [1, 0, -0.5], [2, 4, 0.5], null, true);
  } else if (t === 'fish') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 5, 0] }),
      createBone({ name: 'head', parent: 'body', origin: [0, 5, -4] }),
      createBone({ name: 'tail', parent: 'body', origin: [0, 5, 5] }),
      createBone({ name: 'leftWing', parent: 'body', origin: [-2, 4.5, -1] }),
      createBone({ name: 'rightWing', parent: 'body', origin: [2, 4.5, -1] }),
    );
    addBox(proj, 'body', 'torso', [-2, 2.5, -4], [2, 7.5, 5]);
    addBox(proj, 'body', 'dorsal_fin', [-0.5, 7.5, -2], [0.5, 10, 3]);
    addBox(proj, 'head', 'snout', [-1.5, 3, -7], [1.5, 7, -4]);
    addBox(proj, 'tail', 'tail_fin', [-0.5, 2, 5], [0.5, 8, 10]);
    addBox(proj, 'leftWing', 'l_fin', [-5, 3.5, -2], [-2, 5.5, 1]);
    addBox(proj, 'rightWing', 'r_fin', [2, 3.5, -2], [5, 5.5, 1], null, true);
  } else if (t === 'serpent') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'head', parent: 'root', origin: [0, 2, -10] }),
    );
    addBox(proj, 'head', 'skull', [-2.5, 0, -15], [2.5, 4, -10]);
    let prev = 'root';
    for (let i = 1; i <= 5; i++) {
      const name = i === 5 ? 'tail' : `body${i}`;
      const z0 = -10 + (i - 1) * 5;
      const w = Math.max(1, 2.5 - (i - 1) * 0.35);
      proj.bones.push(createBone({ name, parent: prev, origin: [0, 2, z0] }));
      addBox(proj, name, `seg_${i}`, [-w, 0, z0], [w, Math.max(2, 4 - (i - 1) * 0.4), z0 + 5]);
      prev = name;
    }
  } else if (t === 'spider') {
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 6, 0] }),
      createBone({ name: 'head', parent: 'body', origin: [0, 6, -5] }),
      createBone({ name: 'abdomen', parent: 'body', origin: [0, 7, 5] }),
    );
    addBox(proj, 'head', 'head_box', [-4, 3, -10], [4, 9, -4]);
    addBox(proj, 'body', 'thorax', [-3, 4, -4], [3, 8, 3]);
    addBox(proj, 'abdomen', 'rear', [-5, 3, 3], [5, 11, 13]);
    const legSpecs = [
      { z: -3.2, yaw: -35 },
      { z: -1.1, yaw: -12 },
      { z: 1.0, yaw: 12 },
      { z: 3.1, yaw: 35 },
    ];
    legSpecs.forEach(({ z, yaw }, idx) => {
      const lName = `leftLeg${idx + 1}`;
      const rName = `rightLeg${idx + 1}`;
      proj.bones.push(
        createBone({ name: lName, parent: 'body', origin: [-3.5, 5.5, z], rotation: [0, yaw, 28] }),
        createBone({ name: rName, parent: 'body', origin: [3.5, 5.5, z], rotation: [0, -yaw, -28] }),
      );
      addBox(proj, lName, `l_leg_${idx + 1}`, [-13.5, 4.75, z - 0.65], [-3.5, 6.25, z + 0.65]);
      addBox(proj, rName, `r_leg_${idx + 1}`, [3.5, 4.75, z - 0.65], [13.5, 6.25, z + 0.65], null, true);
    });
  } else {
    // small_biped
    proj.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0] }),
      createBone({ name: 'body', parent: 'root', origin: [0, 6, 0] }),
      createBone({ name: 'head', parent: 'body', origin: [0, 12, 0] }),
      createBone({ name: 'leftArm', parent: 'body', origin: [-4, 11, 0] }),
      createBone({ name: 'rightArm', parent: 'body', origin: [4, 11, 0] }),
      createBone({ name: 'rightItem', parent: 'rightArm', origin: [4, 6, 0], binding: 'q.item_slot_to_bone_name(c.item_slot)' }),
      createBone({ name: 'leftItem', parent: 'leftArm', origin: [-4, 6, 0], binding: 'q.item_slot_to_bone_name(c.item_slot)' }),
      createBone({ name: 'leftLeg', parent: 'root', origin: [-1.5, 5, 0] }),
      createBone({ name: 'rightLeg', parent: 'root', origin: [1.5, 5, 0] }),
    );
    addBox(proj, 'body', 'torso', [-3, 5, -2], [3, 12, 2]);
    addBox(proj, 'head', 'skull', [-4, 12, -4], [4, 20, 4]);
    addBox(proj, 'leftArm', 'l_arm', [-5, 5, -1], [-3, 11, 1]);
    addBox(proj, 'rightArm', 'r_arm', [3, 5, -1], [5, 11, 1], null, true);
    addBox(proj, 'leftLeg', 'l_leg', [-2.5, 0, -1], [-0.5, 5, 1]);
    addBox(proj, 'rightLeg', 'r_leg', [0.5, 0, -1], [2.5, 5, 1], null, true);
  }

  packUVAtlas(proj, { mode: 'box_uv', padding: 1 });
  return proj;
}
