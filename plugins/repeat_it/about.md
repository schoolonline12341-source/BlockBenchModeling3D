# Repeat It (`repeat_it`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/repeat_it.js](https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/repeat_it.js)
- **Author:** Ocraftyone (upstream 0.0.1)
- **License:** No per-plugin license file upstream (clean-room concept reimplementation)

## Summary

Duplicates cubes or bones in linear, radial, or 3D grid arrays with incremental offset and rotation.

## Exposed Ops / Actions

`repeat_it` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/repeat_it/repeat_it.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin repeat_it`
- **HTTP API:** add `"plugins": ["repeat_it"]` to the JSON request body
- **MCP:** add `"plugins": ["repeat_it"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin repeat_it --dry-run --op '{"type":"repeat_it","target":"body","mode":"linear","count":3,"offset":[6,0,0]}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["repeat_it"], "dry_run": true, "ops": [{ "type": "repeat_it", "target": "body", "mode": "radial", "count": 6, "axis": "y" }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Clones up to 32 linear/radial copies or 8x8x8 grid per call to keep output bounded.
