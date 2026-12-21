# Opt-In Plugins for `bedrock-bb`

All plugins in this directory are **opt-in and disabled by default**.

- Built-in core modules (`src/core/`) never import, execute, or register plugins automatically.
- To inspect available plugins without enabling any:
  - CLI: `node bin/bedrock-bb.js plugins` or `node bin/bedrock-bb.js capabilities`
  - HTTP API: `GET /api/capabilities` (see `available_plugins`, separate from built-ins)
  - MCP: `bedrock_capabilities` (keeps exact 23 MCP tools)
- To enable a plugin for a single call:
  - CLI: pass repeatable `--plugin <plugin_id>`
  - HTTP API: pass `"plugins": ["<plugin_id>"]`
  - MCP: pass `"plugins": ["<plugin_id>"]` to `bedrock_edit`, `bedrock_paint_texture`, `bedrock_animate_edit`, `bedrock_render_png`
- Calling an opt-in plugin op or action without enabling it returns:
  ```json
  {
    "error": "plugin_not_enabled",
    "plugin": "<plugin_id>",
    "fix": "Re-send the request with plugins:[\"<plugin_id>\"] (CLI: --plugin <plugin_id>)."
  }
  ```
- Passing an unknown plugin ID returns `{ "error": "unknown_plugin", "plugin": "<id>", "available_plugins": [...] }`.
- Responses echo `enabled_plugins` when plugins are active. **`enabled_plugins` and preview-class overlays (`__preview_only__`) are never written into `.geo.json`, `.animation.json`, `.bbmodel`, or exported packs.**

---

## §3 Audit of §4B Built-In Equivalents

Every built-in equivalent was audited against all 5 checks (**Discovery**, **Surfaces**, **Works end-to-end**, **Default safety**, **Usefulness**) on `guardian_bot`, `aegis_dragonling`, and creature templates before writing any plugin code.

| Upstream Plugin ID | Built-in Module | Discovery | Surfaces (core/CLI/API/MCP) | Smoke Result | Default Safety | Verdict |
|---|---|---|---|---|---|---|
| `easings` | `src/core/easing.js` | Previously omitted curve list; **fixed** (`capabilities.easings` lists all 20 curves) | Full (via `apply_easing`) | 20 easing functions verified | Opt-in op only | **KEEP BUILT-IN** |
| `root_motion_extractor` | `src/core/bake.js:extractRootMotion` | Previously **missing**; **fixed** (`extract_root_motion` in `capabilities.animation_ops` + `op_schemas`) | Previously **core-only**; **fixed** (wired in `src/core/ops.js` → CLI/API/MCP) | Verified on `guardian_bot` (`poseAtTime`, `warnings: []`) | Opt-in op only | **KEEP BUILT-IN** (surface gap fixed) |
| `seat_position` | `src/core/behavior-pack.js` + `renderer.js` (`seatPosition`) | Documented in `bedrock_render_png` + `behavior-pack` | Full | Auto-wires `minecraft:rideable` when `seat` locator exists (tested by `interop`, `ops-and-rigging`, `mob-builder-v18`); added explicit `rideable: false` opt-out | Default unchanged; preview seat marker never exported | **KEEP BUILT-IN** |
| `optimize` | `src/core/optimize.js` | `optimize_faces` in `capabilities` | Full | `0` faces culled on `quadruped` template | Safe (opt-in op only) | **KEEP BUILT-IN** |
| `texture_stitcher` | `src/core/texture-stitch.js` | `stitch_textures` in `capabilities` | Full | Exported & wired | Opt-in op only | **KEEP BUILT-IN** |
| `quick_box_uv_layout` | `src/core/uv.js` | `pack_uv` in `capabilities` | Full | Exported & wired | Opt-in op only | **KEEP BUILT-IN** |
| `vox_importer` | `src/core/vox.js` | `import_vox` in `capabilities` | Full (core + CLI) | `parseVox` / `voxToProject` / `importVoxProject` | Opt-in command | **KEEP BUILT-IN** |
| `menu_icon_exporter` | `src/core/rp-assets.js:buildPackIconPNG` | Added `pack_icon` to `capabilities.pack_features` | Core + `mob-build` | Renders real 3D icon (`1468` B on `aegis_dragonling` vs `209` B blank fallback) | Safe (pack artifact only) | **KEEP BUILT-IN** |
| `missing_texture_highlighter` | `src/core/validator.js` + `renderer.js` | Documented in `validator.js` / `render_modes` | Full | `uv_heatmap` + missing texture validation warnings | Safe | **KEEP BUILT-IN** |
| `uv_locker` | `src/core/ops.js` (`move_cube`) | Documented in `move_cube` | Full | Verified `uv_offset` preserved (`true`) after `move_cube` | Safe | **KEEP BUILT-IN** |
| `bakery` | `src/core/bake.js:bakeAnimation` | `bake_animation` in `capabilities` | Full | Baked `guardian_bot` animation (`5` bones) | Opt-in op only | **KEEP BUILT-IN** |
| `shape_generator` | `src/core/shapes.js` | `procedural_shapes` in `capabilities` | Full | 6 shapes built-in (`cylinder`, `tube`, `arch`, `pyramid`, `dome`, `extrude_grid`); 6 gap shapes moved to opt-in `plugins/shape_generator/` | Opt-in op only | **KEEP BUILT-IN (core 6) + OPT-IN PLUGIN (6 gap shapes)** |
| `animated_platforms` | `renderer.js` (`treadmillOffset` flag only) | Basic flag existed; no composable treadmill overlay | Partial | No platform/stripe overlay generator | Preview-only | **OPT-IN PLUGIN (`plugins/animated_platforms/`)** |
| `reference_models` | `renderer.js` (`reference` geo flag only) | Basic flag existed; no built-in silhouettes/bob | Partial | No preset player/block/horse/door silhouettes | Preview-only | **OPT-IN PLUGIN (`plugins/reference_models/`)** |
| `hitbox_guard` | `behavior-pack.js:computeCollisionBox` + `renderer.js` (`showBounds`) | `showBounds` existed; no collision-vs-visual audit helper | Partial | `guardian_bot` returns `{ width: 0.563, height: 1.875, source: 'cube_aabb' }` | Preview-only | **KEEP BUILT-IN (`computeCollisionBox`) + OPT-IN PLUGIN (`plugins/hitbox_guard/`)** |
| `cem_template_loader` | N/A | N/A | None | OptiFine CEM is Java Edition only | Out of Bedrock scope | **SKIP (Java-only; use built-in Bedrock `creature-templates.js`)** |

**Default-output safety findings:**
- `buildBedrockPackArtifacts` default output is deterministic across runs except `manifest.json` UUIDs, with zero leaked preview fields (`seat_position`, `treadmill`, `reference_geo`, `life_sim`).
- `buildMobPack` includes 5 placeholder silent `.wav` files by default (existing documented behavior for sound definitions).
- `behavior-pack.js` auto-adds `minecraft:rideable` when a `seat` locator exists (existing tested behavior); callers can now pass `rideable: false` to opt out cleanly.

---

## Opt-In Plugin Catalog (21 Plugins)

All plugins are **100% clean-room reimplementations** with zero copied upstream code, zero runtime npm dependencies, zero `eval`, and zero side effects on import. Upstream repository `JannisX11/blockbench-plugins` has no root `LICENSE` file; per-plugin licenses verified via `gh api` are recorded below.

| Plugin ID | Kind | Ops / Actions | Upstream Author & Version | Upstream License & Clean-Room Note |
|---|---|---|---|---|
| `minecraft_entity_wizard` | `edit` | action: `scaffold_entity` | JannisX11 & Mojang Studios (`1.8.3`) | No per-plugin license file; zero upstream/Mojang code or preset data copied |
| `two_bone_ik` | `edit` | anim: `solve_fabrik_ik`, `solve_aim_ik`, `solve_spline_ik`, `bake_ik_range` | dh (`2.6.1`) | No per-plugin license file; clean-room |
| `gltf_importer` | `edit` | action: `import_gltf` | 0x13F (`1.2.1`) | MIT (`LICENSE.MD`); clean-room |
| `gltf_to_minecraft` | `edit` | actions: `obj_to_cubes`, `gltf_to_cubes`, `remap_texture_uvs` | MopicMP (`0.1.2`); folds Ewan Howell & Globox_Z concepts | MIT (`gltf_to_minecraft`, `modded_entity_texture_remapper`); clean-room |
| `meshy` | `edit` | actions: `export_poly_mesh`, `obj_to_poly_mesh` | Shadowkitten47 (`1.0.5`) | **GPL-3.0 upstream** — 100% clean-room concept reimplementation; zero code copied |
| `palette_swap` | `edit` | paint: `palette_swap`; action: `analyze_palette` | Cmetanochkaa / Cmetanochka Creations (`2.2.0`) | Custom Cmetanochka Creations license — credited; zero code copied |
| `repeat_it` | `edit` | op: `repeat_it` | Ocraftyone (`0.0.1`) | No per-plugin license file; clean-room |
| `true_mirror` | `edit` | op: `true_mirror` | Kegoscho (`1.0.0`) | MIT (`LICENSE.MD`); clean-room |
| `animated_platforms` | `preview` | action: `build_preview_overlay` | Cazfps (`1.0.0`) | No per-plugin license file; preview-only |
| `reference_models` | `preview` | action: `build_preview_overlay` | JannisX11 (`1.1.0`); folds Muta & ChatGPT (`1.0.0`) | No per-plugin license file; preview-only |
| `hitbox_guard` | `preview` | actions: `build_preview_overlay`, `check_bounds` | Dedou3D (`1.0.0`) | No per-plugin license file; preview-only |
| `baked_ambient_occlusion` | `edit` | paint: `bake_ao` | Kai Salmon (`1.0.0`) | MIT (`LICENSE.MD`); clean-room |
| `batch_group_rename` | `edit` | ops: `batch_rename`, `resolve_duplicates` | zzz1999 (`1.3.0`); folds Gecko (`1.0.0`) | No per-plugin license file; clean-room |
| `texture_downscaler` | `edit` | op: `scale_uv_space`; action: `downscale_texture` | 0x13F (`1.0.0`) | MIT (`LICENSE.MD`); clean-room |
| `noise_composite` | `edit` | paint: `noise_composite`, `multi_gradient` | the0dll (`1.0.0`); folds Momoko & Ewan Howell | No per-plugin license file; clean-room |
| `outline_creator` | `edit` | op: `create_outline` | Wither (`1.2.1`) | No per-plugin license file; clean-room |
| `shape_generator` | `edit` | op: `add_extra_shape` (`sphere`, `torus`, `cone`, `stairs`, `prism`, `spiral`) | dragonmaster95 (`0.0.4`) | No per-plugin license file; clean-room |
| `asset_browser` | `utility` | action: `search_assets` | Ewan Howell (`1.2.2`) | No per-plugin license file; read-only |
| `simplify` | `edit` | op: `simplify_cubes` | ThePinkHacker (`1.0.0`) | No per-plugin license file; clean-room |
| `brush_extras` | `edit` | paint: `clone_brush`, `smudge_brush`, `scatter_brush` | JannisX11; SnaveSutit & Embody Games | **GPL-3.0 upstream (`smudge_brush`)** — 100% clean-room; zero code copied |
| `mc_text_generator` | `edit` | op: `add_text_cubes`; action: `render_text_png` | SirJain (`2.0.1`, Deprecated upstream) | No per-plugin license file; clean-room 5x7 font |

See each `plugins/<id>/about.md` for headless notes, limitations, and copy-paste AI examples.
