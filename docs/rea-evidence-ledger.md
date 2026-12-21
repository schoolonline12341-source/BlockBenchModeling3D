# REA Evidence & Clean-Room Reconstruction Ledger

This project followed the **Study → Build → Check → Ready** clean-room workflow popularized by [Craft Anything](https://github.com/storytold/craft-anything), backed by static JavaScript application Evidence produced by [REA (`rea-agents`)](https://github.com/morluto/rea) (`npm view` reported latest `7.2.0`; installed CLI binary reported `rea@6.7.0`).

All code in this repository is an original **MIT-licensed** implementation written from recovered format contracts and behavioral invariants — no GPLv3 source code from Blockbench was copied.

---

## Tool Execution & Environment Notes (Transparent)

| Tool / Target | Status in This Sandbox | Notes |
| --- | --- | --- |
| `morluto/rea` (`rea-agents`) | **Executed** | Installed from `registry.npmjs.org` into `/tmp/re_tools/rea` and executed on both the upstream Bedrock format modules and our rebuilt `src/` directory. |
| `storytold/craft-anything` | **Docs inspected / workflow applied** | GitHub release download redirected to `release-assets.githubusercontent.com` (blocked by the sandbox egress allowlist), and building from source requires Rust ≥ 1.97. Docs (`README.md`, `docs/tools.md`) were fetched via `codeload.github.com` and its Study → Build → Check → Ready + Evidence Ledger + CLI/MCP parity pattern was followed. |
| `https://web.blockbench.net/` | **Upstream repo analyzed** | Direct egress to `web.blockbench.net` is blocked by the sandbox allowlist; its official source repository (`github.com/JannisX11/blockbench`) was shallow-cloned to `/tmp/re_tools/blockbench` for analysis. |
| `rustc` / `cargo` (`rust/bedrock-core`) | **Not installed in sandbox** | `static.rust-lang.org` and `crates.io` are unreachable from this sandbox, so `rust/bedrock-core` was written with **zero external crates** (pure Rust 2021 `std`) but **could not be compiled or executed inside this sandbox**. Run `npm run build:rust && npm run test:rust` locally with Rust installed to enable native acceleration. |

---

## Upstream REA Evidence (`JannisX11/blockbench` Bedrock Subsystem)

- **Command**: `rea-agents analyze-javascript-application /tmp/re_tools/blockbench/js/formats/bedrock --json`
- **Evidence ID**: `ev_a4d355d324146b6a80ef6ffe9ce1f3a1e40ab36b69a2614f653a3defc0c9119f`
- **Root Artifact SHA-256**: `d9bed9d872a99f06886347174d2dc3b4c4eaf4e51cb7dd5cde1ba7e9ba7204e7`
- **Application Graph**: 68 nodes, 73 edges (`javascript-asset`: 7, `javascript-module`: 59, `endpoint`: 1, `artifact`: 1)
- **Semantic Graph**: 12,557 nodes, 12,651 relations, 4,652 explicit unknowns

### Inventoried Upstream Assets

| File | SHA-256 | Role |
| --- | --- | --- |
| `bedrock.js` | `d77fa9edfaaa042cd5f72211aea34cce19ff88ec477364d9bbc237355374d347` | Modern `1.12.0+` geometry codec, `bedrock` & `bedrock_block` formats, `bedrock_binding` validator |
| `bedrock_old.js` | `aa3338b925ee1c454b9dbf9ab2460a1065c54a7fd707ba7c96ce4623a8c108d7` | Legacy `1.8.0`/`1.10.0` `geometry.*` codec |
| `bedrock_animation.js` | `087633fc23e682a15dc4922d5c1f40cb8f0896189aad9daeb944ebb6985f41e1` | Bedrock `1.8.0` animation codec |
| `animation_controller_codec.js` | `3bc171cd5febc64060de68d626a06d2d495d1606ef005e98d95a6421cde486c0` | Bedrock `1.10.0` animation controller codec |
| `bedrock_voxel_shape.ts` | `b6267a800cbe07f31ebb224a3c880ea46aea66ae55b120709aa40e5b21239afb` | `minecraft:voxel_shape` codec |
| `bedrock_multi_file.ts` | `e61e5641121f6b750e41cbbd0f54f837409255d090a91b662f69433a42c90caf` | Multi-file entity/block workspace rules (out of scope for single-file headless core) |
| `attachable_preview.js` | `4cb27cdcedddae80420049c171bd1195e70f586bbf9947e33f026d3e01a283ae` | Attachable preview helpers (UI-only) |

---

## Rebuilt Recreation REA Evidence (`bedrock-bb` `src/`)

- **Command**: `rea-agents analyze-javascript-application /home/user/BlockBenchModeling3D/src --json`
- **Evidence ID**: `ev_08308fd38e775b3249f85d83b3e173951d793b404672938a41acb3fc652a3c66`
- **Root Artifact SHA-256**: `3b0ff9bfe8f6773e190d2a8206ae995eed21649c15a58dbc845d4c2a47aa9f4d`
- **Application Graph**: 205 nodes, 491 edges
- **Semantic Graph**: 23,001 nodes, 19,959 relations, 7,472 unknowns
- **Verification**: `boundary` 150 retained relations; `call-flow` 1,544; `closure` 931; `data-flow` 14,404; `object-flow` 2,900; `child-process` 0 async spawns.

---

## Reconstruction Obligation Ledger

| Obligation | Recovered Contract | Implementation | Verified By |
| --- | --- | --- | --- |
| Coordinate handedness flip | Negate X on cube origin (`-(origin.x + size.x)`), pivots, locator offsets; negate X & Y (keep Z) on rotations | `src/core/codecs/bedrock.js`, `src/core/codecs/bedrock-old.js`, `rust/bedrock-core/src/bedrock.rs` | `tests/bedrock.test.js` #1, #4 |
| Per-face `up`/`down` UV flip | `uv += uv_size; uv_size *= -1` on export and exact inverse on parse | `src/core/codecs/bedrock.js` | `tests/bedrock.test.js` #1 |
| Box UV layout & mirror swap | Exact 6-face net + east/west swap on `mirror_uv` | `src/core/uv.js`, `rust/bedrock-core/src/uv.rs` | `tests/bedrock.test.js` #7 + PNG inspection |
| Automatic `format_version` | `1.12.0` → `1.16.0` (binding) → `1.21.0` (uv_rotation) → `1.21.110` (display transforms) | `src/core/model.js` | `tests/bedrock.test.js` #1, #2 |
| `visible_bounds` calculation | Shift cube AABB by `(+8, +8, +8)`, ceil width, floor/ceil Y in 16-unit blocks | `src/core/model.js`, `rust/bedrock-core/src/bedrock.rs` | `tests/bedrock.test.js` #1, #15 |
| Null objects & texture meshes | `_null_` locator prefix; texture mesh `position.y` relative to bone pivot and `local_pivot.z` negated | `src/core/codecs/bedrock.js` | `tests/bedrock.test.js` #1 |
| Multi-geometry file merge | Overwrite matching `description.identifier` or append; escalate `format_version` | `src/core/codecs/bedrock.js` | `tests/bedrock.test.js` #3 |
| Legacy `1.8.0`/`1.10.0` geo | `geometry.<name>` format with `texturewidth`/`textureheight` and ancestor bone preservation | `src/core/codecs/bedrock-old.js` | `tests/bedrock.test.js` #4 |
| `minecraft:voxel_shape` | Box coordinates translated `[-8, 0, -8]` ↔ `[+8, 0, +8]` | `src/core/codecs/voxel-shape.js` | `tests/bedrock.test.js` #5 |
| `.bbmodel` interop | Strictly Bedrock formats (`bedrock`, `bedrock_block`, `bedrock_old`); rejects non-Bedrock | `src/core/codecs/bbmodel.js` | `tests/bedrock.test.js` #6 |
| Animations (`1.8.0`) & controllers (`1.10.0`) | Linear/step/catmullrom keyframes, `pre`/`post`, Molang X/Y inversion, state transitions | `src/core/codecs/animation.js`, `src/core/codecs/animation-controller.js` | `tests/bedrock.test.js` #9 |
| Molang evaluation & validation | Degree-based trig, ternary, blocks, `q.`/`v.`/`t.`/`c.` namespaces, zero `eval()` | `src/core/molang.js`, `rust/bedrock-core/src/molang.rs` | `tests/bedrock.test.js` #8 |
| Validator checks | `cube_size_limit` (30×30×30), `bedrock_binding`, `box_uv`, `zero_wide_uv_faces`, `texture_names`, `catmullrom_keyframes`, bone cycles, Molang syntax | `src/core/validator.js` | `tests/bedrock.test.js` #10 |
| Headless 3D preview & mesh export | Z-buffered software PNG rasterizer + OBJ, STL (binary/ASCII), embedded glTF 2.0 | `src/core/renderer.js`, `src/core/codecs/exporters.js`, `rust/bedrock-core/src/render.rs` | `tests/bedrock.test.js` #11, #12 + visual PNG check |
| Hardened HTTP server & MCP | Safe `127.0.0.1:8080` default; auth-gated `0.0.0.0:8080`; Host allowlist, CSRF/CORS, rate limit, path jail; JSON-RPC 2.0 stdio MCP | `src/server/*`, `src/mcp/server.js` | `tests/bedrock.test.js` #14, #15, #16, #19, #20 |
| Upstream Bedrock Entity parity pass (v1.2) | Verified `bone.inflate`/`bone.mirror` cascades, `cube.mirror_uv === !bone.mirror`, `up`/`down` UV flips, `texture_mesh` pivot offsets, `_null_` locators, and single-keyframe/uniform-scale compression against `JannisX11/blockbench` (`bedrock.js`, `bedrock_animation.js`, `bedrock_old.js`). Fixed `bb_main` synthesis for loose locators/nulls/texture_meshes without loose cubes and `relative_to: { rotation: 'entity' }` zero-rotation `[0, 0, 0.01]` emission | `src/core/codecs/bedrock.js`, `src/core/codecs/animation.js` | `tests/bedrock.test.js` #21 |
| Full-repo hardening & Bedrock parity pass (v1.3) | Added Blockbench v5.0 `groups[]` + legacy `cubes`/`geometry_name` `.bbmodel` support; normalized single-object `sound_effects`/`particle_effects` & string `timeline` entries + Bedrock `step` hold encoding (`{ pre, post }`) + `bezier` `lerp_mode`; preserved controller `variables` & `blend_via_shortest_path`; upgraded validator for standalone animation files, effect/timeline/controller Molang, `initial_state` & transition targets; added pixel-preserving `packUVAtlas` remapping for embedded/supplied PNG textures; defaulted locator crosshairs to depth-tested occlusion (`locators_xray` opt-in); fixed `buildBedrockPackArtifacts` custom `views`; added `DELETE` to CORS preflight; synced `/api/texture-info` embedded PNG auto-load | `src/core/codecs/{bbmodel,animation,animation-controller}.js`, `src/core/{uv,renderer,validator,ops}.js`, `src/server/{security,api}.js`, `src/mcp/server.js`, `src/cli/main.js` | `tests/bedrock.test.js` #22–#26 |
| Audit-verified correctness & preview pass (v1.4) | Added JSONC-safe loader (`json-safe.js`), empty-bone preservation, humanoid X-flip + `rightItem`/`leftItem` bindings, rotated cube pivot center, `display_transforms` block-only export gate, `applyOffset` sign fix, deep Molang + `this` + `math.triangle_wave` sin-phase, bezier-to-linear compile baking, case-insensitive bone lookup, `length=0` inference, OBJ `basename` fix, strict `--anim-name` rejection, honest `engine: "node"` reporting in CLI/HTTP | `src/core/{json-safe,molang,model,ops,uv}.js`, `src/core/codecs/{bedrock,bedrock-old,animation,exporters}.js`, `src/cli/main.js`, `src/server/api.js` | `tests/bedrock.test.js` #27–#30 |
| Full audit implementation & parity pass (v1.5) | Completed all verified gaps from full audit (F3 BOM, F4 `f`/`F` suffix & `->` arrow & per-bone `this` & per-channel catch & `catmullrom` Molang warning, F5 `.bbmodel` v5 `animations[]`/`animation_controllers[]`/`material`/`variable_placeholders`, F6 legacy multi-geo `listGeometries`/`serializeProjectForPath`/`mergeIntoBedrockFile` + CLI `--geometry`/`--geo-index`, F7 pure-translation `per_face` UV packing w/ warnings + texture remap on CLI/HTTP/MCP, F8 real Bedrock RP pack layout w/o mutating caller, F10–F12 case-insensitive ops/inflate inherit/mirror angle flip & `texture_meshes.scale[0]`/atomic `set_face_uv`/dead-bone anim cleanup, F13 texel-extruded `texture_meshes` w/ fallback slab & negative-scale winding flip, F14 `length_explicit` & `rotation_global` world matrix, F15 bezier preview easing & `invalid_interpolation`, F16 prefix normalization, F17 `severity:'error'` orphans & unified `_null_` `duplicate_locator`, F18 curved `shapes.js` per-face UV default, F19 `entity_format_scope`, F20 `resolveAnimationByName` across all 12 CLI/MCP/HTTP sites, F21 `applyOffset` shifting `texture_meshes`, F22 `isRegularFile`/`runRustAccelSafe`/MCP `serverInfo.engine:'node'`, I1 `bind_pose_rotation` AABB & round-trip & modern bake, I2 `sampleAnimationStack`/`evalMolangScript`/7 `math.ease_*`/`buildPreviewEnv` w/ `client_entity` & `attachable` `pre_animation`) | `src/core/*.js`, `src/core/codecs/*.js`, `src/cli/main.js`, `src/mcp/server.js`, `src/server/api.js` | `tests/bedrock.test.js` #20, #29–#31 |
| Plugin-inspired pure core & polish pass (v1.6) | Added 8 pure zero-dep modules: `codecs/client-entity.js` (parse & link validation), `texture-stitch.js` (multi-texture atlas stitch w/ Box UV bake & rollback), `optimize.js` (same-bone full-coverage union face culling), `easing.js` (20 pure JS easing curves), `bake.js` (`bakeAnimation`, `easeVectorAt`, `extractRootMotion`), `ik.js` (two-bone IK solver & bake hook), `vox.js` (MagicaVoxel `.vox` parser + greedy merge + Box UV packing), `rp-index.js` (read-only deterministic resource-pack indexer w/ JSONC support). Exported `bakeBoxUVIntoFaces` & `dilateTextureGutters` (`gutter_dilation` opt-in, default `0` unchanged) on `uv.js`; added `snap_to_grid`/`rename_bones`/`stitch_textures`/`optimize_faces`/`bake_animation`/`apply_easing` ops; added preview-only `seatPosition`/`seatMarkerXray`/`reference`/`treadmillOffset` overlays on `renderer.js`; added `include_item_display_transforms` opt-in/out on `bedrock.js` & `1.10.0` `{ offset, rotation }` locator emit on `bedrock-old.js`; added CLI `stitch-textures`/`bake-animation`/`import-vox`/`index-rp` + `--seat-marker`/`--reference-geo`/`--treadmill-speed`/`--rp-root`/`--texture-slot`; added optional overlay args + `anim_stack` handling on `bedrock_render_png`/`bedrock_render_sheet` (keeping exact 23 MCP tools) and `/api/render`/`/api/render-sheet`; switched `tests/bedrock.test.js` `ROOT` to `fileURLToPath`. Follow-up pass fixed Bedrock-signed `this` in `animation.js` `evalVec` (matching `invertMolang` parity with upstream `js/util/molang.ts`), clamped `w`/`h` JSON output and added `#[cfg(test)]` tests in `rust/bedrock-core/src/main.rs`, added `scripts/bench.mjs` (`npm run bench`), synced `README.md` (23 MCP tools, 22 HTTP routes, 40 tests) & `docs/architecture.md`, and embedded 4 rendered PNG showcases under `docs/images/` | `src/core/{bake,easing,ik,optimize,rp-index,texture-stitch,vox,uv,capabilities,renderer,ops}.js`, `src/core/codecs/{client-entity,bedrock,bedrock-old,animation}.js`, `src/cli/main.js`, `src/mcp/server.js`, `src/server/api.js`, `rust/bedrock-core/src/main.rs`, `scripts/bench.mjs`, `docs/images/*.png` | `tests/bedrock.test.js` #32–#40 |
| Behavior Packs, mob rigging helpers & debug overlays (v1.7) | Added `behavior-pack.js` (`computeCollisionBox`, `buildBehaviorPackArtifacts` emitting `manifest.json` `type: "data"` w/ RP UUID link, `entities/<id>.json`, `loot_tables/`, `spawn_rules/`, auto `minecraft:rideable` seat, paired `spawn_egg` colors), `mob-presets.js` (5 Molang presets `head_look`/`walk_legs`/`idle_breathe`/`wing_flap`/`tail_wag` + 3 rig slot presets `humanoid_rig`/`held_item_slots`/`armor_slots`), `mirror_bones` op (with `mirror_uv: false` shared-UV option & fixed `deriveMirroredName` default-root auto-swap incl. camelCase `leftWing`→`rightWing` & `L`/`R`), `findUVIssues` in `uv.js`, renderer debug overlays (`showBounds` gold `visible_bounds` + cyan `collision_box`, `showPivots` RGB gizmos + hierarchy connectors, `mode: 'uv_heatmap'` red overlap / amber mirror), CLI `export-bp` + `export-pack --with-bp` + `--show-bounds`/`--show-pivots`, MCP/HTTP optional flags (keeping exact 23 MCP tools), `.github/workflows/rust-release.yml` (cross-platform Rust build/test/bench/release binaries workflow), and `docs/images/v17_debug_overlays.png` showcase | `src/core/{behavior-pack,mob-presets,uv,renderer,ops,capabilities}.js`, `src/cli/main.js`, `src/mcp/server.js`, `src/server/api.js`, `.github/workflows/rust-release.yml`, `docs/images/v17_debug_overlays.png` | `tests/bedrock.test.js` #41–#43 |
