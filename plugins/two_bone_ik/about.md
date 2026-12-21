# IK Tools Extension (FABRIK, Aim, Spline, Blend) (`two_bone_ik`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/two_bone_ik](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/two_bone_ik)
- **Author:** dh (upstream 2.6.1)
- **License:** No per-plugin license file in upstream folder (clean-room concept reimplementation)

## Summary

Extends built-in 2-bone IK with FABRIK multi-bone chains, aim/look-at IK, cubic spline IK, IK/FK blending, and frame-range baking.

## Exposed Ops / Actions

`solve_fabrik_ik` (animation), `solve_aim_ik` (animation), `solve_spline_ik` (animation), `bake_ik_range` (animation)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/two_bone_ik/two_bone_ik.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin two_bone_ik`
- **HTTP API:** add `"plugins": ["two_bone_ik"]` to the JSON request body
- **MCP:** add `"plugins": ["two_bone_ik"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js animate-edit --in anim.animation.json --plugin two_bone_ik --op '{"type":"solve_aim_ik","animation":"idle","bone":"head","target":[0,18,-16]}' -o out.animation.json
```

**MCP tool call:**
```json
{ "tool": "bedrock_animate_edit", "arguments": { "path": "anim.animation.json", "plugins": ["two_bone_ik"], "ops": [{ "type": "solve_fabrik_ik", "animation": "idle", "bones": ["upper","lower"], "target": [0,4,-8], "blend": 0.8 }], "output_path": "out.animation.json" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Headless solver without interactive gizmo handles. Partial IK/FK blend writes baked rotation keyframes.
