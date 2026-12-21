# MC Text Generator (Bitmap & 3D Cubes) (`mc_text_generator`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/mc_text_generator.js](https://github.com/JannisX11/blockbench-plugins/blob/master/plugins/mc_text_generator.js)
- **Author:** SirJain (upstream 2.0.1 (Deprecated upstream))
- **License:** No per-plugin license file upstream (clean-room 5x7 bitmap font)

## Summary

Clean-room 5x7 pixel-font generator producing either RGBA PNG banners or extruded 3D Bedrock cubes (upstream marked Deprecated).

## Exposed Ops / Actions

`add_text_cubes` (geometry), `render_text_png` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/mc_text_generator/mc_text_generator.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin mc_text_generator`
- **HTTP API:** add `"plugins": ["mc_text_generator"]` to the JSON request body
- **MCP:** add `"plugins": ["mc_text_generator"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin mc_text_generator --dry-run --op '{"type":"add_text_cubes","text":"HI"}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["mc_text_generator"], "plugin_action": { "plugin": "mc_text_generator", "action": "render_text_png", "input": { "text": "HI", "color": "#ffffff" } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Upstream plugin is marked Deprecated (SirJain 2.0.1). Clean-room 5x7 uppercase ASCII glyph set (A-Z, 0-9, !, -, ., ?).
