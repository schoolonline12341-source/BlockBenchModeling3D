/**
 * Headless Bedrock Model REST API router.
 * Pure JSON data endpoints + PNG render/texture endpoints + jailed workspace file operations.
 */

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { cloneProject, calculateVisibleBox, getProjectSummary } from '../core/model.js';
import { applyTexturePreset } from '../core/texture-presets.js';
import { getCapabilities } from '../core/capabilities.js';
import { compileBedrockGeometry, isModernBedrockGeo, listGeometries } from '../core/codecs/bedrock.js';
import { compileLegacyBedrockGeometry } from '../core/codecs/bedrock-old.js';
import { compileBedrockAnimations, parseBedrockAnimations, resolveAnimationByName, sampleAnimationPose, sampleAnimationStack } from '../core/codecs/animation.js';
import { buildPreviewEnv } from '../core/preview-env.js';
import { compileAnimationControllers } from '../core/codecs/animation-controller.js';
import { compileVoxelShape } from '../core/codecs/voxel-shape.js';
import { compileBBModel } from '../core/codecs/bbmodel.js';
import { exportGLTF, exportOBJ, exportSTL } from '../core/codecs/exporters.js';
import { evalMolang, validateMolang } from '../core/molang.js';
import {
  applyAnimationOp,
  applyProjectOp,
  attachEmbeddedTexturePNG,
  buildBedrockPackArtifacts,
  createPresetProject,
  diffProjects,
  extractEmbeddedTexturePNG,
  parseAnyBedrockJSON,
} from '../core/ops.js';
import { applyPaintOp, createTexture, describeCubeUVMap, inspectTexture, parseColor, runPaintPipeline } from '../core/painter.js';
import {
  applyOpsWithPlugins,
  collectPreviewOverlays,
  getPluginCapabilities,
  normalizeEnabledPlugins,
  runPaintWithPlugins,
  runPluginAction,
} from '../core/plugins.js';
import { decodePNG, encodePNG } from '../core/png.js';
import { parseJSONWithComments } from '../core/json-safe.js';
import { renderContactSheetPNG, renderProjectPNG } from '../core/renderer.js';
import { detectBlender, renderProjectWithBlender } from '../core/blender-render.js';
import { isRustAcceleratorAvailable } from '../core/rust-bridge.js';
import { generateTemplateTexture, packUVAtlas } from '../core/uv.js';
import { validateProject } from '../core/validator.js';
import { validateFullPack } from '../core/pack-validator.js';
import { buildMcaddonBuffer } from '../core/zip.js';
import { createCreatureTemplate } from '../core/creature-templates.js';
import { resolveJailedPath } from './security.js';

function loadOptionalTexture(body, workspaceRoot) {
  if (body?.texture_base64) {
    const buf = Buffer.from(String(body.texture_base64), 'base64');
    return { png: buf, decoded: decodePNG(buf) };
  }
  if (body?.texture_path) {
    const full = resolveJailedPath(workspaceRoot, String(body.texture_path), { mustBeFile: true });
    const buf = readFileSync(full);
    return { png: buf, decoded: decodePNG(buf) };
  }
  return null;
}

const ALLOWED_EXT = new Set(['.json', '.bbmodel', '.obj', '.mtl', '.stl', '.gltf', '.png']);

function listWorkspaceFiles(root, dir = root, depth = 0, out = []) {
  if (depth > 3 || out.length >= 200) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target') continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      listWorkspaceFiles(root, full, depth + 1, out);
    } else if (e.isFile() && ALLOWED_EXT.has(extname(e.name).toLowerCase())) {
      const st = statSync(full);
      out.push({
        path: relative(root, full).replace(/\\/g, '/'),
        size: st.size,
      });
    }
  }
  return out;
}

function coerceProject(input) {
  if (input && typeof input === 'object' && Array.isArray(input.bones) && Array.isArray(input.cubes) && input.identifier) {
    return input;
  }
  return parseAnyBedrockJSON(input);
}

export async function handleApiRoute({ method, pathname, query, body, workspaceRoot, sendJSON, sendBinary, authEnabled }) {
  // Public health check (no sensitive data)
  if (method === 'GET' && pathname === '/health') {
    sendJSON(200, {
      status: 'ok',
      service: 'bedrock-bb',
      version: '1.9.0',
      engine: 'node',
      rust_accelerator_active: false,
      rust_binary_present: isRustAcceleratorAvailable(),
      ...detectBlender(),
      auth_required: authEnabled,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/info') {
    sendJSON(200, {
      name: 'bedrock-bb',
      version: '1.9.0',
      engine: 'node',
      formats: ['bedrock', 'bedrock_block', 'bedrock_old', 'voxel_shape', 'bbmodel', 'animation', 'animation_controller'],
      exports: ['bedrock', 'bedrock_old', 'voxel_shape', 'bbmodel', 'obj', 'stl', 'gltf', 'png', 'mcaddon'],
      rust_accelerator_active: false,
      rust_binary_present: isRustAcceleratorAvailable(),
      ...detectBlender(),
      presets: ['empty', 'humanoid', 'block', 'crate', 'sword', 'quadruped', 'dragon', 'bird', 'fish', 'serpent', 'spider', 'small_biped'],
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/capabilities') {
    sendJSON(200, getCapabilities());
    return;
  }

  // Run an explicitly approved opt-in plugin action (never auto-enabled)
  if (method === 'POST' && pathname === '/api/plugin-run') {
    const pluginId = String(body?.plugin || '').trim();
    const action = String(body?.action || '').trim();
    const enabled = body?.plugins || [];
    const out = await runPluginAction(pluginId, action, body?.input || {}, enabled, { workspaceRoot });
    sendJSON(200, out);
    return;
  }

  // Generate starter Bedrock preset
  if (method === 'POST' && pathname === '/api/presets') {
    const preset = String(body?.preset || 'humanoid');
    const identifier = body?.identifier ? String(body.identifier) : null;
    const project = createPresetProject(preset, identifier);
    sendJSON(200, {
      summary: getProjectSummary(project),
      geometry: compileBedrockGeometry(project),
      validation: validateProject(project),
    });
    return;
  }

  // List safe Bedrock files in workspace
  if (method === 'GET' && pathname === '/api/files') {
    const files = listWorkspaceFiles(workspaceRoot);
    sendJSON(200, { files });
    return;
  }

  // Read a jailed workspace file (.json, .bbmodel, .png, .obj, .mtl, .gltf)
  if (method === 'GET' && pathname === '/api/files/read') {
    const rel = query.get('path') || '';
    const full = resolveJailedPath(workspaceRoot, rel, { mustBeFile: true });
    const ext = extname(full).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      sendJSON(400, { error: `Unsupported file extension '${ext}'` });
      return;
    }
    if (ext === '.png') {
      const buf = readFileSync(full);
      if (query.get('format') === 'raw') {
        sendBinary(200, 'image/png', buf);
      } else {
        sendJSON(200, { path: rel, content_type: 'image/png', size: buf.length, base64: buf.toString('base64') });
      }
      return;
    }
    if (ext === '.obj' || ext === '.mtl' || ext === '.stl') {
      const buf = readFileSync(full);
      sendJSON(200, {
        path: rel,
        content_type: ext === '.stl' ? 'model/stl' : 'text/plain',
        size: buf.length,
        ...(ext === '.stl' ? { base64: buf.toString('base64') } : { text: buf.toString('utf8') }),
      });
      return;
    }
    const raw = parseJSONWithComments(readFileSync(full, 'utf8'));
    if (ext === '.gltf') {
      sendJSON(200, { path: rel, raw });
      return;
    }
    const project = parseAnyBedrockJSON(raw);
    sendJSON(200, {
      path: rel,
      summary: getProjectSummary(project),
      raw,
      validation: validateProject(project),
    });
    return;
  }

  // Write a jailed workspace file (.json, .bbmodel, .gltf, .png, .obj, .mtl, .stl)
  if (method === 'POST' && pathname === '/api/files/write') {
    const rel = String(body?.path || '');
    const ext = extname(rel).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      sendJSON(400, { error: `Unsupported file extension '${ext}'` });
      return;
    }
    const full = resolveJailedPath(workspaceRoot, rel);
    mkdirSync(dirname(full), { recursive: true });
    let buf;
    if (ext === '.png' || ext === '.stl') {
      if (typeof body?.base64 !== 'string') {
        sendJSON(400, { error: `Writing '${ext}' requires string field \`base64\`` });
        return;
      }
      buf = Buffer.from(body.base64, 'base64');
    } else if (body?.data && typeof body.data === 'object') {
      buf = Buffer.from(JSON.stringify(body.data, null, 2) + '\n', 'utf8');
    } else if (typeof body?.text === 'string') {
      buf = Buffer.from(body.text, 'utf8');
    } else {
      sendJSON(400, { error: 'Provide JSON object `data`, string `text`, or binary `base64`' });
      return;
    }
    writeFileSync(full, buf);
    sendJSON(200, { saved: rel, bytes: buf.length });
    return;
  }

  // Delete a jailed workspace file
  if (method === 'DELETE' && pathname === '/api/files') {
    const rel = query.get('path') || String(body?.path || '');
    const full = resolveJailedPath(workspaceRoot, rel, { mustBeFile: true });
    unlinkSync(full);
    sendJSON(200, { deleted: rel });
    return;
  }

  // Export a complete Bedrock asset pack (and optional .mcaddon) into a jailed workspace folder
  if (method === 'POST' && pathname === '/api/export-pack') {
    const project = coerceProject(body?.model);
    const outDirRel = String(body?.out_dir || 'export_pack');
    resolveJailedPath(workspaceRoot, outDirRel);
    const tex = loadOptionalTexture(body, workspaceRoot);
    const runtimeOnly = Boolean(body?.runtime_only);
    const metaOut = {};
    const rawRp = typeof body?.rp_assets === 'object' && body.rp_assets ? { ...body.rp_assets } : {};
    if (body?.sounds !== undefined) rawRp.sounds = body.sounds;
    if (body?.particles !== undefined) rawRp.particles = body.particles;
    if (body?.placeholder_sounds === true) rawRp.placeholder_sounds = true;
    if (body?.placeholder_particles === true) rawRp.placeholder_particles = true;
    const hasRpOverrides = Object.keys(rawRp).length > 0;
    const artifacts = buildBedrockPackArtifacts(project, {
      name: body?.name || project.identifier,
      displayName: body?.display_name,
      texturePng: tex?.png || null,
      runtimeOnly,
      workspaceRoot,
      metaOut,
      includeExports: !runtimeOnly && body?.include_exports !== false,
      includeTurnaround: !runtimeOnly && body?.include_turnaround !== false,
      includeBehaviorPack: Boolean(body?.include_behavior_pack || body?.mcaddon_path || body?.archetype || body?.behavior || body?.movement),
      includeAssets: Boolean(body?.include_assets || body?.mcaddon_path || hasRpOverrides),
      rpAssets: hasRpOverrides ? rawRp : undefined,
      clientEntity: body?.client_entity,
      renderController: body?.render_controller,
      archetype: body?.archetype,
      movement: body?.movement,
      behavior: body?.behavior,
      spawnRules: body?.spawn_rules,
      lootTable: body?.loot_table,
      includeTestFunction: Boolean(body?.include_test_function),
      entityIdentifier: body?.entity_identifier,
      health: body?.health,
      movementSpeed: body?.movement_speed,
      spawnEggBase: body?.spawn_egg_base,
      spawnEggOverlay: body?.spawn_egg_overlay,
      showLocators: Boolean(body?.show_locators),
      locatorsXray: Boolean(body?.locators_xray),
    });
    const written = [];
    for (const [rel, data] of Object.entries(artifacts)) {
      const targetRel = join(outDirRel, rel).replace(/\\/g, '/');
      const full = resolveJailedPath(workspaceRoot, targetRel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, data);
      written.push({ path: targetRel, bytes: Buffer.byteLength(data) });
    }
    let mcaddonInfo = null;
    if (body?.mcaddon_path) {
      const rpFiles = {};
      const bpFiles = {};
      for (const [k, v] of Object.entries(artifacts)) {
        if (k.startsWith('behavior_pack/')) bpFiles[k.slice('behavior_pack/'.length)] = v;
        else rpFiles[k] = v;
      }
      const mcBuf = buildMcaddonBuffer({ name: body?.name || project.identifier, rpFiles, bpFiles });
      const mcFull = resolveJailedPath(workspaceRoot, String(body.mcaddon_path));
      mkdirSync(dirname(mcFull), { recursive: true });
      writeFileSync(mcFull, mcBuf);
      mcaddonInfo = { path: String(body.mcaddon_path), bytes: mcBuf.length };
    }
    const validation = body?.validate_pack !== false ? validateFullPack(artifacts, { allowPlaceholderSounds: rawRp.placeholder_sounds === true }) : null;
    sendJSON(200, { out_dir: outDirRel, mcaddon: mcaddonInfo, placeholder_assets: metaOut.placeholder_assets || [], validation, files: written });
    return;
  }

  // Whole-pack RP+BP validator on a jailed workspace directory
  if (method === 'POST' && pathname === '/api/validate-pack') {
    const dirRel = String(body?.path || '.');
    const dirAbs = resolveJailedPath(workspaceRoot, dirRel);
    sendJSON(200, validateFullPack(dirAbs, { targetVersion: body?.target_version || '1.21.0' }));
    return;
  }

  // Generate a clean procedural creature rig
  if (method === 'POST' && pathname === '/api/create-creature') {
    const template = String(body?.template || 'quadruped');
    const proj = createCreatureTemplate(template, body?.identifier || null, body?.params || {});
    let paintSummary = null;
    if (body?.texture_preset) {
      const painted = applyTexturePreset(proj, { preset: String(body.texture_preset), palette: body?.palette });
      attachEmbeddedTexturePNG(proj, painted.png, `${proj.identifier}.png`);
      paintSummary = { preset: painted.preset, ops_applied: painted.ops_applied, zones_painted: painted.zones_painted };
    }
    sendJSON(200, { template, params: body?.params || {}, paint: paintSummary, summary: getProjectSummary(proj), geometry: compileBedrockGeometry(proj) });
    return;
  }

  // Inspect / validate a Bedrock model payload
  if (method === 'POST' && pathname === '/api/validate') {
    const project = coerceProject(body?.model ?? body);
    const report = validateProject(project, { check_uv_overlaps: body?.check_uv_overlaps !== false });
    sendJSON(200, {
      summary: getProjectSummary(project),
      geometries: isModernBedrockGeo(body?.model ?? body) ? listGeometries(body?.model ?? body) : [],
      visible_box: calculateVisibleBox(project, true),
      validation: report,
    });
    return;
  }

  // Apply declarative editing operations to a model and return updated geometry
  if (method === 'POST' && pathname === '/api/edit') {
    const project = coerceProject(body?.model);
    const beforeProj = body?.dry_run ? cloneProject(project) : null;
    const ops = Array.isArray(body?.ops) ? body.ops : [];
    const { results, enabled_plugins } = await applyOpsWithPlugins(project, ops, body?.plugins, applyProjectOp, { workspaceRoot });
    const pluginEcho = enabled_plugins.length > 0 ? { enabled_plugins } : {};
    if (body?.dry_run) {
      sendJSON(200, {
        dry_run: true,
        ...pluginEcho,
        results,
        diff: diffProjects(beforeProj, project),
        summary: getProjectSummary(project),
        validation: validateProject(project),
      });
      return;
    }
    sendJSON(200, {
      ...pluginEcho,
      results,
      summary: getProjectSummary(project),
      geometry: compileBedrockGeometry(project),
      validation: validateProject(project),
    });
    return;
  }

  // Convert between Bedrock formats or export OBJ / STL / glTF 2.0
  if (method === 'POST' && pathname === '/api/convert') {
    const target = String(body?.target || 'bedrock').toLowerCase();
    const project = coerceProject(body?.model);
    if (body?.pack_uv) packUVAtlas(project, body.pack_uv);

    if (target === 'bedrock') {
      sendJSON(200, compileBedrockGeometry(project, body?.options || {}));
    } else if (target === 'bedrock_old') {
      sendJSON(200, compileLegacyBedrockGeometry(project, body?.options || {}));
    } else if (target === 'voxel_shape') {
      sendJSON(200, compileVoxelShape(project, body?.options || {}));
    } else if (target === 'bbmodel') {
      sendJSON(200, compileBBModel(project));
    } else if (target === 'animation') {
      sendJSON(200, compileBedrockAnimations(project.animations));
    } else if (target === 'animation_controller') {
      sendJSON(200, compileAnimationControllers(project.animation_controllers));
    } else if (target === 'obj') {
      sendBinary(200, 'text/plain; charset=utf-8', Buffer.from(exportOBJ(project, body?.options || {}), 'utf8'));
    } else if (target === 'stl') {
      sendBinary(200, 'model/stl', exportSTL(project, body?.options || {}));
    } else if (target === 'gltf') {
      const tex = loadOptionalTexture(body, workspaceRoot);
      const png = tex?.png || extractEmbeddedTexturePNG(project);
      sendJSON(200, exportGLTF(project, { ...(body?.options || {}), texturePng: png || null }));
    } else {
      sendJSON(400, { error: `Unsupported target format '${target}'` });
    }
    return;
  }

  // Pack UV atlas (supports optional texture_path / texture_base64 or embedded PNG pixel remapping)
  if (method === 'POST' && pathname === '/api/pack-uv') {
    const project = coerceProject(body?.model);
    const loadedTex = loadOptionalTexture(body, workspaceRoot)?.decoded || null;
    const atlasOpts = { ...(body?.options || {}) };
    if (loadedTex && !atlasOpts.texture) atlasOpts.texture = loadedTex;
    const atlas = packUVAtlas(project, atlasOpts);
    const resp = {
      atlas: { ...atlas, texture: undefined },
      geometry: compileBedrockGeometry(project),
    };
    if (atlas.texture) {
      resp.texture_png_base64 = encodePNG(atlas.texture.width, atlas.texture.height, atlas.texture.rgba).toString('base64');
    }
    sendJSON(200, resp);
    return;
  }

  // Generate UV template texture sheet PNG
  if (method === 'POST' && pathname === '/api/texture-template') {
    const project = coerceProject(body?.model);
    const tex = generateTemplateTexture(project, { scale: body?.scale ?? 4, background: body?.background !== false });
    sendBinary(200, 'image/png', tex.png);
    return;
  }

  // Paint UV-aware pixel-art & procedural texture
  if (method === 'POST' && pathname === '/api/paint') {
    const project = coerceProject(body?.model);
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const baseTex = loadOptionalTexture(body, workspaceRoot)?.decoded || (embeddedPng ? decodePNG(embeddedPng) : null);
    const ops = Array.isArray(body?.ops) ? body.ops : [];
    const painted = await runPaintWithPlugins(
      project,
      ops,
      baseTex,
      body?.plugins,
      { createTexture, applyPaintOp, encodePNG },
      { workspaceRoot }
    );
    const pluginEcho = painted.enabled_plugins.length > 0 ? { enabled_plugins: painted.enabled_plugins } : {};
    if (query.get('format') === 'json') {
      sendJSON(200, {
        ...pluginEcho,
        ops_applied: painted.results.length,
        inspect: inspectTexture(painted.texture, project),
        png_base64: painted.png.toString('base64'),
      });
    } else {
      sendBinary(200, 'image/png', painted.png);
    }
    return;
  }

  // Inspect cube UV coordinates and optional texture coverage
  if (method === 'POST' && pathname === '/api/texture-info') {
    const project = coerceProject(body?.model);
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const tex = loadOptionalTexture(body, workspaceRoot)?.decoded || (embeddedPng ? decodePNG(embeddedPng) : null);
    sendJSON(200, {
      texture_size: [project.texture_width, project.texture_height],
      box_uv: project.box_uv,
      has_embedded_texture: Boolean(embeddedPng),
      uv_map: describeCubeUVMap(project),
      texture_inspect: tex ? inspectTexture(tex, project) : null,
    });
    return;
  }

  // Headless 3D software render to PNG (supports optional texture & locator markers)
  if (method === 'POST' && pathname === '/api/render') {
    const project = coerceProject(body?.model);
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const tex = loadOptionalTexture(body, workspaceRoot)?.decoded || (embeddedPng ? decodePNG(embeddedPng) : null);
    const atTime = Number(body?.time ?? 0);
    const baseEnv = body?.env || {};
    const entPre = body?.entity_json
      ? (body.entity_json?.['minecraft:client_entity']?.description?.scripts?.pre_animation
        || body.entity_json?.['minecraft:attachable']?.description?.scripts?.pre_animation
        || null)
      : null;
    const built = buildPreviewEnv({
      baseEnv,
      lifeSim: body?.life_sim || null,
      variablePlaceholders: body?.variable_placeholders ?? project.variable_placeholders ?? null,
      preAnimation: entPre,
      overrideVariables: baseEnv.variable || baseEnv.v || null,
      time: atTime,
    });
    let pose = body?.pose || null;
    if (!pose && body?.animation) {
      const animProject = parseAnyBedrockJSON(body.animation);
      if (Array.isArray(body?.anim_stack) && body.anim_stack.length > 0) {
        const stackEntries = body.anim_stack.map((item) => {
          const nm = typeof item === 'string' ? item : item.name;
          const anim = resolveAnimationByName(animProject.animations, nm);
          if (!anim) throw new Error(`Animation '${nm}' not found. Available: ${(animProject.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
          return { animation: anim, weight: typeof item === 'object' ? item.weight : undefined, time: typeof item === 'object' ? item.time : undefined };
        });
        pose = sampleAnimationStack(stackEntries, atTime, built.env).pose;
      } else {
        const anim = resolveAnimationByName(animProject.animations, body.animation_name);
        if (body.animation_name && !anim) {
          sendJSON(400, { error: `Animation '${body.animation_name}' not found. Available: ${(animProject.animations || []).map((a) => a.name).join(', ') || '(none)'}` });
          return;
        }
        if (anim) {
          pose = sampleAnimationPose(anim, atTime, built.env).pose;
        }
      }
    } else if (!pose && body?.animation_name) {
      const anim = resolveAnimationByName(project.animations, body.animation_name);
      if (!anim) {
        sendJSON(400, { error: `Animation '${body.animation_name}' not found. Available: ${(project.animations || []).map((a) => a.name).join(', ') || '(none)'}` });
        return;
      }
      pose = sampleAnimationPose(anim, atTime, built.env).pose;
    }
    const refOpt = body?.reference_geo_path
      ? {
          project: parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, String(body.reference_geo_path), { mustBeFile: true }), 'utf8'))),
          offset: Array.isArray(body.reference_offset) ? body.reference_offset.map(Number) : [24, 0, 0],
          ...(body.reference_tint !== undefined ? { tint: body.reference_tint === null ? null : parseColor(body.reference_tint) } : {}),
        }
      : undefined;
    const previewInfo = body?.plugins
      ? await collectPreviewOverlays(project, body.plugins, { ...(body?.plugin_opts || {}), time: atTime })
      : { enabled_plugins: [], cubes: [], overlays: [] };
    const renderProj = previewInfo.cubes.length > 0
      ? (() => { const cp = cloneProject(project); cp.cubes.push(...previewInfo.cubes); return cp; })()
      : project;
    const renderEngine = String(body?.render_engine || 'software').toLowerCase();
    const rendered = renderEngine === 'blender'
      ? await renderProjectWithBlender(renderProj, {
          width: body?.width ?? 512,
          height: body?.height ?? 512,
          view: body?.view || 'iso',
          yaw: body?.yaw,
          pitch: body?.pitch,
          samples: body?.blender_samples ?? 32,
          transparent: Boolean(body?.transparent),
          timeoutMs: body?.blender_timeout ?? 180_000,
          texturePng: tex ? encodePNG(tex.width, tex.height, tex.rgba) : null,
          pose,
        })
      : renderProjectPNG(renderProj, {
          width: body?.width ?? 512,
          height: body?.height ?? 512,
          view: body?.view || 'iso',
          yaw: body?.yaw,
          pitch: body?.pitch,
          mode: body?.mode || (tex ? 'textured' : 'shaded'),
          ssaa: body?.ssaa ?? 1,
          texture_filter: body?.texture_filter,
          perspective_correct: body?.perspective_correct,
          wireframe: Boolean(body?.wireframe),
          showLocators: Boolean(body?.show_locators),
          locatorsXray: Boolean(body?.locators_xray),
          showBounds: Boolean(body?.show_bounds),
          showPivots: Boolean(body?.show_pivots),
          pivotsXray: body?.pivots_xray !== false,
          seatPosition: body?.seat_locator || body?.seat_position || undefined,
          seatMarkerXray: Boolean(body?.seat_xray),
          reference: refOpt,
          ...(body?.treadmill_speed !== undefined ? { treadmillOffset: atTime * Number(body.treadmill_speed || 0) } : {}),
          grid: body?.grid !== false,
          texture: tex,
          pose,
        });
    if (query.get('format') === 'json') {
      sendJSON(200, {
        width: rendered.width,
        height: rendered.height,
        triangles: rendered.triangles ?? null,
        reference_triangles: rendered.reference_triangles ?? 0,
        render_engine: rendered.render_engine,
        engine: rendered.engine,
        ...(rendered.mode ? { mode: rendered.mode } : {}),
        ...(rendered.ssaa ? { ssaa: rendered.ssaa } : {}),
        ...(rendered.texture_filter ? { texture_filter: rendered.texture_filter } : {}),
        ...(rendered.perspective_correct !== undefined ? { perspective_correct: rendered.perspective_correct } : {}),
        ...(rendered.blender_version ? { blender_version: rendered.blender_version } : {}),
        ...(rendered.samples ? { samples: rendered.samples } : {}),
        duration_ms: rendered.duration_ms,
        ...(previewInfo.enabled_plugins.length > 0 ? { enabled_plugins: previewInfo.enabled_plugins, preview_overlays: previewInfo.overlays } : {}),
        png_base64: rendered.png.toString('base64'),
      });
    } else {
      sendBinary(200, 'image/png', rendered.png);
    }
    return;
  }

  // Render turnaround / animation strip contact sheet PNG
  if (method === 'POST' && pathname === '/api/render-sheet') {
    const project = coerceProject(body?.model);
    const embeddedPng = extractEmbeddedTexturePNG(project);
    const tex = loadOptionalTexture(body, workspaceRoot)?.decoded || (embeddedPng ? decodePNG(embeddedPng) : null);
    let frames = [];
    if (body?.animation || body?.animation_name) {
      const animProject = body?.animation ? parseAnyBedrockJSON(body.animation) : project;
      const anim = resolveAnimationByName(animProject.animations, body?.animation_name);
      if (body?.animation_name && !anim) {
        sendJSON(400, { error: `Animation '${body.animation_name}' not found. Available: ${(animProject.animations || []).map((a) => a.name).join(', ') || '(none)'}` });
        return;
      }
      if (anim) {
        const count = Math.max(2, Math.min(16, Number(body?.frames ?? 6)));
        const duration = Number(body?.duration ?? (anim.length > 0 ? anim.length : 1));
        const baseEnv = body?.env || {};
        const entPre = body?.entity_json
          ? (body.entity_json?.['minecraft:client_entity']?.description?.scripts?.pre_animation
            || body.entity_json?.['minecraft:attachable']?.description?.scripts?.pre_animation
            || null)
          : null;
        for (let i = 0; i < count; i++) {
          const ft = (duration * i) / count;
          const built = buildPreviewEnv({
            baseEnv,
            lifeSim: body?.life_sim || null,
            variablePlaceholders: body?.variable_placeholders ?? project.variable_placeholders ?? null,
            preAnimation: entPre,
            overrideVariables: baseEnv.variable || baseEnv.v || null,
            time: ft,
          });
          frames.push({
            view: body?.view || 'iso',
            pose: sampleAnimationPose(anim, ft, built.env).pose,
            ...(body?.treadmill_speed !== undefined ? { treadmillOffset: ft * Number(body.treadmill_speed || 0) } : {}),
          });
        }
      }
    } else {
      const views = Array.isArray(body?.views) && body.views.length > 0 ? body.views : ['iso', 'front', 'right', 'back'];
      frames = views.map((v) => ({ view: v }));
    }
    const refOptSheet = body?.reference_geo_path
      ? {
          project: parseAnyBedrockJSON(parseJSONWithComments(readFileSync(resolveJailedPath(workspaceRoot, String(body.reference_geo_path), { mustBeFile: true }), 'utf8'))),
          offset: Array.isArray(body.reference_offset) ? body.reference_offset.map(Number) : [24, 0, 0],
          ...(body.reference_tint !== undefined ? { tint: body.reference_tint === null ? null : parseColor(body.reference_tint) } : {}),
        }
      : undefined;
    const sheet = renderContactSheetPNG(project, {
      cellWidth: body?.cell_width ?? 256,
      cellHeight: body?.cell_height ?? 256,
      cols: body?.cols,
      frames,
      mode: body?.mode || (tex ? 'textured' : 'shaded'),
      ssaa: body?.ssaa ?? 1,
      texture_filter: body?.texture_filter,
      perspective_correct: body?.perspective_correct,
      wireframe: Boolean(body?.wireframe),
      showLocators: Boolean(body?.show_locators),
      locatorsXray: Boolean(body?.locators_xray),
      showBounds: Boolean(body?.show_bounds),
      showPivots: Boolean(body?.show_pivots),
      pivotsXray: body?.pivots_xray !== false,
      seatPosition: body?.seat_locator || body?.seat_position || undefined,
      seatMarkerXray: Boolean(body?.seat_xray),
      reference: refOptSheet,
      grid: body?.grid !== false,
      texture: tex,
    });
    if (query.get('format') === 'json') {
      sendJSON(200, {
        width: sheet.width,
        height: sheet.height,
        frames: sheet.frames,
        render_engine: sheet.render_engine,
        engine: sheet.engine,
        mode: sheet.mode,
        ssaa: sheet.ssaa,
        texture_filter: sheet.texture_filter,
        perspective_correct: sheet.perspective_correct,
        duration_ms: sheet.duration_ms,
        png_base64: sheet.png.toString('base64'),
      });
    } else {
      sendBinary(200, 'image/png', sheet.png);
    }
    return;
  }

  // Author Bedrock animations declaratively
  if (method === 'POST' && pathname === '/api/animate-edit') {
    let anims = body?.animations ? parseBedrockAnimations(body.animations) : [];
    const ops = Array.isArray(body?.ops) ? body.ops : [];
    const enabled = normalizeEnabledPlugins(body?.plugins);
    const tempProj = body?.model ? coerceProject(body.model) : { bones: [], cubes: [], animations: anims };
    tempProj.animations = anims;
    const { results } = await applyOpsWithPlugins(
      tempProj,
      ops,
      enabled,
      (_p, op) => {
        const res = applyAnimationOp(tempProj.animations, op);
        tempProj.animations = res.animations;
        return res.result;
      },
      { workspaceRoot }
    );
    const pluginEcho = enabled.length > 0 ? { enabled_plugins: enabled } : {};
    sendJSON(200, { ...pluginEcho, results, animations: compileBedrockAnimations(tempProj.animations) });
    return;
  }

  // Evaluate / validate Molang expression
  if (method === 'POST' && pathname === '/api/molang') {
    const expr = body?.expression ?? '';
    const check = validateMolang(expr);
    if (!check.ok) {
      sendJSON(400, { ok: false, error: check.error });
      return;
    }
    const value = evalMolang(expr, body?.env || {});
    sendJSON(200, {
      ok: true,
      value,
      symbols: check.symbols,
      unknown_math_functions: check.unknown_math_functions,
      unknown_calls: check.unknown_calls,
      unknown_namespaces: check.unknown_namespaces,
    });
    return;
  }

  // Sample Bedrock animation pose at timestamp
  if (method === 'POST' && pathname === '/api/animate') {
    const animProject = parseAnyBedrockJSON(body?.animations ?? body?.animation ?? body);
    const atTime = Number(body?.time ?? 0);
    const baseEnv = body?.env || {};
    const entPre = body?.entity_json
      ? (body.entity_json?.['minecraft:client_entity']?.description?.scripts?.pre_animation
        || body.entity_json?.['minecraft:attachable']?.description?.scripts?.pre_animation
        || null)
      : null;
    const built = buildPreviewEnv({
      baseEnv,
      variablePlaceholders: body?.variable_placeholders ?? animProject.variable_placeholders ?? null,
      preAnimation: entPre,
      overrideVariables: baseEnv.variable || baseEnv.v || null,
      time: atTime,
    });
    if (Array.isArray(body?.anim_stack) && body.anim_stack.length > 0) {
      const stackEntries = body.anim_stack.map((item) => {
        const nm = typeof item === 'string' ? item : item.name;
        const anim = resolveAnimationByName(animProject.animations, nm);
        if (!anim) throw new Error(`Animation '${nm}' not found. Available: ${(animProject.animations || []).map((a) => a.name).join(', ') || '(none)'}`);
        return { animation: anim, weight: typeof item === 'object' ? item.weight : undefined, time: typeof item === 'object' ? item.time : undefined };
      });
      sendJSON(200, { stack: body.anim_stack, ...sampleAnimationStack(stackEntries, atTime, built.env) });
      return;
    }
    const reqName = body?.name ?? body?.animation_name;
    const anim = resolveAnimationByName(animProject.animations, reqName);
    if (reqName && !anim) {
      sendJSON(400, { error: `Animation '${reqName}' not found. Available: ${(animProject.animations || []).map((a) => a.name).join(', ') || '(none)'}` });
      return;
    }
    if (!anim) {
      sendJSON(400, { error: 'No animation found in payload' });
      return;
    }
    const sampled = sampleAnimationPose(anim, atTime, built.env);
    sendJSON(200, { animation: anim.name, ...sampled });
    return;
  }

  // Diff two Bedrock models
  if (method === 'POST' && pathname === '/api/diff') {
    const a = coerceProject(body?.a);
    const b = coerceProject(body?.b);
    sendJSON(200, diffProjects(a, b));
    return;
  }

  sendJSON(404, { error: `Route not found: ${method} ${pathname}` });
}
