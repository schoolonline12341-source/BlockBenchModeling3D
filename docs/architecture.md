# Architecture

`bedrock-bb` is a clean-room, headless, zero-runtime-dependency recreation of Blockbench's **Bedrock Model** subsystem (`bedrock`, `bedrock_block`, `bedrock_old`, `voxel_shape`, Bedrock animations, animation controllers, and Bedrock `.bbmodel`).

## Layers

1. **Core Modeling Engine (`src/core/`)**
   - `math.js`: Right-handed Y-up math, column-major 4×4 matrices, intrinsic `ZYX` Euler order (matching Blockbench), pivot transforms, Catmull-Rom/cubic Bezier interpolation, and Bedrock X/Y flip helpers.
   - `model.js`: Canonical internal graph (`bones`, `cubes`, `locators`, `null_objects`, `texture_meshes`, `bounding_boxes`, `display_transforms`, `textures`, `animations`, `animation_controllers`), automatic `format_version` escalation, and `visible_box` calculation.
   - `uv.js`: Exact Bedrock Box UV net with `mirror_uv` east/west swap, deterministic shelf atlas packer (power-of-two sizing, optional padding), UV overlap/OOB detector, and PNG template sheet generator.
   - `molang.js`: Zero-`eval` recursive-descent tokenizer, parser, validator, sign inverter, and step/depth-bounded evaluator with degree-based trig (`math.sin`, `math.cos`, etc.).
   - `codecs/`:
     - `bedrock.js`: Modern `1.12.0+` (`1.12.0` / `1.16.0` / `1.21.0` / `1.21.110`) with multi-geometry listing & merge/overwrite.
     - `bedrock-old.js`: Legacy `1.8.0`/`1.10.0` `geometry.<name>`.
     - `animation.js`: Bedrock `1.8.0` animations + pose sampling.
     - `animation-controller.js`: Bedrock `1.10.0` state machines.
     - `voxel-shape.js`: `minecraft:voxel_shape` (`[-8, 0, -8]` ↔ `[+8, 0, +8]`).
     - `bbmodel.js`: Bedrock-only `.bbmodel` import/export.
     - `exporters.js`: Cube triangulation + Wavefront OBJ, Binary/ASCII STL, embedded glTF 2.0.
   - `validator.js`: Headless Bedrock validator suite (`cube_size_limit`, `bedrock_binding`, `box_uv`, `zero_wide_uv_faces`, `texture_names`, `catmullrom_keyframes`, bone cycles, duplicate/missing parents, Molang syntax).
   - `renderer.js`: Two-pass Z-buffered software 3D rasterizer outputting PNG (shaded, UV textured, normals, wireframe, ground grid, animated poses).
   - `png.js`: Minimal RGBA 8-bit PNG encoder/decoder backed by `node:zlib` + CRC32.
   - `ops.js`: Preset generators (`humanoid`, `block`, `crate`), declarative edit ops, X-plane mirroring, deterministic model diff, and bounded Undo/Redo history.
   - `rust-bridge.js`: Optional JSON-over-stdin/stdout bridge to `rust/bedrock-core/target/release/bedrock-core` with transparent fallback to the Node.js engine.

2. **Optional Rust Accelerator (`rust/bedrock-core/`)**
   - Pure Rust 2021 `std`, **zero external crates** (builds offline once `rustc`/`cargo` are installed).
   - Scoped strictly to compute-heavy hot paths: RFC 8259 JSON parsing, `visible_bounds`, ZYX bone-hierarchy transforms, triangulation, Box UV shelf packing, Molang evaluation, and Z-buffered software rasterization.

3. **Interfaces (`src/cli/`, `src/server/`, `src/mcp/`)**
   - **CLI (`bin/bedrock-bb.js`)**: Scriptable commands with JSON output and deterministic exit codes.
   - **Hardened HTTP API + Preview UI (`src/server/`)**: Defaults to `127.0.0.1:8080`. Binding to `0.0.0.0:8080` requires authentication unless `--unsafe-no-auth` is explicitly passed. Uses constant-time Bearer/X-API-Key checks, Host header allowlist (DNS-rebinding defense; permits `*.e2b.app` on non-loopback binds), strict deny-by-default CORS, `application/json` Content-Type enforcement (CSRF defense), `realpath` workspace path jail (blocks `../`, dotfiles, symlinks), sliding-window rate limiter, body size caps, and HTTP timeouts. The built-in HTML inspector at `/` uses relative URLs only.
   - **MCP stdio Server (`src/mcp/server.js`)**: JSON-RPC 2.0 server exposing the core modeling tools directly to coding agents.
