# Task Workflows

Each recipe ends with the same verification gate: **validate → render PNG(s) and visually inspect → fix → `validate-pack`**. Always probe `bedrock-bb capabilities` first so preset/archetype/movement lists reflect the installed version.

*(Examples below use `bb` for `bedrock-bb` or `node <repo>/bin/bedrock-bb.js`.)*

## 1. New mob from scratch

1. Pick from `capabilities`:
   - `creature_templates`: `quadruped`, `dragon`, `bird`, `fish`, `serpent`, `spider`, `small_biped`
   - `behavior_archetypes`: `passive`, `neutral`, `hostile`, `mount`, `boss`, `flying_mob`, `aquatic_mob`
   - `movement_presets`: `walk`, `fly`, `swim`, `climb`, `jump`, `amphibious`, `hover`
2. Copy `../assets/mob-config.example.json` into the workspace and adjust `name`, `displayName`, `template`, `archetype`, `behavior.movement`, `health`, `movementSpeed`, `spawnRules`, `lootTable`, and spawn egg colors. Keep `rpAssets.sounds: false` and `rpAssets.particles: []` unless real audio/particle files are supplied or placeholders were explicitly requested.
3. Build and inspect:
   ```bash
   bb mob-build mob.json --out-dir out/<id> --mcaddon out/<id>.mcaddon --runtime-only
   bb render out/<id>/models/entity/<id>.geo.json --mode lit --size 512x512 -o out/<id>.png
   bb render-sheet out/<id>/models/entity/<id>.geo.json --views iso,front,right,back -o out/<id>_sheet.png
   ```
4. Check `validation.valid === true`, `placeholder_assets`, and non-zero summary counts (`spawn_rules`, `loot_tables`, etc.). Inspect both PNGs visually.

## 2. Boss entity

1. Copy `../assets/boss-config.example.json` (uses `archetype: "boss"`, `behavior.movement: "fly"`, `behavior.boss: { hud_range, should_darken_sky, name }`, high `health`, `knockbackResistance`, `fireImmune`).
2. Run `bb mob-build boss.json --out-dir out/<id> --mcaddon out/<id>.mcaddon --runtime-only`.
3. Render turnaround sheet + animated flight frames, then run `bb validate-pack out/<id>`.
4. **Honesty caveat (always include):** `minecraft:boss` emits a boss bar and combat/stats template — it is **not** scripted boss gameplay (phases, custom attacks, arena triggers). Custom gameplay logic belongs to the requester's own `@minecraft/server` scripts or functions outside this tool.

## 3. Edit an existing model or pack

1. Inspect first:
   ```bash
   bb info <file.geo.json|file.bbmodel>
   ```
2. Preview the same baseline camera before editing (if visual comparison is useful).
3. Test declarative ops with `--dry-run` and check the diff before writing:
   ```bash
   bb edit <file> --ops-file ops.json --dry-run
   bb edit <file> --ops-file ops.json -o <file>
   ```
   When editing a full pack/MobProject, keep raw/unknown files intact (lossless v2 round-trip).
4. Re-run `bb validate <file>` and re-render the **exact same camera/mode** to compare before vs. after visually.

## 4. Paint & texture

1. Start with a template texture preset (from `capabilities.texture_presets`) or `pack-uv`, then refine with paint ops:
   ```bash
   bb create-creature quadruped --identifier <id> --texture-preset wolf --texture-out out/<id>.png -o out/<id>.bbmodel
   bb paint out/<id>.bbmodel --ops-file paint.json --embed-into out/<id>.bbmodel -o out/<id>.png
   ```
2. Inspect UV layout and seams:
   ```bash
   bb texture-info out/<id>.bbmodel --texture out/<id>.png
   bb render out/<id>.bbmodel --mode uv_heatmap --size 512x512 -o out/<id>_uv.png
   bb render out/<id>.bbmodel --mode lit --texture-filter nearest --size 512x512 -o out/<id>_nearest.png
   ```
   Red = overlapping UV faces; amber = mirrored faces. Check `--texture-filter nearest` for pixel alignment and `--mode lit` (bilinear) for overall look.

## 5. Animate

1. Apply movement-appropriate presets (check `capabilities.molang_presets`) or declarative `animate-edit` ops inside a `.bbmodel` or `.animation.json`.
2. Use `bake-animation` (and built-in `extract_root_motion` op when converting translation to root motion) where needed.
3. Sample key times and render a **multi-frame contact sheet** — never judge motion from one frame:
   ```bash
   bb animate <anim.json|model.bbmodel> --name <anim_name> --time 0.25
   bb render-sheet <model> --anim <anim.json> --anim-name <anim_name> --frames 6 -o out/<id>_anim.png
   ```
4. Inspect the strip visually for clipping, inverted bends, or floating contact feet.

## 6. Export & package (`.mcaddon`)

1. Use `mob-build --mcaddon out/<id>.mcaddon --runtime-only` or `export-pack --out-dir out/<id> --with-bp --with-assets --mcaddon out/<id>.mcaddon --runtime-only`.
   - `--runtime-only` excludes `source/*.bbmodel`, `exports/*`, and `previews/*` so the `.mcaddon` contains clean runtime RP+BP files only.
2. Sanity-check contents of the generated pack:
   - RP: `manifest.json`, `entity/<id>.entity.json`, `models/entity/<id>.geo.json`, `textures/entity/<id>.png`, `animations/` & `animation_controllers/` (when authored), `texts/en_US.lang`, `pack_icon.png`, spawn-egg texture. No audio/particle files unless requested.
   - BP: `behavior_pack/manifest.json` (UUID linked to RP), `behavior_pack/entities/<id>.json`, `spawn_rules/`, `loot_tables/`.
3. Validate with `bb validate-pack out/<id> --target-version 1.21.0`. Remember: validation checks structure and cross-refs; it does **not** prove the `.mcaddon` was imported and summoned in Minecraft Bedrock.

## Note on bundled example configs

- `../assets/mob-config.example.json`: passive quadruped (`moss_fox`), real loot/spawn rules, zero sound/particle placeholders.
- `../assets/boss-config.example.json`: flying boss (`storm_wyvern`) with `behavior.movement: "fly"`, `behavior.boss`, zero sound/particle placeholders.

Adapt identifiers, stats, biomes, and drops — do not copy them blindly as schemas.
