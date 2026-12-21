/**
 * Modern Minecraft Bedrock Edition geometry codec (format_version >= 1.12.0).
 * Clean-room implementation matching Blockbench's exact coordinate & UV conventions:
 * - X axis inverted on cube origin, cube/bone pivots, locator offsets, texture_mesh positions
 * - X and Y negated (Z kept) on cube/bone/locator/texture_mesh rotations
 * - Per-face UV for `up` and `down` flipped in JSON: uv += uv_size; uv_size *= -1
 * - `_null_` locator prefix encodes NullObject nodes
 * - Texture meshes negate local_pivot.z and store Y relative to parent bone pivot
 * - Automatic format_version escalation: 1.12.0 -> 1.16.0 -> 1.21.0 -> 1.21.110
 */

import { compareVersions, flipPivotX, flipRotXY, roundNum, v3AllEqual, v3Round } from '../math.js';
import { compileLegacyBedrockGeometry, isLegacyBedrockGeo } from './bedrock-old.js';
import {
  FACE_NAMES,
  calculateVisibleBox,
  createBone,
  createCube,
  createDefaultFaces,
  createLocator,
  createNullObject,
  createProject,
  createTextureMesh,
  detectFormatVersion,
  getCubeSize,
} from '../model.js';

export function isModernBedrockGeo(json) {
  if (!json || typeof json !== 'object') return false;
  return Array.isArray(json['minecraft:geometry']) && (
    !json.format_version || compareVersions(json.format_version, '1.12.0') >= 0
  );
}

/**
 * List geometry identifiers present inside a modern or legacy Bedrock geometry file.
 */
export function listGeometries(json) {
  if (isModernBedrockGeo(json)) {
    return json['minecraft:geometry'].map((geo, index) => ({
      index,
      identifier: geo?.description?.identifier || `geometry.unknown_${index}`,
      bones: Array.isArray(geo?.bones) ? geo.bones.length : 0,
      cubes: Array.isArray(geo?.bones)
        ? geo.bones.reduce((acc, b) => acc + (Array.isArray(b.cubes) ? b.cubes.length : 0), 0)
        : 0,
    }));
  }
  if (json && typeof json === 'object' && !json.animations && !json.animation_controllers && !json['minecraft:voxel_shape']) {
    const keys = Object.keys(json).filter((k) => k.startsWith('geometry.'));
    return keys.map((k, index) => {
      const geo = json[k];
      return {
        index,
        identifier: k,
        bones: Array.isArray(geo?.bones) ? geo.bones.length : 0,
        cubes: Array.isArray(geo?.bones)
          ? geo.bones.reduce((acc, b) => acc + (Array.isArray(b.cubes) ? b.cubes.length : 0), 0)
          : 0,
      };
    });
  }
  return [];
}

/**
 * Parse a modern Bedrock geometry JSON object into an internal Project.
 */
export function parseBedrockGeometry(json, opts = {}) {
  if (!isModernBedrockGeo(json)) {
    throw new Error('Input is not a valid modern Bedrock geometry file (missing minecraft:geometry array or format_version < 1.12.0)');
  }
  const geos = json['minecraft:geometry'];
  if (geos.length === 0) {
    throw new Error('minecraft:geometry array is empty');
  }

  let geo = geos[0];
  if (opts.identifier) {
    const wanted = String(opts.identifier).replace(/^geometry\./, '');
    const found = geos.find((g) => String(g?.description?.identifier || '').replace(/^geometry\./, '') === wanted);
    if (!found) {
      throw new Error(`Geometry identifier '${opts.identifier}' not found in file`);
    }
    geo = found;
  } else if (typeof opts.index === 'number') {
    if (opts.index < 0 || opts.index >= geos.length) {
      throw new Error(`Geometry index ${opts.index} out of bounds (0..${geos.length - 1})`);
    }
    geo = geos[opts.index];
  }

  const desc = geo.description || {};
  const hasDisplay = geo.item_display_transforms && typeof geo.item_display_transforms === 'object';
  const format = opts.format || (hasDisplay ? 'bedrock_block' : 'bedrock');
  const identifier = String(desc.identifier || 'geometry.unknown').replace(/^geometry\./, '');

  const visibleBox = [0, 0, 0];
  if (typeof desc.visible_bounds_width === 'number' && typeof desc.visible_bounds_height === 'number') {
    visibleBox[0] = desc.visible_bounds_width;
    visibleBox[1] = desc.visible_bounds_height;
    if (Array.isArray(desc.visible_bounds_offset) && typeof desc.visible_bounds_offset[1] === 'number') {
      visibleBox[2] = desc.visible_bounds_offset[1];
    }
  }

  const project = createProject({
    format,
    identifier,
    name: identifier,
    texture_width: typeof desc.texture_width === 'number' ? desc.texture_width : 16,
    texture_height: typeof desc.texture_height === 'number' ? desc.texture_height : 16,
    visible_box: visibleBox,
    source_format_version: json.format_version || '1.12.0',
  });

  if (hasDisplay) {
    project.display_transforms = structuredClone(geo.item_display_transforms);
  }

  const rawBones = Array.isArray(geo.bones) ? geo.bones : [];
  let boxUvCubeCount = 0;

  for (const b of rawBones) {
    const bonePivot = Array.isArray(b.pivot) ? flipPivotX(b.pivot) : [0, 0, 0];
    const boneRot = Array.isArray(b.rotation) ? flipRotXY(b.rotation) : [0, 0, 0];

    const bone = createBone({
      name: b.name || 'bone',
      parent: b.parent || null,
      origin: bonePivot,
      rotation: boneRot,
      binding: b.binding || null,
      material: b.material || null,
      mirror_uv: b.mirror === true,
      reset: b.reset === true,
      inflate: typeof b.inflate === 'number' ? b.inflate : null,
    });
    project.bones.push(bone);

    if (Array.isArray(b.cubes)) {
      for (const c of b.cubes) {
        const size = Array.isArray(c.size) ? c.size.map(Number) : [0, 0, 0];
        const rawOrigin = Array.isArray(c.origin) ? c.origin.map(Number) : [0, 0, 0];
        // X-axis flip: bb.from[0] = -(bedrock.origin[0] + size[0])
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
        const pivot = Array.isArray(c.pivot)
          ? flipPivotX(c.pivot)
          : [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
        const rot = Array.isArray(c.rotation) ? flipRotXY(c.rotation) : [0, 0, 0];

        let boxUv = true;
        let uvOffset = [0, 0];
        let faces = createDefaultFaces(size);

        if (Array.isArray(c.uv)) {
          boxUv = true;
          uvOffset = [Number(c.uv[0]) || 0, Number(c.uv[1]) || 0];
          boxUvCubeCount++;
        } else if (c.uv && typeof c.uv === 'object') {
          boxUv = false;
          faces = {};
          for (const key of FACE_NAMES) {
            const rf = c.uv[key];
            if (rf && typeof rf === 'object') {
              const ruv = Array.isArray(rf.uv) ? [Number(rf.uv[0]) || 0, Number(rf.uv[1]) || 0] : [0, 0];
              let rsize;
              if (Array.isArray(rf.uv_size)) {
                rsize = [Number(rf.uv_size[0]) || 0, Number(rf.uv_size[1]) || 0];
              } else {
                const defaultSize = key === 'north' || key === 'south'
                  ? [Math.abs(size[0]), Math.abs(size[1])]
                  : (key === 'east' || key === 'west'
                    ? [Math.abs(size[2]), Math.abs(size[1])]
                    : [Math.abs(size[0]), Math.abs(size[2])]);
                rsize = defaultSize;
              }
              let bbUv = ruv;
              let bbSize = rsize;
              // Reverse Bedrock up/down UV flip back to Blockbench space
              if (key === 'up' || key === 'down') {
                bbUv = [roundNum(ruv[0] + rsize[0], 6), roundNum(ruv[1] + rsize[1], 6)];
                bbSize = [roundNum(-rsize[0], 6), roundNum(-rsize[1], 6)];
              }
              faces[key] = {
                uv: bbUv,
                uv_size: bbSize,
                rotation: Number(rf.uv_rotation) || 0,
                material_instance: rf.material_instance || null,
                enabled: true,
              };
            } else {
              faces[key] = {
                uv: [0, 0],
                uv_size: [0, 0],
                rotation: 0,
                material_instance: null,
                enabled: false,
              };
            }
          }
        }

        const inflate = typeof c.inflate === 'number'
          ? c.inflate
          : (typeof b.inflate === 'number' ? b.inflate : 0);
        const mirrorUv = c.mirror === undefined ? bone.mirror_uv : c.mirror === true;

        project.cubes.push(createCube({
          name: c.name || bone.name,
          bone: bone.name,
          from,
          to,
          origin: pivot,
          rotation: rot,
          inflate,
          box_uv: boxUv,
          uv_offset: uvOffset,
          mirror_uv: mirrorUv,
          faces,
        }));
      }
    }

    if (b.locators && typeof b.locators === 'object') {
      for (const [key, val] of Object.entries(b.locators)) {
        if (Array.isArray(val) && key.startsWith('_null_')) {
          project.null_objects.push(createNullObject({
            name: key.slice(6),
            bone: bone.name,
            position: flipPivotX(val),
          }));
        } else if (Array.isArray(val)) {
          project.locators.push(createLocator({
            name: key,
            bone: bone.name,
            position: flipPivotX(val),
          }));
        } else if (val && typeof val === 'object') {
          project.locators.push(createLocator({
            name: key,
            bone: bone.name,
            position: Array.isArray(val.offset) ? flipPivotX(val.offset) : [0, 0, 0],
            rotation: Array.isArray(val.rotation) ? flipRotXY(val.rotation) : [0, 0, 0],
            ignore_inherited_scale: Boolean(val.ignore_inherited_scale),
          }));
        }
      }
    }

    if (Array.isArray(b.texture_meshes)) {
      for (const tm of b.texture_meshes) {
        const rawPos = Array.isArray(tm.position) ? tm.position.map(Number) : [0, 0, 0];
        const rawPivot = Array.isArray(tm.local_pivot) ? tm.local_pivot.map(Number) : [0, 0, 0];
        const rawRot = Array.isArray(tm.rotation) ? tm.rotation.map(Number) : [0, 0, 0];
        project.texture_meshes.push(createTextureMesh({
          texture_name: tm.texture || '',
          bone: bone.name,
          origin: [
            roundNum(-rawPos[0], 6),
            roundNum(-rawPos[1] + bonePivot[1], 6),
            roundNum(rawPos[2], 6),
          ],
          rotation: flipRotXY(rawRot),
          local_pivot: [roundNum(rawPivot[0], 6), roundNum(rawPivot[1], 6), roundNum(-rawPivot[2], 6)],
          scale: Array.isArray(tm.scale) ? tm.scale.map(Number) : [1, 1, 1],
        }));
      }
    }
  }

  project.box_uv = project.cubes.length === 0
    ? format !== 'bedrock_block'
    : boxUvCubeCount > project.cubes.length / 2;

  return project;
}

function compileCube(cube, bone) {
  const size = v3Round(getCubeSize(cube, false), 6);
  const origin = [
    roundNum(-(cube.from[0] + size[0]), 6),
    roundNum(cube.from[1], 6),
    roundNum(cube.from[2], 6),
  ];

  const out = { origin, size };
  if (cube.inflate) {
    out.inflate = roundNum(cube.inflate, 6);
  }
  if (!v3AllEqual(cube.rotation, 0)) {
    out.pivot = flipPivotX(cube.origin);
    out.rotation = flipRotXY(cube.rotation);
  }

  if (cube.box_uv) {
    out.uv = [cube.uv_offset[0], cube.uv_offset[1]];
    if (Boolean(cube.mirror_uv) === !Boolean(bone.mirror)) {
      out.mirror = Boolean(cube.mirror_uv);
    }
  } else {
    out.uv = {};
    for (const key of FACE_NAMES) {
      const f = cube.faces?.[key];
      if (!f || f.enabled === false) continue;
      let uv = [roundNum(f.uv[0], 6), roundNum(f.uv[1], 6)];
      let uvSize = [roundNum(f.uv_size[0], 6), roundNum(f.uv_size[1], 6)];
      if (key === 'up' || key === 'down') {
        uv = [roundNum(uv[0] + uvSize[0], 6), roundNum(uv[1] + uvSize[1], 6)];
        uvSize = [roundNum(-uvSize[0], 6), roundNum(-uvSize[1], 6)];
      }
      const faceObj = { uv, uv_size: uvSize };
      if (f.rotation) faceObj.uv_rotation = f.rotation;
      if (f.material_instance) faceObj.material_instance = f.material_instance;
      out.uv[key] = faceObj;
    }
  }
  return out;
}

function applyOffset(bones, offset) {
  for (const bone of bones) {
    if (bone.pivot) {
      bone.pivot = [
        roundNum(bone.pivot[0] + offset[0], 6),
        roundNum(bone.pivot[1] + offset[1], 6),
        roundNum(bone.pivot[2] + offset[2], 6),
      ];
    }
    for (const cube of bone.cubes || []) {
      cube.origin = [
        roundNum(cube.origin[0] + offset[0], 6),
        roundNum(cube.origin[1] + offset[1], 6),
        roundNum(cube.origin[2] + offset[2], 6),
      ];
      if (cube.pivot) {
        cube.pivot = [
          roundNum(cube.pivot[0] + offset[0], 6),
          roundNum(cube.pivot[1] + offset[1], 6),
          roundNum(cube.pivot[2] + offset[2], 6),
        ];
      }
    }
    if (bone.locators) {
      for (const [key, loc] of Object.entries(bone.locators)) {
        if (Array.isArray(loc)) {
          bone.locators[key] = [
            roundNum(loc[0] + offset[0], 6),
            roundNum(loc[1] + offset[1], 6),
            roundNum(loc[2] + offset[2], 6),
          ];
        } else if (Array.isArray(loc.offset)) {
          loc.offset = [
            roundNum(loc.offset[0] + offset[0], 6),
            roundNum(loc.offset[1] + offset[1], 6),
            roundNum(loc.offset[2] + offset[2], 6),
          ];
        }
      }
    }
    if (Array.isArray(bone.texture_meshes)) {
      for (const tm of bone.texture_meshes) {
        if (Array.isArray(tm.position)) {
          tm.position = [
            roundNum(tm.position[0] + offset[0], 6),
            // bone.pivot[1] was already shifted by offset[1], and file position[1] is bone-pivot-relative
            roundNum(tm.position[1], 6),
            roundNum(tm.position[2] + offset[2], 6),
          ];
        }
      }
    }
  }
}

/**
 * Compile an internal Project to modern Bedrock geometry JSON object.
 */
export function compileBedrockGeometry(project, opts = {}) {
  const exportEmptyGroups = opts.export_empty_groups !== false;
  const bones = [];

  // Group children by bone name
  const cubesByBone = new Map();
  const looseCubes = [];
  for (const c of project.cubes) {
    if (c.export === false) continue;
    if (!c.bone) {
      looseCubes.push(c);
    } else {
      const k = c.bone.toLowerCase();
      if (!cubesByBone.has(k)) cubesByBone.set(k, []);
      cubesByBone.get(k).push(c);
    }
  }
  const locatorsByBone = new Map();
  for (const l of project.locators) {
    if (l.export === false) continue;
    const k = (l.bone || 'bb_main').toLowerCase();
    if (!locatorsByBone.has(k)) locatorsByBone.set(k, []);
    locatorsByBone.get(k).push(l);
  }
  const nullsByBone = new Map();
  for (const n of project.null_objects) {
    if (n.export === false) continue;
    const k = (n.bone || 'bb_main').toLowerCase();
    if (!nullsByBone.has(k)) nullsByBone.set(k, []);
    nullsByBone.get(k).push(n);
  }
  const texMeshesByBone = new Map();
  for (const tm of project.texture_meshes) {
    if (tm.export === false) continue;
    const k = (tm.bone || 'bb_main').toLowerCase();
    if (!texMeshesByBone.has(k)) texMeshesByBone.set(k, []);
    texMeshesByBone.get(k).push(tm);
  }

  const needsBbMain = looseCubes.length > 0
    || (locatorsByBone.get('bb_main')?.length || 0) > 0
    || (nullsByBone.get('bb_main')?.length || 0) > 0
    || (texMeshesByBone.get('bb_main')?.length || 0) > 0;
  const allBones = [...project.bones];
  if (needsBbMain && !allBones.some((b) => b.name.toLowerCase() === 'bb_main')) {
    allBones.unshift(createBone({ name: 'bb_main' }));
  }
  if (looseCubes.length > 0) {
    const existing = cubesByBone.get('bb_main') || [];
    cubesByBone.set('bb_main', [...looseCubes, ...existing]);
  }

  const hasExportableDescendants = new Set();
  const byName = new Map(allBones.map((b) => [b.name.toLowerCase(), b]));
  for (const b of allBones) {
    const key = b.name.toLowerCase();
    const hasOwn = (cubesByBone.get(key)?.length || 0) > 0
      || (locatorsByBone.get(key)?.length || 0) > 0
      || (nullsByBone.get(key)?.length || 0) > 0
      || (texMeshesByBone.get(key)?.length || 0) > 0;
    if (hasOwn && b.export !== false) {
      let curr = b;
      const seen = new Set();
      while (curr && !seen.has(curr.name.toLowerCase())) {
        seen.add(curr.name.toLowerCase());
        hasExportableDescendants.add(curr.name.toLowerCase());
        curr = curr.parent ? byName.get(curr.parent.toLowerCase()) : null;
      }
    }
  }

  for (const g of allBones) {
    const key = g.name.toLowerCase();
    if (g.export === false && !hasExportableDescendants.has(key)) continue;
    if (!exportEmptyGroups && !hasExportableDescendants.has(key)) continue;

    const boneObj = { name: g.name };
    if (g.parent) boneObj.parent = g.parent;
    boneObj.pivot = flipPivotX(g.origin);
    if (!v3AllEqual(g.rotation, 0)) {
      boneObj.rotation = flipRotXY(g.rotation);
    }
    if (g.binding) boneObj.binding = g.binding;
    if (g.reset) boneObj.reset = true;
    if (g.mirror_uv && project.box_uv) boneObj.mirror = true;
    if (g.material) boneObj.material = g.material;

    const bCubes = cubesByBone.get(key) || [];
    if (bCubes.length > 0) {
      // When upgrading a legacy 1.8.0 model with `bind_pose_rotation` to modern 1.12.0+,
      // bake bpr into directly-owned cubes' pivot/rotation (since 1.12.0+ has no bone bpr).
      const bpr = g.bind_pose_rotation;
      const hasBpr = Array.isArray(bpr) && bpr.some((v) => Number(v) !== 0);
      boneObj.cubes = bCubes.map((c) => compileCube(
        hasBpr ? { ...c, origin: [...g.origin], rotation: [...bpr] } : c,
        boneObj,
      ));
    }

    const bTexMeshes = texMeshesByBone.get(key) || [];
    if (bTexMeshes.length > 0) {
      boneObj.texture_meshes = bTexMeshes.map((tm) => {
        const out = {
          texture: tm.texture_name,
          position: [
            roundNum(-tm.origin[0], 6),
            roundNum(-(tm.origin[1] - boneObj.pivot[1]), 6),
            roundNum(tm.origin[2], 6),
          ],
        };
        if (!v3AllEqual(tm.rotation, 0)) {
          out.rotation = flipRotXY(tm.rotation);
        }
        if (!v3AllEqual(tm.local_pivot, 0)) {
          out.local_pivot = [roundNum(tm.local_pivot[0], 6), roundNum(tm.local_pivot[1], 6), roundNum(-tm.local_pivot[2], 6)];
        }
        if (!v3AllEqual(tm.scale, 1)) {
          out.scale = v3Round(tm.scale, 6);
        }
        return out;
      });
    }

    const locators = {};
    for (const loc of locatorsByBone.get(key) || []) {
      const offset = flipPivotX(loc.position);
      if (!v3AllEqual(loc.rotation, 0) || loc.ignore_inherited_scale) {
        const entry = { offset };
        if (!v3AllEqual(loc.rotation, 0)) entry.rotation = flipRotXY(loc.rotation);
        if (loc.ignore_inherited_scale) entry.ignore_inherited_scale = true;
        locators[loc.name] = entry;
      } else {
        locators[loc.name] = offset;
      }
    }
    for (const nul of nullsByBone.get(key) || []) {
      locators[`_null_${nul.name}`] = flipPivotX(nul.position);
    }
    if (Object.keys(locators).length > 0) {
      boneObj.locators = locators;
    }

    bones.push(boneObj);
  }

  if (Array.isArray(opts.offset) && !v3AllEqual(opts.offset, 0)) {
    applyOffset(bones, [-opts.offset[0], opts.offset[1], opts.offset[2]]);
  }

  const description = {
    identifier: `geometry.${project.identifier || 'unknown'}`,
    texture_width: project.texture_width || 16,
    texture_height: project.texture_height || 16,
  };

  if (bones.length > 0 && opts.visible_box !== false) {
    const vb = calculateVisibleBox(project, true);
    description.visible_bounds_width = vb[0] || 0;
    description.visible_bounds_height = vb[1] || 0;
    description.visible_bounds_offset = [0, vb[2] || 0, 0];
  }

  const entityModel = { description };
  if (bones.length > 0) {
    entityModel.bones = bones;
  }
  const includeDisplay = opts.include_item_display_transforms === false
    ? false
    : (project.format === 'bedrock_block' || Boolean(opts.include_display_transforms || opts.include_item_display_transforms));
  if (includeDisplay && project.display_transforms && Object.keys(project.display_transforms).length > 0) {
    entityModel.item_display_transforms = structuredClone(project.display_transforms);
  }

  return {
    format_version: opts.format_version || detectFormatVersion(project, { include_display_transforms: includeDisplay }),
    'minecraft:geometry': [entityModel],
  };
}

/**
 * Merge/overwrite a geometry entry inside an existing multi-geometry Bedrock file.
 */
export function mergeIntoBedrockFile(existingJson, project, opts = {}) {
  if (isLegacyBedrockGeo(existingJson)) {
    const legacy = compileLegacyBedrockGeometry(project, { format_version: existingJson.format_version || '1.8.0' });
    const cloned = structuredClone(existingJson);
    for (const [k, v] of Object.entries(legacy)) {
      if (k === 'format_version') continue;
      cloned[k] = v;
    }
    return cloned;
  }
  const compiled = compileBedrockGeometry(project, opts);
  const newGeo = compiled['minecraft:geometry'][0];
  if (!isModernBedrockGeo(existingJson)) {
    return compiled;
  }
  const cloned = structuredClone(existingJson);
  if (!cloned.format_version || compareVersions(compiled.format_version, cloned.format_version) > 0) {
    cloned.format_version = compiled.format_version;
  }
  const id = newGeo.description.identifier;
  const idx = cloned['minecraft:geometry'].findIndex((g) => g?.description?.identifier === id);
  if (idx >= 0) {
    cloned['minecraft:geometry'][idx] = newGeo;
  } else {
    cloned['minecraft:geometry'].push(newGeo);
  }
  return cloned;
}
