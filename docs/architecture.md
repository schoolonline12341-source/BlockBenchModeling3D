# Architecture

`bedrock-bb` (`v1.9.0`) is a clean-room, zero-runtime-dependency **headless Minecraft Bedrock mob builder & modeling engine** for CLI pipelines, CI, and AI coding agents (`bedrock`, `bedrock_block`, `bedrock_old`, `client_entity`, `render_controllers`, `voxel_shape`, full Behavior Pack entities, `spawn_rules`, `loot_tables`, RP assets, `.mcaddon` archives, animations, animation controllers, and Bedrock `.bbmodel`), plus **21 opt-in clean-room headless plugins** under repo-root `plugins/`. It is not an interactive GUI editor; the web page at `/` is a lightweight preview inspector.

## Layers

1. **Core Modeling Engine (`src/core/`)**
   - `math.js`: Right-handed Y-up math, column-major 4×4 matrices, intrinsic `ZYX` Euler order (matching Blockbench), pivot transforms, Catmull-Rom/cubic Bezier interpolation, and Bedrock X/Y flip helpers.
   - `model.js`: Canonical internal graph (`bones`, `cubes`, `locators`, `null_objects`, `texture_meshes`, `bounding_boxes`, `display_transforms`, `textures`, `animations`, `animation_controllers`), automatic `format_version` escalation, and `visible_box` calculation.
   - `json-safe.js`: BOM-safe JSONC loader (`//`, `/* */`, trailing commas).
   - `uv.js`: Exact Bedrock Box UV net with `mirror_uv` east/west swap, `bakeBoxUVIntoFaces`, `dilateTextureGutters`, deterministic shelf atlas packer (power-of-two sizing, optional padding & `gutter_dilation`, pixel-preserving texture remap), UV overlap/OOB detector (`findBoxUVOverlaps`, `findUVIssues`), and PNG template sheet generator.
   - `behavior-pack.js`: Bedrock Behavior Pack skeleton generator (`buildBehaviorPackArtifacts`, `computeCollisionBox`) emitting `manifest.json` (`type: "data"` + RP UUID dependency), `entities/<id>.json` (`minecraft:collision_box`, health, movement, AI goals, auto `rideable` seat), `loot_tables/`, `spawn_rules/`, and paired `spawn_egg` colors.
   - `mob-presets.js`: Standard Bedrock Molang animation presets (`head_look`, `walk_legs`, `idle_breathe`, `wing_flap`, `tail_wag`) and rig slot helpers (`humanoid_rig`, `held_item_slots`, `armor_slots`).
   - `texture-stitch.js`: Multi-texture atlas stitcher with Box UV baking, linear UV remap, negative `uv_size`/rotation preservation, and rollback on unmatched cubes.
   - `optimize.js`: Same-bone full-coverage union face culling (`optimizeFaces`, opt-in `convert_box_uv`).
   - `molang.js`: Zero-`eval` recursive-descent tokenizer, parser, validator, sign inverter (`invertMolang`), multi-statement script runner (`evalMolangScript`), and step/depth-bounded evaluator with degree-based trig.
   - `easing.js`: 20 pure JS easing curves (`EASINGS`, `getEasing`).
   - `bake.js`: Animation baking (`bakeAnimation`), vector easing (`easeVectorAt`), and root-motion extraction (`extractRootMotion`).
   - `ik.js`: Two-bone analytical IK solver and bake hook (`solveTwoBoneAngles`, `bakeTwoBoneIK`).
   - `preview-env.js`: Preview environment builder combining `variable_placeholders`, `client_entity`/`attachable` `pre_animation`, and caller overrides.
   - `painter.js`: UV-aware pixel-art painter, materials, `auto_shade`, texture inspection, and cube UV mapping.
   - `shapes.js`: Procedural 3D shape builders (curved shapes defaulting to per-face UVs; integer-aware `extrude_grid`).
   - `vox.js`: MagicaVoxel `.vox` parser, greedy cube merger, Box UV packing, and flat `fill_cube` painting.
   - `rp-index.js`: Read-only, deterministic, JSONC-safe Bedrock resource-pack indexer (`indexResourcePack`).
   - `capabilities.js`: Self-describing capability catalog used by CLI, HTTP, and MCP.
   - `codecs/`:
     - `bedrock.js`: Modern `1.12.0+` (`1.12.0` / `1.16.0` / `1.21.0` / `1.21.110`) with multi-geometry listing, merge/overwrite, and explicit `include_item_display_transforms` opt-in/out.
     - `bedrock-old.js`: Legacy `1.8.0`/`1.10.0` `geometry.<name>` with `bind_pose_rotation` parity and `1.10.0` `{ offset, rotation }` locator emit.
     - `client-entity.js`: `.entity.json` parser and cross-reference link validator.
     - `animation.js`: Bedrock `1.8.0` animations, layered `sampleAnimationStack`, and Bedrock-signed `this` accumulator matching `invertMolang`.
     - `animation-controller.js`: Bedrock `1.10.0` state machines.
     - `voxel-shape.js`: `minecraft:voxel_shape` (`[-8, 0, -8]` ↔ `[+8, 0, +8]`).
     - `bbmodel.js`: Bedrock-only `.bbmodel` import/export (v4.x inline outliner + v5.0 `groups[]`/`animations[]`/`animation_controllers[]`).
     - `exporters.js`: Cube & `texture_meshes` triangulation + Wavefront OBJ (+ MTL), Binary/ASCII STL, embedded glTF 2.0.
   - `validator.js`: Headless Bedrock validator suite (`cube_size_limit`, `bedrock_binding`, `box_uv`, `zero_wide_uv_faces`, `texture_names`, `catmullrom_keyframes`, `invalid_interpolation`, `entity_format_scope`, `orphan_null_object`, `duplicate_locator`, bone cycles, duplicate/missing parents, Molang syntax).
   - `renderer.js`: Two-pass Z-buffered software 3D rasterizer (`render_engine: "software"`, `engine: "node"`) outputting PNG (`shaded`, `textured`, `lit` with Lambert + hemisphere ambient + `src-over` alpha blending, `normals`, `wireframe`, `uv_heatmap`), configurable `texture_filter` (`bilinear` default for `textured`/`lit`, forced `nearest` for debug modes), `perspective_correct` (default `true`, `false` for affine), `ssaa: 1 | 2 | 4` with crisp 1px overlays after depth min-downsample, plus timing/options metadata.
   - `blender-render.js` + `scripts/blender_render.py`: Optional external Blender beauty renderer (`BEDROCK_BLENDER_BIN` else `blender` on `PATH`), reporting `blender_available`/`blender_path`/`blender_version`, enforcing `Closest` image-texture filtering and AgX/Filmic view transform, returning structured `blender_not_found`/`blender_failed`/`blender_timeout` errors.
   - `rp-assets.js`: Request-only RP asset builders (`sounds: false`, `particles: []`, `placeholder_sounds: false`, `placeholder_particles: false` by default). Validates RIFF/WAVE and OggS headers verbatim; detects silent PCM WAV placeholders; copies custom `.particle.json` files verbatim. **Breaking note:** legacy `sounds: true` now maps to `"definitions"` only (no placeholder WAVs without explicit `placeholder_sounds: true`).
   - `png.js`: Minimal RGBA 8-bit PNG encoder/decoder backed by `node:zlib` + CRC32.
   - `ops.js`: Preset generators (`empty`, `humanoid`, `block`, `crate`, `sword`), declarative edit ops (including `stitch_textures`, `optimize_faces`, `snap_to_grid`, `rename_bones`, `bake_animation`, `apply_easing`), X-plane mirroring, pack artifact export, deterministic model diff, and bounded Undo/Redo history.
   - `rust-bridge.js`: Optional JSON-over-stdin/stdout bridge to `rust/bedrock-core/target/release/bedrock-core` with transparent fallback to the Node.js engine.
   - `plugins.js`: Zero-side-effect opt-in plugin catalog, approval gate (`plugin_not_enabled` / `unknown_plugin`), dynamic module loader, mixed `applyOpsWithPlugins` / `runPaintWithPlugins` pipelines, and non-mutating `collectPreviewOverlays`. All 21 plugins live under repo-root `plugins/<id>/{about.md,<id>.js}` (see `plugins/README.md`).

2. **Optional Rust Accelerator (`rust/bedrock-core/`)**
   - Pure Rust 2021 `std`, **zero external crates** (builds offline once `rustc`/`cargo` are installed), with built-in `#[cfg(test)]` unit tests.
   - Scoped strictly to compute-heavy hot paths: RFC 8259 JSON parsing, `visible_bounds`, ZYX bone-hierarchy transforms, triangulation, Box UV shelf packing, Molang evaluation, and Z-buffered software rasterization.
   - Benchmark Node.js vs compiled Rust side-by-side via `npm run bench` (`scripts/bench.mjs`).

3. **Interfaces (`src/cli/`, `src/server/`, `src/mcp/`)**
   - **CLI (`bin/bedrock-bb.js`)**: Scriptable commands (`capabilities`, `plugins`, `plugin-run`, `engine`, `preset`, `create`, `validate`, `edit`, `pack-uv`, `stitch-textures`, `bake-animation`, `import-vox`, `index-rp`, `texture-template`, `texture-info`, `paint`, `animate-edit`, `animate`, `convert`, `export-pack`, `render`, `render-sheet`, `molang`, `diff`, `serve`, `mcp`) with repeatable `--plugin <id>`, JSON output, and deterministic exit codes.
   - **Hardened HTTP API + Preview UI (`src/server/`)**: 25 API routes (incl. `POST /api/plugin-run`) plus `GET /` UI, defaulting to `127.0.0.1:8080`. Binding to `0.0.0.0:8080` requires authentication unless `--unsafe-no-auth` is explicitly passed. Uses constant-time Bearer/X-API-Key checks, Host header allowlist (DNS-rebinding defense; permits `*.e2b.app` on non-loopback binds), strict deny-by-default CORS, `application/json` Content-Type enforcement (CSRF defense), `realpath` workspace path jail (blocks `../`, dotfiles, symlinks), sliding-window rate limiter, body size caps, and HTTP timeouts. The built-in HTML inspector at `/` uses relative URLs only.
   - **MCP stdio Server (`src/mcp/server.js`)**: JSON-RPC 2.0 server exposing exactly **23** `bedrock_*` tools directly to coding agents (serialized stdin request queue, optional `plugins: [...]` opt-in gate).
   - **Agent Skill (`skills/bedrock-bb/`)**: Spec-compliant Agent Skill (`SKILL.md`, `references/`, buildable `assets/`), linked at `.agents/skills/bedrock-bb` and `.claude/skills/bedrock-bb` (see `skills/README.md`).
