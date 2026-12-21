# Noise Composite & Gradients (`noise_composite`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/noise_composite](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/noise_composite)
- **Author:** the0dll (let_there_be_noise: Momoko; colour_gradient_generator: Ewan Howell) (upstream 1.0.0)
- **License:** No per-plugin license file in upstream folders (clean-room concept reimplementation)

## Summary

Deterministic seeded value/fBm noise, subtle pixel-art grain, and multi-stop gradients (folds let_there_be_noise and colour_gradient_generator).

## Exposed Ops / Actions

`noise_composite` (paint), `multi_gradient` (paint)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/noise_composite/noise_composite.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin noise_composite`
- **HTTP API:** add `"plugins": ["noise_composite"]` to the JSON request body
- **MCP:** add `"plugins": ["noise_composite"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js paint model.bbmodel --plugin noise_composite --op '{"type":"noise_composite","mode":"fbm","amount":0.15,"seed":7}' -o noisy.png
```

**MCP tool call:**
```json
{ "tool": "bedrock_paint_texture", "arguments": { "path": "model.bbmodel", "plugins": ["noise_composite"], "ops": [{ "type": "multi_gradient", "cube": "body", "stops": ["#1a365d","#63b3ed","#ebf8ff"] }], "output_path": "grad.png" } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Deterministic seeded noise only; no interactive brush slider UI.
