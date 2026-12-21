# Brush Extras (Clone, Smudge, Scatter) (`brush_extras`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/smudge_brush](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/smudge_brush)
- **Author:** JannisX11 (clone_brush, smudge_brush); SnaveSutit & Embody Games (brush_tuna) (upstream 1.0.0 / 1.1.1 / 1.0.6)
- **License:** GPL-3.0 upstream for smudge_brush; no license file for clone_brush/brush_tuna (100% clean-room reimplementation; zero upstream code copied)

## Summary

Adds headless clone_brush, smudge_brush, and scatter_brush paint ops (folds clone_brush, smudge_brush, and brush_tuna).

## Exposed Ops / Actions

`clone_brush` (paint), `smudge_brush` (paint), `scatter_brush` (paint)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/brush_extras/brush_extras.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin brush_extras`
- **HTTP API:** add `"plugins": ["brush_extras"]` to the JSON request body
- **MCP:** add `"plugins": ["brush_extras"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js paint model.bbmodel --plugin brush_extras --op '{"type":"scatter_brush","color":"#ffd166","radius":6,"count":24}' -o brushed.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_paint_texture", "arguments": { "path": "model.bbmodel", "plugins": ["brush_extras"], "ops": [{ "type": "smudge_brush", "x0": 4, "y0": 4, "x1": 12, "y1": 12, "radius": 2 }], "output_path": "brushed.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Headless coordinate-based brush ops. Upstream smudge_brush is GPL-3.0; zero upstream code copied.
