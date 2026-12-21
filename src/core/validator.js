/**
 * Bedrock Model Validator (recreating Blockbench's Bedrock Validator checks headlessly).
 * Every issue includes an actionable `fix` hint alongside `check`, `severity`, `target`, and `message`.
 * Checks:
 * - identifier format & bone naming (`[\w.-]+`)
 * - duplicate bone names, missing parents, parent hierarchy cycles
 * - `bedrock_binding` (attachable models without root bone binding)
 * - `cube_size_limit` (Bedrock Block 30x30x30 rotated OBB constraint centered within [-7..7, 1..15, -7..7])
 * - `box_uv` (non-integer cube sizes, UV overlaps, UV out-of-bounds)
 * - `zero_wide_uv_faces` (enabled per-face UV with 0 width or height)
 * - `texture_names` (non-lowercase/invalid Bedrock texture names)
 * - `catmullrom_keyframes` (first/last keyframe smoothing hints)
 * - Molang syntax validation on bone bindings, animations, and animation controllers
 * - negative/inverted cube dimensions
 */

import { computeBoneWorldMatrices, computeCubeWorldMatrix, cubeCorners, m4TransformPoint } from './math.js';
import { FACE_NAMES, detectFormatVersion, getCubeSize } from './model.js';
import { validateMolang } from './molang.js';
import { findBoxUVOverlaps } from './uv.js';

const NODE_NAME_RE = /^[\w.-]+$/;
const TEXTURE_NAME_RE = /^[a-z0-9_./-]+$/;

function checkBlockSizeLimit(project) {
  const issues = [];
  const boneMats = computeBoneWorldMatrices(project);

  // Compute model center bounds like Blockbench's bedrock_block cube_size_limiter
  for (const cube of project.cubes) {
    if (cube.export === false) continue;
    const boneMat = cube.bone ? boneMats.get(cube.bone.toLowerCase()) : null;
    const worldMat = computeCubeWorldMatrix(cube, boneMat);
    const verts = cubeCorners(cube.from, cube.to, cube.inflate || 0).map((v) => m4TransformPoint(worldMat, v));

    // Check against allowed Bedrock Block range: [-22, -14, -22] to [22, 30, 22] relative to center
    const outside = verts.some((v) =>
      v[0] < -22 - 1e-4 || v[0] > 22 + 1e-4 ||
      v[1] < -14 - 1e-4 || v[1] > 30 + 1e-4 ||
      v[2] < -22 - 1e-4 || v[2] > 22 + 1e-4,
    );
    if (outside) {
      issues.push({
        check: 'cube_size_limit',
        severity: 'error',
        target: cube.name,
        message: `Cube '${cube.name}' exceeds Bedrock Block 30x30x30 world-space bounds ([-22..22, -14..30, -22..22]).`,
        fix: `Move or shrink cube '${cube.name}' (move_cube / resize_cube) so all rotated corners stay within [-22..22, -14..30, -22..22], or use format 'bedrock' for entities.`,
      });
    }
  }

  // Also check total bounding box span does not exceed 30 units on any axis
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const cube of project.cubes) {
    if (cube.export === false) continue;
    const boneMat = cube.bone ? boneMats.get(cube.bone.toLowerCase()) : null;
    const worldMat = computeCubeWorldMatrix(cube, boneMat);
    for (const v of cubeCorners(cube.from, cube.to, cube.inflate || 0).map((pt) => m4TransformPoint(worldMat, pt))) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] > maxZ) maxZ = v[2];
    }
  }
  if (Number.isFinite(minX)) {
    const span = [maxX - minX, maxY - minY, maxZ - minZ];
    if (span[0] > 30.001 || span[1] > 30.001 || span[2] > 30.001) {
      issues.push({
        check: 'cube_size_limit',
        severity: 'error',
        target: project.identifier,
        message: `Total Bedrock Block span [${span.map((n) => n.toFixed(2)).join(', ')}] exceeds maximum 30x30x30 units.`,
        fix: 'Scale the model down with transform_model so its total span fits within 30x30x30 units, or switch format to bedrock.',
      });
    }
  }
  return issues;
}

export function validateProject(project, opts = {}) {
  const issues = [];
  const checkOverlaps = opts.check_uv_overlaps !== false;

  if (!project.identifier || !NODE_NAME_RE.test(project.identifier)) {
    issues.push({
      check: 'identifier',
      severity: 'warning',
      target: project.identifier || '(empty)',
      message: `Identifier '${project.identifier}' should match ${NODE_NAME_RE}.`,
      fix: 'Call set_meta with an identifier using only letters, digits, underscores, dots, or hyphens.',
    });
  }

  if (project.texture_width <= 0 || project.texture_height <= 0) {
    issues.push({
      check: 'texture_size',
      severity: 'error',
      target: 'description',
      message: `Texture dimensions must be positive integers (got ${project.texture_width}x${project.texture_height}).`,
      fix: 'Call set_meta with positive integer texture_width and texture_height (e.g. 64x64).',
    });
  }

  // Bones: duplicate names, naming, parent existence, cycles, bindings
  const boneMap = new Map();
  for (const bone of project.bones) {
    const key = bone.name.toLowerCase();
    if (!NODE_NAME_RE.test(bone.name)) {
      issues.push({
        check: 'bone_name',
        severity: 'warning',
        target: bone.name,
        message: `Bone '${bone.name}' contains characters outside [a-zA-Z0-9_.-].`,
        fix: `Rename bone '${bone.name}' with rename_bones or update_bone using only [a-zA-Z0-9_.-].`,
      });
    }
    if (boneMap.has(key)) {
      issues.push({
        check: 'duplicate_bone',
        severity: 'error',
        target: bone.name,
        message: `Duplicate bone name '${bone.name}' (case-insensitive collision).`,
        fix: `Rename or remove the duplicate bone '${bone.name}' so every bone name is case-insensitively unique.`,
      });
    } else {
      boneMap.set(key, bone);
    }
    if (bone.binding) {
      const res = validateMolang(bone.binding);
      if (!res.ok) {
        issues.push({
          check: 'molang_syntax',
          severity: 'error',
          target: bone.name,
          message: `Invalid Molang in bone '${bone.name}' binding: ${res.error}`,
          fix: `Fix the Molang syntax in bone '${bone.name}' binding (e.g. "q.item_slot_to_bone_name(c.item_slot)").`,
        });
      }
    }
  }

  for (const bone of project.bones) {
    if (bone.parent && !boneMap.has(bone.parent.toLowerCase())) {
      issues.push({
        check: 'missing_parent',
        severity: 'error',
        target: bone.name,
        message: `Bone '${bone.name}' references missing parent '${bone.parent}'.`,
        fix: `Add bone '${bone.parent}' with add_bone or reparent '${bone.name}' to an existing bone (or null) via update_bone.`,
      });
    }
    // Cycle detection
    const visited = new Set([bone.name.toLowerCase()]);
    let curr = bone.parent ? boneMap.get(bone.parent.toLowerCase()) : null;
    while (curr) {
      const ck = curr.name.toLowerCase();
      if (visited.has(ck)) {
        issues.push({
          check: 'bone_cycle',
          severity: 'error',
          target: bone.name,
          message: `Bone hierarchy cycle detected involving '${bone.name}' and '${curr.name}'.`,
          fix: `Break the parent cycle by setting parent to null or an acyclic ancestor on '${bone.name}' or '${curr.name}' via update_bone.`,
        });
        break;
      }
      visited.add(ck);
      curr = curr.parent ? boneMap.get(curr.parent.toLowerCase()) : null;
    }
  }

  // bedrock_binding check for attachables
  if (project.is_attachable && project.bones.length > 0 && !project.bones.some((b) => Boolean(b.binding))) {
    issues.push({
      check: 'bedrock_binding',
      severity: 'warning',
      target: project.identifier,
      message: `Attachable model has no bone binding defined (consider 'q.item_slot_to_bone_name(c.item_slot)' on a root bone).`,
      fix: `Set binding: "q.item_slot_to_bone_name(c.item_slot)" on the root bone using update_bone.`,
    });
  }

  // Cubes
  const seenCubes = new Map();
  for (const cube of project.cubes) {
    seenCubes.set(cube.name, (seenCubes.get(cube.name) || 0) + 1);
    if (cube.bone && !boneMap.has(cube.bone.toLowerCase())) {
      issues.push({
        check: 'orphan_cube',
        severity: 'error',
        target: cube.name,
        message: `Cube '${cube.name}' references missing bone '${cube.bone}'.`,
        fix: `Add bone '${cube.bone}' with add_bone or reassign cube '${cube.name}' to an existing bone via update_cube.`,
      });
    }
    const size = getCubeSize(cube, false);
    if (size[0] < 0 || size[1] < 0 || size[2] < 0) {
      issues.push({
        check: 'negative_cube_size',
        severity: 'error',
        target: cube.name,
        message: `Cube '${cube.name}' has negative size [${size.join(', ')}].`,
        fix: `Ensure from[i] <= to[i] on every axis for cube '${cube.name}' via update_cube.`,
      });
    }

    if (cube.box_uv) {
      for (let i = 0; i < 3; i++) {
        if (Math.abs(size[i] - Math.round(size[i])) > 1e-4) {
          issues.push({
            check: 'box_uv',
            severity: 'warning',
            target: cube.name,
            message: `Box UV cube '${cube.name}' has fractional size [${size.map((n) => n.toFixed(3)).join(', ')}]; Bedrock floors Box UV dimensions.`,
            fix: `Run snap_to_grid with grid: 1, or switch cube '${cube.name}' to per-face UV via set_cube_uv_mode (box_uv: false).`,
          });
          break;
        }
      }
    } else {
      for (const fn of FACE_NAMES) {
        const f = cube.faces?.[fn];
        if (!f || f.enabled === false) continue;
        if (Math.abs(f.uv_size[0]) < 1e-6 || Math.abs(f.uv_size[1]) < 1e-6) {
          const isPlane = (fn === 'north' || fn === 'south') ? (size[0] === 0 || size[1] === 0)
            : (fn === 'east' || fn === 'west') ? (size[2] === 0 || size[1] === 0)
            : (size[0] === 0 || size[2] === 0);
          if (!isPlane) {
            issues.push({
              check: 'zero_wide_uv_faces',
              severity: 'warning',
              target: `${cube.name}.${fn}`,
              message: `Face '${fn}' on cube '${cube.name}' has zero-area UV size [${f.uv_size.join(', ')}].`,
              fix: `Assign non-zero uv_size via set_face_uv on '${cube.name}.${fn}', or disable the face (enabled: false).`,
            });
          }
        }
        const rot = Number(f.rotation) || 0;
        if (rot % 90 !== 0) {
          issues.push({
            check: 'uv_rotation',
            severity: 'error',
            target: `${cube.name}.${fn}`,
            message: `Face '${fn}' on cube '${cube.name}' has invalid uv_rotation ${rot} (must be 0, 90, 180, or 270).`,
            fix: `Set rotation to 0, 90, 180, or 270 on '${cube.name}.${fn}' via set_face_uv.`,
          });
        }
        const uMin = Math.min(f.uv[0], f.uv[0] + f.uv_size[0]);
        const uMax = Math.max(f.uv[0], f.uv[0] + f.uv_size[0]);
        const vMin = Math.min(f.uv[1], f.uv[1] + f.uv_size[1]);
        const vMax = Math.max(f.uv[1], f.uv[1] + f.uv_size[1]);
        if (uMin < -1e-4 || vMin < -1e-4 || uMax > project.texture_width + 1e-4 || vMax > project.texture_height + 1e-4) {
          issues.push({
            check: 'per_face_uv_bounds',
            severity: 'warning',
            target: `${cube.name}.${fn}`,
            message: `Face '${fn}' UV rect [${uMin},${vMin}..${uMax},${vMax}] exceeds texture (${project.texture_width}x${project.texture_height}).`,
            fix: 'Run pack_uv or enlarge texture_width/texture_height with set_meta so all face UVs fit inside the atlas.',
          });
        }
      }
    }
  }

  for (const [name, cnt] of seenCubes) {
    if (cnt > 1) {
      issues.push({
        check: 'duplicate_cube',
        severity: 'info',
        target: name,
        message: `${cnt} cubes share the name '${name}'; unique names make AI painting and editing unambiguous.`,
        fix: `Give each '${name}' cube a unique new_name via update_cube.`,
      });
    }
  }

  // Locators / null_objects / texture_meshes: missing-bone errors + per-bone export-aware `_null_` key collision check
  const isMissingExportBone = (boneRef) =>
    Boolean(boneRef && String(boneRef).toLowerCase() !== 'bb_main' && !boneMap.has(String(boneRef).toLowerCase()));
  const locatorKeysByBone = new Map();
  const boneDispName = new Map();
  for (const b of project.bones) boneDispName.set(b.name.toLowerCase(), b.name);

  const registerLocatorKey = (item, exportedKey) => {
    if (item.export === false) return;
    const bKey = String(item.bone || 'bb_main').toLowerCase();
    if (!locatorKeysByBone.has(bKey)) locatorKeysByBone.set(bKey, new Map());
    const map = locatorKeysByBone.get(bKey);
    map.set(exportedKey, (map.get(exportedKey) || 0) + 1);
  };

  for (const nul of project.null_objects || []) {
    if (nul.export === false) continue;
    if (isMissingExportBone(nul.bone)) {
      issues.push({
        check: 'orphan_null_object',
        severity: 'error',
        target: nul.name,
        message: `Null object '${nul.name}' references missing bone '${nul.bone}'. It is omitted from exported .geo.json.`,
        fix: `Add bone '${nul.bone}' with add_bone or remove/re-attach null object '${nul.name}'.`,
      });
    }
    registerLocatorKey(nul, `_null_${nul.name}`);
  }
  for (const tm of project.texture_meshes || []) {
    if (tm.export === false) continue;
    if (isMissingExportBone(tm.bone)) {
      issues.push({
        check: 'orphan_texture_mesh',
        severity: 'error',
        target: tm.name || tm.texture_name,
        message: `Texture mesh '${tm.name || tm.texture_name}' references missing bone '${tm.bone}'. It is omitted from exported .geo.json.`,
        fix: `Add bone '${tm.bone}' with add_bone or remove/re-attach texture mesh '${tm.name || tm.texture_name}'.`,
      });
    }
  }
  for (const loc of project.locators || []) {
    if (loc.export === false) continue;
    if (isMissingExportBone(loc.bone)) {
      issues.push({
        check: 'orphan_locator',
        severity: 'error',
        target: loc.name,
        message: `Locator '${loc.name}' references missing bone '${loc.bone}'. It is omitted from exported .geo.json.`,
        fix: `Add bone '${loc.bone}' with add_bone or update locator '${loc.name}' to reference an existing bone via update_locator.`,
      });
    }
    registerLocatorKey(loc, loc.name);
  }
  for (const [bKey, keyMap] of locatorKeysByBone) {
    for (const [outKey, count] of keyMap) {
      if (count > 1) {
        const bLabel = boneDispName.get(bKey) || 'bb_main';
        issues.push({
          check: 'duplicate_locator',
          severity: 'warning',
          target: outKey,
          message: `Locator key '${outKey}' is written ${count} times on bone '${bLabel}' — earlier locators on that bone are overwritten in exported bone.locators (includes '_null_<name>' keys from null_objects).`,
          fix: `Rename or remove duplicate locator/null key '${outKey}' on bone '${bLabel}' so each locator key on a bone is unique.`,
        });
      }
    }
  }

  // Format-scope advisories for entity formats (never throw; block/voxel workflows stay clean)
  if (project.format !== 'bedrock_block') {
    if (Object.keys(project.display_transforms || {}).length > 0) {
      issues.push({
        check: 'entity_format_scope',
        severity: 'warning',
        target: 'display_transforms',
        message: 'display_transforms (item_display_transforms) is an item/block display feature and is omitted on default entity geometries; remove it from entity models or use format bedrock_block.',
        fix: 'Remove display_transforms with remove_display_transform, or set format to bedrock_block via set_meta.',
      });
    }
    if ((project.bounding_boxes || []).some((b) => b.export !== false)) {
      issues.push({
        check: 'entity_format_scope',
        severity: 'info',
        target: 'bounding_boxes',
        message: 'bounding_boxes are voxel_shape/.bbmodel bounding volumes, not entity collision boxes (entity hitboxes live in behavior pack minecraft:collision_box) and are not exported into .geo.json or rendered.',
        fix: 'Move entity hitboxes into behavior pack minecraft:collision_box, or remove unused bounding_boxes with remove_bounding_box.',
      });
    }
  }

  // Box UV overlap & out-of-bounds
  if (checkOverlaps && project.cubes.some((c) => c.box_uv && c.export !== false)) {
    const { overlaps, out_of_bounds_pixels } = findBoxUVOverlaps(project);
    if (out_of_bounds_pixels > 0) {
      issues.push({
        check: 'box_uv',
        severity: 'warning',
        target: 'uv_atlas',
        message: `${out_of_bounds_pixels} Box UV pixel(s) fall outside texture bounds (${project.texture_width}x${project.texture_height}).`,
        fix: 'Run pack_uv (mode: "box_uv") to repack all cubes inside the texture atlas.',
      });
    }
    if (overlaps.length > 0) {
      const sample = overlaps.slice(0, 3).map((o) => `${o.a} <-> ${o.b} @(${o.x},${o.y})`).join('; ');
      issues.push({
        check: 'box_uv',
        severity: 'info',
        target: 'uv_atlas',
        message: `Detected ${overlaps.length}+ overlapping Box UV pixels (may be intentional mirroring): ${sample}`,
        fix: 'Run pack_uv (mode: "box_uv", padding: 1) if the overlap is unintentional.',
      });
    }
  }

  // Bedrock Block 30x30x30 limit
  if (project.format === 'bedrock_block') {
    issues.push(...checkBlockSizeLimit(project));
  }

  // Texture names
  for (const tex of project.textures || []) {
    if (tex.name && !TEXTURE_NAME_RE.test(tex.name)) {
      issues.push({
        check: 'texture_names',
        severity: 'warning',
        target: tex.name,
        message: `Texture '${tex.name}' should contain only lowercase ASCII letters, digits, '_', '-', '.', or '/'.`,
        fix: `Rename texture '${tex.name}' to lowercase snake_case matching [a-z0-9_./-]+.`,
      });
    }
  }

  // Animations: Molang syntax & catmullrom endpoints
  const isStandaloneAnim = project.meta?.standalone === 'animations';
  for (const anim of project.animations || []) {
    if (anim.name && !anim.name.startsWith('animation.')) {
      issues.push({
        check: 'animation_identifier',
        severity: 'warning',
        target: anim.name,
        message: `Animation '${anim.name}' should use the Bedrock 'animation.<identifier>' prefix.`,
        fix: `Rename '${anim.name}' to 'animation.${anim.name}' via update_animation.`,
      });
    }
    for (const field of ['anim_time_update', 'blend_weight', 'start_delay', 'loop_delay']) {
      if (typeof anim[field] === 'string' && anim[field].trim()) {
        const res = validateMolang(anim[field]);
        if (!res.ok) {
          issues.push({
            check: 'molang_syntax',
            severity: 'error',
            target: `${anim.name}.${field}`,
            message: `Invalid Molang in ${anim.name}.${field}: ${res.error}`,
            fix: `Fix the Molang expression in ${anim.name}.${field} via update_animation.`,
          });
        }
      }
    }
    for (const [bName, b] of Object.entries(anim.bones || {})) {
      if (!isStandaloneAnim && !boneMap.has(bName.toLowerCase())) {
        issues.push({
          check: 'animation_bone',
          severity: 'warning',
          target: `${anim.name}.${bName}`,
          message: `Animation '${anim.name}' targets bone '${bName}' which does not exist in model.`,
          fix: `Add bone '${bName}' with add_bone, or remove/rename the track inside animation '${anim.name}'.`,
        });
      }
      for (const [ch, kfs] of Object.entries(b.channels || {})) {
        const badModes = [...new Set(kfs.map((k) => k.interpolation).filter((m) => m !== undefined && m !== null && !['linear', 'catmullrom', 'step', 'bezier'].includes(m)))];
        if (badModes.length > 0) {
          issues.push({
            check: 'invalid_interpolation',
            severity: 'warning',
            target: `${anim.name}.${bName}.${ch}`,
            message: `Channel '${ch}' on bone '${bName}' uses non-standard interpolation '${badModes.join(', ')}' (supported: linear, catmullrom, step, bezier; bezier is baked to linear on Bedrock export).`,
            fix: `Update keyframes on '${anim.name}.${bName}.${ch}' via update_keyframe to use 'linear', 'catmullrom', or 'step'.`,
          });
        }
        if (kfs.some((k) => k.interpolation === 'bezier')) {
          issues.push({
            check: 'bezier_baked',
            severity: 'warning',
            target: `${anim.name}.${bName}.${ch}`,
            message: `Bezier keyframes on '${bName}.${ch}' are not valid in Bedrock actor_animation:1.8.0 and will be baked to linear keyframes on export.`,
            fix: `Run bake_animation on '${anim.name}' (or switch to catmullrom/linear) for explicit Bedrock keyframe control.`,
          });
        }
        if (kfs.some((k) => k.interpolation === 'catmullrom')) {
          if (kfs.length < 3) {
            issues.push({
              check: 'catmullrom_keyframes',
              severity: 'warning',
              target: `${anim.name}.${bName}.${ch}`,
              message: `Catmull-Rom channel '${ch}' on bone '${bName}' has fewer than 3 keyframes; endpoints may interpolate unexpectedly.`,
              fix: `Add at least 3 keyframes on '${bName}.${ch}' or switch interpolation to 'linear' via update_keyframe.`,
            });
          }
          const hasMolang = kfs.some((k) => [...(k.pre || []), ...(k.post || [])].some((v) => typeof v === 'string' && !Number.isFinite(Number(v))));
          if (hasMolang) {
            issues.push({
              check: 'catmullrom_keyframes',
              severity: 'warning',
              target: `${anim.name}.${bName}.${ch}`,
              message: `Catmull-Rom channel '${ch}' on bone '${bName}' mixes non-numeric Molang expressions with catmullrom interpolation.`,
              fix: `Use 'linear' interpolation for Molang-driven keyframes on '${bName}.${ch}', or bake numeric values via bake_animation.`,
            });
          }
        }
        for (const kf of kfs) {
          for (const expr of [...kf.pre, ...kf.post]) {
            if (typeof expr === 'string') {
              const res = validateMolang(expr);
              if (!res.ok) {
                issues.push({
                  check: 'molang_syntax',
                  severity: 'error',
                  target: `${anim.name}.${bName}.${ch}@${kf.time}`,
                  message: `Invalid Molang expression '${expr}': ${res.error}`,
                  fix: `Fix the Molang expression at t=${kf.time} on '${anim.name}.${bName}.${ch}' via update_keyframe.`,
                });
              }
            }
          }
        }
      }
    }
    for (const [tk, list] of Object.entries(anim.sound_effects || {})) {
      for (const s of Array.isArray(list) ? list : [list]) {
        if (!s || typeof s.effect !== 'string' || !s.effect.trim()) {
          issues.push({
            check: 'sound_effects',
            severity: 'error',
            target: `${anim.name}.sound_effects@${tk}`,
            message: `Sound effect entry at '${tk}' must define a non-empty string 'effect'.`,
            fix: `Specify a non-empty sound effect alias string at t=${tk} in '${anim.name}'.`,
          });
        }
      }
    }
    for (const [tk, list] of Object.entries(anim.particle_effects || {})) {
      for (const p of Array.isArray(list) ? list : [list]) {
        if (!p || typeof p.effect !== 'string' || !p.effect.trim()) {
          issues.push({
            check: 'particle_effects',
            severity: 'error',
            target: `${anim.name}.particle_effects@${tk}`,
            message: `Particle effect entry at '${tk}' must define a non-empty string 'effect'.`,
            fix: `Specify a non-empty particle effect alias string at t=${tk} in '${anim.name}'.`,
          });
        } else if (typeof p.pre_effect_script === 'string' && p.pre_effect_script.trim()) {
          const res = validateMolang(p.pre_effect_script);
          if (!res.ok) {
            issues.push({
              check: 'molang_syntax',
              severity: 'error',
              target: `${anim.name}.particle_effects@${tk}`,
              message: `Invalid Molang in particle pre_effect_script: ${res.error}`,
              fix: `Fix the Molang syntax in pre_effect_script at t=${tk} in '${anim.name}'.`,
            });
          }
        }
      }
    }
    for (const [tk, list] of Object.entries(anim.timeline || {})) {
      for (const script of Array.isArray(list) ? list : [list]) {
        if (typeof script === 'string' && script.trim()) {
          const res = validateMolang(script);
          if (!res.ok) {
            issues.push({
              check: 'molang_syntax',
              severity: 'error',
              target: `${anim.name}.timeline@${tk}`,
              message: `Invalid Molang in timeline script: ${res.error}`,
              fix: `Fix the Molang syntax in timeline script at t=${tk} in '${anim.name}'.`,
            });
          }
        }
      }
    }
  }

  // Animation controllers: state graph & Molang validation
  for (const ctrl of project.animation_controllers || []) {
    if (ctrl.name && !ctrl.name.startsWith('controller.animation.')) {
      issues.push({
        check: 'controller_identifier',
        severity: 'warning',
        target: ctrl.name,
        message: `Animation controller '${ctrl.name}' should use the Bedrock 'controller.animation.<identifier>' prefix.`,
        fix: `Rename controller '${ctrl.name}' to 'controller.animation.${ctrl.name}'.`,
      });
    }
    const stateNames = new Set((ctrl.states || []).map((s) => s.name));
    if (ctrl.initial_state && stateNames.size > 0 && !stateNames.has(ctrl.initial_state)) {
      issues.push({
        check: 'controller_state',
        severity: 'error',
        target: `${ctrl.name}.initial_state`,
        message: `Controller '${ctrl.name}' initial_state '${ctrl.initial_state}' does not match any defined state.`,
        fix: `Add state '${ctrl.initial_state}' via add_controller_state or set initial_state to one of: ${[...stateNames].join(', ')}.`,
      });
    }
    for (const s of ctrl.states || []) {
      for (const animRef of s.animations || []) {
        if (animRef && typeof animRef === 'object') {
          for (const [animName, cond] of Object.entries(animRef)) {
            if (typeof cond === 'string' && cond.trim()) {
              const res = validateMolang(cond);
              if (!res.ok) {
                issues.push({
                  check: 'molang_syntax',
                  severity: 'error',
                  target: `${ctrl.name}.${s.name}.animations.${animName}`,
                  message: `Invalid animation blend condition Molang '${cond}': ${res.error}`,
                  fix: `Fix the Molang condition on animation '${animName}' in state '${s.name}' via update_controller_state.`,
                });
              }
            }
          }
        }
      }
      for (const hook of ['on_entry', 'on_exit']) {
        for (const expr of s[hook] || []) {
          if (typeof expr === 'string' && expr.trim()) {
            const res = validateMolang(expr);
            if (!res.ok) {
              issues.push({
                check: 'molang_syntax',
                severity: 'error',
                target: `${ctrl.name}.${s.name}.${hook}`,
                message: `Invalid ${hook} Molang '${expr}': ${res.error}`,
                fix: `Fix the Molang expression in ${hook} of state '${s.name}' via update_controller_state.`,
              });
            }
          }
        }
      }
      for (const tr of s.transitions || []) {
        if (tr && typeof tr === 'object') {
          for (const [targetState, cond] of Object.entries(tr)) {
            if (!stateNames.has(targetState)) {
              issues.push({
                check: 'controller_state',
                severity: 'error',
                target: `${ctrl.name}.${s.name}->${targetState}`,
                message: `Transition target state '${targetState}' does not exist in controller '${ctrl.name}'.`,
                fix: `Add state '${targetState}' with add_controller_state or remove the broken transition via remove_transition.`,
              });
            }
            if (typeof cond === 'string') {
              const res = validateMolang(cond);
              if (!res.ok) {
                issues.push({
                  check: 'molang_syntax',
                  severity: 'error',
                  target: `${ctrl.name}.${s.name}->${targetState}`,
                  message: `Invalid transition Molang '${cond}': ${res.error}`,
                  fix: `Fix the transition Molang condition for '${s.name}' -> '${targetState}' (remove_transition + add_transition).`,
                });
              }
            }
          }
        }
      }
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const infos = issues.filter((i) => i.severity === 'info').length;

  return {
    valid: errors === 0,
    recommended_format_version: detectFormatVersion(project),
    summary: { errors, warnings, infos, total: issues.length },
    issues,
  };
}
