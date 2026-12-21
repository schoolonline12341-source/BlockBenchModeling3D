/**
 * Opt-in plugin: asset_browser (headless workspace/RP asset index & search).
 * Read-only utility plugin — never mutates projects or escapes allowed root.
 * Zero side effects on import.
 */

import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_EXTS = {
  geo: (n) => n.endsWith('.geo.json'),
  animation: (n) => n.endsWith('.animation.json'),
  controller: (n) => n.endsWith('.animation_controller.json') || n.endsWith('.render_controllers.json'),
  bbmodel: (n) => n.endsWith('.bbmodel'),
  png: (n) => n.endsWith('.png'),
};

function classify(name) {
  for (const [k, fn] of Object.entries(ALLOWED_EXTS)) {
    if (fn(name)) return k;
  }
  return null;
}

function walk(dir, root, out, maxDepth = 4, depth = 0) {
  if (depth > maxDepth || !fs.existsSync(dir)) return;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walk(full, root, out, maxDepth, depth + 1);
    } else {
      const kind = classify(ent.name);
      if (!kind) continue;
      const st = fs.statSync(full);
      out.push({ path: path.relative(root, full).replace(/\\/g, '/'), kind, bytes: st.size });
    }
  }
}

export default {
  id: 'asset_browser',
  actions: {
    search_assets(input = {}, ctx = {}) {
      const root = path.resolve(ctx.workspaceRoot || process.cwd());
      const subDir = input.dir ? path.resolve(root, String(input.dir)) : root;
      const rel = path.relative(root, subDir);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('asset_browser: dir escapes workspace root');
      }
      const query = String(input.query || '').toLowerCase();
      const typeFilter = input.type || 'all';
      const limit = Math.max(1, Math.min(200, Math.floor(Number(input.limit ?? 50))));
      const found = [];
      walk(subDir, root, found);
      const filtered = found
        .filter((f) => typeFilter === 'all' || f.kind === typeFilter)
        .filter((f) => !query || f.path.toLowerCase().includes(query))
        .slice(0, limit);
      return { root: path.relative(root, subDir) || '.', total_scanned: found.length, matches: filtered.length, items: filtered };
    },
  },
};
