/**
 * Blockbench `.bbmodel` interoperability codec (restricted strictly to Bedrock formats).
 */

import { randomUUID } from 'node:crypto';
import {
  FACE_NAMES,
  createBone,
  createBoundingBox,
  createCube,
  createLocator,
  createNullObject,
  createProject,
  createTextureMesh,
} from '../model.js';
import { compileBedrockAnimations, parseBedrockAnimations } from './animation.js';
import { compileAnimationControllers, parseAnimationControllers } from './animation-controller.js';

export function extractEmbeddedTexturePNG(project) {
  const tex = (project?.textures || []).find((t) => typeof t?.source === 'string' && t.source.startsWith('data:image/png;base64,'));
  if (!tex) return null;
  return Buffer.from(tex.source.slice('data:image/png;base64,'.length), 'base64');
}

export function attachEmbeddedTexturePNG(project, pngBuffer, name = null) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  const entry = {
    uuid: project.textures?.[0]?.uuid || randomUUID(),
    name: name || `${project.identifier || 'texture'}.png`,
    width: project.texture_width || 16,
    height: project.texture_height || 16,
    source: `data:image/png;base64,${buf.toString('base64')}`,
  };
  project.textures = [entry];
  return entry;
}

export function isBBModel(json) {
  return Boolean(
    json &&
    typeof json === 'object' &&
    json.meta &&
    typeof json.meta === 'object' &&
    (Array.isArray(json.elements) || Array.isArray(json.cubes)),
  );
}

export function parseBBModel(json) {
  if (!isBBModel(json)) {
    throw new Error('Input is not a valid Blockbench .bbmodel JSON file');
  }
  const fmt = json.meta.model_format;
  if (fmt && fmt !== 'bedrock' && fmt !== 'bedrock_block' && fmt !== 'bedrock_old') {
    throw new Error(`Unsupported .bbmodel format '${fmt}'. This tool supports Bedrock formats only (bedrock, bedrock_block, bedrock_old).`);
  }

  const rawElements = Array.isArray(json.elements) ? json.elements : (Array.isArray(json.cubes) ? json.cubes : []);
  const identifier = json.model_identifier || json.geometry_name || json.name || 'unknown';

  const project = createProject({
    format: fmt || 'bedrock',
    identifier,
    name: json.name || identifier || 'untitled',
    texture_width: json.resolution?.width || 16,
    texture_height: json.resolution?.height || 16,
    box_uv: Boolean(json.meta.box_uv),
    visible_box: Array.isArray(json.visible_box) ? json.visible_box : [1, 1, 0],
    is_attachable: Boolean(json.meta.is_attachable),
    source_format_version: json.meta.format_version || '4.10',
  });

  if (json.display && typeof json.display === 'object') {
    project.display_transforms = structuredClone(json.display);
  }
  if (json.animation_variable_placeholders !== undefined && json.animation_variable_placeholders !== null && json.animation_variable_placeholders !== '') {
    project.variable_placeholders = structuredClone(json.animation_variable_placeholders);
  }
  if (Array.isArray(json.textures)) {
    project.textures = json.textures
      .filter((t) => t && typeof t === 'object')
      .map((t) => ({
        uuid: t.uuid || randomUUID(),
        name: t.name || 'texture.png',
        width: Number(t.width) || project.texture_width,
        height: Number(t.height) || project.texture_height,
        source: typeof t.source === 'string' ? t.source : null,
      }));
  }

  // Blockbench v5.0+ stores bone definitions in top-level `groups[]` and puts `{ uuid, children }` stubs in `outliner`.
  const groupsByUuid = new Map();
  if (Array.isArray(json.groups)) {
    for (const g of json.groups) {
      if (g && typeof g === 'object' && g.uuid) {
        groupsByUuid.set(g.uuid, g);
      }
    }
  }

  const assignedBone = new Map();

  function walkOutliner(list, parentName = null) {
    for (const node of list || []) {
      if (typeof node === 'string') {
        assignedBone.set(node, parentName);
      } else if (node && typeof node === 'object') {
        const meta = (node.uuid && groupsByUuid.get(node.uuid)) || {};
        const merged = { ...meta, ...node };
        const bone = createBone({
          uuid: merged.uuid || randomUUID(),
          name: merged.name || 'bone',
          parent: parentName,
          origin: Array.isArray(merged.origin) ? merged.origin : [0, 0, 0],
          rotation: Array.isArray(merged.rotation) ? merged.rotation : [0, 0, 0],
          binding: merged.bedrock_binding || null,
          material: merged.material || merged.bedrock_material || null,
          inflate: Number(merged.inflate) || 0,
          mirror_uv: Boolean(merged.mirror_uv),
          reset: Boolean(merged.reset),
          export: merged.export !== false,
        });
        project.bones.push(bone);
        walkOutliner(node.children || [], bone.name);
      }
    }
  }
  walkOutliner(json.outliner || [], null);

  // Build UUID -> bone name lookup for Blockbench-native `animations[]`
  const boneNameByUuid = new Map();
  for (const b of project.bones) {
    if (b.uuid) boneNameByUuid.set(b.uuid, b.name);
  }

  function parseBbDataPointVec(dp, defaultVal = 0) {
    if (!dp || typeof dp !== 'object') return [defaultVal, defaultVal, defaultVal];
    const axis = (v) => {
      if (v === undefined || v === null || v === '') return defaultVal;
      const n = Number(v);
      return Number.isFinite(n) && String(v).trim() !== '' ? n : String(v);
    };
    return [axis(dp.x), axis(dp.y), axis(dp.z)];
  }

  if (Array.isArray(json.animations)) {
    project.animations = json.animations
      .filter((a) => a && typeof a === 'object')
      .map((a) => {
        const loop = a.loop === 'loop' || a.loop === true
          ? 'loop'
          : (a.loop === 'hold_on_last_frame' || a.loop === 'hold' ? 'hold_on_last_frame' : 'once');
        const length = Number(a.length) || 0;
        const anim = {
          name: a.name || 'animation.model.anim',
          loop,
          length,
          length_explicit: length > 0,
          override: Boolean(a.override),
          anim_time_update: a.anim_time_update || null,
          blend_weight: a.blend_weight || null,
          start_delay: a.start_delay || null,
          loop_delay: a.loop_delay || null,
          bones: {},
          sound_effects: {},
          particle_effects: {},
          timeline: {},
        };
        for (const [animKey, animator] of Object.entries(a.animators || {})) {
          if (!animator || typeof animator !== 'object') continue;
          const kfs = Array.isArray(animator.keyframes) ? animator.keyframes : [];
          if (animator.type === 'effect' || animKey === 'effects') {
            for (const kf of kfs) {
              const tk = String(Number(kf.time) || 0);
              const dp = Array.isArray(kf.data_points) && kf.data_points[0] ? kf.data_points[0] : {};
              if (kf.channel === 'sound') {
                if (!anim.sound_effects[tk]) anim.sound_effects[tk] = [];
                anim.sound_effects[tk].push({ effect: dp.effect || '' });
              } else if (kf.channel === 'particle') {
                if (!anim.particle_effects[tk]) anim.particle_effects[tk] = [];
                const pe = { effect: dp.effect || '' };
                if (dp.locator) pe.locator = dp.locator;
                if (dp.script) pe.pre_effect_script = dp.script;
                anim.particle_effects[tk].push(pe);
              } else if (kf.channel === 'timeline') {
                if (!anim.timeline[tk]) anim.timeline[tk] = [];
                anim.timeline[tk].push(String(dp.script || dp.effect || ''));
              }
            }
            continue;
          }
          const boneName = boneNameByUuid.get(animKey) || animator.name || animKey;
          const boneEntry = {
            rotation_global: Boolean(animator.rotation_global),
            channels: {},
          };
          for (const kf of kfs) {
            const ch = kf.channel;
            if (!['rotation', 'position', 'scale'].includes(ch)) continue;
            if (!boneEntry.channels[ch]) boneEntry.channels[ch] = [];
            const defVal = ch === 'scale' ? 1 : 0;
            const dps = Array.isArray(kf.data_points) ? kf.data_points : [];
            const pre = parseBbDataPointVec(dps[0], defVal);
            const post = dps.length > 1 ? parseBbDataPointVec(dps[1], defVal) : [...pre];
            boneEntry.channels[ch].push({
              time: Number(kf.time) || 0,
              pre,
              post,
              interpolation: kf.interpolation || 'linear',
            });
          }
          for (const ch of Object.keys(boneEntry.channels)) {
            boneEntry.channels[ch].sort((x, y) => x.time - y.time);
          }
          if (Object.keys(boneEntry.channels).length > 0 || boneEntry.rotation_global) {
            anim.bones[boneName] = boneEntry;
          }
        }
        return anim;
      });
  } else if (json.bedrock_animations && typeof json.bedrock_animations === 'object') {
    project.animations = parseBedrockAnimations(json.bedrock_animations);
  } else if (json.animations && typeof json.animations === 'object' && !Array.isArray(json.animations) && json.animations.animations) {
    project.animations = parseBedrockAnimations(json.animations);
  }

  if (Array.isArray(json.animation_controllers)) {
    project.animation_controllers = json.animation_controllers
      .filter((c) => c && typeof c === 'object')
      .map((c) => ({
        name: c.name || 'controller.animation.idle',
        initial_state: c.initial_state || (Array.isArray(c.states) && c.states[0]?.name) || 'default',
        states: Array.isArray(c.states)
          ? c.states.map((s) => ({
              name: s.name || 'default',
              animations: Array.isArray(s.animations) ? structuredClone(s.animations) : [],
              transitions: Array.isArray(s.transitions) ? structuredClone(s.transitions) : [],
              on_entry: Array.isArray(s.on_entry) ? structuredClone(s.on_entry) : [],
              on_exit: Array.isArray(s.on_exit) ? structuredClone(s.on_exit) : [],
              sound_effects: Array.isArray(s.sound_effects) ? structuredClone(s.sound_effects) : [],
              particle_effects: Array.isArray(s.particle_effects) ? structuredClone(s.particle_effects) : [],
              blend_transition: typeof s.blend_transition === 'number' ? s.blend_transition : null,
              blend_via_shortest_path: typeof s.blend_via_shortest_path === 'boolean' ? s.blend_via_shortest_path : null,
              variables: s.variables && typeof s.variables === 'object' ? structuredClone(s.variables) : null,
            }))
          : [],
      }));
  } else if (json.bedrock_animation_controllers && typeof json.bedrock_animation_controllers === 'object') {
    project.animation_controllers = parseAnimationControllers(json.bedrock_animation_controllers);
  }

  for (const el of rawElements) {
    const boneName = assignedBone.get(el.uuid) || null;
    if (el.type === 'locator') {
      project.locators.push(createLocator({
        uuid: el.uuid,
        name: el.name || 'locator',
        bone: boneName,
        position: Array.isArray(el.position) ? el.position : [0, 0, 0],
        rotation: Array.isArray(el.rotation) ? el.rotation : [0, 0, 0],
        ignore_inherited_scale: Boolean(el.ignore_inherited_scale),
      }));
    } else if (el.type === 'null_object') {
      project.null_objects.push(createNullObject({
        uuid: el.uuid,
        name: el.name || 'null',
        bone: boneName,
        position: Array.isArray(el.position) ? el.position : [0, 0, 0],
      }));
    } else if (el.type === 'texture_mesh') {
      project.texture_meshes.push(createTextureMesh({
        uuid: el.uuid,
        name: el.name || el.texture_name || 'texture_mesh',
        bone: boneName,
        texture_name: el.texture_name || '',
        origin: el.origin || [0, 0, 0],
        rotation: el.rotation || [0, 0, 0],
        local_pivot: el.local_pivot || [0, 0, 0],
        scale: el.scale || [1, 1, 1],
        export: el.export !== false,
      }));
    } else if (el.type === 'bounding_box') {
      project.bounding_boxes.push(createBoundingBox({
        uuid: el.uuid,
        name: el.name || 'bounding_box',
        bone: boneName,
        from: el.from || [0, 0, 0],
        to: el.to || [16, 16, 16],
        export: el.export !== false,
      }));
    } else if (!el.type || el.type === 'cube') {
      const faces = {};
      for (const fn of FACE_NAMES) {
        const rf = el.faces?.[fn];
        if (rf) {
          const [u1, v1, u2, v2] = Array.isArray(rf.uv) ? rf.uv : [0, 0, 0, 0];
          faces[fn] = {
            uv: [u1, v1],
            uv_size: [u2 - u1, v2 - v1],
            rotation: Number(rf.rotation) || 0,
            material_instance: rf.material_name || null,
            enabled: rf.texture !== null,
          };
        } else {
          faces[fn] = { uv: [0, 0], uv_size: [0, 0], rotation: 0, material_instance: null, enabled: false };
        }
      }
      project.cubes.push(createCube({
        uuid: el.uuid,
        name: el.name || 'cube',
        bone: boneName,
        from: el.from,
        to: el.to,
        origin: el.origin,
        rotation: el.rotation || [0, 0, 0],
        inflate: Number(el.inflate) || 0,
        box_uv: el.box_uv !== undefined ? Boolean(el.box_uv) : project.box_uv,
        uv_offset: el.uv_offset || [0, 0],
        mirror_uv: Boolean(el.mirror_uv),
        faces,
        export: el.export !== false,
      }));
    }
  }

  return project;
}

export function compileBBModel(project) {
  const elements = [];
  const childrenByBone = new Map();
  const rootOutliner = [];

  function pushChild(boneName, uuid) {
    if (!boneName) {
      rootOutliner.push(uuid);
      return;
    }
    const k = boneName.toLowerCase();
    if (!childrenByBone.has(k)) childrenByBone.set(k, []);
    childrenByBone.get(k).push(uuid);
  }

  for (const c of project.cubes) {
    const faces = {};
    for (const fn of FACE_NAMES) {
      const f = c.faces?.[fn];
      if (!f || f.enabled === false) {
        faces[fn] = { uv: [0, 0, 0, 0], texture: null };
      } else {
        faces[fn] = {
          uv: [f.uv[0], f.uv[1], f.uv[0] + f.uv_size[0], f.uv[1] + f.uv_size[1]],
          rotation: f.rotation || undefined,
          material_name: f.material_instance || undefined,
          texture: 0,
        };
      }
    }
    elements.push({
      name: c.name,
      box_uv: c.box_uv,
      from: c.from,
      to: c.to,
      origin: c.origin,
      rotation: c.rotation,
      inflate: c.inflate || undefined,
      uv_offset: c.uv_offset,
      mirror_uv: c.mirror_uv || undefined,
      faces,
      type: 'cube',
      uuid: c.uuid,
      export: c.export !== false,
    });
    pushChild(c.bone, c.uuid);
  }

  for (const l of project.locators) {
    elements.push({
      name: l.name,
      position: l.position,
      rotation: l.rotation,
      ignore_inherited_scale: l.ignore_inherited_scale || undefined,
      type: 'locator',
      uuid: l.uuid,
    });
    pushChild(l.bone, l.uuid);
  }

  for (const n of project.null_objects) {
    elements.push({
      name: n.name,
      position: n.position,
      type: 'null_object',
      uuid: n.uuid,
    });
    pushChild(n.bone, n.uuid);
  }

  for (const tm of project.texture_meshes || []) {
    elements.push({
      name: tm.name,
      texture_name: tm.texture_name,
      origin: tm.origin,
      rotation: tm.rotation,
      local_pivot: tm.local_pivot,
      scale: tm.scale,
      type: 'texture_mesh',
      uuid: tm.uuid,
      export: tm.export !== false,
    });
    pushChild(tm.bone, tm.uuid);
  }

  for (const bb of project.bounding_boxes || []) {
    elements.push({
      name: bb.name,
      from: bb.from,
      to: bb.to,
      type: 'bounding_box',
      uuid: bb.uuid,
      export: bb.export !== false,
    });
    pushChild(bb.bone, bb.uuid);
  }

  const bonesByParent = new Map();
  for (const b of project.bones) {
    const pk = (b.parent || '').toLowerCase();
    if (!bonesByParent.has(pk)) bonesByParent.set(pk, []);
    bonesByParent.get(pk).push(b);
  }

  function buildBoneNode(b) {
    const k = b.name.toLowerCase();
    const children = [...(childrenByBone.get(k) || [])];
    for (const childBone of bonesByParent.get(k) || []) {
      children.push(buildBoneNode(childBone));
    }
    return {
      name: b.name,
      origin: b.origin,
      rotation: b.rotation,
      bedrock_binding: b.binding || undefined,
      material: b.material || undefined,
      bedrock_material: b.material || undefined,
      inflate: b.inflate || undefined,
      mirror_uv: b.mirror_uv || undefined,
      reset: b.reset || undefined,
      uuid: b.uuid,
      export: b.export !== false,
      children,
    };
  }

  for (const rootBone of bonesByParent.get('') || []) {
    rootOutliner.push(buildBoneNode(rootBone));
  }

  const boneUuidByName = new Map();
  for (const b of project.bones) {
    boneUuidByName.set(b.name.toLowerCase(), b.uuid);
  }

  const bbAnimations = (project.animations || []).length > 0
    ? project.animations.map((anim) => {
        const animators = {};
        for (const [bName, bData] of Object.entries(anim.bones || {})) {
          const bUuid = boneUuidByName.get(bName.toLowerCase()) || randomUUID();
          const keyframes = [];
          for (const ch of ['rotation', 'position', 'scale']) {
            for (const kf of bData.channels?.[ch] || []) {
              const pre = Array.isArray(kf.pre) ? kf.pre : [0, 0, 0];
              const post = Array.isArray(kf.post) ? kf.post : pre;
              const same = JSON.stringify(pre) === JSON.stringify(post);
              const dataPoints = same
                ? [{ x: pre[0], y: pre[1], z: pre[2] }]
                : [{ x: pre[0], y: pre[1], z: pre[2] }, { x: post[0], y: post[1], z: post[2] }];
              keyframes.push({
                channel: ch,
                data_points: dataPoints,
                uuid: randomUUID(),
                time: Number(kf.time) || 0,
                color: -1,
                interpolation: kf.interpolation || 'linear',
              });
            }
          }
          animators[bUuid] = {
            name: bName,
            type: 'bone',
            rotation_global: bData.rotation_global || undefined,
            keyframes,
          };
        }
        const effectKfs = [];
        for (const [tk, list] of Object.entries(anim.sound_effects || {})) {
          for (const item of Array.isArray(list) ? list : [list]) {
            effectKfs.push({
              channel: 'sound',
              data_points: [{ effect: item?.effect || item?.sound || '' }],
              uuid: randomUUID(),
              time: Number(tk) || 0,
              color: -1,
              interpolation: 'linear',
            });
          }
        }
        for (const [tk, list] of Object.entries(anim.particle_effects || {})) {
          for (const item of Array.isArray(list) ? list : [list]) {
            effectKfs.push({
              channel: 'particle',
              data_points: [{ effect: item?.effect || '', locator: item?.locator || '', script: item?.pre_effect_script || '' }],
              uuid: randomUUID(),
              time: Number(tk) || 0,
              color: -1,
              interpolation: 'linear',
            });
          }
        }
        for (const [tk, list] of Object.entries(anim.timeline || {})) {
          for (const item of Array.isArray(list) ? list : [list]) {
            effectKfs.push({
              channel: 'timeline',
              data_points: [{ script: String(item || '') }],
              uuid: randomUUID(),
              time: Number(tk) || 0,
              color: -1,
              interpolation: 'linear',
            });
          }
        }
        if (effectKfs.length > 0) {
          animators.effects = { name: 'Effects', type: 'effect', keyframes: effectKfs };
        }
        return {
          uuid: randomUUID(),
          name: anim.name && anim.name.startsWith('animation.') ? anim.name : `animation.${anim.name || 'model.anim'}`,
          loop: anim.loop === 'hold_on_last_frame' ? 'hold' : (anim.loop === 'once' ? 'once' : 'loop'),
          override: Boolean(anim.override),
          length: Number(anim.length) || 0,
          snapping: 24,
          selected: false,
          anim_time_update: anim.anim_time_update || '',
          blend_weight: anim.blend_weight || '',
          start_delay: anim.start_delay || '',
          loop_delay: anim.loop_delay || '',
          animators,
        };
      })
    : undefined;

  const bbControllers = (project.animation_controllers || []).length > 0
    ? project.animation_controllers.map((c) => ({
        uuid: randomUUID(),
        name: c.name && c.name.startsWith('controller.animation.') ? c.name : `controller.animation.${c.name || 'idle'}`,
        initial_state: c.initial_state || 'default',
        states: structuredClone(c.states || []),
      }))
    : undefined;

  return {
    meta: {
      format_version: '4.10',
      model_format: project.format,
      box_uv: project.box_uv,
      is_attachable: project.is_attachable || undefined,
    },
    name: project.name || project.identifier,
    model_identifier: project.identifier,
    visible_box: project.visible_box,
    animation_variable_placeholders: project.variable_placeholders !== undefined ? structuredClone(project.variable_placeholders) : undefined,
    resolution: {
      width: project.texture_width,
      height: project.texture_height,
    },
    elements,
    outliner: rootOutliner,
    textures: (project.textures || []).map((t, idx) => ({
      uuid: t.uuid || randomUUID(),
      name: t.name || `texture_${idx}.png`,
      id: String(idx),
      width: t.width || project.texture_width,
      height: t.height || project.texture_height,
      source: t.source || undefined,
      mode: 'bitmap',
    })),
    display: Object.keys(project.display_transforms || {}).length > 0 ? structuredClone(project.display_transforms) : undefined,
    animations: bbAnimations,
    animation_controllers: bbControllers,
  };
}
