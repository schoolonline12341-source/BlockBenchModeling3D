# Meshy (Bedrock Poly-Mesh Exporter) (`meshy`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/meshy](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/meshy)
- **Author:** Shadowkitten47 (upstream 1.0.5)
- **License:** GPL-3.0 upstream (100% clean-room reimplementation of the Bedrock poly_mesh concept; zero upstream code copied)

## Summary

Clean-room Bedrock poly_mesh generator and OBJ-to-poly_mesh converter gated on format_version >= 1.21.0.

## Exposed Ops / Actions

`export_poly_mesh` (action), `obj_to_poly_mesh` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/meshy/meshy.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin meshy`
- **HTTP API:** add `"plugins": ["meshy"]` to the JSON request body
- **MCP:** add `"plugins": ["meshy"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js plugin-run meshy obj_to_poly_mesh --plugin meshy --input @obj_mesh.json -o mesh.geo.json
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "plugins": ["meshy"], "plugin_action": { "plugin": "meshy", "action": "export_poly_mesh", "input": { "target_version": "1.21.0", "project": {} } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Gated on target_version >= 1.21.0. Upstream is GPL-3.0; this is a 100% clean-room concept reimplementation with zero upstream code copied.
