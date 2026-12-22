# Two-Tier Renderer & Visual Inspection

Rendering is mandatory in the golden loop: inspect the PNG(s) yourself before declaring success. Always trust the metadata returned by the renderer (`render_engine`, `engine`, `mode`, `ssaa`, `texture_filter`, `perspective_correct`, `duration_ms`) over assumptions.

## Tier 1 — Built-in software renderer (default fast loop)

Pure Node.js Z-buffered rasterizer (`render_engine: "software"`, `engine: "node"`). Fast enough for repeated agent iterations.

| Task | Recommended options | Why |
| --- | --- | --- |
| Overall look check (default) | `--mode lit --size 512x512` (`ssaa: 1`, `texture_filter: bilinear`, `perspective_correct: true`) | Lambert + hemisphere ambient + `src-over` alpha blending for translucent texels. |
| Pixel-exact texture / UV inspection | `--mode textured` (or `lit`) `--texture-filter nearest` | Disables bilinear smoothing so individual texels and seams stay sharp. |
| Edge quality on hero still | `--mode lit --ssaa 2` (or `4`) | Box-downscales color and min-downsamples depth; wireframe/locator/bound overlays remain crisp 1px. |
| Seam / UV overlap audit | `--mode uv_heatmap` | Forces `nearest`; red = overlapping faces, amber = mirrored faces. |
| Winding / shading sanity | `--mode normals` or `--mode wireframe` | Forces `nearest`; exposes inverted or missing faces and hidden interior geometry. |
| Legacy affine / exact diffing | `--mode textured --texture-filter nearest --no-perspective-correct --ssaa 1` | Reproduces affine UV interpolation or pre-upgrade nearest baselines. |

Useful diagnostic overlays (preview-only; never written into `.geo.json`):
- `--show-locators` / `--locators-xray`
- `--show-bounds` (gold `visible_bounds`, cyan `collision_box`)
- `--show-pivots` (RGB pivot axes + hierarchy connectors)
- `--seat-marker x,y,z|locatorName`, `--reference-geo <ref.geo.json>`, `--treadmill-speed <n>`

### Camera presets & contact sheets

- Single angle: `--view iso|front|back|left|right|top|bottom` or explicit `--yaw <deg> --pitch <deg>`.
- Turnaround sheet: `render-sheet <model> --views iso,front,right,back -o sheet.png`.
- Animation strip: `render-sheet <model> --anim <anim.json> --anim-name <name> --frames 6 -o strip.png`. Inspect multiple frames — one frame hides clipping, foot sliding, and inverted rotations.

## Tier 2 — Optional Blender beauty renderer

Opt-in only (`--render-engine blender`, MCP `render_engine: "blender"`). Check `bedrock-bb engine` first:

- `blender_available: true` → runs `scripts/blender_render.py` via `BEDROCK_BLENDER_BIN` or `blender` on `PATH` (Cycles CPU, `AgX` falling back to `Filmic`, sun + fill light, `Closest` texture interpolation so pixel art stays crisp).
- Key flags: `--blender-samples 32`, `--transparent`, `--blender-timeout 180000`.
- `blender_available: false` or `blender_not_found` → fall back to `--render-engine software` and report honestly that Blender was unavailable.
- `blender_failed` / `blender_timeout` → read the structured `fix` tail (stderr or timeout hint); retry with fewer samples, larger timeout, or `--render-engine software`.

## What to look for when inspecting PNGs

1. Silhouette matches the requested creature (proportions, limb count, wings/fins/tail).
2. Front vs. back orientation matches Bedrock convention (`north` = `-Z` is front).
3. No floating cubes, disconnected limbs, inverted normals, or obvious clipping during animation frames.
4. Texture colors, eyes, and markings align to the intended faces; check `uv_heatmap` if anything smears or doubles.
5. Translucent panes/glows blend cleanly in `--mode lit`.
