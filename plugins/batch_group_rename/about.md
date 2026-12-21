# Batch Group & Duplicate Renamer (`batch_group_rename`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/batch_group_rename](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/batch_group_rename)
- **Author:** zzz1999 (duplicate_renamer: Gecko) (upstream 1.3.0)
- **License:** No per-plugin license file upstream (clean-room concept reimplementation)

## Summary

Batch prefix, suffix, literal find/replace, and sequential numbering for bones/cubes plus duplicate-name disambiguation (folds duplicate_renamer).

## Exposed Ops / Actions

`batch_rename` (geometry), `resolve_duplicates` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/batch_group_rename/batch_group_rename.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin batch_group_rename`
- **HTTP API:** add `"plugins": ["batch_group_rename"]` to the JSON request body
- **MCP:** add `"plugins": ["batch_group_rename"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin batch_group_rename --dry-run --op '{"type":"batch_rename","target_type":"bones","prefix":"mob_"}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["batch_group_rename"], "dry_run": true, "ops": [{ "type": "resolve_duplicates", "target_type": "all" }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Uses literal string find/replace (no arbitrary regex) for predictable AI edits.
