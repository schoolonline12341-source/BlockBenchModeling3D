# Opt-in Plugins Guide

`bedrock-bb` keeps plugins under repo-root `plugins/<id>/{about.md,<id>.js}`. Every plugin is **disabled by default** and has zero side effects when unused. Do **not** memorize or copy the plugin catalog here — always discover it at runtime.

## Discovery (source of truth)

- Full audit table & clean-room attribution: repo-root `plugins/README.md`
- Runtime catalog: `bedrock-bb plugins` or `bedrock-bb capabilities` (`available_plugins`)
- Per-plugin contract, flags, and limits: `plugins/<id>/about.md` (**read this before first use of any plugin**)

## Enable-gate contract

Calling a plugin op/action without enabling it returns a structured error (`plugin_not_enabled` or `unknown_plugin`) with a `fix` hint — this is intentional gating, not a broken server.

- **CLI:** `--plugin <id>` (repeatable)
- **HTTP API:** `"plugins": ["<id>"]` in JSON body (including `POST /api/plugin-run`)
- **MCP:** `"plugins": ["<id>"]` in tool arguments (MCP tool count stays pinned at 23)

## 6-step plugin workflow

1. **Discover** via `bedrock-bb plugins` / `capabilities.available_plugins` and read `plugins/<id>/about.md`.
2. **Enable** strictly the plugin(s) needed for this request — never enable all plugins by default.
3. **Dry-run diff** when mutating geometry/animations (`--dry-run` on `edit` / inspect output before overwriting).
4. **Apply** deterministically; re-running the same op on unchanged inputs should be repeatable.
5. **Validate + render** the output (`validate` + `render` PNG + visual inspection). For preview-class plugins, verify nothing leaked into exported `.geo.json` or `.mcaddon` files.
6. **Export** and run `validate-pack` when packaging a mob.

## Headline examples (non-exhaustive — check `plugins/README.md`)

- `minecraft_entity_wizard` — scaffold full mob projects (`scaffold_entity`)
- `two_bone_ik` — opt-in IK baking helpers
- `gltf_to_minecraft` — convert glTF/OBJ meshes to cube geometry + UV remap
- `meshy` — Bedrock `poly_mesh` export (requires `target_version >= 1.21.0`; fall back to `gltf_to_minecraft` on older targets)
- Preview-class overlays (`animated_platforms`, `reference_models`, `hitbox_guard`) — visual only, never mutate model data or leak into exports.
