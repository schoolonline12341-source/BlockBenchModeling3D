# Hitbox Guard (Preview-Only) (`hitbox_guard`)

- **Class:** `preview` (preview-only — never mutates models or exports)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/hitbox_guard](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/hitbox_guard)
- **Author:** Dedou3D (upstream 1.0.0)
- **License:** No per-plugin license file in upstream folder (clean-room preview concept)

## Summary

Preview-only visual wireframe overlay comparing entity collision_box against visible cube bounds. Never written to exported assets.

## Exposed Ops / Actions

`build_preview_overlay` (action), `check_bounds` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/hitbox_guard/hitbox_guard.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin hitbox_guard`
- **HTTP API:** add `"plugins": ["hitbox_guard"]` to the JSON request body
- **MCP:** add `"plugins": ["hitbox_guard"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js render model.geo.json --plugin hitbox_guard -o preview.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_render_png", "arguments": { "path": "model.geo.json", "plugins": ["hitbox_guard"], "output_path": "preview.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Preview-only collision corner posts + bounds check helper. Does not alter behavior pack files.
