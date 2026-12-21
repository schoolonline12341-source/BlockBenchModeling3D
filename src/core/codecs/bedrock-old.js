/**
 * Legacy Minecraft Bedrock geometry codec (format_version 1.8.0 / 1.10.0, top-level `geometry.*` keys).
 */

import { flipPivotX, flipRotXY, roundNum, v3AllEqual, v3Round } from '../math.js';
import { calculateVisibleBox, createBone, createCube, createLocator, createNullObject, createProject, getCubeSize } from '../model.js';

export function isLegacyBedrockGeo(json) {
  if (!json || typeof json !== 'object') return false;
  if (Array.isArray(json['minecraft:geometry'])) return false;
  if (json.animations || json.animation_controllers || json['minecraft:voxel_shape']) return false;
  return Object.keys(json).some((k) => k.startsWith('geometry.'));
}

export function parseLegacyBedrockGeometry(json, opts = {}) {
  if (!isLegacyBedrockGeo(json)) {
    throw new Error('Input is not a legacy Bedrock geometry file (expected geometry.<name> keys)');
  }
  const keys = Object.keys(json).filter((k) => k.startsWith('geometry.'));
  if (keys.length === 0) {
    throw new Error('No geometry.<name> entry found');
  }
  let chosenKey = keys[0];
  if (opts.identifier) {
    chosenKey = keys.find((k) => k === opts.identifier || k === `geometry.${opts.identifier}`);
    if (!chosenKey) {
      throw new Error(`Legacy geometry '${opts.identifier}' not found`);
    }
  } else if (typeof opts.index === 'number') {
    if (opts.index < 0 || opts.index >= keys.length) {
      throw new Error(`Legacy geometry index ${opts.index} out of bounds (0..${keys.length - 1})`);
    }
    chosenKey = keys[opts.index];
  }

  const geo = json[chosenKey];
  const identifier = chosenKey.replace(/^geometry\./, '');
  const visibleBox = [0, 0, 0];
  if (typeof geo.visible_bounds_width === 'number' && typeof geo.visible_bounds_height === 'number') {
    visibleBox[0] = geo.visible_bounds_width;
    visibleBox[1] = geo.visible_bounds_height;
    if (Array.isArray(geo.visible_bounds_offset) && typeof geo.visible_bounds_offset[1] === 'number') {
      visibleBox[2] = geo.visible_bounds_offset[1];
    }
  }

  const project = createProject({
    format: 'bedrock_old',
    identifier,
    name: identifier,
    texture_width: typeof geo.texturewidth === 'number' ? geo.texturewidth : 64,
    texture_height: typeof geo.textureheight === 'number' ? geo.textureheight : 64,
    visible_box: visibleBox,
    box_uv: true,
    source_format_version: json.format_version || '1.8.0',
  });

  for (const b of Array.isArray(geo.bones) ? geo.bones : []) {
    const bonePivot = Array.isArray(b.pivot) ? flipPivotX(b.pivot) : [0, 0, 0];
    const hasBindPose = Array.isArray(b.bind_pose_rotation) && b.bind_pose_rotation.some((v) => Number(v) !== 0);
    // Keep `bind_pose_rotation` separate from `bone.rotation` (child bones in legacy 1.8.0 are already post-bpr!).
    const boneRot = Array.isArray(b.rotation) ? flipRotXY(b.rotation) : [0, 0, 0];
    const bone = createBone({
      name: b.name || 'bone',
      parent: b.parent || null,
      origin: bonePivot,
      rotation: boneRot,
      material: b.material || null,
      mirror_uv: b.mirror === true,
      reset: b.reset === true,
    });
    if (hasBindPose) {
      bone.bind_pose_rotation = flipRotXY(b.bind_pose_rotation);
    }
    project.bones.push(bone);

    for (const c of Array.isArray(b.cubes) ? b.cubes : []) {
      const size = Array.isArray(c.size) ? c.size.map(Number) : [0, 0, 0];
      const rawOrigin = Array.isArray(c.origin) ? c.origin.map(Number) : [0, 0, 0];
      const from = [
        roundNum(-(rawOrigin[0] + size[0]), 6),
        roundNum(rawOrigin[1], 6),
        roundNum(rawOrigin[2], 6),
      ];
      const to = [
        roundNum(from[0] + size[0], 6),
        roundNum(from[1] + size[1], 6),
        roundNum(from[2] + size[2], 6),
      ];
      project.cubes.push(createCube({
        name: b.name || 'cube',
        bone: bone.name,
        from,
        to,
        origin: bonePivot,
        inflate: typeof c.inflate === 'number' ? c.inflate : 0,
        box_uv: true,
        uv_offset: Array.isArray(c.uv) ? [Number(c.uv[0]) || 0, Number(c.uv[1]) || 0] : [0, 0],
        mirror_uv: c.mirror === undefined ? bone.mirror_uv : c.mirror === true,
      }));
    }

    if (b.locators && typeof b.locators === 'object') {
      for (const [k, rawLoc] of Object.entries(b.locators)) {
        if (k.startsWith('_null_') && Array.isArray(rawLoc)) {
          project.null_objects.push(createNullObject({
            name: k.slice(6),
            bone: bone.name,
            position: flipPivotX(rawLoc),
          }));
        } else if (Array.isArray(rawLoc)) {
          project.locators.push(createLocator({
            name: k,
            bone: bone.name,
            position: flipPivotX(rawLoc),
          }));
        } else if (rawLoc && typeof rawLoc === 'object' && Array.isArray(rawLoc.offset)) {
          project.locators.push(createLocator({
            name: k,
            bone: bone.name,
            position: flipPivotX(rawLoc.offset),
            rotation: Array.isArray(rawLoc.rotation) ? flipRotXY(rawLoc.rotation) : [0, 0, 0],
            ignore_inherited_scale: Boolean(rawLoc.ignore_inherited_scale),
          }));
        }
      }
    }
  }

  return project;
}

export function compileLegacyBedrockGeometry(project, opts = {}) {
  const exportEmptyGroups = opts.export_empty_groups !== false;
  const knownBones = new Set(project.bones.map((b) => b.name.toLowerCase()));
  const cubesByBone = new Map();
  let needsBbMain = false;
  for (const c of project.cubes) {
    if (c.export === false) continue;
    const rawKey = (c.bone || '').toLowerCase();
    const key = rawKey && knownBones.has(rawKey) ? rawKey : 'bb_main';
    if (key === 'bb_main' && !knownBones.has('bb_main')) needsBbMain = true;
    if (!cubesByBone.has(key)) cubesByBone.set(key, []);
    cubesByBone.get(key).push(c);
  }
  const locatorsByBone = new Map();
  for (const l of project.locators) {
    if (l.export === false) continue;
    const rawKey = (l.bone || '').toLowerCase();
    const key = rawKey && knownBones.has(rawKey) ? rawKey : 'bb_main';
    if (key === 'bb_main' && !knownBones.has('bb_main')) needsBbMain = true;
    if (!locatorsByBone.has(key)) locatorsByBone.set(key, []);
    locatorsByBone.get(key).push(l);
  }
  const nullsByBone = new Map();
  for (const n of project.null_objects || []) {
    if (n.export === false) continue;
    const rawKey = (n.bone || '').toLowerCase();
    const key = rawKey && knownBones.has(rawKey) ? rawKey : 'bb_main';
    if (key === 'bb_main' && !knownBones.has('bb_main')) needsBbMain = true;
    if (!nullsByBone.has(key)) nullsByBone.set(key, []);
    nullsByBone.get(key).push(n);
  }

  const allBones = [...project.bones];
  if (needsBbMain) {
    allBones.unshift(createBone({ name: 'bb_main' }));
  }

  const hasExportableDescendants = new Set();
  const byName = new Map(allBones.map((b) => [b.name.toLowerCase(), b]));
  for (const g of allBones) {
    const key = g.name.toLowerCase();
    const hasOwn =
      (cubesByBone.get(key)?.length || 0) > 0 ||
      (locatorsByBone.get(key)?.length || 0) > 0 ||
      (nullsByBone.get(key)?.length || 0) > 0;
    if (hasOwn && g.export !== false) {
      let curr = g;
      const seen = new Set();
      while (curr && !seen.has(curr.name.toLowerCase())) {
        seen.add(curr.name.toLowerCase());
        hasExportableDescendants.add(curr.name.toLowerCase());
        curr = curr.parent ? byName.get(curr.parent.toLowerCase()) : null;
      }
    }
  }

  const bones = [];
  for (const g of allBones) {
    const key = g.name.toLowerCase();
    if (g.export === false && !hasExportableDescendants.has(key)) continue;
    const bCubes = cubesByBone.get(key) || [];
    const bLocs = locatorsByBone.get(key) || [];
    const bNulls = nullsByBone.get(key) || [];
    if (!exportEmptyGroups && !hasExportableDescendants.has(key)) continue;

    const boneObj = { name: g.name };
    if (g.parent) boneObj.parent = g.parent;
    boneObj.pivot = flipPivotX(g.origin);
    if (!v3AllEqual(g.rotation, 0)) {
      boneObj.rotation = flipRotXY(g.rotation);
    }
    if (Array.isArray(g.bind_pose_rotation) && !v3AllEqual(g.bind_pose_rotation, 0)) {
      boneObj.bind_pose_rotation = flipRotXY(g.bind_pose_rotation);
    }
    if (g.reset) boneObj.reset = true;
    if (g.mirror_uv) boneObj.mirror = true;
    if (g.material) boneObj.material = g.material;

    if (bCubes.length > 0) {
      boneObj.cubes = bCubes.map((c) => {
        const size = v3Round(getCubeSize(c, false), 6);
        const out = {
          origin: [roundNum(-(c.from[0] + size[0]), 6), roundNum(c.from[1], 6), roundNum(c.from[2], 6)],
          size,
          uv: [c.uv_offset[0], c.uv_offset[1]],
        };
        if (c.inflate) out.inflate = roundNum(c.inflate, 6);
        if (Boolean(c.mirror_uv) === !Boolean(boneObj.mirror)) out.mirror = Boolean(c.mirror_uv);
        return out;
      });
    }
    if (bLocs.length > 0 || bNulls.length > 0) {
      boneObj.locators = {};
      for (const l of bLocs) boneObj.locators[l.name] = flipPivotX(l.position);
      for (const n of bNulls) boneObj.locators[`_null_${n.name}`] = flipPivotX(n.position);
    }
    bones.push(boneObj);
  }

  const geo = {
    texturewidth: project.texture_width || 64,
    textureheight: project.texture_height || 64,
  };
  if (bones.length > 0 && opts.visible_box !== false) {
    const vb = calculateVisibleBox(project, true);
    geo.visible_bounds_width = vb[0] || 0;
    geo.visible_bounds_height = vb[1] || 0;
    geo.visible_bounds_offset = [0, vb[2] || 0, 0];
  }
  if (bones.length > 0) geo.bones = bones;

  const hasBpr = bones.some((bn) => Array.isArray(bn.bind_pose_rotation));
  const fv = opts.format_version || (hasBpr ? '1.8.0' : '1.10.0');
  for (const boneObj of bones) {
    if (!boneObj.locators) continue;
    for (const l of locatorsByBone.get(boneObj.name.toLowerCase()) || []) {
      if (fv !== '1.8.0' && Array.isArray(l.rotation) && !v3AllEqual(l.rotation, 0)) {
        const entry = {
          offset: flipPivotX(l.position),
          rotation: flipRotXY(l.rotation),
        };
        if (l.ignore_inherited_scale) entry.ignore_inherited_scale = true;
        boneObj.locators[l.name] = entry;
      }
    }
  }
  return {
    format_version: fv,
    [`geometry.${project.identifier || 'unknown'}`]: geo,
  };
}
