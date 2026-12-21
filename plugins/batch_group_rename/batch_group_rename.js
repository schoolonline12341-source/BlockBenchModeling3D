/**
 * Opt-in plugin: batch_group_rename (folds duplicate_renamer).
 * Safe literal find/replace, prefix/suffix, sequential numbering, and duplicate disambiguation.
 * Clean-room concept reimplementation. Zero side effects on import.
 */

export default {
  id: 'batch_group_rename',
  geometry_ops: {
    batch_rename(project, op) {
      const targetType = op.target_type || 'bones';
      const prefix = op.prefix ? String(op.prefix) : '';
      const suffix = op.suffix ? String(op.suffix) : '';
      const find = op.find ? String(op.find) : '';
      const replace = op.replace !== undefined ? String(op.replace) : '';
      const filterNames = Array.isArray(op.names) ? new Set(op.names.map(String)) : null;
      const startIndex = Number.isInteger(op.start_index) ? op.start_index : 1;
      const renamed = [];

      const applyList = (items, kind, onRename) => {
        let idx = startIndex;
        for (const item of items) {
          if (filterNames && !filterNames.has(item.name)) continue;
          const oldName = item.name;
          let next = find ? oldName.split(find).join(replace) : oldName;
          if (op.pattern) {
            next = String(op.pattern).replace('{name}', next).replace('{index}', String(idx++));
          }
          next = `${prefix}${next}${suffix}`;
          if (next !== oldName) {
            item.name = next;
            onRename(oldName, next);
            renamed.push({ kind, from: oldName, to: next });
          }
        }
      };

      const boneMap = new Map();
      if (targetType === 'bones' || targetType === 'all') {
        applyList(project.bones, 'bone', (oldN, newN) => boneMap.set(oldN, newN));
        if (boneMap.size > 0) {
          for (const b of project.bones) {
            if (b.parent && boneMap.has(b.parent)) b.parent = boneMap.get(b.parent);
          }
          for (const c of project.cubes) {
            if (c.bone && boneMap.has(c.bone)) c.bone = boneMap.get(c.bone);
          }
          for (const l of project.locators || []) {
            if (l.bone && boneMap.has(l.bone)) l.bone = boneMap.get(l.bone);
          }
        }
      }
      if (targetType === 'cubes' || targetType === 'all') {
        applyList(project.cubes, 'cube', () => {});
      }
      return { renamed_count: renamed.length, renamed };
    },

    resolve_duplicates(project, op) {
      const targetType = op.target_type || 'all';
      const sep = op.separator !== undefined ? String(op.separator) : '_';
      const resolved = [];

      const dedupe = (items, kind) => {
        const seen = new Set();
        for (const item of items) {
          if (!seen.has(item.name)) {
            seen.add(item.name);
            continue;
          }
          let n = 2;
          while (seen.has(`${item.name}${sep}${n}`)) n++;
          const oldName = item.name;
          const next = `${oldName}${sep}${n}`;
          item.name = next;
          seen.add(next);
          resolved.push({ kind, from: oldName, to: next });
        }
      };

      if (targetType === 'bones' || targetType === 'all') dedupe(project.bones, 'bone');
      if (targetType === 'cubes' || targetType === 'all') dedupe(project.cubes, 'cube');
      return { resolved_count: resolved.length, resolved };
    },
  },
};
