# Shape Generator (Gap Shapes) (`shape_generator`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/shape_generator.js](https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/shape_generator.js)
- **Author:** dragonmaster95 (upstream 0.0.4)
- **License:** No per-plugin license file upstream (clean-room concept reimplementation)

## Summary

Adds 6 procedural Bedrock shapes missing from built-in shapes.js: sphere, torus, cone, stairs, prism, and spiral.

## Exposed Ops / Actions

`add_extra_shape` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/shape_generator/shape_generator.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin shape_generator`
- **HTTP API:** add `"plugins": ["shape_generator"]` to the JSON request body
- **MCP:** add `"plugins": ["shape_generator"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin shape_generator --dry-run --op '{"type":"add_extra_shape","shape":"torus","radius":6,"segments":12}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["shape_generator"], "dry_run": true, "ops": [{ "type": "add_extra_shape", "shape": "sphere", "radius": 5, "layers": 7 }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Covers the 6 shapes absent from built-in src/core/shapes.js (sphere, torus, cone, stairs, prism, spiral).
