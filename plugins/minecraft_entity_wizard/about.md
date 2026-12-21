# Minecraft Entity Wizard (Headless) (`minecraft_entity_wizard`)

- **Class:** `edit` (opt-in model/texture edit)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/minecraft_entity_wizard](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/minecraft_entity_wizard)
- **Author:** JannisX11 & Mojang Studios (upstream 1.8.3)
- **License:** No per-plugin license file in upstream folder (clean-room concept reimplementation; zero upstream code or Mojang preset data copied)

## Summary

Clean-room Bedrock entity scaffolding wizard (RP + BP + geo + animations + spawn egg + icon) from creature archetypes.

## Exposed Ops / Actions

`scaffold_entity` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/minecraft_entity_wizard/minecraft_entity_wizard.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin minecraft_entity_wizard`
- **HTTP API:** add `"plugins": ["minecraft_entity_wizard"]` to the JSON request body
- **MCP:** add `"plugins": ["minecraft_entity_wizard"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js plugin-run minecraft_entity_wizard scaffold_entity --plugin minecraft_entity_wizard --input '{"name":"frost_fox","template":"quadruped","archetype":"passive"}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "plugins": ["minecraft_entity_wizard"], "plugin_action": { "plugin": "minecraft_entity_wizard", "action": "scaffold_entity", "input": { "name": "frost_fox", "template": "quadruped" } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Uses bedrock-bb creature templates rather than Mojang/Blockbench wizard preset data. Does not bundle an in-game Bedrock client.
