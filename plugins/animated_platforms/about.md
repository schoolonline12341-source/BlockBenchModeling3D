# Animated Platforms (Preview-Only) (`animated_platforms`)

- **Class:** `preview` (preview-only — never mutates models or exports)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/animated_platforms](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/animated_platforms)
- **Author:** Cazfps (upstream 1.0.0)
- **License:** No per-plugin license file in upstream folder (clean-room preview concept)

## Summary

Preview-only moving treadmill/ground plane overlay for testing walk/run/swim/fly cycles. Never written to exported assets.

## Exposed Ops / Actions

`build_preview_overlay` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/animated_platforms/animated_platforms.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin animated_platforms`
- **HTTP API:** add `"plugins": ["animated_platforms"]` to the JSON request body
- **MCP:** add `"plugins": ["animated_platforms"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js render model.geo.json --plugin animated_platforms --time 0.5 -o preview.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_render_png", "arguments": { "path": "model.geo.json", "plugins": ["animated_platforms"], "plugin_opts": { "animated_platforms": { "mode": "walk", "speed": 16 } }, "time": 0.5, "output_path": "preview.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Preview-only overlay. Temporary __preview_only__ cubes are never saved or exported.
