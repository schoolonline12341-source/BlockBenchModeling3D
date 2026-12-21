# Outline Creator (`outline_creator`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/outline_creator.js](https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/outline_creator.js)
- **Author:** Wither (upstream 1.2.1)
- **License:** No per-plugin license file upstream (clean-room concept reimplementation)

## Summary

Generates inverted-hull silhouette outline cubes via positive inflate and optional negative-scale flag metadata.

## Exposed Ops / Actions

`create_outline` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/outline_creator/outline_creator.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin outline_creator`
- **HTTP API:** add `"plugins": ["outline_creator"]` to the JSON request body
- **MCP:** add `"plugins": ["outline_creator"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin outline_creator --dry-run --op '{"type":"create_outline","thickness":0.35}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["outline_creator"], "dry_run": true, "ops": [{ "type": "create_outline", "thickness": 0.35 }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Uses positive inflate shell by default so geometry validates cleanly; pass negative_inflate_hint: true only when targeting inverted-hull shaders.
