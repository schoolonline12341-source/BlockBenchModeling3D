# Texture Downscaler (`texture_downscaler`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/texture_downscaler](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/texture_downscaler)
- **Author:** 0x13F (upstream 1.0.0)
- **License:** MIT (LICENSE.MD present upstream; clean-room implementation)

## Summary

Integer nearest-neighbor or box-average texture downscaler with synchronized project UV & resolution scaling.

## Exposed Ops / Actions

`scale_uv_space` (geometry), `downscale_texture` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/texture_downscaler/texture_downscaler.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin texture_downscaler`
- **HTTP API:** add `"plugins": ["texture_downscaler"]` to the JSON request body
- **MCP:** add `"plugins": ["texture_downscaler"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js edit model.geo.json --plugin texture_downscaler --dry-run --op '{"type":"scale_uv_space","factor":0.5}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "path": "model.geo.json", "plugins": ["texture_downscaler"], "plugin_action": { "plugin": "texture_downscaler", "action": "downscale_texture", "input": { "factor": 2, "method": "nearest", "texture_base64": "..." } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Integer downscale factors (2..16) only; non-integer resampling intentionally omitted to protect pixel-art sharpness.
