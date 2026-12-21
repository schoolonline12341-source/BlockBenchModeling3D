# glTF/OBJ to Minecraft Cube Converter (`gltf_to_minecraft`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_to_minecraft](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/gltf_to_minecraft)
- **Author:** MopicMP (plus mesh_to_cube_converter: Ewan Howell; modded_entity_texture_remapper: Globox_Z) (upstream 0.1.2)
- **License:** MIT (gltf_to_minecraft, modded_entity_texture_remapper); no license file in mesh_to_cube_converter folder (clean-room implementation)

## Summary

Converts glTF JSON or OBJ triangle meshes into greedy-merged Bedrock cubes (folds mesh_to_cube_converter and modded_entity_texture_remapper concepts).

## Exposed Ops / Actions

`obj_to_cubes` (action), `gltf_to_cubes` (action), `remap_texture_uvs` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/gltf_to_minecraft/gltf_to_minecraft.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin gltf_to_minecraft`
- **HTTP API:** add `"plugins": ["gltf_to_minecraft"]` to the JSON request body
- **MCP:** add `"plugins": ["gltf_to_minecraft"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js plugin-run gltf_to_minecraft obj_to_cubes --plugin gltf_to_minecraft --input @mesh_input.json -o cubes.json
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "plugins": ["gltf_to_minecraft"], "plugin_action": { "plugin": "gltf_to_minecraft", "action": "obj_to_cubes", "input": { "name": "statue", "obj": "v 0 0 0...", "voxel_size": 2 } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Surface voxelization with greedy X-run merging; caps output cubes via max_cubes (default 256).
