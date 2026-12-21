# glTF 2.0 Importer (`gltf_importer`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_importer](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_importer)
- **Author:** 0x13F (upstream 1.2.1)
- **License:** MIT (LICENSE.MD present upstream; clean-room pure-JS implementation)

## Summary

Pure-JS glTF 2.0 JSON importer converting node hierarchy into Bedrock bones and bounding-box or voxelized cubes with scale conversion.

## Exposed Ops / Actions

`import_gltf` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/gltf_importer/gltf_importer.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin gltf_importer`
- **HTTP API:** add `"plugins": ["gltf_importer"]` to the JSON request body
- **MCP:** add `"plugins": ["gltf_importer"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js plugin-run gltf_importer import_gltf --plugin gltf_importer --input @model_gltf_input.json -o imported.json
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "plugins": ["gltf_importer"], "plugin_action": { "plugin": "gltf_importer", "action": "import_gltf", "input": { "name": "prop", "scale": 16, "gltf": { "nodes": [], "meshes": [] } } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Supports pure-JS glTF 2.0 JSON (inline data URI buffers or accessor min/max bounds). External .bin files and PBR shaders are not loaded.
