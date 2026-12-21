# True Mirror (`true_mirror`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/true_mirror](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/true_mirror)
- **Author:** Kegoscho (upstream 1.0.0)
- **License:** MIT (LICENSE.MD present upstream; clean-room implementation)

## Summary

Exact cross-plane mirror across X, Y, or Z for selected bones/cubes with pivot/rotation reflection, UV flip, and paired naming.

## Exposed Ops / Actions

`true_mirror` (geometry)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/true_mirror/true_mirror.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin true_mirror`
- **HTTP API:** add `"plugins": ["true_mirror"]` to the JSON request body
- **MCP:** add `"plugins": ["true_mirror"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin true_mirror --dry-run --op '{"type":"true_mirror","targets":["left_arm"],"axis":"x","plane":0}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["true_mirror"], "dry_run": true, "ops": [{ "type": "true_mirror", "targets": ["left_arm"], "axis": "x", "mirror_uv": true }] } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Arbitrary axis-aligned reflection planes only (X, Y, or Z).
