/**
 * Clean-room read-only local Bedrock resource pack indexer.
 * Emits a deterministic JSON manifest of IDs and POSIX-normalized relative paths without
 * copying any asset contents or writing inside `rootDir`.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseJSONWithComments } from './json-safe.js';

function dedupeSortLinks(list) {
  const byEntity = new Map();
  for (const item of list) {
    if (!byEntity.has(item.entity)) {
      byEntity.set(item.entity, {
        entity: item.entity,
        geometries: new Set(),
        textures: new Set(),
        animations: new Set(),
      });
    }
    const rec = byEntity.get(item.entity);
    for (const v of item.geometries) rec.geometries.add(v);
    for (const v of item.textures) rec.textures.add(v);
    for (const v of item.animations) rec.animations.add(v);
  }
  return [...byEntity.values()]
    .map((r) => ({
      entity: r.entity,
      geometries: [...r.geometries].sort(),
      textures: [...r.textures].sort(),
      animations: [...r.animations].sort(),
    }))
    .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0));
}

export function indexResourcePack(rootDir, opts = {}) {
  if (typeof rootDir !== 'string' || !rootDir || !existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Not a directory: ${rootDir}`);
  }
  const rootReal = realpathSync(rootDir);
  const maxBytes = Number(opts.maxBytes || 64 * 1024 * 1024);
  const includeLinks = opts.includeLinks === true;

  const geometries = [];
  const animations = [];
  const controllers = [];
  const entities = [];
  const renderControllers = [];
  const textures = [];
  const warnings = [];
  const entityLinks = [];
  const visitedDirs = new Set([rootReal]);

  const walk = (absDir) => {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    ));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(absDir, entry.name);
      let realPath = fullPath;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          realPath = realpathSync(fullPath);
        } catch {
          continue;
        }
        if (realPath !== rootReal && !realPath.startsWith(rootReal + sep)) continue;
        const st = statSync(realPath);
        isDir = st.isDirectory();
        isFile = st.isFile();
      }
      if (isDir) {
        if (visitedDirs.has(realPath)) continue;
        visitedDirs.add(realPath);
        walk(fullPath);
        continue;
      }
      if (!isFile) continue;

      const rel = relative(rootReal, realPath).split(sep).join('/');
      const lower = rel.toLowerCase();
      if (lower.endsWith('.png')) {
        textures.push({ path: rel, ref: rel.slice(0, -4) });
        continue;
      }
      if (!lower.endsWith('.json')) continue;

      let size;
      try {
        size = statSync(realPath).size;
      } catch (err) {
        warnings.push({ file: rel, error: err.message });
        continue;
      }
      if (size > maxBytes) {
        warnings.push({ file: rel, error: `Skipped oversized JSON (${size} bytes > ${maxBytes})` });
        continue;
      }

      let j;
      try {
        j = parseJSONWithComments(readFileSync(realPath, 'utf8'));
      } catch (err) {
        warnings.push({ file: rel, error: err.message });
        continue;
      }
      if (!j || typeof j !== 'object') continue;

      if (Array.isArray(j['minecraft:geometry'])) {
        for (const geo of j['minecraft:geometry']) {
          const id = geo?.description?.identifier;
          if (typeof id === 'string' && id.length > 0) geometries.push({ id, file: rel });
        }
      }
      for (const k of Object.keys(j)) {
        if (k.startsWith('geometry.') && j[k] && typeof j[k] === 'object') {
          geometries.push({ id: k, file: rel });
        }
      }
      if (j.animations && typeof j.animations === 'object' && !Array.isArray(j.animations)) {
        for (const key of Object.keys(j.animations).sort()) {
          if (key.length > 0) animations.push({ id: key, file: rel });
        }
      }
      if (j.animation_controllers && typeof j.animation_controllers === 'object' && !Array.isArray(j.animation_controllers)) {
        for (const key of Object.keys(j.animation_controllers)) {
          if (key.length > 0) controllers.push({ id: key, file: rel });
        }
      }
      const desc = j['minecraft:client_entity']?.description;
      if (desc && typeof desc === 'object' && typeof desc.identifier === 'string' && desc.identifier.length > 0) {
        entities.push({ id: desc.identifier, file: rel });
        if (includeLinks) {
          entityLinks.push({
            entity: desc.identifier,
            geometries: Object.values(desc.geometry || {}).filter((v) => typeof v === 'string'),
            textures: Object.values(desc.textures || {}).filter((v) => typeof v === 'string'),
            animations: Object.values(desc.animations || {}).filter((v) => typeof v === 'string'),
          });
        }
      }
      const rcMap = (j.render_controllers && typeof j.render_controllers === 'object' && !Array.isArray(j.render_controllers))
        ? j.render_controllers
        : ((j['minecraft:render_controllers'] && typeof j['minecraft:render_controllers'] === 'object' && !Array.isArray(j['minecraft:render_controllers']))
          ? j['minecraft:render_controllers']
          : null);
      if (rcMap) {
        for (const key of Object.keys(rcMap)) {
          if (key.length > 0) renderControllers.push({ id: key, file: rel });
        }
      }
    }
  };

  walk(rootReal);

  const sortIdFile = (arr) => {
    const seen = new Set();
    return arr
      .filter((r) => {
        const k = `${r.id}|${r.file}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  };

  const g = sortIdFile(geometries);
  const an = sortIdFile(animations);
  const c = sortIdFile(controllers);
  const e = sortIdFile(entities);
  const rc = sortIdFile(renderControllers);
  const seenTex = new Set();
  const tx = textures
    .filter((t) => (seenTex.has(t.path) ? false : (seenTex.add(t.path), true)))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  warnings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.error < b.error ? -1 : a.error > b.error ? 1 : 0)));

  return {
    root: rootReal,
    counts: {
      geometries: g.length,
      animations: an.length,
      controllers: c.length,
      entities: e.length,
      render_controllers: rc.length,
      textures: tx.length,
      warnings: warnings.length,
    },
    geometries: g,
    animations: an,
    controllers: c,
    entities: e,
    render_controllers: rc,
    textures: tx,
    warnings,
    ...(includeLinks ? { entity_links: dedupeSortLinks(entityLinks) } : {}),
  };
}
