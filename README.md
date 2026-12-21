# bedrock-bb

A clean-room, **Bedrock Model-only** headless recreation of [Blockbench](https://github.com/JannisX11/blockbench) (`web.blockbench.net`), built using [REA](https://github.com/morluto/rea) static application analysis and the [Craft Anything](https://github.com/storytold/craft-anything) clean-room methodology.

- **Headless engine + CLI** (`bedrock-bb`) with **zero runtime npm dependencies** (Node.js ≥ 20)
- **Secured HTTP server** defaulting to `127.0.0.1:8080`, with hardened `0.0.0.0:8080` support (mandatory auth, Host allowlist, strict CORS, rate limiting, CSRF guard, `realpath` path jail)
- **Built-in lightweight preview UI** at `/` (uses relative URLs only, works behind reverse proxies and iframes)
- **JSON-RPC 2.0 stdio MCP server** (`bedrock-bb mcp`) for coding agents
- **Optional zero-dependency Rust accelerator** (`rust/bedrock-core`) for compute-heavy hot paths (UV packing, Molang, `visible_bounds`, triangulation, validation, and Z-buffered software rendering)

> **Honest environment notes:**
> 1. `web.blockbench.net` is outside the sandbox egress allowlist, so the upstream source (`github.com/JannisX11/blockbench`) was studied with `rea-agents` instead.
> 2. `rustc` / `cargo` are **not installed** in the sandbox where this project was created (and `static.rust-lang.org` / `crates.io` are unreachable there). As a result, `rust/bedrock-core` was written with **zero external crates** (pure Rust 2021 `std`) so it builds offline, **but it was not compiled or tested in that sandbox**. The Node.js engine (`v1.6.0`, `engine: "node"`, `rust_accelerator_active: false`), CLI, secured HTTP API, MCP server (**23 tools**, jailed workspace storage CRUD + inline PNG returns), BOM-safe JSONC file loading (`//`, `/* */`, trailing commas), UV-aware pixel-art painter, procedural 3D shape builders (curved shapes defaulting to per-face UVs), pure-translation pixel-preserving UV atlas repacking (signed `uv_size`/rotation preserved, `--texture`/`--texture-out` remapping, opt-in `gutter_dilation`), multi-texture stitching (`stitch-textures` / `stitch_textures`), face culling (`optimize_faces`), grid snapping (`snap_to_grid`), atomic bone renaming (`rename_bones`), animation baking/easing/IK/root-motion (`bake-animation`, 20 pure JS easing curves, `apply_easing`, two-bone IK solver, `extractRootMotion`), preview-only overlays (seat crosshair, tinted reference geometry, treadmill grid scroll), MagicaVoxel `.vox` import (`import-vox`), read-only resource-pack indexing (`index-rp`), client-entity codec & link validation (`client-entity.js`), depth-tested locator crosshairs (`--locators-xray` opt-in), texel-extruded `texture_meshes` rendering/export (with 1-texel fallback slab & negative-scale winding flip), multi-layer animation stack + `pre_animation`/`variable_placeholders` preview env (`--anim-stack`, `--entity-json`), legacy `bind_pose_rotation` parity & `1.10.0` `{ offset, rotation }` locator emit, `include_item_display_transforms` block export opt-in/out, real Bedrock resource-pack export (`manifest.json` v2, `models/entity/`, `textures/entity/`, `entity/`, `render_controllers/`), Blockbench v5.0 `.bbmodel` persistence (`groups[]`, `animations[]`, `animation_controllers[]`, `material`, `variable_placeholders`), and all **39 tests** ran and passed end-to-end.
> 3. Full REA Evidence IDs, SHA-256 digests, and tool notes are recorded in [`docs/rea-evidence-ledger.md`](docs/rea-evidence-ledger.md).

## Supported Bedrock Formats

| Format | Import | Export | Notes |
| --- | :---: | :---: | --- |
| Bedrock Entity / Block (`1.12.0` – `1.21.110`) | ✓ | ✓ | Exact X-flip, rotation negation, `up`/`down` UV flip, bindings, locators, `_null_` objects, `texture_meshes`, `item_display_transforms`, multi-geo merge |
| Legacy Bedrock (`1.8.0` / `1.10.0`) | ✓ | ✓ | `geometry.<name>` format |
| Bedrock Animations (`1.8.0`) | ✓ | ✓ | Linear/step holds/catmullrom/bezier, `pre`/`post`, Molang X/Y inversion, single-object & array sound/particle/timeline normalization, pose sampling |
| Animation Controllers (`1.10.0`) | ✓ | ✓ | States, transitions, `on_entry`/`on_exit`, sound/particle effects, `blend_via_shortest_path`, `variables`, full state-graph & Molang validation |
| `minecraft:voxel_shape` | ✓ | ✓ | Exact `[-8, 0, -8]` ↔ `[+8, 0, +8]` translation |
| Blockbench `.bbmodel` | ✓ | ✓ | Strictly Bedrock formats only (rejects `java_block`, etc.); supports v4.x inline outliner and v5.0 `groups[]` tables plus legacy `cubes`/`geometry_name` |
| Wavefront `.obj` (+ `.mtl`) / `.stl` (bin & ASCII) / glTF 2.0 | — | ✓ | Triangulated mesh export with normals & UVs; optional embedded nearest-neighbor PNG texture in glTF (`magFilter: 9728`) and `.mtl` sidecar for OBJ |
| PNG 3D render, contact sheet & UV-aware painting | — | ✓ | Pure software Z-buffer rasterizer (`shaded`, `textured`, `normals`, `wireframe`, depth-tested `--show-locators` / opt-in `--locators-xray`, `render-sheet` turnaround/animation strips) + pixel-art/procedural texture painter (`draw_pattern`, materials, `auto_shade`, wildcard cube targeting) + pixel-preserving `pack_uv` |

## AI-First Creation Workflow (Phase 2)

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

# Export complete multi-file Bedrock pack (.bbmodel, .geo.json, .png, .animation.json, .animation_controller.json, .gltf, .obj+.mtl, .stl, turnaround PNG)
node bin/bedrock-bb.js export-pack models/my_mob.bbmodel --out-dir packs/my_mob --show-locators

# Inspect UV coordinates & texture coverage
node bin/bedrock-bb.js texture-info examples/aegis_dragonling.geo.json --texture examples/aegis_dragonling.png

# Author Bedrock 1.8.0 animations declaratively
node bin/bedrock-bb.js animate-edit --ops-file anim_ops.json -o my_mob.animation.json

# Render hero shot (with locator crosshairs), 4-view turnaround sheet, and 6-frame animation strip
node bin/bedrock-bb.js render examples/aegis_dragonling.geo.json --texture examples/aegis_dragonling.png \
  --show-locators --yaw 145 --pitch 20 -o hero.png
node bin/bedrock-bb.js render-sheet examples/aegis_dragonling.geo.json --texture examples/aegis_dragonling.png \
  --views iso,front,right,back --cell 320x320 -o turnaround.png
node bin/bedrock-bb.js render-sheet examples/aegis_dragonling.geo.json --texture examples/aegis_dragonling.png \
  --anim examples/aegis_dragonling.animation.json --anim-name animation.aegis_dragonling.hover \
  --frames 6 --cols 3 --cell 280x280 -o hover_strip.png

# Export glTF 2.0 with embedded nearest-neighbor pixel-art PNG texture (or OBJ + MTL)
node bin/bedrock-bb.js convert examples/aegis_dragonling.geo.json --to gltf --texture examples/aegis_dragonling.png -o aegis.gltf
node bin/bedrock-bb.js convert examples/aegis_dragonling.geo.json --to obj --texture examples/aegis_dragonling.png -o aegis.obj
```

Included showcase: **`examples/aegis_dragonling.{geo.json,animation.json,png}`** (15 bones, 69 cubes, 4 locators, 128×64 Box UV atlas with 100% coverage, hovering animation).

## Quickstart (CLI)

No `npm install` required — just Node.js ≥ 22:

```bash
# Run the test suite
npm test

# Check active engine (node vs node+rust)
node bin/bedrock-bb.js engine

# Generate a starter humanoid / block / crate Bedrock model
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

### API Endpoints

- `GET /health` — Public minimal status
- `GET /` — Lightweight preview UI (disable with `--api-only`)
- `GET /api/info` — Formats, exports, accelerator status
- `POST /api/presets` — Generate `humanoid`, `block`, or `crate`
- `POST /api/validate` — Run all Bedrock validators
- `POST /api/edit` — Apply declarative editing ops
- `POST /api/pack-uv` — Deterministic UV shelf packer
- `POST /api/texture-template` — Returns PNG UV sheet
- `POST /api/render` — Returns Z-buffered 3D PNG (or JSON base64 with `?format=json`)
- `POST /api/convert` — Export `bedrock`, `bedrock_old`, `voxel_shape`, `bbmodel`, `animation`, `animation_controller`, `obj`, `stl`, `gltf`
- `POST /api/molang` — Safe AST Molang evaluation
- `POST /api/animate` — Sample Bedrock animation poses
- `POST /api/diff` — Structural diff between two models
- `GET /api/files`, `GET /api/files/read?path=...`, `POST /api/files/write` — Jailed workspace files

## MCP Server (for Coding Agents)

```bash
node bin/bedrock-bb.js mcp --workspace /path/to/models
```

Exposes 10 JSON-RPC 2.0 stdio tools (`bedrock_preset_create`, `bedrock_validate`, `bedrock_edit`, `bedrock_pack_uv`, `bedrock_convert`, `bedrock_render_png`, `bedrock_texture_template`, `bedrock_molang_eval`, `bedrock_animate_sample`, `bedrock_diff`).

## Optional Rust Accelerator (`rust/bedrock-core`)

`rust/bedrock-core` uses **pure Rust 2021 `std`** with zero external crates:

```bash
npm run build:rust
# builds rust/bedrock-core/target/release/bedrock-core
```

Once built, `bedrock-bb engine` detects it automatically (or override via `BEDROCK_RUST_BIN`).

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — Module layout & coordinate conventions
- [`docs/rea-evidence-ledger.md`](docs/rea-evidence-ledger.md) — REA Evidence IDs, SHA-256 digests, and obligation ledger

## License

MIT License (see [`LICENSE`](LICENSE)). Clean-room implementation inspired by Minecraft Bedrock Edition's model format specifications and Blockbench's Bedrock conventions.
