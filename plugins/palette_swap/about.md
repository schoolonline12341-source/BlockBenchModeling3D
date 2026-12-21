# Palette Swap (`palette_swap`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/palette_swap](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/palette_swap)
- **Author:** Cmetanochkaa (Cmetanochka Creations) (upstream 2.2.0)
- **License:** Custom Cmetanochka Creations license (clean-room reimplementation; zero upstream code copied; credited per license)

## Summary

Clean-room HSL hue-family clustering & deterministic palette recoloring for Bedrock PNG textures.

## Exposed Ops / Actions

`palette_swap` (paint), `analyze_palette` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/palette_swap/palette_swap.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin palette_swap`
- **HTTP API:** add `"plugins": ["palette_swap"]` to the JSON request body
- **MCP:** add `"plugins": ["palette_swap"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js paint model.bbmodel --plugin palette_swap --op '{"type":"palette_swap","hue_shift":120}' -o recolored.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_paint_texture", "arguments": { "path": "model.bbmodel", "plugins": ["palette_swap"], "ops": [{ "type": "palette_swap", "hue_shift": 120 }], "output_path": "recolored.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Clean-room HSL hue-family swap; zero upstream code copied (credited to Cmetanochka Creations per license).
