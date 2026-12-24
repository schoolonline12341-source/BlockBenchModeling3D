# bedrock-bb

![an celestial deer example](docs/images/celestial_stag_hero.png)
![an coral (fish) exemple](docs/images/coral_sprite_hero.png)
![an fox example](docs/images/lantern_fox_hero.png)
![an obsidian sentinel exemple](docs/images/obsidian_sentinel_hero.png)

A clean-room, zero-dependency **headless Minecraft Bedrock modeling engine** built for CLI pipelines, CI, and AI coding agents — exposing Bedrock geometry/animation codecs, UV packing, pixel-art painting, validation, Behavior Pack skeletons, a software 3D PNG rasterizer, a secured HTTP API, and a **23-tool MCP server**.

> **Positioning — what this is (and is not):** `bedrock-bb` is **not** an interactive Blockbench GUI replacement (there is no viewport editor with draggable bones, transform gizmos, or brush painting). The built-in web page at `/` is a **lightweight preview inspector** backed by the headless engine. If you want to script Bedrock assets from CI or let coding agents build, validate, rig, paint, and visually verify mobs headlessly, this is built for that.

- **Headless engine + CLI** (`bedrock-bb`) with **zero runtime npm dependencies** (Node.js ≥ 20)
- **Secured HTTP server** defaulting to `127.0.0.1:8080`, with hardened `0.0.0.0:8080` support (mandatory auth, Host allowlist, strict CORS, rate limiting, CSRF guard, `realpath` path jail)
- **Lightweight preview inspector UI** at `/` (relative URLs only, works behind reverse proxies and iframes)
- **JSON-RPC 2.0 stdio MCP server** (`bedrock-bb mcp`) exposing **23 `bedrock_*` tools** for coding agents
- **Optional zero-dependency Rust accelerator** (`rust/bedrock-core`) for compute-heavy hot paths (UV packing, Molang, `visible_bounds`, triangulation, validation, and Z-buffered software rendering)

> **Honest environment notes:**
> 1. `web.blockbench.net` is outside the sandbox egress allowlist, so the upstream format source (`github.com/JannisX11/blockbench`) was studied with `rea-agents` instead.
> 2. `rustc` / `cargo` are **not installed** in the sandbox where this project was created (and `static.rust-lang.org` / `crates.io` are unreachable there). As a result, `rust/bedrock-core` was written with **zero external crates** (pure Rust 2021 `std`) and includes `#[cfg(test)]` unit tests so it builds and tests offline. GitHub Actions (`.github/workflows/rust-release.yml`) **compiles, passes `cargo test`, builds release binaries, and runs `npm run bench` across Linux (`x86_64`), Windows (`x86_64`), and macOS (`arm64`)** (verified in CI run `50844204046` & `50847038676`), and publishes pre-built binaries to GitHub Releases on `v*` tags. (Note: `50844204046`'s macOS Node test step caught a `/var` → `/private/var` `realpathSync` mismatch in `tests/server-cli-mcp.test.js`, fixed in `db9b2c2`.) Run `npm run build:rust && npm run test:rust && npm run bench` locally to benchmark it against Node.js.
> 3. The Node.js engine (`v1.9.0`, `engine: "node"`, `rust_accelerator_active: false`), CLI, secured HTTP API (**25 API routes** + `GET /` UI), MCP server (**23 tools**, jailed workspace storage CRUD + inline PNG returns), opt-in plugin system (**21 clean-room headless plugins** under `plugins/`, disabled by default), and **70/70 tests** (`1 skipped`: optional real Blender smoke render because `blender` is not installed in this sandbox) ran and passed end-to-end.
> 4. **Breaking change — request-only sounds & particles:** Default mob/pack builds emit **no** `sounds.json`, `sound_definitions.json`, `.wav`/`.ogg`, `.particle.json`, or generated particle sprites (`rpAssets: { sounds: false, particles: [], placeholder_sounds: false, placeholder_particles: false }`). Legacy `sounds: true` is redefined to definitions-only (`sounds: "definitions"`) — it **no longer** generates silent placeholder WAV files unless `placeholder_sounds: true` (`--allow-placeholder-sounds`) is explicitly passed, and particle specs require a user `texture` unless `placeholder_particles: true` (`--allow-placeholder-particles`) is explicit. Placeholders are always surfaced in `placeholder_assets`.
> 5. **Two-tier renderer:** Default fast software rasterizer (`src/core/renderer.js`, `render_engine: "software"`, `engine: "node"`) supports `lit` mode (Lambert + hemisphere ambient + `src-over` alpha blending), `perspective_correct`, `texture_filter: "nearest" | "bilinear"` (forced `nearest` in `uv_heatmap`/`normals`/`wireframe`), and `ssaa: 1 | 2 | 4` with crisp 1px overlays. Optional beauty tier (`--render-engine blender`, `scripts/blender_render.py`) probes `BEDROCK_BLENDER_BIN` or `blender` on `PATH` and enforces `Closest` texture interpolation and AgX/Filmic tone mapping. `blender` is **not installed** in this sandbox — run `node bin/bedrock-bb.js render examples/celestial_stag.geo.json --texture examples/celestial_stag.png --render-engine blender --blender-samples 32 -o beauty.png` locally to test it.
> 6. **Opt-in Plugins (`plugins/`):** 21 clean-room Blockbench plugin ports live under repo-root `plugins/<id>/{about.md,<id>.js}` (see [`plugins/README.md`](plugins/README.md) for the full §3 audit table of all 16 built-in equivalents, upstream attributions, and clean-room license notes). Zero plugins load or run by default — activate per call via `plugins: ["<id>"]` (CLI: `--plugin <id>`). Preview-class plugins (`animated_platforms`, `reference_models`, `hitbox_guard`) never mutate projects or leak into exports.
> 4. **Scope status (honest matrix):** **P0 (complete spawnable mob)** & **P1 (creature templates, 18 animation presets, state controller, Molang life simulation)** are implemented in `v1.8.0` — incl. customizable client entities & render controllers, rich Behavior Pack builder, real `spawn_rules`/`loot_tables`, RP assets (`sounds.json`, `sound_definitions.json`, WAV placeholders, `.particle.json` + sprites, custom `.material`, `texts/en_US.lang`, spawn-egg item texture, `pack_icon.png`, attachables), whole-pack validator, unified Mob Project loader/builder, and runtime-only `.mcaddon` ZIP packaging. **P2** (interactive WebGL/3D GUI editor, gizmos, UV/painter canvas, timeline & state-graph UI) and **P3** (custom items/recipes/trading tables, `@minecraft/server` scripts, multi-version in-game client tests) are **not** built yet.
> 4. Full REA Evidence IDs, SHA-256 digests, and tool notes are recorded in [`docs/rea-evidence-ledger.md`](docs/rea-evidence-ledger.md).

## Visual Showcase

All renders below were generated directly by `bedrock-bb`'s pure-JS Z-buffered software rasterizer (`--mode lit --texture-filter nearest`, `ssaa: 2` on hero shots) from the four showcase examples in `examples/`. Every model validates with **`0` errors and `0` warnings**.

### Simple Examples (no plugins)

Built purely with built-in `create-creature`, `edit`, `pack-uv`, `paint` (`fur`, `scales`, `fabric`, `metal`, `glow`, `gradient`, `draw_pattern`, `auto_shade`), and `animate-edit`.

| Lantern Fox (`examples/lantern_fox.*`) — 12 bones, 29 cubes, 2 locators, 64×64 | Coral Sprite (`examples/coral_sprite.*`) — 7 bones, 18 cubes, 1 locator, 64×32 |
| :---: | :---: |
| ![Lantern Fox hero render](docs/images/lantern_fox_hero.png) | ![Coral Sprite hero render](docs/images/coral_sprite_hero.png) |

**Lantern Fox — 4-View Turnaround (`iso,front,right,back`):**

![Lantern Fox 4-view turnaround sheet](docs/images/lantern_fox_sheet.png)

**Coral Sprite — 6-Frame Swim Strip (`animation.coral_sprite.glide`):**

![Coral Sprite 6-frame swim strip](docs/images/coral_sprite_swim.png)

### Advanced Example (opt-in plugins)

**Obsidian Sentinel (`examples/obsidian_sentinel.*`)** — 9 bones, 48 cubes, 2 locators, 128×128. Uses opt-in plugins `shape_generator` (sphere chest core & stepped cone spikes), `true_mirror` (symmetric chest ribs, arms, and legs), `repeat_it` (6-shard radial halo), `noise_composite` (`grain` & `multi_gradient`), and `baked_ambient_occlusion` (`bake_ao`).

| Hero Shot (`animation.obsidian_sentinel.guard`) | 4-View Turnaround (`iso,front,right,back`) |
| :---: | :---: |
| ![Obsidian Sentinel hero render](docs/images/obsidian_sentinel_hero.png) | ![Obsidian Sentinel 4-view turnaround sheet](docs/images/obsidian_sentinel_sheet.png) |

### Superior Example (everything combined)

**Celestial Stag (`examples/celestial_stag.*` + `celestial_stag.mcaddon`)** — 14 bones, 85 cubes, 3 locators, 128×128. Combines built-in sculpting, pixel painting, custom keyframed animations (`idle`, `astral_cast`), debug overlays (`--show-locators --show-bounds --show-pivots --seat-marker seat`), runtime-only `.mcaddon` export (`23,945 B`, `valid: true`, `errors: 0`, `placeholder_assets: []`), and 7 opt-in plugins: `shape_generator` (astral chest orb & floating crown torus), `repeat_it` (8 radial sun-rays & 4 orbiting shards), `true_mirror` (branching antlers, ears, mantle, pauldrons, and all four legs), `outline_creator` (core orb aura shell), `noise_composite` (`grain` & `multi_gradient`), `brush_extras` (`scatter_brush` starfield mantle), and `baked_ambient_occlusion` (`bake_ao`).

| Hero Shot (`animation.celestial_stag.astral_cast`) | Debug Overlays (`--show-locators --show-bounds --show-pivots --seat-marker seat`) |
| :---: | :---: |
| ![Celestial Stag hero render](docs/images/celestial_stag_hero.png) | ![Celestial Stag debug overlays render](docs/images/celestial_stag_debug.png) |

**4-View Turnaround Sheet (`iso,front,right,back`):**

![Celestial Stag 4-view turnaround sheet](docs/images/celestial_stag_turnaround.png)

**6-Frame Astral Cast Strip (`animation.celestial_stag.astral_cast`):**

![Celestial Stag 6-frame astral cast strip](docs/images/celestial_stag_cast_strip.png)

## Supported Bedrock Formats

| Format | Import | Export | Notes |
| --- | :---: | :---: | --- |
| Bedrock Entity / Block (`1.12.0` – `1.21.110`) | ✓ | ✓ | Exact X-flip, rotation negation, `up`/`down` UV flip, bindings, locators, `_null_` objects, `texture_meshes`, `item_display_transforms` (opt-in/out via `include_item_display_transforms`), multi-geo merge |
| Behavior Pack Skeleton (`1.20.80`) | — | ✓ | `manifest.json` (`type: "data"`, RP UUID link), `entities/<mob>.json` (`minecraft:collision_box`, `health`, `movement`, AI goals, auto `rideable` seat), `loot_tables/`, `spawn_rules/`, paired `spawn_egg` colors (`export-bp`, `export-pack --with-bp`) |
| Legacy Bedrock (`1.8.0` / `1.10.0`) | ✓ | ✓ | `geometry.<name>` format; `1.10.0` `{ offset, rotation }` locator emit vs `1.8.0` plain arrays; `bind_pose_rotation` parity |
| Client Entity (`.entity.json`) | ✓ | — | Parse & validate links (`geometry`, `textures`, `animations`, `render_controllers`, `pre_animation`); short-slot animation fallback in CLI previews |
| Bedrock Animations (`1.8.0`) | ✓ | ✓ | Linear/step holds/catmullrom/bezier, `pre`/`post`, Molang X/Y inversion, Bedrock-signed `this` accumulator, baking, 20 easing curves, two-bone IK, root-motion extraction |
| Animation Controllers (`1.10.0`) | ✓ | ✓ | States, transitions, `on_entry`/`on_exit`, sound/particle effects, `blend_via_shortest_path`, `variables`, full state-graph & Molang validation |
| `minecraft:voxel_shape` | ✓ | ✓ | Exact `[-8, 0, -8]` ↔ `[+8, 0, +8]` translation |
| Blockbench `.bbmodel` | ✓ | ✓ | Strictly Bedrock formats only (rejects `java_block`, etc.); supports v4.x inline outliner and v5.0 `groups[]`/`animations[]`/`animation_controllers[]` tables plus legacy `cubes`/`geometry_name` |
| MagicaVoxel `.vox` | ✓ | — | Greedy cube merge, Box UV packing, flat `fill_cube` painting (`import-vox`) |
| Wavefront `.obj` (+ `.mtl`) / `.stl` (bin & ASCII) / glTF 2.0 | — | ✓ | Triangulated mesh export with normals & UVs; optional embedded nearest-neighbor PNG texture in glTF (`magFilter: 9728`) and `.mtl` sidecar for OBJ |
| PNG 3D render, contact sheet & UV-aware painting | — | ✓ | Two-tier renderer: pure software Z-buffer rasterizer (`shaded`, `textured`, `lit` with Lambert + hemisphere ambient + `src-over` alpha blending, `normals`, `wireframe`, `uv_heatmap`; `texture_filter`, `perspective_correct`, `ssaa: 1|2|4`; overlays) + optional Blender Cycles beauty renderer (`--render-engine blender`, `scripts/blender_render.py`) |

## AI-First Creation Workflow

Every capability is discoverable and scriptable over **CLI**, **secured HTTP API**, and **MCP (23 `bedrock_*` tools)** with full jailed workspace storage parity. Save live multi-turn projects as **`.bbmodel`** so named cubes, embedded PNG textures, animations, animation controllers, texture meshes, and bounding boxes all survive across tool calls:

```bash
# Discover every geometry op, procedural shape, paint op, material, animation op & workspace tool
node bin/bedrock-bb.js capabilities

# Build a complete living .bbmodel project in one command (preserves cube names + embedded PNG!)
node bin/bedrock-bb.js create --identifier my_mob --ops-file ops.json --pack-uv \
  --paint-file paint.json -o models/my_mob.bbmodel

# Paint or animate directly inside the .bbmodel (auto-loads & embeds PNG texture)
node bin/bedrock-bb.js paint models/my_mob.bbmodel --ops-file tweaks.json --embed-into models/my_mob.bbmodel
node bin/bedrock-bb.js animate-edit --in models/my_mob.bbmodel --ops-file anim_ops.json -o models/my_mob.bbmodel

# Stitch multiple textures into one atlas, bake animations, import .vox, or index a resource pack
node bin/bedrock-bb.js stitch-textures models/my_mob.bbmodel --manifest stitch.json --out-geo out.geo.json --out-atlas out.png
node bin/bedrock-bb.js bake-animation examples/guardian_bot.animation.json --anim-name animation.guardian_bot.idle --fps 20 -o baked.animation.json
node bin/bedrock-bb.js import-vox input.vox --out-geo prop.geo.json --texture prop.png
node bin/bedrock-bb.js index-rp path/to/resource_pack --links -o rp_manifest.json

# Export complete paired RP + Behavior Pack skeleton (manifest UUID link, collision_box, spawn_egg, loot/spawn stubs)
node bin/bedrock-bb.js export-pack models/my_mob.bbmodel --out-dir packs/my_mob --with-bp --entity-id custom:my_mob --health 30 --show-locators
node bin/bedrock-bb.js export-bp models/my_mob.bbmodel --out-dir packs/my_mob_bp --entity-id custom:my_mob

# Auto-mirror limbs, apply Molang behavior presets, or inspect visual debug overlays
node bin/bedrock-bb.js edit examples/guardian_bot.geo.json --op '{"type":"apply_animation_preset","preset":"head_look"}' -o bot_look.geo.json
node bin/bedrock-bb.js render examples/celestial_stag.geo.json --texture examples/celestial_stag.png \
  --show-bounds --show-pivots --show-locators --seat-marker seat -o debug_bounds.png
node bin/bedrock-bb.js render examples/celestial_stag.geo.json --mode uv_heatmap -o uv_heatmap.png

# Inspect UV coordinates & texture coverage
node bin/bedrock-bb.js texture-info examples/celestial_stag.geo.json --texture examples/celestial_stag.png

# Render hero shot, 4-view turnaround, and 6-frame animation strip (crisp pixel-art nearest filtering)
node bin/bedrock-bb.js render examples/celestial_stag.bbmodel \
  --mode lit --texture-filter nearest --ssaa 2 --size 640x640 --yaw 216 --pitch 18 \
  --anim-name animation.celestial_stag.astral_cast --time 0.65 -o docs/images/celestial_stag_hero.png
node bin/bedrock-bb.js render-sheet examples/celestial_stag.bbmodel \
  --mode lit --texture-filter nearest --views iso,front,right,back --cell 260x260 --cols 4 \
  -o docs/images/celestial_stag_turnaround.png
node bin/bedrock-bb.js render-sheet examples/celestial_stag.bbmodel \
  --mode lit --texture-filter nearest --anim-name animation.celestial_stag.astral_cast \
  --frames 6 --cols 3 --cell 240x240 --yaw 222 --pitch 20 -o docs/images/celestial_stag_cast_strip.png

# Export glTF 2.0 with embedded nearest-neighbor pixel-art PNG texture (or OBJ + MTL)
node bin/bedrock-bb.js convert examples/celestial_stag.geo.json --to gltf --texture examples/celestial_stag.png -o celestial_stag.gltf
node bin/bedrock-bb.js convert examples/celestial_stag.geo.json --to obj --texture examples/celestial_stag.png -o celestial_stag.obj
```

Included showcases (all 4 new models validate with `0` errors and `0` warnings):
- **Simple (no plugins):** `examples/lantern_fox.{bbmodel,geo.json,animation.json,png}` (12 bones, 29 cubes, 2 locators, 64×64 atlas) and `examples/coral_sprite.{bbmodel,geo.json,animation.json,png}` (7 bones, 18 cubes, 1 locator, 64×32 atlas).
- **Advanced (opt-in plugins):** `examples/obsidian_sentinel.{bbmodel,geo.json,animation.json,png}` (9 bones, 48 cubes, 2 locators, 128×128 atlas).
- **Superior (everything):** `examples/celestial_stag.{bbmodel,geo.json,animation.json,png,mcaddon}` (14 bones, 85 cubes, 3 locators, 128×128 atlas; runtime-only `.mcaddon` `23,945 B` with `0` errors and `placeholder_assets: []`).
- **Reference fixture:** `examples/guardian_bot.{geo,animation}.json` (classic biped reference geometry + walk/idle animations; validates with `0` errors and `0` warnings).

## Quickstart (CLI)

No `npm install` required — just Node.js ≥ 20:

```bash
# Run the modular test suite (48 tests across 9 files)
npm test

# Run the Node.js engine benchmark (and compare against Rust if compiled)
npm run bench

# Check active engine (node vs node+rust)
node bin/bedrock-bb.js engine

# Generate a starter model (empty | humanoid | block | crate | sword)
node bin/bedrock-bb.js preset humanoid --identifier hero -o hero.geo.json

# Validate (returns exit code 1 on errors; add --strict to fail on warnings)
node bin/bedrock-bb.js validate examples/guardian_bot.geo.json

# Pack Box UV atlas & export UV template PNG
node bin/bedrock-bb.js pack-uv examples/guardian_bot.geo.json -o packed.geo.json
node bin/bedrock-bb.js texture-template examples/guardian_bot.geo.json -o uv_sheet.png --scale 4

# Render isometric PNG (rest pose & mid-walk animated pose)
node bin/bedrock-bb.js render examples/guardian_bot.geo.json -o rest.png --view iso --mode shaded --wireframe
node bin/bedrock-bb.js render examples/guardian_bot.geo.json -o walk.png --view iso --mode textured --wireframe \
  --anim examples/guardian_bot.animation.json --anim-name animation.guardian_bot.walk --time 0.25

# Convert between formats / export 3D meshes
node bin/bedrock-bb.js convert examples/guardian_bot.geo.json --to bedrock_old -o legacy.json
node bin/bedrock-bb.js convert examples/guardian_bot.geo.json --to obj -o bot.obj
node bin/bedrock-bb.js convert examples/guardian_bot.geo.json --to stl -o bot.stl
node bin/bedrock-bb.js convert examples/guardian_bot.geo.json --to gltf -o bot.gltf

# Evaluate Molang safely (zero eval())
node bin/bedrock-bb.js molang "math.sin(q.anim_time * 360) * 30" --env '{"anim_time":0.25}'

# Edit declaratively & diff
node bin/bedrock-bb.js edit examples/guardian_bot.geo.json \
  --op '{"type":"add_locator","name":"hat","bone":"head","position":[0,30,0]}' -o updated.geo.json
node bin/bedrock-bb.js diff examples/guardian_bot.geo.json updated.geo.json
```

## Secured HTTP Server (`127.0.0.1:8080` & `0.0.0.0:8080`)

### Safe local loopback (default)

```bash
npm start
# listens on http://127.0.0.1:8080
```

### Exposed bind (`0.0.0.0:8080`) — hardened

Binding to `0.0.0.0` **refuses to start without authentication** unless `--unsafe-no-auth` is explicitly passed:

```bash
# Auto-generate a 256-bit CSPRNG Bearer token (printed once at startup)
node bin/bedrock-bb.js serve --host 0.0.0.0 --port 8080 --generate-token \
  --allowed-hosts 127.0.0.1,localhost,my-host.example.com

# Or pass a token securely via env var / file (avoids exposing secret in `ps`)
BEDROCK_API_TOKEN="$(openssl rand -hex 32)" \
  node bin/bedrock-bb.js serve --host 0.0.0.0 --port 8080 --api-only
```

Built-in security controls:
- Constant-time (`timingSafeEqual` on SHA-256 digests) Bearer / `X-API-Key` auth
- `Host` header allowlist (DNS-rebinding mitigation; supports `*.suffix` wildcards)
- Deny-by-default CORS (no `*` wildcard; explicit `--allowed-origins` only)
- `Content-Type: application/json` required on mutating `/api/*` requests (CSRF mitigation)
- Workspace path jail (`realpath` containment; blocks `../`, absolute paths, symlinks, dotfiles)
- Per-IP sliding-window rate limiter (`429` + `Retry-After`), 4 MiB body limit (`413`), HTTP timeouts
- Strict security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `CSP`)

### API Endpoints (25 API routes + `GET /` UI)

- `GET /health` — Public minimal status
- `GET /` — Lightweight preview UI (disable with `--api-only`)
- `GET /api/info` — Formats, exports, presets, accelerator status
- `GET /api/capabilities` — Full discovery catalog (ops, shapes, paint ops, materials, animation ops)
- `POST /api/presets` — Generate `empty`, `humanoid`, `block`, `crate`, or `sword`
- `POST /api/validate` — Run all Bedrock validators
- `POST /api/edit` — Apply declarative editing ops (incl. `stitch_textures`, `optimize_faces`, `snap_to_grid`, `rename_bones`, `bake_animation`, `apply_easing`)
- `POST /api/pack-uv` — Deterministic UV shelf packer (with optional `gutter_dilation` & texture remap)
- `POST /api/texture-template` — Returns PNG UV sheet
- `POST /api/paint` — UV-aware pixel-art painting pipeline
- `POST /api/texture-info` — Inspect PNG coverage & per-cube UV coordinates
- `POST /api/render` — Returns Z-buffered 3D PNG (or JSON base64 with `?format=json`), supports `seat_position`/`seat_locator`/`seat_xray`, `reference_geo_path`/`reference_offset`/`reference_tint`, and `treadmill_speed`
- `POST /api/render-sheet` — Multi-angle turnaround or multi-frame animation strip PNG (supports the same preview overlays)
- `POST /api/convert` — Export `bedrock`, `bedrock_old`, `voxel_shape`, `bbmodel`, `animation`, `animation_controller`, `obj`, `stl`, `gltf`
- `POST /api/export-pack` — Write complete multi-file Bedrock pack inside jailed workspace
- `POST /api/molang` — Safe AST Molang evaluation
- `POST /api/animate` — Sample Bedrock animation poses or layered `anim_stack`
- `POST /api/animate-edit` — Author/edit Bedrock `1.8.0` animations declaratively
- `POST /api/diff` — Structural diff between two models
- `POST /api/plugin-run` — Invoke an explicitly opted-in plugin action (`plugins: ["<id>"]`)
- `GET /api/files`, `GET /api/files/read?path=...`, `POST /api/files/write`, `DELETE /api/files?path=...` — Jailed workspace file CRUD

## MCP Server (for Coding Agents)

```bash
node bin/bedrock-bb.js mcp --workspace /path/to/models
```

Exposes **23** JSON-RPC 2.0 stdio tools:

- **Discovery & Workspace Storage (5):** `bedrock_capabilities`, `bedrock_list_files`, `bedrock_read_file`, `bedrock_write_file`, `bedrock_delete_file`
- **Model Authoring & Inspection (5):** `bedrock_preset_create`, `bedrock_create`, `bedrock_info`, `bedrock_validate`, `bedrock_edit`
- **UV & Texturing (4):** `bedrock_pack_uv`, `bedrock_paint_texture`, `bedrock_texture_info`, `bedrock_texture_template`
- **Animation & Controllers (3):** `bedrock_animate_edit`, `bedrock_controller_edit`, `bedrock_animate_sample`
- **Export & Packaging (2):** `bedrock_convert`, `bedrock_export_pack`
- **Rendering, Molang & Diff (4):** `bedrock_render_png`, `bedrock_render_sheet`, `bedrock_molang_eval`, `bedrock_diff`

> Note: `v1.6.0`–`v1.7.0` features (`stitch_textures`, `optimize_faces`, `snap_to_grid`, `rename_bones`, `mirror_bones`, `setup_rig_slots`, `apply_animation_preset`, `bake_animation`, `apply_easing`, and `gutter_dilation`) route through `bedrock_edit` / `bedrock_pack_uv`, Behavior Pack options (`include_behavior_pack`, `health`, `movement_speed`, `spawn_egg_base`, `spawn_egg_overlay`) are optional fields on `bedrock_export_pack`, and preview/debug overlays (`seat_position`, `seat_locator`, `seat_xray`, `treadmill_speed`, `show_bounds`, `show_pivots`, `pivots_xray`, `mode: "uv_heatmap"`) plus `anim_stack` are optional fields on `bedrock_render_png` and `bedrock_render_sheet`, keeping the tool count pinned at **23**.

## Optional Rust Accelerator (`rust/bedrock-core`)

`rust/bedrock-core` uses **pure Rust 2021 `std`** with zero external crates and includes `#[cfg(test)]` unit tests:

```bash
npm run build:rust   # builds rust/bedrock-core/target/release/bedrock-core
npm run test:rust    # runs cargo test
npm run bench        # compares Node.js vs compiled bedrock-core side-by-side
```

Once built, `bedrock-bb engine` detects it automatically (or override via `BEDROCK_RUST_BIN`).

### Node.js Baseline Benchmark (`tests/fixtures/aegis_dragonling.geo.json`, 15 bones, 69 cubes)

Measured with `npm run bench` on **Node.js v22.22.3** in this sandbox (where `rustc`/`cargo` are not installed, so Rust timings await a local build):

| Operation | Node.js (ms/op) | Rust (`bedrock-core`) |
| --- | ---: | :---: |
| `visible-box` | 1.524 | *run `npm run bench` locally* |
| `validate` | 1.647 | *run `npm run bench` locally* |
| `pack-uv` | 1.398 | *run `npm run bench` locally* |
| `triangulate` | 1.762 | *run `npm run bench` locally* |
| `molang` | 0.016 | *run `npm run bench` locally* |
| `render-rgba (256x256)` | 10.112 | *run `npm run bench` locally* |

## Agent Skill

A spec-compliant [Agent Skill](https://agentskills.io/specification) lives at `skills/bedrock-bb/` (exposed via `.agents/skills/bedrock-bb` and `.claude/skills/bedrock-bb` symlinks for Codex, Claude Code, and Cursor). It encodes the golden build→validate→render→inspect loop, defaults, and known traps. See [`skills/README.md`](skills/README.md) for install steps and the Windows copy fallback.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — Module layout & coordinate conventions
- [`docs/rea-evidence-ledger.md`](docs/rea-evidence-ledger.md) — REA Evidence IDs, SHA-256 digests, and obligation ledger

## License

MIT License (see [`LICENSE`](LICENSE)). Clean-room implementation inspired by Minecraft Bedrock Edition's model format specifications and Blockbench's Bedrock conventions.
