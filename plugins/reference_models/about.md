# Reference Models (Preview-Only) (`reference_models`)

- **Class:** `preview` (preview-only — never mutates models or exports)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/reference_models](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/reference_models)
- **Author:** JannisX11 (animated_reference_models: Muta & ChatGPT) (upstream 1.1.0)
- **License:** No per-plugin license file in upstream folder (clean-room preview concept)

## Summary

Preview-only scale-reference silhouettes (player, block, horse, door) with optional animated idle bob (folds animated_reference_models). Never exported.

## Exposed Ops / Actions

`build_preview_overlay` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/reference_models/reference_models.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin reference_models`
- **HTTP API:** add `"plugins": ["reference_models"]` to the JSON request body
- **MCP:** add `"plugins": ["reference_models"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js render model.geo.json --plugin reference_models -o preview.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_render_png", "arguments": { "path": "model.geo.json", "plugins": ["reference_models"], "plugin_opts": { "reference_models": { "preset": "player", "animated": true } }, "time": 0.25, "output_path": "preview.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Preview-only silhouette overlay (player, block, horse, door). Never exported.
