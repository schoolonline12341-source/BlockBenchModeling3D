---
name: bedrock-bb
description: Creates, edits, paints, animates, validates, renders, and packages Minecraft Bedrock Edition entity models, mobs, and bosses headlessly using bedrock-bb (.geo.json, .bbmodel, behavior/resource packs, .mcaddon). Use when the user asks to build, modify, paint, or animate a Bedrock mob, creature, boss, or entity model, works with Blockbench Bedrock .geo.json or .bbmodel files, requests a .mcaddon add-on, or needs help running bedrock-bb CLI or MCP commands. Bedrock entities only — not Java Edition models, not blocks or structures.
license: MIT
compatibility: Requires the bedrock-bb CLI (Node >= 20) available in the workspace or on PATH; MCP server optional.
---

# bedrock-bb

Headless Minecraft **Bedrock Edition entity** modeling engine (CLI, HTTP API, MCP). Zero GUI; do not invent editor steps or hand-craft pack JSON when the CLI can compile and validate it.

## 1. First move — discover, do not guess

1. Locate the CLI: prefer `bedrock-bb` on `PATH`, else `node <repo>/bin/bedrock-bb.js` (abbreviated `bb` below). If neither exists, stop and tell the user to clone the repo (Node ≥ 20) and run `node bin/bedrock-bb.js` — never fake `.geo.json` or `.mcaddon` binaries by hand.
2. Run runtime probes before planning work:
   ```bash
   bb engine         # reports node engine, optional rust_binary_present, blender_available/version
   bb capabilities   # source of truth: formats, templates, archetypes, movement_presets, ops, modes, available_plugins
   ```
3. Trust `capabilities` over memory. Do not hardcode flag lists, preset names, op schemas, or plugin IDs; they are versioned runtime data.

## 2. The golden loop (follow in order)

```
capabilities → pick template / archetype / movement → build (create / mob-build; --dry-run on edits)
  → validate → render PNG(s) and visually inspect them → fix → validate-pack → export .mcaddon
```

Do not skip rendering or pack validation. **An agent that has not rendered and inspected the output image, and validated the pack, has not finished the task** — even when JSON validation reports `valid: true`.

## 3. Defaults, not menus

Pick the default path unless the request asks otherwise:

- **New mob or boss** → `bb mob-build <config.json>` starting from `assets/mob-config.example.json` or `assets/boss-config.example.json`, not hand-assembled RP/BP JSON.
- **Edit existing model or pack** → inspect with `info`, run declarative edit ops with `--dry-run` first, inspect the diff, preserve unknown/raw files (lossless MobProject v2), then apply.
- **Preview & look-checks** → built-in software renderer fast loop (`--mode lit`, bilinear default for look checks; `--texture-filter nearest` for pixel-exact UV/texture checks). Use `--render-engine blender` only when explicitly requested or for final beauty shots (and only when `engine` reports `blender_available: true`).
- **Textures** → start from template texture presets + declarative paint ops before hand-authoring individual pixels.
- **Animation verification** → render contact sheets (`render-sheet`) across multiple frames; never judge motion from a single still frame.

## 4. Hard rules (non-negotiable)

- **Request-only sounds & particles:** defaults emit zero audio/particle files and zero client-entity aliases. Never pass `--allow-placeholder-sounds` / `placeholder_sounds: true` or `--allow-placeholder-particles` / `placeholder_particles: true` unless the user explicitly requested placeholders in *this* request. Report `placeholder_assets` when non-empty.
- **Opt-in plugins only:** plugins under `plugins/` are disabled by default with zero side effects. Enable strictly per request (`--plugin <id>` or `plugins: ["<id>"]`). Read `plugins/<id>/about.md` before first use. Preview-class plugin overlays must never leak into exports.
- **Server auth safety:** `serve` defaults to `127.0.0.1`. Non-loopback binds (`0.0.0.0`) mandate authentication. Never pass or recommend `--unsafe-no-auth` on a non-loopback or public bind.
- **Workspace jail:** keep every input and output path inside the workspace root (workspace-relative paths). If a path check rejects an escape, stop and explain — never work around it.
- **Original assets only:** never copy, bundle, or emit Mojang/Minecraft vanilla assets.
- **Bedrock entities only:** decline Java Edition models, blocks, structures, and GUI workflows plainly, and offer the nearest supported Bedrock entity alternative if helpful.
- **Format versions:** emit what the builder outputs and validate against `--target-version 1.21.0` unless requested otherwise. Do not invent future `format_version`s or unsupported components.

## 5. Reference files (load on demand, one level deep)

- Read `references/workflows.md` when starting a specific task recipe (new mob, boss, editing an existing model/pack, painting/UVs, animation, or `.mcaddon` export).
- Read `references/traps.md` when validation fails, a component/movement is ignored or rejected, a plugin error appears, a server/path check fails, or you are unsure about defaults/caveats.
- Read `references/renderer.md` when choosing render modes, texture filters, SSAA, contact sheets, overlays, or the optional Blender tier.
- Read `references/plugins.md` before enabling or running any opt-in plugin (`plugins: [...]` / `--plugin <id>`).
- Copy and adapt `assets/mob-config.example.json` when building a standard passive mob from scratch.
- Copy and adapt `assets/boss-config.example.json` when building a flying boss entity from scratch.

## 6. Worked mini-example (fox quadruped → validated `.mcaddon`)

```bash
bb engine
bb capabilities
cp skills/bedrock-bb/assets/mob-config.example.json mob.json
bb mob-build mob.json --out-dir out/moss_fox --mcaddon out/moss_fox.mcaddon --runtime-only
bb render out/moss_fox/models/entity/moss_fox.geo.json --mode lit --size 512x512 -o out/moss_fox_preview.png
bb render-sheet out/moss_fox/models/entity/moss_fox.geo.json --views iso,front,right,back -o out/moss_fox_sheet.png
bb validate-pack out/moss_fox --target-version 1.21.0
```

Expected signals:
- `mob-build` exits `0`, prints `placeholder_assets: []`, `validation.valid: true`, and writes `out/moss_fox.mcaddon` (runtime-only: no `.bbmodel`, `exports/`, or `previews/` inside the zip).
- Inspect `out/moss_fox_preview.png` and `out/moss_fox_sheet.png` visually for floating limbs, clipping, orientation, or missing textures before reporting done.
- `validate-pack` exits `0` with non-zero counts where expected (`spawn_rules`, `loot_tables`, animations/controllers).

## 7. Reporting contract

Keep final reports terse and evidence-first:
- Cite exact commands run, `validation` summary counts (not just `valid: true`), `placeholder_assets`, render paths/metadata (`render_engine`, `mode`, `ssaa`, `texture_filter`), and what visual inspection found.
- State explicitly what was **not** verified — validation + software render ≠ imported and summoned in a live Minecraft Bedrock client.
