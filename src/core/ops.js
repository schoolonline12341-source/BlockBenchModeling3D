/**
 * High-level headless modeling operations, preset generators, model diffing,
 * auto-format detection/parsing, and bounded Undo/Redo session history.
 */

import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolveJailedPath } from '../server/security.js';
import {
  DISPLAY_SLOTS,
  FACE_NAMES,
  cloneProject,
  createBone,
  createBoundingBox,
  createCube,
  createDefaultFaces,
  createLocator,
  createNullObject,
  createProject,
  createTextureMesh,
  getCubeSize,
} from './model.js';
import { isModernBedrockGeo, parseBedrockGeometry, compileBedrockGeometry, mergeIntoBedrockFile } from './codecs/bedrock.js';
import { isLegacyBedrockGeo, parseLegacyBedrockGeometry, compileLegacyBedrockGeometry } from './codecs/bedrock-old.js';
import { isBedrockAnimation, parseBedrockAnimations, compileBedrockAnimations, resolveAnimationByName, sampleAnimationPose } from './codecs/animation.js';
import { isBedrockAnimationController, parseAnimationControllers, compileAnimationControllers } from './codecs/animation-controller.js';
import { isVoxelShape, parseVoxelShape } from './codecs/voxel-shape.js';
import { isBBModel, parseBBModel, compileBBModel, extractEmbeddedTexturePNG, attachEmbeddedTexturePNG } from './codecs/bbmodel.js';
import { decodePNG } from './png.js';
import { exportGLTF, exportOBJ, exportSTL, generateMTL } from './codecs/exporters.js';
import { renderContactSheetPNG } from './renderer.js';
import { bakeBoxUVIntoFaces, generateTemplateTexture, packUVAtlas } from './uv.js';
import { applyShapeBuilder } from './shapes.js';
import { roundNum } from './math.js';
import { optimizeFaces } from './optimize.js';
import { stitchTextures } from './texture-stitch.js';
import { bakeAnimation, easeVectorAt, extractRootMotion } from './bake.js';
import { buildBehaviorPackArtifacts } from './behavior-pack.js';
import { ANIMATION_PRESETS, RIG_SLOT_PRESETS, applyAnimationPreset, buildMobStateController, setupRigSlots } from './mob-presets.js';
import { CREATURE_TEMPLATES, createCreatureTemplate } from './creature-templates.js';
import { applyTexturePreset } from './texture-presets.js';
import { buildClientEntityJSON, buildRenderControllerJSON } from './codecs/client-entity.js';
import {
  buildAttachableJSON,
  buildCustomMaterials,
  buildCustomParticleAsset,
  buildLangAssets,
  buildPackIconPNG,
  buildParticleAsset,
  buildSoundAssets,
  buildSpawnEggItemAsset,
} from './rp-assets.js';
import { getEasing } from './easing.js';
import { bakeTwoBoneIK } from './ik.js';

/**
 * Auto-detect and parse any supported Bedrock JSON file into a normalized Project.
 */
export function parseAnyBedrockJSON(json, opts = {}) {
  if (isModernBedrockGeo(json)) return parseBedrockGeometry(json, opts);
  if (isLegacyBedrockGeo(json)) return parseLegacyBedrockGeometry(json, opts);
  if (isVoxelShape(json)) return parseVoxelShape(json);
  if (isBBModel(json)) return parseBBModel(json);
  if (isBedrockAnimation(json)) {
    const p = createProject({ identifier: opts.identifier || 'animations' });
    p.meta.standalone = 'animations';
    p.animations = parseBedrockAnimations(json);
    return p;
  }
  if (isBedrockAnimationController(json)) {
    const p = createProject({ identifier: opts.identifier || 'animation_controllers' });
    p.meta.standalone = 'animation_controllers';
    p.animation_controllers = parseAnimationControllers(json);
    return p;
  }
  throw new Error('Unrecognized Bedrock JSON format. Expected minecraft:geometry, legacy geometry.*, minecraft:voxel_shape, Bedrock .bbmodel, animations, or animation_controllers.');
}

/**
 * Generate clean starter Bedrock templates (`empty`, `humanoid`, `block`, `crate`, `sword`,
 * and parameterized creatures: `quadruped`, `dragon`, `bird`, `fish`, `serpent`, `spider`, `small_biped`).
 */
export function createPresetProject(preset = 'humanoid', identifier = null, params = {}) {
  if (CREATURE_TEMPLATES.includes(String(preset || '').toLowerCase())) {
    return createCreatureTemplate(preset, identifier, params || {});
  }
  if (preset === 'empty') {
    const p = createProject({
      format: 'bedrock',
      identifier: identifier || 'custom_model',
      texture_width: 64,
      texture_height: 64,
      box_uv: true,
    });
    p.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
    return p;
  }

  if (preset === 'sword') {
    const p = createProject({
      format: 'bedrock',
      identifier: identifier || 'custom_sword',
      texture_width: 32,
      texture_height: 32,
      box_uv: true,
      is_attachable: true,
    });
    p.bones.push(
      createBone({ name: 'root', origin: [0, 0, 0], binding: 'q.item_slot_to_bone_name(c.item_slot)' }),
      createBone({ name: 'handle', parent: 'root', origin: [0, 4, 0] }),
      createBone({ name: 'guard', parent: 'handle', origin: [0, 8, 0] }),
      createBone({ name: 'blade', parent: 'guard', origin: [0, 9, 0] }),
    );
    p.cubes.push(
      createCube({ name: 'pommel', bone: 'handle', from: [-1.5, 0, -1.5], to: [1.5, 2, 1.5], box_uv: true }),
      createCube({ name: 'grip', bone: 'handle', from: [-1, 2, -1], to: [1, 8, 1], box_uv: true }),
      createCube({ name: 'crossguard', bone: 'guard', from: [-5, 8, -1.5], to: [5, 10, 1.5], box_uv: true }),
      createCube({ name: 'blade_base', bone: 'blade', from: [-2, 10, -0.5], to: [2, 22, 0.5], box_uv: true }),
      createCube({ name: 'blade_tip', bone: 'blade', from: [-1, 22, -0.5], to: [1, 25, 0.5], box_uv: true }),
    );
    p.locators.push(createLocator({ name: 'tip', bone: 'blade', position: [0, 25, 0] }));
    packUVAtlas(p, { mode: 'box_uv', padding: 0 });
    return p;
  }

  if (preset === 'block') {
    const p = createProject({
      format: 'bedrock_block',
      identifier: identifier || 'custom_block',
      texture_width: 16,
      texture_height: 16,
      box_uv: false,
    });
    p.bones.push(createBone({ name: 'block', origin: [0, 0, 0] }));
    p.cubes.push(createCube({
      name: 'base',
      bone: 'block',
      from: [-8, 0, -8],
      to: [8, 12, 8],
      box_uv: false,
    }));
    p.cubes.push(createCube({
      name: 'cap',
      bone: 'block',
      from: [-6, 12, -6],
      to: [6, 16, 6],
      box_uv: false,
    }));
    packUVAtlas(p, { mode: 'per_face', padding: 0 });
    return p;
  }

  if (preset === 'crate') {
    const p = createProject({
      format: 'bedrock',
      identifier: identifier || 'wooden_crate',
      texture_width: 64,
      texture_height: 64,
      box_uv: true,
    });
    p.bones.push(createBone({ name: 'root', origin: [0, 0, 0] }));
    p.cubes.push(createCube({ name: 'body', bone: 'root', from: [-6, 0, -6], to: [6, 12, 6], box_uv: true }));
    p.cubes.push(createCube({ name: 'lid', bone: 'root', from: [-7, 12, -7], to: [7, 14, 7], box_uv: true }));
    packUVAtlas(p, { mode: 'box_uv', padding: 0 });
    return p;
  }

  // Default: articulated humanoid entity rig (internal Blockbench space — X-flipped relative to .geo.json)
  // Matches vanilla PLAYER_GEO once exported: rightArm pivot [-5,22,0], leftArm pivot [5,22,0].
  const p = createProject({
    format: 'bedrock',
    identifier: identifier || 'humanoid',
    texture_width: 64,
    texture_height: 64,
    box_uv: true,
  });
  p.bones.push(
    createBone({ name: 'root', origin: [0, 0, 0] }),
    createBone({ name: 'waist', parent: 'root', origin: [0, 12, 0] }),
    createBone({ name: 'body', parent: 'waist', origin: [0, 24, 0] }),
    createBone({ name: 'head', parent: 'body', origin: [0, 24, 0] }),
    createBone({ name: 'rightArm', parent: 'body', origin: [5, 22, 0] }),
    createBone({ name: 'rightItem', parent: 'rightArm', origin: [6, 15, 1] }),
    createBone({ name: 'leftArm', parent: 'body', origin: [-5, 22, 0] }),
    createBone({ name: 'leftItem', parent: 'leftArm', origin: [-6, 15, 1] }),
    createBone({ name: 'rightLeg', parent: 'root', origin: [1.9, 12, 0] }),
    createBone({ name: 'leftLeg', parent: 'root', origin: [-1.9, 12, 0] }),
  );
  p.cubes.push(
    createCube({ name: 'head_cube', bone: 'head', from: [-4, 24, -4], to: [4, 32, 4], box_uv: true }),
    createCube({ name: 'torso', bone: 'body', from: [-4, 12, -2], to: [4, 24, 2], box_uv: true }),
    createCube({ name: 'right_arm', bone: 'rightArm', from: [4, 12, -2], to: [8, 24, 2], box_uv: true }),
    createCube({ name: 'left_arm', bone: 'leftArm', from: [-8, 12, -2], to: [-4, 24, 2], box_uv: true, mirror_uv: true }),
    createCube({ name: 'right_leg', bone: 'rightLeg', from: [-0.1, 0, -2], to: [3.9, 12, 2], box_uv: true }),
    createCube({ name: 'left_leg', bone: 'leftLeg', from: [-3.9, 0, -2], to: [0.1, 12, 2], box_uv: true, mirror_uv: true }),
  );
  p.locators.push(
    createLocator({ name: 'lead', bone: 'head', position: [0, 24, 0] }),
    createLocator({ name: 'hand_right', bone: 'rightArm', position: [6, 12, 0] }),
  );
  packUVAtlas(p, { mode: 'box_uv', padding: 0 });
  return p;
}

function collectBoneSubtree(project, rootName) {
  const result = [];
  const queue = [String(rootName || '').toLowerCase()];
  const seen = new Set();
  while (queue.length > 0) {
    const curLower = queue.shift();
    if (!curLower || seen.has(curLower)) continue;
    seen.add(curLower);
    const b = project.bones.find((x) => x.name.toLowerCase() === curLower);
    if (!b) continue;
    result.push(b);
    for (const child of project.bones) {
      if (child.parent && child.parent.toLowerCase() === curLower) queue.push(child.name.toLowerCase());
    }
  }
  return result;
}

function deriveMirroredName(orig, rootName, newRootName) {
  if (rootName && newRootName && orig === rootName) return newRootName;
  if (orig.startsWith('left_') || orig.startsWith('left')) {
    const swapped = orig.replace(/^left/, 'right');
    if (swapped !== orig) return swapped;
  }
  if (orig.startsWith('right_') || orig.startsWith('right')) {
    const swapped = orig.replace(/^right/, 'left');
    if (swapped !== orig) return swapped;
  }
  if (orig.startsWith('Left')) return orig.replace(/^Left/, 'Right');
  if (orig.startsWith('Right')) return orig.replace(/^Right/, 'Left');
  if (orig.includes('_L')) return orig.replace('_L', '_R');
  if (orig.includes('_R')) return orig.replace('_R', '_L');
  if (orig.includes('_l')) return orig.replace('_l', '_r');
  if (orig.includes('_r')) return orig.replace('_r', '_l');
  if (/L$/.test(orig) && orig.length > 1) return orig.replace(/L$/, 'R');
  if (/R$/.test(orig) && orig.length > 1) return orig.replace(/R$/, 'L');
  return `${orig}_mirrored`;
}

function ensureUniqueName(base, used) {
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

function ensureUniqueNameCI(base, usedLower) {
  if (!usedLower.has(base.toLowerCase())) return base;
  let i = 2;
  while (usedLower.has(`${base}_${i}`.toLowerCase())) i++;
  return `${base}_${i}`;
}

function mirrorPerFaceUVs(faces) {
  const src = structuredClone(faces || {});
  const out = {};
  for (const fn of FACE_NAMES) {
    const srcName = fn === 'east' ? 'west' : (fn === 'west' ? 'east' : fn);
    const f = src[srcName];
    if (!f) continue;
    const r = ((Number(f.rotation) || 0) % 360 + 360) % 360;
    // Flip horizontal UV direction and reflect face UV rotation across X
    out[fn] = {
      ...f,
      uv: [f.uv[0] + f.uv_size[0], f.uv[1]],
      uv_size: [-f.uv_size[0], f.uv_size[1]],
      rotation: (360 - r) % 360,
    };
  }
  return out;
}

/**
 * Recursively duplicate a bone subtree (with optional X-axis mirror).
 */
export function duplicateBoneSubtree(project, boneName, newName, opts = {}) {
  const mirrorX = Boolean(opts.mirror);
  const subtree = collectBoneSubtree(project, boneName);
  if (subtree.length === 0) throw new Error(`Bone '${boneName}' not found`);
  const actualRoot = subtree[0].name;
  const targetRoot = newName || (mirrorX ? deriveMirroredName(actualRoot, null, null) : `${actualRoot}_copy`);
  if (project.bones.some((b) => b.name.toLowerCase() === targetRoot.toLowerCase())) {
    throw new Error(`Target bone '${targetRoot}' already exists`);
  }

  const usedBones = new Set(project.bones.map((b) => b.name.toLowerCase()));
  const usedCubes = new Set(project.cubes.map((c) => c.name.toLowerCase()));
  const usedLocs = new Set(project.locators.map((l) => l.name.toLowerCase()));
  const usedNulls = new Set((project.null_objects || []).map((n) => n.name.toLowerCase()));
  const usedTexMeshes = new Set((project.texture_meshes || []).map((t) => (t.name || '').toLowerCase()));
  const boneNameMap = new Map();
  for (const sb of subtree) {
    const mapped = sb.name.toLowerCase() === actualRoot.toLowerCase()
      ? targetRoot
      : ensureUniqueNameCI(mirrorX ? deriveMirroredName(sb.name, actualRoot, targetRoot) : `${sb.name}_copy`, usedBones);
    usedBones.add(mapped.toLowerCase());
    boneNameMap.set(sb.name.toLowerCase(), mapped);
  }

  const createdBones = [];
  const createdCubes = [];
  const createdLocators = [];
  const createdNulls = [];
  const createdTexMeshes = [];

  for (const sb of subtree) {
    const sbLower = sb.name.toLowerCase();
    const mappedParent = sbLower === actualRoot.toLowerCase()
      ? (opts.parent !== undefined ? opts.parent : sb.parent)
      : (boneNameMap.get((sb.parent || '').toLowerCase()) || sb.parent);
    const flipUV = mirrorX && opts.mirrorUV !== false;
    const nb = createBone({
      name: boneNameMap.get(sbLower),
      parent: mappedParent,
      origin: mirrorX ? [-sb.origin[0], sb.origin[1], sb.origin[2]] : [...sb.origin],
      rotation: mirrorX ? [sb.rotation[0], -sb.rotation[1], -sb.rotation[2]] : [...sb.rotation],
      binding: sb.binding,
      material: sb.material,
      mirror_uv: flipUV ? !sb.mirror_uv : sb.mirror_uv,
      reset: sb.reset,
      inflate: sb.inflate,
      export: sb.export !== false,
    });
    project.bones.push(nb);
    createdBones.push(nb);

    for (const c of project.cubes.filter((x) => (x.bone || '').toLowerCase() === sbLower)) {
      const cName = ensureUniqueNameCI(
        mirrorX ? deriveMirroredName(c.name, actualRoot, targetRoot) : `${c.name}_copy`,
        usedCubes,
      );
      usedCubes.add(cName.toLowerCase());
      const nc = createCube({
        name: cName,
        bone: nb.name,
        from: mirrorX ? [-c.to[0], c.from[1], c.from[2]] : [...c.from],
        to: mirrorX ? [-c.from[0], c.to[1], c.to[2]] : [...c.to],
        origin: mirrorX ? [-c.origin[0], c.origin[1], c.origin[2]] : [...c.origin],
        rotation: mirrorX ? [c.rotation[0], -c.rotation[1], -c.rotation[2]] : [...c.rotation],
        inflate: c.inflate,
        box_uv: c.box_uv,
        uv_offset: [...(c.uv_offset || [0, 0])],
        mirror_uv: flipUV ? !c.mirror_uv : c.mirror_uv,
        faces: (flipUV && !c.box_uv) ? mirrorPerFaceUVs(c.faces) : structuredClone(c.faces),
        export: c.export !== false,
      });
      project.cubes.push(nc);
      createdCubes.push(nc);
    }

    for (const l of project.locators.filter((x) => (x.bone || '').toLowerCase() === sbLower)) {
      const lName = ensureUniqueNameCI(
        mirrorX ? deriveMirroredName(l.name, actualRoot, targetRoot) : `${l.name}_copy`,
        usedLocs,
      );
      usedLocs.add(lName.toLowerCase());
      const nl = createLocator({
        name: lName,
        bone: nb.name,
        position: mirrorX ? [-l.position[0], l.position[1], l.position[2]] : [...l.position],
        rotation: mirrorX ? [l.rotation[0], -l.rotation[1], -l.rotation[2]] : [...l.rotation],
        ignore_inherited_scale: l.ignore_inherited_scale,
        export: l.export !== false,
      });
      project.locators.push(nl);
      createdLocators.push(nl);
    }

    for (const n of (project.null_objects || []).filter((x) => (x.bone || '').toLowerCase() === sbLower)) {
      const nName = ensureUniqueNameCI(
        mirrorX ? deriveMirroredName(n.name, actualRoot, targetRoot) : `${n.name}_copy`,
        usedNulls,
      );
      usedNulls.add(nName.toLowerCase());
      const nn = createNullObject({
        name: nName,
        bone: nb.name,
        position: mirrorX ? [-n.position[0], n.position[1], n.position[2]] : [...n.position],
        export: n.export !== false,
      });
      project.null_objects.push(nn);
      createdNulls.push(nn);
    }

    for (const tm of (project.texture_meshes || []).filter((x) => (x.bone || '').toLowerCase() === sbLower)) {
      const tmName = ensureUniqueNameCI(
        mirrorX ? deriveMirroredName(tm.name, actualRoot, targetRoot) : `${tm.name}_copy`,
        usedTexMeshes,
      );
      usedTexMeshes.add(tmName.toLowerCase());
      const ntm = createTextureMesh({
        name: tmName,
        bone: nb.name,
        texture_name: tm.texture_name,
        origin: mirrorX ? [-tm.origin[0], tm.origin[1], tm.origin[2]] : [...tm.origin],
        rotation: mirrorX ? [tm.rotation[0], -tm.rotation[1], -tm.rotation[2]] : [...tm.rotation],
        local_pivot: mirrorX ? [-tm.local_pivot[0], tm.local_pivot[1], tm.local_pivot[2]] : [...tm.local_pivot],
        scale: mirrorX ? [-tm.scale[0], tm.scale[1], tm.scale[2]] : [...tm.scale],
        export: tm.export !== false,
      });
      project.texture_meshes.push(ntm);
      createdTexMeshes.push(ntm);
    }
  }

  return {
    bone: createdBones[0],
    bones_created: createdBones.length,
    cubes_created: createdCubes.length,
    locators_created: createdLocators.length,
    null_objects_created: createdNulls.length,
    texture_meshes_created: createdTexMeshes.length,
    bone_map: Object.fromEntries(subtree.map((sb) => [sb.name, boneNameMap.get(sb.name.toLowerCase())])),
  };
}

/**
 * Mirror all bones/cubes/locators in a bone subtree recursively across the X=0 plane.
 */
export function mirrorBoneAcrossX(project, boneName, newName, opts = {}) {
  return duplicateBoneSubtree(project, boneName, newName, { mirror: true, mirrorUV: opts.mirrorUV });
}

function ensureAnimation(project, animName) {
  if (!project.animations) project.animations = [];
  const rawName = String(animName || 'animation.model.idle').trim();
  const fullName = rawName.startsWith('animation.') ? rawName : `animation.${rawName}`;
  let anim = project.animations.find((a) => a.name === fullName || a.name === rawName);
  if (!anim) {
    anim = {
      name: fullName,
      loop: 'loop',
      length: 0,
      length_explicit: false,
      override: false,
      start_delay: null,
      loop_delay: null,
      anim_time_update: null,
      blend_weight: null,
      bones: {},
      sound_effects: {},
      particle_effects: {},
      timeline: {},
    };
    project.animations.push(anim);
  }
  return anim;
}

function normVec3Anim(val, fallback = 0) {
  if (Array.isArray(val)) return [val[0] ?? fallback, val[1] ?? fallback, val[2] ?? fallback];
  if (typeof val === 'number' || typeof val === 'string') return [val, val, val];
  return [fallback, fallback, fallback];
}

/**
 * Apply a declarative mutation operation to a Project (geometry, shapes, UVs, display,
 * transforms, animations, and animation controllers).
 */
export function applyProjectOp(project, op) {
  if (!op || typeof op !== 'object') throw new Error('Operation must be an object');
  const opType = op.type || op.op;
  switch (opType) {
    case 'add_bone': {
      if (!op.name) throw new Error('add_bone requires `name`');
      if (project.bones.some((b) => b.name.toLowerCase() === String(op.name).toLowerCase())) {
        throw new Error(`Bone '${op.name}' already exists`);
      }
      const bone = createBone(op);
      project.bones.push(bone);
      return bone;
    }
    case 'update_bone': {
      const targetName = op.target || op.name;
      const bone = project.bones.find((b) => b.name.toLowerCase() === String(targetName || '').toLowerCase());
      if (!bone) throw new Error(`Bone '${targetName}' not found`);
      const oldName = bone.name;
      const oldLower = oldName.toLowerCase();
      if (op.new_name && op.new_name !== oldName) {
        if (project.bones.some((b) => b !== bone && b.name.toLowerCase() === String(op.new_name).toLowerCase())) {
          throw new Error(`Bone '${op.new_name}' already exists`);
        }
        bone.name = String(op.new_name);
        for (const c of project.cubes) if (c.bone && c.bone.toLowerCase() === oldLower) c.bone = bone.name;
        for (const l of project.locators) if (l.bone && l.bone.toLowerCase() === oldLower) l.bone = bone.name;
        for (const n of project.null_objects) if (n.bone && n.bone.toLowerCase() === oldLower) n.bone = bone.name;
        for (const t of project.texture_meshes) if (t.bone && t.bone.toLowerCase() === oldLower) t.bone = bone.name;
        for (const b of project.bones) if (b.parent && b.parent.toLowerCase() === oldLower) b.parent = bone.name;
        for (const anim of project.animations || []) {
          if (!anim.bones) continue;
          const matchKey = Object.keys(anim.bones).find((k) => k.toLowerCase() === oldLower);
          if (matchKey) {
            anim.bones[bone.name] = anim.bones[matchKey];
            if (matchKey !== bone.name) delete anim.bones[matchKey];
          }
        }
      }
      if (op.parent !== undefined) bone.parent = op.parent;
      if (op.origin) bone.origin = op.origin.map(Number);
      if (op.rotation) bone.rotation = op.rotation.map(Number);
      if (op.binding !== undefined) bone.binding = op.binding;
      if (op.material !== undefined) bone.material = op.material;
      if (op.mirror_uv !== undefined) bone.mirror_uv = Boolean(op.mirror_uv);
      if (op.reset !== undefined) bone.reset = Boolean(op.reset);
      if (op.export !== undefined) bone.export = Boolean(op.export);
      if (op.inflate !== undefined) {
        const prevInf = bone.inflate ?? 0;
        const nextInf = Number(op.inflate);
        bone.inflate = nextInf;
        const scope = op.recursive
          ? new Set(collectBoneSubtree(project, bone.name).map((b) => b.name.toLowerCase()))
          : new Set([bone.name.toLowerCase()]);
        for (const c of project.cubes) {
          if (c.bone && scope.has(c.bone.toLowerCase()) && (c.inflate === prevInf || (!c.inflate && prevInf === 0) || op.force_inflate)) {
            c.inflate = nextInf;
          }
        }
      }
      return bone;
    }
    case 'remove_bone': {
      const targetLower = String(op.name || '').toLowerCase();
      const idx = project.bones.findIndex((b) => b.name.toLowerCase() === targetLower);
      if (idx === -1) throw new Error(`Bone '${op.name}' not found`);
      const removedBone = project.bones[idx];
      const remLower = removedBone.name.toLowerCase();
      if (op.cascade !== false) {
        const subBones = collectBoneSubtree(project, removedBone.name);
        const subLower = new Set(subBones.map((b) => b.name.toLowerCase()));
        project.bones = project.bones.filter((b) => !subLower.has(b.name.toLowerCase()));
        project.cubes = project.cubes.filter((c) => !subLower.has((c.bone || '').toLowerCase()));
        project.locators = project.locators.filter((l) => !subLower.has((l.bone || '').toLowerCase()));
        project.null_objects = project.null_objects.filter((n) => !subLower.has((n.bone || '').toLowerCase()));
        project.texture_meshes = project.texture_meshes.filter((t) => !subLower.has((t.bone || '').toLowerCase()));
        for (const anim of project.animations || []) {
          if (!anim.bones) continue;
          for (const bk of Object.keys(anim.bones)) {
            if (subLower.has(bk.toLowerCase())) delete anim.bones[bk];
          }
        }
        return { removed: subBones.map((b) => b.name) };
      }
      let reparent = removedBone.parent || null;
      if (op.reparent_to !== undefined) {
        if (op.reparent_to === null || op.reparent_to === '') {
          reparent = null;
        } else {
          const target = project.bones.find((b) => b.name.toLowerCase() === String(op.reparent_to).toLowerCase());
          if (!target) throw new Error(`reparent_to bone '${op.reparent_to}' not found`);
          if (target.name.toLowerCase() === remLower) throw new Error(`Cannot reparent bone '${removedBone.name}' to itself`);
          reparent = target.name;
        }
      }
      project.bones.splice(idx, 1);
      for (const b of project.bones) if (b.parent && b.parent.toLowerCase() === remLower) b.parent = reparent;
      for (const c of project.cubes) if (c.bone && c.bone.toLowerCase() === remLower) c.bone = reparent;
      for (const l of project.locators) if (l.bone && l.bone.toLowerCase() === remLower) l.bone = reparent;
      for (const n of project.null_objects) if (n.bone && n.bone.toLowerCase() === remLower) n.bone = reparent;
      for (const t of project.texture_meshes) if (t.bone && t.bone.toLowerCase() === remLower) t.bone = reparent;
      for (const anim of project.animations || []) {
        if (!anim.bones) continue;
        for (const bk of Object.keys(anim.bones)) {
          if (bk.toLowerCase() === remLower) delete anim.bones[bk];
        }
      }
      return { removed: removedBone.name, reparented_children_to: reparent };
    }
    case 'duplicate_bone':
      return duplicateBoneSubtree(project, op.bone || op.name, op.new_name, { mirror: false, parent: op.parent });
    case 'mirror_bone':
      return mirrorBoneAcrossX(project, op.bone || op.name, op.new_name, { mirrorUV: op.mirror_uv !== false });
    case 'mirror_bones': {
      const list = Array.isArray(op.bones)
        ? op.bones
        : (op.bone || op.name ? [op.bone || op.name] : []);
      if (list.length === 0) throw new Error('mirror_bones requires `bones` array or `bone` name');
      const results = list.map((item) => {
        if (typeof item === 'string') {
          return mirrorBoneAcrossX(project, item, undefined, { mirrorUV: op.mirror_uv !== false });
        }
        return mirrorBoneAcrossX(project, item.bone || item.name, item.new_name, {
          mirrorUV: item.mirror_uv !== undefined ? Boolean(item.mirror_uv) : op.mirror_uv !== false,
        });
      });
      return { mirrored_groups: results.length, results };
    }
    case 'apply_animation_preset':
      return applyAnimationPreset(project, op);
    case 'setup_rig_slots':
      return setupRigSlots(project, op);
    case 'add_cube': {
      const parentBone = op.bone
        ? project.bones.find((b) => b.name.toLowerCase() === String(op.bone).toLowerCase())
        : null;
      const cubeOpts = (op.inflate === undefined && parentBone && parentBone.inflate)
        ? { ...op, inflate: parentBone.inflate }
        : op;
      const cube = createCube(cubeOpts);
      project.cubes.push(cube);
      return cube;
    }
    case 'add_shape': {
      const added = applyShapeBuilder(project, op);
      return { shape: op.shape, cubes_added: added.length, names: added.map((c) => c.name) };
    }
    case 'duplicate_cube': {
      const src = project.cubes.find((c) => c.name === (op.target || op.name) || c.uuid === op.uuid);
      if (!src) throw new Error(`Cube '${op.target || op.name || op.uuid}' not found`);
      const used = new Set(project.cubes.map((c) => c.name));
      const offset = Array.isArray(op.offset) ? op.offset.map(Number) : [0, 0, 0];
      const mirrorX = Boolean(op.mirror);
      const dup = createCube({
        name: ensureUniqueName(op.new_name || `${src.name}_copy`, used),
        bone: op.bone !== undefined ? op.bone : src.bone,
        from: mirrorX
          ? [-src.to[0] + offset[0], src.from[1] + offset[1], src.from[2] + offset[2]]
          : [src.from[0] + offset[0], src.from[1] + offset[1], src.from[2] + offset[2]],
        to: mirrorX
          ? [-src.from[0] + offset[0], src.to[1] + offset[1], src.to[2] + offset[2]]
          : [src.to[0] + offset[0], src.to[1] + offset[1], src.to[2] + offset[2]],
        origin: mirrorX
          ? [-src.origin[0] + offset[0], src.origin[1] + offset[1], src.origin[2] + offset[2]]
          : [src.origin[0] + offset[0], src.origin[1] + offset[1], src.origin[2] + offset[2]],
        rotation: op.rotation
          ? op.rotation.map(Number)
          : (mirrorX ? [src.rotation[0], -src.rotation[1], -src.rotation[2]] : [...src.rotation]),
        inflate: op.inflate !== undefined ? Number(op.inflate) : src.inflate,
        box_uv: src.box_uv,
        uv_offset: [...(src.uv_offset || [0, 0])],
        mirror_uv: op.mirror_uv !== undefined ? Boolean(op.mirror_uv) : (mirrorX ? !src.mirror_uv : src.mirror_uv),
        faces: (mirrorX && !src.box_uv) ? mirrorPerFaceUVs(src.faces) : structuredClone(src.faces),
        export: op.export !== undefined ? Boolean(op.export) : src.export !== false,
      });
      project.cubes.push(dup);
      return dup;
    }
    case 'update_cube': {
      const cube = project.cubes.find((c) => c.name === op.target || c.name === op.name || c.uuid === op.uuid);
      if (!cube) throw new Error(`Cube '${op.target || op.name || op.uuid}' not found`);
      if (op.from) cube.from = op.from.map(Number);
      if (op.to) cube.to = op.to.map(Number);
      if (op.origin) cube.origin = op.origin.map(Number);
      if (op.rotation) cube.rotation = op.rotation.map(Number);
      if (op.inflate !== undefined) cube.inflate = Number(op.inflate);
      if (op.uv_offset) cube.uv_offset = op.uv_offset.map(Number);
      if (op.mirror_uv !== undefined) cube.mirror_uv = Boolean(op.mirror_uv);
      if (op.bone !== undefined) cube.bone = op.bone;
      if (op.new_name) cube.name = String(op.new_name);
      else if (op.target && op.name) cube.name = String(op.name);
      if (op.export !== undefined) cube.export = Boolean(op.export);
      if (op.box_uv !== undefined) {
        const wasBox = cube.box_uv;
        cube.box_uv = Boolean(op.box_uv);
        // Bake AFTER applying from/to/uv_offset/mirror_uv edits above so baked face rects reflect the updated cube
        if (wasBox && !cube.box_uv) bakeBoxUVIntoFaces(cube);
      }
      return cube;
    }
    case 'remove_cube': {
      const idx = project.cubes.findIndex((c) => c.name === op.name || c.uuid === op.uuid);
      if (idx === -1) throw new Error(`Cube '${op.name || op.uuid}' not found`);
      const [removed] = project.cubes.splice(idx, 1);
      return { removed: removed.name };
    }
    case 'set_cube_uv_mode': {
      const targets = (op.cube === 'all' || op.cube === '*')
        ? project.cubes
        : project.cubes.filter((c) => c.uuid === op.uuid || c.name === op.cube || c.bone === op.cube);
      if (targets.length === 0) throw new Error(`No cubes matched '${op.cube || op.uuid}'`);
      for (const cube of targets) {
        const wasBox = cube.box_uv;
        cube.box_uv = Boolean(op.box_uv);
        if (wasBox && !cube.box_uv) {
          bakeBoxUVIntoFaces(cube);
        } else if (!cube.box_uv && (!cube.faces || Object.keys(cube.faces).length === 0)) {
          cube.faces = createDefaultFaces(getCubeSize(cube, false));
        }
      }
      return { updated: targets.length, box_uv: Boolean(op.box_uv) };
    }
    case 'set_face_uv': {
      const targetName = op.cube || op.target;
      const targets = op.uuid
        ? project.cubes.filter((c) => c.uuid === op.uuid)
        : project.cubes.filter((c) => (targetName === '*' || targetName === 'all' || c.name === targetName) && (!op.bone || (c.bone || '').toLowerCase() === String(op.bone).toLowerCase()));
      if (targets.length === 0) throw new Error(`Cube '${op.uuid || targetName}' not found`);
      // Validate face, rotation, and uv_size BEFORE mutating any cube's box_uv or faces (atomic!)
      const faces = op.face === 'all' ? FACE_NAMES : [op.face];
      for (const fn of faces) {
        if (!FACE_NAMES.includes(fn)) throw new Error(`Invalid face '${fn}'`);
      }
      let normRot;
      if (op.rotation !== undefined) {
        const rot = Number(op.rotation);
        if (!Number.isFinite(rot) || rot % 90 !== 0) {
          throw new Error(`uv_rotation must be a multiple of 90 (got ${op.rotation})`);
        }
        normRot = ((rot % 360) + 360) % 360;
      }
      if (op.uv_size !== undefined && (!Array.isArray(op.uv_size) || op.uv_size.length < 2 || !Number.isFinite(Number(op.uv_size[0])) || !Number.isFinite(Number(op.uv_size[1])))) {
        throw new Error('uv_size must be a 2-element numeric array');
      }
      for (const cube of targets) {
        if (cube.box_uv) {
          bakeBoxUVIntoFaces(cube);
        }
        if (!cube.faces) cube.faces = createDefaultFaces(getCubeSize(cube, false));
        for (const fn of faces) {
          if (!cube.faces[fn]) cube.faces[fn] = createDefaultFaces(getCubeSize(cube, false))[fn];
          const f = cube.faces[fn];
          if (Array.isArray(op.uv)) f.uv = [Number(op.uv[0]), Number(op.uv[1])];
          if (Array.isArray(op.uv_size)) f.uv_size = [Number(op.uv_size[0]), Number(op.uv_size[1])];
          if (normRot !== undefined) f.rotation = normRot;
          if (op.material_instance !== undefined) f.material_instance = op.material_instance;
          if (op.enabled !== undefined) f.enabled = Boolean(op.enabled);
        }
      }
      return { cube: targets.length === 1 ? targets[0].name : targets.map((c) => c.name), updated: targets.length, faces };
    }
    case 'move_cube': {
      const targetName = op.cube || op.target || op.name;
      const cube = project.cubes.find((c) => c.name === targetName || c.uuid === op.uuid);
      if (!cube) throw new Error(`Cube '${targetName || op.uuid}' not found`);
      const dx = Number(op.dx ?? op.offset?.[0] ?? 0);
      const dy = Number(op.dy ?? op.offset?.[1] ?? 0);
      const dz = Number(op.dz ?? op.offset?.[2] ?? 0);
      cube.from = [cube.from[0] + dx, cube.from[1] + dy, cube.from[2] + dz];
      cube.to = [cube.to[0] + dx, cube.to[1] + dy, cube.to[2] + dz];
      if (op.move_origin !== false && Array.isArray(cube.origin)) {
        cube.origin = [cube.origin[0] + dx, cube.origin[1] + dy, cube.origin[2] + dz];
      }
      return cube;
    }
    case 'resize_cube': {
      const targetName = op.cube || op.target || op.name;
      const cube = project.cubes.find((c) => c.name === targetName || c.uuid === op.uuid);
      if (!cube) throw new Error(`Cube '${targetName || op.uuid}' not found`);
      const anchor = op.anchor || 'center';
      const curSize = [cube.to[0] - cube.from[0], cube.to[1] - cube.from[1], cube.to[2] - cube.from[2]];
      const deltas = [Number(op.dx ?? 0), Number(op.dy ?? 0), Number(op.dz ?? 0)];
      const scales = [Number(op.sx ?? op.scale ?? 1), Number(op.sy ?? op.scale ?? 1), Number(op.sz ?? op.scale ?? 1)];
      for (let i = 0; i < 3; i++) {
        const nextSize = Math.max(0.01, curSize[i] * scales[i] + deltas[i]);
        const diff = nextSize - curSize[i];
        if (anchor === 'min') {
          cube.to[i] = cube.from[i] + nextSize;
        } else if (anchor === 'max') {
          cube.from[i] = cube.to[i] - nextSize;
        } else {
          cube.from[i] -= diff / 2;
          cube.to[i] += diff / 2;
        }
      }
      return cube;
    }
    case 'mirror_model': {
      const axis = String(op.axis || 'x').toLowerCase();
      const idx = axis === 'z' ? 2 : 0;
      const mirroredBones = new Map();
      const mirrorName = (n) => {
        if (!n) return n;
        if (/^left([A-Z_])/.test(n)) return n.replace(/^left/, 'right');
        if (/^right([A-Z_])/.test(n)) return n.replace(/^right/, 'left');
        if (/_l$/i.test(n)) return n.replace(/_l$/i, '_r');
        if (/_r$/i.test(n)) return n.replace(/_r$/i, '_l');
        if (/^l_/.test(n)) return n.replace(/^l_/, 'r_');
        if (/^r_/.test(n)) return n.replace(/^r_/, 'l_');
        return `${n}_mirrored`;
      };
      const existingBoneNames = new Set((project.bones || []).map((b) => b.name));
      const newBones = [];
      for (const b of [...(project.bones || [])]) {
        if (!/^(left|right)[A-Z_]|(_[lr]|^[lr]_)/i.test(b.name)) continue;
        const mn = mirrorName(b.name);
        if (existingBoneNames.has(mn)) continue;
        const orig = [...(b.origin || [0, 0, 0])];
        orig[idx] = -orig[idx];
        const rot = [...(b.rotation || [0, 0, 0])];
        if (idx === 0) { rot[1] = -rot[1]; rot[2] = -rot[2]; }
        else { rot[0] = -rot[0]; rot[1] = -rot[1]; }
        const nb = createBone({ ...b, uuid: undefined, name: mn, parent: mirroredBones.get(b.parent) || (existingBoneNames.has(mirrorName(b.parent)) ? mirrorName(b.parent) : b.parent), origin: orig, rotation: rot, mirror_uv: op.mirror_uv !== false });
        existingBoneNames.add(mn);
        mirroredBones.set(b.name, mn);
        newBones.push(nb);
      }
      project.bones.push(...newBones);
      const existingCubeNames = new Set((project.cubes || []).map((c) => c.name));
      const newCubes = [];
      for (const c of [...(project.cubes || [])]) {
        const shouldMirror = mirroredBones.has(c.bone) || /^(l_|r_|left|right)|_[lr]$/i.test(c.name);
        if (!shouldMirror) continue;
        const mcName = mirrorName(c.name);
        if (existingCubeNames.has(mcName)) continue;
        const from = [...c.from];
        const to = [...c.to];
        const orig = [...(c.origin || [0, 0, 0])];
        const fOld = from[idx];
        from[idx] = -to[idx];
        to[idx] = -fOld;
        orig[idx] = -orig[idx];
        const rot = [...(c.rotation || [0, 0, 0])];
        if (idx === 0) { rot[1] = -rot[1]; rot[2] = -rot[2]; }
        else { rot[0] = -rot[0]; rot[1] = -rot[1]; }
        const nc = createCube({
          ...c,
          uuid: undefined,
          name: mcName,
          bone: mirroredBones.get(c.bone) || (existingBoneNames.has(mirrorName(c.bone)) ? mirrorName(c.bone) : c.bone),
          from, to, origin: orig, rotation: rot,
          mirror_uv: op.mirror_uv !== false ? !c.mirror_uv : c.mirror_uv,
        });
        existingCubeNames.add(mcName);
        newCubes.push(nc);
      }
      project.cubes.push(...newCubes);
      return { axis, bones_added: newBones.length, cubes_added: newCubes.length };
    }
    case 'merge_cubes': {
      const names = Array.isArray(op.cubes) ? op.cubes : [];
      if (names.length < 2) throw new Error('merge_cubes requires `cubes` array with >= 2 names');
      const nameSet = new Set(names);
      const found = (project.cubes || []).filter((c) => nameSet.has(c.name) || nameSet.has(c.uuid));
      if (found.length < 2) throw new Error('merge_cubes matched fewer than 2 cubes');
      const from = [Math.min(...found.map((c) => c.from[0])), Math.min(...found.map((c) => c.from[1])), Math.min(...found.map((c) => c.from[2]))];
      const to = [Math.max(...found.map((c) => c.to[0])), Math.max(...found.map((c) => c.to[1])), Math.max(...found.map((c) => c.to[2]))];
      const merged = createCube({
        name: op.new_name || `${found[0].name}_merged`,
        bone: op.bone !== undefined ? op.bone : found[0].bone,
        from,
        to,
        origin: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2],
        box_uv: found[0].box_uv !== false,
      });
      const removeUuids = new Set(found.map((c) => c.uuid));
      project.cubes = project.cubes.filter((c) => !removeUuids.has(c.uuid));
      project.cubes.push(merged);
      return { merged: merged.name, removed: found.map((c) => c.name), cube: merged };
    }
    case 'rotate_face_uv': {
      const targetName = op.cube || op.target;
      const targets = op.uuid
        ? project.cubes.filter((c) => c.uuid === op.uuid)
        : project.cubes.filter((c) => targetName === '*' || targetName === 'all' || c.name === targetName);
      if (targets.length === 0) throw new Error(`Cube '${op.uuid || targetName}' not found`);
      const delta = Number(op.delta ?? op.angle ?? 90);
      if (!Number.isFinite(delta) || delta % 90 !== 0) throw new Error(`rotate_face_uv delta must be a multiple of 90 (got ${delta})`);
      const faces = op.face === 'all' ? FACE_NAMES : [op.face];
      for (const fn of faces) if (!FACE_NAMES.includes(fn)) throw new Error(`Invalid face '${fn}'`);
      for (const cube of targets) {
        if (cube.box_uv) bakeBoxUVIntoFaces(cube);
        if (!cube.faces) cube.faces = createDefaultFaces(getCubeSize(cube, false));
        for (const fn of faces) {
          if (!cube.faces[fn]) cube.faces[fn] = createDefaultFaces(getCubeSize(cube, false))[fn];
          const cur = Number(cube.faces[fn].rotation || 0);
          cube.faces[fn].rotation = (((cur + delta) % 360) + 360) % 360;
        }
      }
      return { updated: targets.length, faces, delta };
    }
    case 'flip_face_uv': {
      const targetName = op.cube || op.target;
      const targets = op.uuid
        ? project.cubes.filter((c) => c.uuid === op.uuid)
        : project.cubes.filter((c) => targetName === '*' || targetName === 'all' || c.name === targetName);
      if (targets.length === 0) throw new Error(`Cube '${op.uuid || targetName}' not found`);
      const axis = String(op.axis || 'u').toLowerCase();
      if (!['u', 'v', 'both', 'x', 'y'].includes(axis)) throw new Error(`Invalid flip axis '${axis}'`);
      const flipU = axis === 'u' || axis === 'x' || axis === 'both';
      const flipV = axis === 'v' || axis === 'y' || axis === 'both';
      const faces = op.face === 'all' ? FACE_NAMES : [op.face];
      for (const fn of faces) if (!FACE_NAMES.includes(fn)) throw new Error(`Invalid face '${fn}'`);
      for (const cube of targets) {
        if (cube.box_uv) bakeBoxUVIntoFaces(cube);
        if (!cube.faces) cube.faces = createDefaultFaces(getCubeSize(cube, false));
        for (const fn of faces) {
          if (!cube.faces[fn]) cube.faces[fn] = createDefaultFaces(getCubeSize(cube, false))[fn];
          const f = cube.faces[fn];
          const uvs = Array.isArray(f.uv) ? [...f.uv] : [0, 0];
          const sz = Array.isArray(f.uv_size) ? [...f.uv_size] : [1, 1];
          if (flipU) { uvs[0] += sz[0]; sz[0] = -sz[0]; }
          if (flipV) { uvs[1] += sz[1]; sz[1] = -sz[1]; }
          f.uv = uvs;
          f.uv_size = sz;
        }
      }
      return { updated: targets.length, faces, axis };
    }
    case 'apply_texture_preset':
    case 'paint_creature': {
      const baseTex = extractEmbeddedTexturePNG(project);
      const res = applyTexturePreset(project, {
        preset: op.preset,
        palette: op.palette,
        material: op.material,
        baseTexture: baseTex ? decodePNG(baseTex) : null,
      });
      attachEmbeddedTexturePNG(project, res.png, `${project.identifier || 'creature'}.png`);
      return { preset: res.preset, ops_applied: res.ops_applied, zones_painted: res.zones_painted, bytes: res.png.length };
    }
    case 'transform_model': {
      const scale = Number(op.scale ?? 1);
      const translate = Array.isArray(op.translate) ? op.translate.map(Number) : [0, 0, 0];
      const mapPt = (p) => [
        p[0] * scale + translate[0],
        p[1] * scale + translate[1],
        p[2] * scale + translate[2],
      ];
      for (const b of project.bones) {
        b.origin = mapPt(b.origin);
        if (b.inflate) b.inflate *= scale;
      }
      for (const c of project.cubes) {
        const nf = mapPt(c.from);
        const nt = mapPt(c.to);
        c.from = [Math.min(nf[0], nt[0]), Math.min(nf[1], nt[1]), Math.min(nf[2], nt[2])];
        c.to = [Math.max(nf[0], nt[0]), Math.max(nf[1], nt[1]), Math.max(nf[2], nt[2])];
        c.origin = mapPt(c.origin);
        if (c.inflate) c.inflate *= scale;
      }
      for (const l of project.locators) l.position = mapPt(l.position);
      for (const n of project.null_objects) n.position = mapPt(n.position);
      return { scaled: scale, translated: translate };
    }
    case 'add_locator': {
      const loc = createLocator(op);
      project.locators.push(loc);
      return loc;
    }
    case 'update_locator': {
      const loc = project.locators.find((l) => l.name === (op.target || op.name));
      if (!loc) throw new Error(`Locator '${op.target || op.name}' not found`);
      if (op.new_name) loc.name = String(op.new_name);
      if (op.bone !== undefined) loc.bone = op.bone;
      if (op.position) loc.position = op.position.map(Number);
      if (op.rotation) loc.rotation = op.rotation.map(Number);
      if (op.ignore_inherited_scale !== undefined) loc.ignore_inherited_scale = Boolean(op.ignore_inherited_scale);
      return loc;
    }
    case 'remove_locator': {
      const idx = project.locators.findIndex((l) => l.name === op.name);
      if (idx === -1) throw new Error(`Locator '${op.name}' not found`);
      project.locators.splice(idx, 1);
      return { removed: op.name };
    }
    case 'add_null': {
      const nul = createNullObject(op);
      project.null_objects.push(nul);
      return nul;
    }
    case 'remove_null': {
      const idx = project.null_objects.findIndex((n) => n.name === op.name);
      if (idx === -1) throw new Error(`Null object '${op.name}' not found`);
      project.null_objects.splice(idx, 1);
      return { removed: op.name };
    }
    case 'add_texture_mesh': {
      const tm = createTextureMesh(op);
      project.texture_meshes.push(tm);
      return tm;
    }
    case 'remove_texture_mesh': {
      const idx = project.texture_meshes.findIndex((t) => t.name === op.name || t.texture_name === (op.texture_name || op.texture));
      if (idx === -1) throw new Error(`Texture mesh '${op.name || op.texture_name || op.texture}' not found`);
      const [rem] = project.texture_meshes.splice(idx, 1);
      return { removed: rem.name || rem.texture_name };
    }
    case 'add_bounding_box': {
      const bb = createBoundingBox(op);
      project.bounding_boxes.push(bb);
      return bb;
    }
    case 'remove_bounding_box': {
      const idx = project.bounding_boxes.findIndex((b) => b.name === op.name);
      if (idx === -1) throw new Error(`Bounding box '${op.name}' not found`);
      project.bounding_boxes.splice(idx, 1);
      return { removed: op.name };
    }
    case 'set_display_transform': {
      if (!DISPLAY_SLOTS.includes(op.slot)) {
        throw new Error(`Invalid display slot '${op.slot}'. Valid: ${DISPLAY_SLOTS.join(', ')}`);
      }
      project.display_transforms[op.slot] = {
        translation: Array.isArray(op.translation) ? op.translation.map(Number) : [0, 0, 0],
        rotation: Array.isArray(op.rotation) ? op.rotation.map(Number) : [0, 0, 0],
        scale: Array.isArray(op.scale) ? op.scale.map(Number) : [1, 1, 1],
        ...(op.fit_to_frame !== undefined ? { fit_to_frame: Boolean(op.fit_to_frame) } : {}),
      };
      return project.display_transforms[op.slot];
    }
    case 'remove_display_transform': {
      delete project.display_transforms[op.slot];
      return { removed: op.slot };
    }
    case 'add_animation': {
      const anim = ensureAnimation(project, op.name || 'animation.model.idle');
      if (op.loop !== undefined) anim.loop = op.loop === true ? 'loop' : (op.loop === 'hold_on_last_frame' ? 'hold_on_last_frame' : (op.loop === 'loop' ? 'loop' : 'once'));
      if (op.length !== undefined) {
        anim.length = Number(op.length);
        anim.length_explicit = anim.length > 0;
      }
      if (op.start_delay !== undefined) anim.start_delay = op.start_delay;
      if (op.loop_delay !== undefined) anim.loop_delay = op.loop_delay;
      if (op.anim_time_update !== undefined) anim.anim_time_update = op.anim_time_update;
      if (op.blend_weight !== undefined) anim.blend_weight = op.blend_weight;
      if (op.override_previous_animation !== undefined || op.override !== undefined) {
        anim.override = Boolean(op.override_previous_animation ?? op.override);
      }
      return anim;
    }
    case 'remove_animation': {
      const rawName = String(op.name || op.animation || '');
      const fullName = rawName.startsWith('animation.') ? rawName : `animation.${rawName}`;
      const idx = (project.animations || []).findIndex((a) => a.name === rawName || a.name === fullName);
      if (idx === -1) throw new Error(`Animation '${rawName}' not found`);
      const [removedAnim] = project.animations.splice(idx, 1);
      return { removed: removedAnim.name };
    }
    case 'add_keyframe': {
      const anim = ensureAnimation(project, op.animation || op.name);
      const bone = op.bone;
      const channel = op.channel || 'rotation';
      if (!bone) throw new Error('add_keyframe requires `bone`');
      if (!['rotation', 'position', 'scale'].includes(channel)) {
        throw new Error(`Invalid animation channel '${channel}' (expected rotation|position|scale)`);
      }
      if (!anim.bones[bone]) anim.bones[bone] = { rotation_global: false, channels: {} };
      if (!anim.bones[bone].channels) anim.bones[bone].channels = {};
      if (!Array.isArray(anim.bones[bone].channels[channel])) anim.bones[bone].channels[channel] = [];
      const arr = anim.bones[bone].channels[channel];
      const time = Number(op.time ?? 0);
      const def = channel === 'scale' ? 1 : 0;
      const pre = normVec3Anim(op.pre ?? op.value, def);
      const post = normVec3Anim(op.post ?? op.value ?? op.pre, def);
      const kf = { time, pre, post, interpolation: op.interpolation || 'linear' };
      const existing = arr.findIndex((k) => Math.abs(k.time - time) < 1e-6);
      if (existing >= 0) arr[existing] = kf;
      else arr.push(kf);
      arr.sort((a, b) => a.time - b.time);
      if (time > anim.length) anim.length = time;
      return kf;
    }
    case 'remove_keyframe': {
      const rawName = String(op.animation || op.name || '');
      const fullName = rawName.startsWith('animation.') ? rawName : `animation.${rawName}`;
      const anim = (project.animations || []).find((a) => a.name === rawName || a.name === fullName);
      if (!anim) throw new Error(`Animation '${rawName}' not found`);
      const chArr = anim.bones[op.bone]?.channels?.[op.channel || 'rotation'];
      if (!Array.isArray(chArr)) return { removed: 0 };
      const before = chArr.length;
      anim.bones[op.bone].channels[op.channel || 'rotation'] = chArr.filter((k) => Math.abs(k.time - Number(op.time)) >= 1e-6);
      return { removed: before - anim.bones[op.bone].channels[op.channel || 'rotation'].length };
    }
    case 'add_effect_keyframe': {
      const anim = ensureAnimation(project, op.animation || op.name);
      const time = Number(op.time ?? 0);
      const tk = Number.isInteger(time) ? `${time}.0` : String(time);
      if (op.effect_type === 'sound') {
        if (!anim.sound_effects || Array.isArray(anim.sound_effects)) anim.sound_effects = {};
        if (!Array.isArray(anim.sound_effects[tk])) anim.sound_effects[tk] = anim.sound_effects[tk] ? [anim.sound_effects[tk]] : [];
        anim.sound_effects[tk].push({ effect: op.effect, ...(op.locator ? { locator: op.locator } : {}) });
      } else if (op.effect_type === 'particle') {
        if (!anim.particle_effects || Array.isArray(anim.particle_effects)) anim.particle_effects = {};
        if (!Array.isArray(anim.particle_effects[tk])) anim.particle_effects[tk] = anim.particle_effects[tk] ? [anim.particle_effects[tk]] : [];
        anim.particle_effects[tk].push({ effect: op.effect, ...(op.locator ? { locator: op.locator } : {}), ...(op.script ? { pre_effect_script: op.script } : {}) });
      } else {
        if (!anim.timeline) anim.timeline = {};
        if (!Array.isArray(anim.timeline[tk])) anim.timeline[tk] = anim.timeline[tk] ? [String(anim.timeline[tk])] : [];
        anim.timeline[tk].push(op.script || op.effect);
      }
      if (time > anim.length) anim.length = time;
      return { added: op.effect_type || 'timeline', time };
    }
    case 'add_animation_controller': {
      if (!project.animation_controllers) project.animation_controllers = [];
      const rawName = String(op.name || 'controller.animation.idle').trim();
      const ctrlName = rawName.startsWith('controller.animation.') ? rawName : `controller.animation.${rawName}`;
      let ctrl = project.animation_controllers.find((c) => c.name === ctrlName || c.name === rawName);
      if (!ctrl) {
        ctrl = { name: ctrlName, initial_state: op.initial_state || 'default', states: [] };
        project.animation_controllers.push(ctrl);
      } else if (op.initial_state) {
        ctrl.initial_state = op.initial_state;
      }
      return ctrl;
    }
    case 'add_controller_state': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      if (!Array.isArray(ctrl.states)) ctrl.states = [];
      const entry = {
        name: op.state,
        animations: Array.isArray(op.animations) ? structuredClone(op.animations) : [],
        transitions: Array.isArray(op.transitions) ? structuredClone(op.transitions) : [],
        on_entry: Array.isArray(op.on_entry) ? structuredClone(op.on_entry) : [],
        on_exit: Array.isArray(op.on_exit) ? structuredClone(op.on_exit) : [],
        sound_effects: Array.isArray(op.sound_effects) ? structuredClone(op.sound_effects) : [],
        particle_effects: Array.isArray(op.particle_effects) ? structuredClone(op.particle_effects) : [],
        blend_transition: typeof op.blend_transition === 'number' ? op.blend_transition : null,
        blend_via_shortest_path: typeof op.blend_via_shortest_path === 'boolean' ? op.blend_via_shortest_path : null,
        variables: op.variables && typeof op.variables === 'object' ? structuredClone(op.variables) : null,
      };
      const idx = ctrl.states.findIndex((s) => s.name === op.state);
      if (idx >= 0) ctrl.states[idx] = entry;
      else ctrl.states.push(entry);
      return entry;
    }
    case 'add_state_controller': {
      return buildMobStateController(project, op);
    }
    case 'update_animation': {
      const rawName = String(op.name || op.animation || '');
      const fullName = rawName.startsWith('animation.') ? rawName : `animation.${rawName}`;
      const anim = (project.animations || []).find((a) => a.name === rawName || a.name === fullName);
      if (!anim) throw new Error(`Animation '${rawName}' not found`);
      if (op.new_name) anim.name = String(op.new_name);
      if (op.loop !== undefined) {
        anim.loop = op.loop === true ? 'loop' : (op.loop === 'hold_on_last_frame' ? 'hold_on_last_frame' : (op.loop === 'loop' ? 'loop' : 'once'));
      }
      if (op.length !== undefined) {
        anim.length = Number(op.length);
        anim.length_explicit = anim.length > 0;
      }
      if (op.start_delay !== undefined) anim.start_delay = op.start_delay;
      if (op.loop_delay !== undefined) anim.loop_delay = op.loop_delay;
      if (op.anim_time_update !== undefined) anim.anim_time_update = op.anim_time_update;
      if (op.blend_weight !== undefined) anim.blend_weight = op.blend_weight;
      if (op.override_previous_animation !== undefined || op.override !== undefined) {
        anim.override = Boolean(op.override_previous_animation ?? op.override);
      }
      return anim;
    }
    case 'update_keyframe': {
      const rawName = String(op.animation || op.name || '');
      const fullName = rawName.startsWith('animation.') ? rawName : `animation.${rawName}`;
      const anim = (project.animations || []).find((a) => a.name === rawName || a.name === fullName);
      if (!anim) throw new Error(`Animation '${rawName}' not found`);
      const channel = op.channel || 'rotation';
      const arr = anim.bones[op.bone]?.channels?.[channel];
      if (!Array.isArray(arr)) throw new Error(`No keyframes on '${op.bone}.${channel}' in '${anim.name}'`);
      const targetTime = Number(op.time);
      const kf = arr.find((k) => Math.abs(k.time - targetTime) < 1e-6);
      if (!kf) throw new Error(`Keyframe at t=${targetTime} not found on '${op.bone}.${channel}'`);
      const def = channel === 'scale' ? 1 : 0;
      if (op.new_time !== undefined) kf.time = Number(op.new_time);
      if (op.value !== undefined) {
        kf.pre = normVec3Anim(op.value, def);
        kf.post = normVec3Anim(op.value, def);
      }
      if (op.pre !== undefined) kf.pre = normVec3Anim(op.pre, def);
      if (op.post !== undefined) kf.post = normVec3Anim(op.post, def);
      if (op.interpolation !== undefined) kf.interpolation = op.interpolation;
      arr.sort((a, b) => a.time - b.time);
      if (kf.time > anim.length) anim.length = kf.time;
      return kf;
    }
    case 'remove_animation_controller': {
      const rawName = String(op.name || op.controller || '');
      const fullName = rawName.startsWith('controller.animation.') ? rawName : `controller.animation.${rawName}`;
      const list = project.animation_controllers || [];
      const idx = list.findIndex((c) => c.name === rawName || c.name === fullName);
      if (idx === -1) throw new Error(`Animation controller '${rawName}' not found`);
      const [removed] = list.splice(idx, 1);
      return { removed: removed.name };
    }
    case 'remove_controller_state': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const idx = (ctrl.states || []).findIndex((s) => s.name === op.state);
      if (idx === -1) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      const [removed] = ctrl.states.splice(idx, 1);
      return { removed: removed.name, controller: ctrl.name };
    }
    case 'update_controller_state': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const state = (ctrl.states || []).find((s) => s.name === op.state);
      if (!state) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      if (op.new_name) state.name = String(op.new_name);
      if (Array.isArray(op.animations)) state.animations = structuredClone(op.animations);
      if (Array.isArray(op.transitions)) state.transitions = structuredClone(op.transitions);
      if (Array.isArray(op.on_entry)) state.on_entry = structuredClone(op.on_entry);
      if (Array.isArray(op.on_exit)) state.on_exit = structuredClone(op.on_exit);
      if (Array.isArray(op.sound_effects)) state.sound_effects = structuredClone(op.sound_effects);
      if (Array.isArray(op.particle_effects)) state.particle_effects = structuredClone(op.particle_effects);
      if (op.blend_transition !== undefined) state.blend_transition = typeof op.blend_transition === 'number' ? op.blend_transition : null;
      if (op.blend_via_shortest_path !== undefined) state.blend_via_shortest_path = typeof op.blend_via_shortest_path === 'boolean' ? op.blend_via_shortest_path : null;
      if (op.variables !== undefined) state.variables = op.variables && typeof op.variables === 'object' ? structuredClone(op.variables) : null;
      return state;
    }
    case 'add_transition': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const state = (ctrl.states || []).find((s) => s.name === op.state);
      if (!state) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      if (!Array.isArray(state.transitions)) state.transitions = [];
      const to = String(op.to || op.target || '');
      if (!to) throw new Error('add_transition requires `to` state name');
      const cond = String(op.condition ?? '1.0');
      const entry = { [to]: cond };
      state.transitions.push(entry);
      return { controller: ctrl.name, state: state.name, transition: entry };
    }
    case 'remove_transition': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const state = (ctrl.states || []).find((s) => s.name === op.state);
      if (!state) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      if (!Array.isArray(state.transitions)) return { removed: 0 };
      const before = state.transitions.length;
      if (typeof op.index === 'number') {
        state.transitions.splice(op.index, 1);
      } else {
        const to = String(op.to || op.target || '');
        state.transitions = state.transitions.filter((t) => !(t && typeof t === 'object' && Object.prototype.hasOwnProperty.call(t, to)));
      }
      return { removed: before - state.transitions.length };
    }
    case 'add_state_animation': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const state = (ctrl.states || []).find((s) => s.name === op.state);
      if (!state) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      if (!Array.isArray(state.animations)) state.animations = [];
      const animAlias = String(op.animation || op.name || '');
      if (!animAlias) throw new Error('add_state_animation requires `animation`');
      const entry = op.condition ? { [animAlias]: String(op.condition) } : animAlias;
      state.animations.push(entry);
      return { controller: ctrl.name, state: state.name, added: entry };
    }
    case 'remove_state_animation': {
      const ctrl = (project.animation_controllers || []).find((c) => c.name === op.controller);
      if (!ctrl) throw new Error(`Animation controller '${op.controller}' not found`);
      const state = (ctrl.states || []).find((s) => s.name === op.state);
      if (!state) throw new Error(`State '${op.state}' not found in '${op.controller}'`);
      if (!Array.isArray(state.animations)) return { removed: 0 };
      const target = String(op.animation || op.name || '');
      const before = state.animations.length;
      state.animations = state.animations.filter((a) => {
        if (typeof a === 'string') return a !== target;
        if (a && typeof a === 'object') return !Object.prototype.hasOwnProperty.call(a, target);
        return true;
      });
      return { removed: before - state.animations.length };
    }
    case 'pack_uv':
      return packUVAtlas(project, op);
    case 'stitch_textures': {
      const res = stitchTextures(project, op.sources, op);
      return {
        atlas_width: res.atlasWidth,
        atlas_height: res.atlasHeight,
        placements: res.placements,
      };
    }
    case 'optimize_faces': {
      const res = optimizeFaces(project, op);
      return { faces_disabled: res.faces_disabled, details: res.details };
    }
    case 'snap_to_grid': {
      const grid = Number(op.grid ?? 0.5);
      if (!(grid > 0) || !Number.isFinite(grid)) {
        throw new Error('grid must be a positive finite number');
      }
      const snapPositions = op.snap_positions !== false;
      const snapPivot = op.snap_pivot === true;
      const snapBones = op.snap_bones === true;
      const snapUv = op.snap_uv === true;
      const allowFlat = op.allow_flat === true;
      const snapVal = (v) => roundNum(Math.round(Number(v) / grid) * grid, 6);

      let snappedCubes = 0;
      let snappedBones = 0;
      let maxDelta = 0;
      let bumpedThicknessCount = 0;
      const notes = [];
      const trackDelta = (before, after) => {
        const d = Math.abs(after - before);
        if (d > maxDelta) maxDelta = d;
        return d > 1e-9;
      };

      for (const c of project.cubes || []) {
        let changed = false;
        if (snapPositions) {
          const f = [0, 1, 2].map((i) => snapVal(c.from[i]));
          const t = [0, 1, 2].map((i) => snapVal(c.to[i]));
          for (let i = 0; i < 3; i++) {
            if ((c.to[i] - c.from[i]) > 1e-6 && (t[i] - f[i]) <= 1e-6 && !allowFlat) {
              t[i] = roundNum(f[i] + grid, 6);
              bumpedThicknessCount++;
              notes.push(`Cube '${c.name}' axis ${['x', 'y', 'z'][i]} bumped to thickness ${grid}`);
            }
            if (trackDelta(c.from[i], f[i])) changed = true;
            if (trackDelta(c.to[i], t[i])) changed = true;
          }
          c.from = f;
          c.to = t;
        }
        if (snapPivot && Array.isArray(c.origin)) {
          const o = [0, 1, 2].map((i) => snapVal(c.origin[i]));
          for (let i = 0; i < 3; i++) if (trackDelta(c.origin[i], o[i])) changed = true;
          c.origin = o;
        }
        if (snapUv) {
          if (c.box_uv && Array.isArray(c.uv_offset)) {
            const uvo = c.uv_offset.map(snapVal);
            if (trackDelta(c.uv_offset[0], uvo[0]) || trackDelta(c.uv_offset[1], uvo[1])) changed = true;
            c.uv_offset = uvo;
          } else if (c.faces) {
            for (const fObj of Object.values(c.faces)) {
              if (fObj && Array.isArray(fObj.uv)) {
                const nuv = fObj.uv.map(snapVal);
                if (trackDelta(fObj.uv[0], nuv[0]) || trackDelta(fObj.uv[1], nuv[1])) changed = true;
                fObj.uv = nuv;
              }
            }
          }
        }
        if (changed) snappedCubes++;
      }

      if (snapBones) {
        for (const b of project.bones || []) {
          if (!Array.isArray(b.origin)) continue;
          const o = [0, 1, 2].map((i) => snapVal(b.origin[i]));
          let changed = false;
          for (let i = 0; i < 3; i++) if (trackDelta(b.origin[i], o[i])) changed = true;
          if (changed) {
            b.origin = o;
            snappedBones++;
          }
        }
      }

      return {
        snapped_cubes: snappedCubes,
        snapped_bones: snappedBones,
        max_delta: roundNum(maxDelta, 6),
        bumped_thickness_count: bumpedThicknessCount,
        notes,
      };
    }
    case 'rename_bones': {
      const renames = op.renames;
      if (!renames || typeof renames !== 'object' || Array.isArray(renames)) {
        throw new Error('rename_bones: renames must be a plain object mapping oldName -> newName');
      }
      const bones = project.bones || [];
      const existingLower = new Set(bones.map((b) => b.name.toLowerCase()));
      for (const k of Object.keys(renames)) {
        if (!existingLower.has(k.toLowerCase())) {
          throw new Error(`rename_bones: no bone named '${k}'`);
        }
      }
      const finalNameByLowerOld = new Map();
      for (const b of bones) {
        const oldL = b.name.toLowerCase();
        let entryKey = Object.prototype.hasOwnProperty.call(renames, b.name) ? b.name : null;
        if (entryKey === null) {
          entryKey = Object.keys(renames).find((k) => k.toLowerCase() === oldL) ?? null;
        }
        if (entryKey !== null) {
          const target = String(renames[entryKey]);
          if (!target || !/^[\w.-]+$/.test(target)) {
            throw new Error(`Invalid bone name '${target}'`);
          }
          finalNameByLowerOld.set(oldL, target);
        } else {
          finalNameByLowerOld.set(oldL, b.name);
        }
      }
      const finalNames = bones.map((b) => finalNameByLowerOld.get(b.name.toLowerCase()));
      if (new Set(finalNames.map((n) => n.toLowerCase())).size !== finalNames.length) {
        const counts = new Map();
        for (const n of finalNames) counts.set(n.toLowerCase(), (counts.get(n.toLowerCase()) || 0) + 1);
        const dupes = [...new Set(finalNames.filter((n) => counts.get(n.toLowerCase()) > 1))];
        throw new Error(`rename_bones: final bone name collision: ${dupes.join(', ')}`);
      }

      const renamedMap = new Map();
      const bonePairs = bones.map((b) => {
        const fn = finalNameByLowerOld.get(b.name.toLowerCase());
        if (fn !== b.name) renamedMap.set(b.name.toLowerCase(), fn);
        return [b, b.name, fn];
      });

      // Loop 1: remap string references while bone.name still holds originals
      for (const b of bones) {
        if (b.parent && renamedMap.has(String(b.parent).toLowerCase())) {
          b.parent = renamedMap.get(String(b.parent).toLowerCase());
        }
      }
      for (const list of [project.cubes, project.locators, project.null_objects, project.texture_meshes]) {
        for (const it of list || []) {
          if (it.bone && renamedMap.has(String(it.bone).toLowerCase())) {
            it.bone = renamedMap.get(String(it.bone).toLowerCase());
          }
        }
      }
      for (const anim of project.animations || []) {
        const nb = {};
        for (const [k, v] of Object.entries(anim.bones || {})) {
          const nk = renamedMap.has(k.toLowerCase()) ? renamedMap.get(k.toLowerCase()) : k;
          nb[nk] = v;
        }
        anim.bones = nb;
      }

      // Loop 2: assign final bone names
      for (const [b, , fn] of bonePairs) b.name = fn;

      return {
        renamed_bones: renamedMap.size,
        mapping: Object.fromEntries(
          bonePairs.filter(([, orig, fn]) => fn !== orig).map(([, orig, fn]) => [orig, fn]),
        ),
      };
    }
    case 'bake_animation': {
      if (typeof op.animation !== 'string' || op.animation.length === 0) {
        throw new Error('bake_animation requires non-empty animation name string');
      }
      const list = project.animations || [];
      const srcA = resolveAnimationByName(list, op.animation);
      if (!srcA) {
        throw new Error(`bake_animation: animation '${op.animation}' not found`);
      }
      const outName = op.name
        ? (String(op.name).startsWith('animation.') ? String(op.name) : `animation.${op.name}`)
        : `${srcA.name}.baked`;
      const existingIdx = list.findIndex((a) => a.name === outName);
      if (existingIdx >= 0 && op.replace !== true) {
        throw new Error(`bake_animation: animation '${outName}' already exists (pass replace: true to overwrite)`);
      }
      const ikHook = op.ik ? bakeTwoBoneIK(project, op.ik).poseAtTime : undefined;
      const res = bakeAnimation(project, {
        animation: srcA,
        name: outName,
        fps: op.fps,
        length: op.length,
        loop: op.loop,
        override: op.override,
        keep_effects: op.keep_effects,
        anim_time_update: op.anim_time_update,
        blend_weight: op.blend_weight,
        poseAtTime: ikHook,
      });
      if (existingIdx >= 0) list[existingIdx] = res.animation;
      else list.push(res.animation);
      return {
        name: res.animation.name,
        length: res.animation.length,
        baked_keys: res.baked_keys,
        bones_baked: res.bones_baked,
      };
    }
    case 'apply_easing': {
      const anim = resolveAnimationByName(project.animations || [], op.animation);
      if (!anim) {
        throw new Error(`Animation '${op.animation}' not found`);
      }
      const easingFn = getEasing(String(op.easing || 'linear'));
      const fps = Math.max(1, Math.min(1000, Number(op.fps ?? 20)));
      const includeSteps = op.include_steps === true;
      const tStart = op.start_time !== undefined ? Number(op.start_time) : 0;
      const tEnd = op.end_time !== undefined ? Number(op.end_time) : Number(anim.length || 0);
      const targetBones = op.bone ? [op.bone] : Object.keys(anim.bones || {});
      const targetChannels = op.channel ? [op.channel] : ['rotation', 'position', 'scale'];
      const DEFAULTS = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

      // Precompute endpoint poses chronologically so Molang `this` state remains ordered
      const allTimes = new Set();
      for (const bn of targetBones) {
        for (const ch of targetChannels) {
          for (const kf of anim.bones?.[bn]?.channels?.[ch] || []) allTimes.add(kf.time);
        }
      }
      const sortedTimes = [...allTimes].sort((a, b) => a - b);
      const poseCache = new Map();
      for (const tv of sortedTimes) {
        poseCache.set(tv, sampleAnimationPose(anim, tv, op.env || {}).pose || {});
      }

      let keysInserted = 0;
      for (const bn of targetBones) {
        const boneEntry = anim.bones?.[bn];
        if (!boneEntry?.channels) continue;
        for (const ch of targetChannels) {
          const kfs = boneEntry.channels[ch];
          if (!Array.isArray(kfs) || kfs.length < 2) continue;
          kfs.sort((a, b) => a.time - b.time);
          const additions = [];
          for (let i = 0; i < kfs.length - 1; i++) {
            const k1 = kfs[i];
            const k2 = kfs[i + 1];
            const span = k2.time - k1.time;
            if (span <= 1e-6) continue;
            if (k2.time < tStart - 1e-6 || k1.time > tEnd + 1e-6) continue;
            if (k1.interpolation === 'step' && !includeSteps) continue;

            const aVec = poseCache.get(k1.time)?.[bn]?.[ch] || DEFAULTS[ch];
            const bVec = poseCache.get(k2.time)?.[bn]?.[ch] || DEFAULTS[ch];
            const steps = Math.max(2, Math.round(span * fps));
            k1.interpolation = 'linear';
            k2.interpolation = 'linear';
            for (let k = 1; k < steps; k++) {
              const u = k / steps;
              const tk = roundNum(k1.time + span * u, 6);
              const vec = easeVectorAt(aVec, bVec, easingFn(u)).map((n) => roundNum(n, 5));
              additions.push({ time: tk, pre: vec.slice(), post: vec.slice(), interpolation: 'linear' });
              keysInserted++;
            }
          }
          if (additions.length > 0) {
            boneEntry.channels[ch] = [...kfs, ...additions].sort((a, b) => a.time - b.time);
          }
        }
      }
      return { animation: anim.name, easing: String(op.easing || 'linear'), keys_inserted: keysInserted };
    }
    case 'extract_root_motion': {
      const anim = resolveAnimationByName(project.animations, op.animation);
      if (!anim) throw new Error(`extract_root_motion: animation '${op.animation}' not found`);
      const rootBone = op.root_bone || op.rootBone || 'root';
      const driverBone = op.driver_bone || op.driverBone || 'body';
      const rm = extractRootMotion(project, { animation: anim, rootBone, driverBone, env: op.env || {} });
      const baked = bakeAnimation(project, {
        animation: anim,
        name: op.name || anim.name,
        fps: op.fps ?? 20,
        length: op.length ?? anim.length,
        loop: op.loop ?? anim.loop,
        keep_effects: op.keep_effects !== false,
        poseAtTime: rm.poseAtTime,
      });
      if (op.replace === false) {
        project.animations.push(baked.animation);
      } else {
        const idx = project.animations.indexOf(anim);
        if (idx >= 0) project.animations[idx] = baked.animation;
      }
      return {
        animation: baked.animation.name,
        root_bone: rootBone,
        driver_bone: driverBone,
        baked_keys: baked.baked_keys,
        bones_baked: baked.bones_baked,
        warnings: rm.warnings,
      };
    }
    case 'set_meta': {
      if (op.identifier) project.identifier = String(op.identifier).replace(/^geometry\./, '');
      if (op.texture_width) project.texture_width = Number(op.texture_width);
      if (op.texture_height) project.texture_height = Number(op.texture_height);
      if (op.format) project.format = op.format;
      if (op.is_attachable !== undefined) project.is_attachable = Boolean(op.is_attachable);
      if (op.visible_box) project.visible_box = op.visible_box.map(Number);
      if (op.box_uv !== undefined) project.box_uv = Boolean(op.box_uv);
      return { identifier: project.identifier, format: project.format };
    }
      default:
        throw new Error(`Unknown operation type '${op.type || op.op}'`);
  }
}

export function applyAnimationOp(animations, op) {
  const tmp = createProject({ identifier: 'anim_container' });
  tmp.animations = structuredClone(animations || []);
  const res = applyProjectOp(tmp, op);
  return { animations: tmp.animations, result: res };
}

export function applyControllerOp(controllers, op) {
  const tmp = createProject({ identifier: 'ctrl_container' });
  tmp.animation_controllers = structuredClone(controllers || []);
  const res = applyProjectOp(tmp, op);
  return { animation_controllers: tmp.animation_controllers, result: res };
}

export function serializeProjectForPath(project, filePath = '', existingJson = null) {
  if (typeof filePath === 'string' && filePath.toLowerCase().endsWith('.bbmodel')) {
    return compileBBModel(project);
  }
  if (project.format === 'bedrock_old') {
    const compiled = compileLegacyBedrockGeometry(project);
    if (existingJson && isLegacyBedrockGeo(existingJson)) {
      const merged = structuredClone(existingJson);
      const geoKey = `geometry.${project.identifier}`;
      if (compiled[geoKey]) merged[geoKey] = compiled[geoKey];
      return merged;
    }
    return compiled;
  }
  if (existingJson && Array.isArray(existingJson['minecraft:geometry']) && existingJson['minecraft:geometry'].length > 1) {
    return mergeIntoBedrockFile(existingJson, project);
  }
  return compileBedrockGeometry(project);
}

/**
 * Produce a loadable Minecraft Bedrock Resource Pack folder map { [relativePath]: string | Buffer }
 * ready to be written into a jailed workspace directory. Never mutates caller `project`.
 */
export function buildBedrockPackArtifacts(project, opts = {}) {
  const workProj = cloneProject(project);
  const id = String(opts.name || workProj.identifier || 'model').replace(/[^a-zA-Z0-9._-]/g, '_');
  const geoId = `geometry.${String(workProj.identifier || id).replace(/^geometry\./, '')}`;
  const artifacts = {};
  let texPng = opts.texturePng
    ? (Buffer.isBuffer(opts.texturePng) ? opts.texturePng : Buffer.from(opts.texturePng))
    : extractEmbeddedTexturePNG(workProj);
  if (!texPng && opts.includeAssets && (workProj.cubes || []).length > 0) {
    texPng = generateTemplateTexture(workProj, { scale: 1, background: true }).png;
  }

  if (texPng) {
    attachEmbeddedTexturePNG(workProj, texPng, `${id}.png`);
  }

  // Real Bedrock RP manifest.json (format_version 2, type: resources, min_engine_version)
  const headerUuid = opts.headerUuid || randomUUID();
  const manifest = {
    format_version: 2,
    header: {
      name: opts.packName || `${workProj.name || id} Resource Pack`,
      description: opts.description || `Generated by bedrock-bb for ${geoId}`,
      uuid: headerUuid,
      version: [1, 0, 0],
      min_engine_version: [1, 20, 0],
    },
    modules: [
      {
        type: 'resources',
        uuid: opts.moduleUuid || randomUUID(),
        version: [1, 0, 0],
      },
    ],
  };
  artifacts['manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';

  artifacts[`source/${id}.bbmodel`] = JSON.stringify(compileBBModel(workProj), null, 2) + '\n';
  artifacts[`models/entity/${id}.geo.json`] = JSON.stringify(compileBedrockGeometry(workProj), null, 2) + '\n';
  if (texPng) {
    artifacts[`textures/entity/${id}.png`] = texPng;
  }

  const animMap = {};
  let compiledAnims = null;
  if ((workProj.animations || []).length > 0) {
    compiledAnims = compileBedrockAnimations(workProj.animations);
    artifacts[`animations/${id}.animation.json`] = JSON.stringify(compiledAnims, null, 2) + '\n';
    for (const fullAnimKey of Object.keys(compiledAnims.animations || {})) {
      const parts = fullAnimKey.split('.');
      const shortKey = parts[parts.length - 1] || fullAnimKey;
      animMap[shortKey] = fullAnimKey;
    }
  }
  if ((workProj.animation_controllers || []).length > 0) {
    const compiledCtrls = compileAnimationControllers(workProj.animation_controllers);
    artifacts[`animation_controllers/${id}.animation_controller.json`] = JSON.stringify(compiledCtrls, null, 2) + '\n';
    for (const fullCtrlKey of Object.keys(compiledCtrls.animation_controllers || {})) {
      const parts = fullCtrlKey.split('.');
      const shortKey = `ctrl_${parts[parts.length - 1] || fullCtrlKey}`;
      animMap[shortKey] = fullCtrlKey;
    }
  }

  const rcName = opts.renderController?.controllerName || `controller.render.${id}`;
  artifacts[`render_controllers/${id}.render_controllers.json`] = JSON.stringify(
    buildRenderControllerJSON({ name: id, controllerName: rcName, ...(opts.renderController || {}) }),
    null,
    2,
  ) + '\n';

  const namespaceId = opts.entityIdentifier || `custom:${id}`;
  const bpBundle = opts.includeBehaviorPack
    ? buildBehaviorPackArtifacts(workProj, {
        name: id,
        entityIdentifier: namespaceId,
        resourcePackUuid: headerUuid,
        health: opts.health,
        movementSpeed: opts.movementSpeed,
        spawnEggBase: opts.spawnEggBase,
        spawnEggOverlay: opts.spawnEggOverlay,
        families: opts.families,
        populationControl: opts.populationControl,
        description: opts.description,
        archetype: opts.archetype,
        movement: opts.movement,
        behavior: opts.behavior,
        spawnRules: opts.spawnRules,
        lootTable: opts.lootTable,
        includeTestFunction: opts.includeTestFunction,
        minEngineVersion: opts.minEngineVersion,
      })
    : null;

  // Optional complete RP assets (request-only sounds/particles; zero placeholders by default)
  const assetCfg = opts.includeAssets
    ? (typeof opts.rpAssets === 'object' && opts.rpAssets
      ? opts.rpAssets
      : { sounds: false, particles: [], placeholder_sounds: false, placeholder_particles: false, materials: true, lang: true, icon: true, spawnEggTexture: true })
    : null;
  const particleAliases = {};
  const soundAliases = {};
  const placeholderAssets = new Set();
  const wsRoot = opts.workspaceRoot || process.cwd();
  const readAssetFile = (filePath, kind) => {
    try {
      const full = resolveJailedPath(wsRoot, String(filePath), { mustBeFile: true });
      return { full, buffer: readFileSync(full) };
    } catch (e) {
      const err = new Error(`${kind} file not found or inaccessible: '${filePath}' (${e.message})`);
      err.code = kind === 'sound' ? 'missing_sound_file' : 'missing_particle_file';
      err.fix = `Provide an existing workspace-relative path for ${kind} '${filePath}'.`;
      err.statusCode = 400;
      throw err;
    }
  };
  let eggTextureInfo = null;
  if (assetCfg) {
    const soundsSetting = assetCfg.sounds;
    const allowPlaceholderSounds = assetCfg.placeholder_sounds === true || assetCfg.placeholderWav === true;
    const allowPlaceholderParticles = assetCfg.placeholder_particles === true;

    if (Array.isArray(soundsSetting) && soundsSetting.length > 0) {
      // User-supplied audio list: copy verbatim, validate headers, never generate placeholders
      const userFiles = soundsSetting.map((entry) => {
        if (!entry || typeof entry !== 'object' || !entry.event) {
          const err = new Error('Each entry in rpAssets.sounds must be { event, file } (or { event, fileName, buffer }).');
          err.code = 'invalid_sound_entry';
          err.fix = 'Pass [{ "event": "ambient", "file": "audio/ambient.wav" }].';
          err.statusCode = 400;
          throw err;
        }
        if (entry.buffer) {
          return { event: entry.event, fileName: entry.fileName || entry.file || `${entry.event}.wav`, buffer: entry.buffer };
        }
        if (!entry.file) {
          const err = new Error(`Sound event '${entry.event}' is missing 'file'.`);
          err.code = 'missing_sound_file';
          err.fix = `Supply a workspace audio path for event '${entry.event}'.`;
          err.statusCode = 400;
          throw err;
        }
        const loaded = readAssetFile(entry.file, 'sound');
        return { event: entry.event, fileName: entry.file, buffer: loaded.buffer };
      });
      const snd = buildSoundAssets({
        name: id,
        entityIdentifier: namespaceId,
        userFiles,
        placeholders: false,
      });
      Object.assign(artifacts, snd.files);
      for (const ev of Object.keys(snd.soundEvents)) {
        soundAliases[ev] = snd.soundEvents[ev].sound;
      }
    } else if (soundsSetting === 'definitions' || soundsSetting === true || (allowPlaceholderSounds && soundsSetting !== 'none')) {
      // Definitions mode (legacy `sounds: true` redefined to definitions-only unless placeholder_sounds: true is explicit)
      const snd = buildSoundAssets({
        name: id,
        entityIdentifier: namespaceId,
        events: Array.isArray(assetCfg.soundEvents) ? assetCfg.soundEvents : undefined,
        placeholders: allowPlaceholderSounds,
        audiblePlaceholders: Boolean(assetCfg.audiblePlaceholders),
      });
      Object.assign(artifacts, snd.files);
      for (const ev of Object.keys(snd.soundEvents)) {
        soundAliases[ev] = snd.soundEvents[ev].sound;
      }
      if (snd.placeholderEvents.length > 0) placeholderAssets.add('sounds');
    }

    const pList = Array.isArray(assetCfg.particles) ? assetCfg.particles : [];
    for (const pSpec of pList) {
      const pObj = typeof pSpec === 'string' ? { effect: pSpec } : (pSpec || {});
      if (pObj.file || pObj.particleBuffer || pObj.particleJson) {
        // Custom verbatim `.particle.json` copy (no generated sprite)
        const pBuf = pObj.particleBuffer
          ? pObj.particleBuffer
          : (pObj.particleJson ? Buffer.from(typeof pObj.particleJson === 'string' ? pObj.particleJson : JSON.stringify(pObj.particleJson, null, 2) + '\n') : readAssetFile(pObj.file, 'particle').buffer);
        const texBuf = pObj.textureBuffer
          ? pObj.textureBuffer
          : (pObj.texture ? readAssetFile(pObj.texture, 'particle_texture').buffer : null);
        const pAsset = buildCustomParticleAsset({
          name: id,
          effect: pObj.effect,
          fileName: pObj.file,
          particleBuffer: pBuf,
          textureBuffer: texBuf,
        });
        Object.assign(artifacts, pAsset.files);
        particleAliases[pObj.alias || pObj.effect || pAsset.effect] = pAsset.identifier;
      } else {
        // Spec form: require user texture unless placeholder_particles: true is explicitly set
        const texBuf = pObj.textureBuffer
          ? pObj.textureBuffer
          : (pObj.texture ? readAssetFile(pObj.texture, 'particle_texture').buffer : null);
        if (!texBuf && !allowPlaceholderParticles) {
          const effName = pObj.effect || 'sparkle';
          const err = new Error(`Particle spec '${effName}' has no texture file and placeholder_particles is false.`);
          err.code = 'particle_texture_required';
          err.fix = `Supply "texture": "<workspace.png>" on particle '${effName}', or explicitly set placeholder_particles: true (CLI: --allow-placeholder-particles).`;
          err.statusCode = 400;
          throw err;
        }
        const pAsset = buildParticleAsset({ name: id, ...pObj, ...(texBuf ? { textureBuffer: texBuf } : {}) });
        Object.assign(artifacts, pAsset.files);
        if (pAsset.generatedSprite) placeholderAssets.add('particles');
        particleAliases[pObj.alias || pObj.effect || 'sparkle'] = pAsset.identifier;
      }
    }
    if (opts.metaOut && typeof opts.metaOut === 'object') {
      opts.metaOut.placeholder_assets = [...placeholderAssets];
    }
    if (assetCfg.materials) {
      const mat = buildCustomMaterials({
        name: id,
        materials: Array.isArray(assetCfg.materials) ? assetCfg.materials : undefined,
      });
      Object.assign(artifacts, mat.files);
    }
    if (assetCfg.lang !== false) {
      const lang = buildLangAssets({
        name: id,
        entityIdentifier: namespaceId,
        displayName: opts.displayName || workProj.name || undefined,
      });
      Object.assign(artifacts, lang.files);
    }
    if (assetCfg.spawnEggTexture !== false && bpBundle) {
      eggTextureInfo = buildSpawnEggItemAsset({
        name: id,
        packName: opts.packName || id,
        baseColor: bpBundle.spawnEgg.base_color,
        overlayColor: bpBundle.spawnEgg.overlay_color,
      });
      Object.assign(artifacts, eggTextureInfo.files);
    }
    if (assetCfg.icon !== false) {
      artifacts['pack_icon.png'] = buildPackIconPNG(workProj, { texturePng: texPng, size: 64 });
    }
  }

  const ceOpts = opts.clientEntity || {};
  const mergedMaterials = { default: 'entity_alphatest', ...(ceOpts.materials || {}) };
  const mergedTextures = { default: `textures/entity/${id}`, ...(ceOpts.textures || {}) };
  const mergedGeometry = { default: geoId, ...(ceOpts.geometry || {}) };
  const mergedAnims = { ...animMap, ...(ceOpts.animations || {}) };
  const mergedParticles = { ...particleAliases, ...(ceOpts.particle_effects || {}) };
  const mergedSounds = { ...soundAliases, ...(ceOpts.sound_effects || {}) };
  const spawnEgg = ceOpts.spawn_egg
    ? ceOpts.spawn_egg
    : (eggTextureInfo
        ? { texture: eggTextureInfo.textureKey, texture_index: 0 }
        : (bpBundle ? bpBundle.spawnEgg : undefined));

  if (workProj.is_attachable) {
    artifacts[`attachables/${id}.attachable.json`] = JSON.stringify(buildAttachableJSON({
      name: id,
      entityIdentifier: namespaceId,
      materials: mergedMaterials,
      textures: mergedTextures,
      geometry: mergedGeometry,
      renderControllers: ceOpts.render_controllers || [rcName],
      scripts: ceOpts.scripts,
      animations: Object.keys(mergedAnims).length > 0 ? mergedAnims : undefined,
    }), null, 2) + '\n';
  } else {
    artifacts[`entity/${id}.entity.json`] = JSON.stringify(buildClientEntityJSON({
      name: id,
      identifier: namespaceId,
      materials: mergedMaterials,
      textures: mergedTextures,
      geometry: mergedGeometry,
      render_controllers: ceOpts.render_controllers || [rcName],
      animations: Object.keys(mergedAnims).length > 0 ? mergedAnims : undefined,
      scripts: ceOpts.scripts,
      particle_effects: Object.keys(mergedParticles).length > 0 ? mergedParticles : undefined,
      sound_effects: Object.keys(mergedSounds).length > 0 ? mergedSounds : undefined,
      enable_attachables: ceOpts.enable_attachables,
      spawn_egg: spawnEgg,
    }), null, 2) + '\n';
  }
  if (bpBundle) {
    for (const [rel, content] of Object.entries(bpBundle.files)) {
      artifacts[`behavior_pack/${rel}`] = content;
    }
  }

  const runtimeOnly = Boolean(opts.runtimeOnly);
  if (runtimeOnly) {
    delete artifacts[`source/${id}.bbmodel`];
  }
  if (!runtimeOnly && opts.includeExports !== false) {
    artifacts[`exports/${id}.gltf`] = JSON.stringify(exportGLTF(workProj, { texturePng: texPng }), null, 2) + '\n';
    if (texPng) {
      artifacts[`exports/${id}.obj`] = exportOBJ(workProj, { mtlName: `${id}.mtl` });
      artifacts[`exports/${id}.mtl`] = generateMTL(`${workProj.identifier || id}_mat`, `../textures/entity/${id}.png`);
    } else {
      artifacts[`exports/${id}.obj`] = exportOBJ(workProj);
    }
    artifacts[`exports/${id}.stl`] = exportSTL(workProj);
  }
  if (!runtimeOnly && opts.includeTurnaround !== false) {
    const viewList = Array.isArray(opts.views) && opts.views.length > 0 ? opts.views : ['iso', 'front', 'right', 'back'];
    const sheet = renderContactSheetPNG(workProj, {
      cellWidth: Number(opts.cellSize ?? 256),
      cellHeight: Number(opts.cellSize ?? 256),
      frames: viewList.map((v) => ({ view: v })),
      mode: texPng ? 'textured' : 'shaded',
      texture: texPng ? decodePNG(texPng) : null,
      showLocators: Boolean(opts.showLocators),
      locatorsXray: Boolean(opts.locatorsXray),
    });
    artifacts[`previews/${id}_turnaround.png`] = sheet.png;
  }
  return artifacts;
}

/**
 * Deterministic structural diff between two Bedrock Projects.
 */
export function diffProjects(a, b) {
  const boneA = new Set(a.bones.map((x) => x.name));
  const boneB = new Set(b.bones.map((x) => x.name));
  const addedBones = [...boneB].filter((n) => !boneA.has(n));
  const removedBones = [...boneA].filter((n) => !boneB.has(n));

  const modifiedBones = [];
  for (const ba of a.bones) {
    const bb = b.bones.find((x) => x.name === ba.name);
    if (!bb) continue;
    const changes = {};
    for (const key of ['parent', 'origin', 'rotation', 'binding', 'mirror_uv', 'reset', 'material']) {
      if (JSON.stringify(ba[key]) !== JSON.stringify(bb[key])) {
        changes[key] = { from: ba[key], to: bb[key] };
      }
    }
    if (Object.keys(changes).length > 0) {
      modifiedBones.push({ name: ba.name, changes });
    }
  }

  return {
    identifier_changed: a.identifier !== b.identifier ? { from: a.identifier, to: b.identifier } : null,
    texture_size_changed: (a.texture_width !== b.texture_width || a.texture_height !== b.texture_height)
      ? { from: [a.texture_width, a.texture_height], to: [b.texture_width, b.texture_height] }
      : null,
    cube_count_delta: b.cubes.length - a.cubes.length,
    locator_count_delta: b.locators.length - a.locators.length,
    added_bones: addedBones,
    removed_bones: removedBones,
    modified_bones: modifiedBones,
    equal: a.identifier === b.identifier
      && a.texture_width === b.texture_width
      && a.texture_height === b.texture_height
      && a.cubes.length === b.cubes.length
      && a.locators.length === b.locators.length
      && addedBones.length === 0
      && removedBones.length === 0
      && modifiedBones.length === 0
      && JSON.stringify(compileBedrockGeometry(a)) === JSON.stringify(compileBedrockGeometry(b)),
  };
}

/**
 * Bounded Undo/Redo history manager for stateful headless modeling sessions.
 */
export class ProjectHistory {
  constructor(initialProject, maxStates = 64) {
    this.states = [cloneProject(initialProject)];
    this.cursor = 0;
    this.maxStates = maxStates;
  }

  current() {
    return cloneProject(this.states[this.cursor]);
  }

  push(project) {
    this.states = this.states.slice(0, this.cursor + 1);
    this.states.push(cloneProject(project));
    if (this.states.length > this.maxStates) {
      this.states.shift();
    }
    this.cursor = this.states.length - 1;
  }

  undo() {
    if (this.cursor <= 0) return null;
    this.cursor--;
    return this.current();
  }

  redo() {
    if (this.cursor >= this.states.length - 1) return null;
    this.cursor++;
    return this.current();
  }
}

export {
  compileBedrockGeometry,
  compileLegacyBedrockGeometry,
  compileBedrockAnimations,
  compileAnimationControllers,
  compileBBModel,
  extractEmbeddedTexturePNG,
  attachEmbeddedTexturePNG,
};
