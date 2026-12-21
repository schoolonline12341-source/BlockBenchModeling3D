# Baked Ambient Occlusion (`baked_ambient_occlusion`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/baked_ambient_occlusion](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/baked_ambient_occlusion)
- **Author:** Kai Salmon (upstream 1.0.0)
- **License:** MIT (LICENSE.MD present upstream; clean-room implementation)

## Summary

Ray-free cube-proximity ambient occlusion baker darkening crevices and ground-contact edges directly on the texture atlas.

## Exposed Ops / Actions

`bake_ao` (paint)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/baked_ambient_occlusion/baked_ambient_occlusion.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin baked_ambient_occlusion`
- **HTTP API:** add `"plugins": ["baked_ambient_occlusion"]` to the JSON request body
- **MCP:** add `"plugins": ["baked_ambient_occlusion"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js paint model.bbmodel --plugin baked_ambient_occlusion --op '{"type":"bake_ao","strength":0.35,"radius":3}' -o ao.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_paint_texture", "arguments": { "path": "model.bbmodel", "plugins": ["baked_ambient_occlusion"], "ops": [{ "type": "bake_ao", "strength": 0.35 }], "output_path": "ao.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Ray-free cube-proximity approximation baked into existing UV rects (not path-traced AO).
