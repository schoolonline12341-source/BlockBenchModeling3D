# Simplify Cubes (`simplify`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/simplify.js](https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/simplify.js)
- **Author:** ThePinkHacker (upstream 1.0.0)
- **License:** No per-plugin license file upstream (clean-room concept reimplementation)

## Summary

Merges contiguous axis-aligned matching cubes sharing bone/rotation/UV-mode and prunes zero-volume duplicates.

## Exposed Ops / Actions

`simplify_cubes` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/simplify/simplify.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin simplify`
- **HTTP API:** add `"plugins": ["simplify"]` to the JSON request body
- **MCP:** add `"plugins": ["simplify"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin simplify --dry-run --op '{"type":"simplify_cubes"}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["simplify"], "dry_run": true, "ops": [{ "type": "simplify_cubes", "tolerance": 0.001 }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Merges axis-aligned unrotated cubes with identical bone, UV mode, and inflate only.
