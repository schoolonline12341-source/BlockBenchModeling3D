# Asset Browser (Headless) (`asset_browser`)

- **Class:** `utility` (read-only utility)
- **Version:** 1.0.0
- **Enabled by default:** `false` (requires explicit approval)
- **Upstream:** [https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/asset_browser](https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/asset_browser)
- **Author:** Ewan Howell (upstream 1.2.2)
- **License:** No per-plugin license file in upstream folder (clean-room headless index)

## Summary

Headless local workspace/RP asset indexer and query tool covering .geo.json, .animation.json, .bbmodel, and .png files.

## Exposed Ops / Actions

`search_assets` (action)

## Headless Port Notes

Implemented as a zero-dependency, side-effect-free ESM module at `plugins/asset_browser/asset_browser.js`. No GUI/editor/DOM/Three.js dependencies and zero `eval`.

## How to Enable

- **CLI:** add `--plugin asset_browser`
- **HTTP API:** add `"plugins": ["asset_browser"]` to the JSON request body
- **MCP:** add `"plugins": ["asset_browser"]` to the tool arguments

## Copy-Paste AI Usage (dry-run → apply → validate/render)

**CLI:**
```bash
node bin/bedrock-bb.js plugin-run asset_browser search_assets --plugin asset_browser --input '{"dir":"examples","type":"geo"}'
```

**MCP tool call:**
```json
{ "tool": "bedrock_edit", "arguments": { "plugins": ["asset_browser"], "plugin_action": { "plugin": "asset_browser", "action": "search_assets", "input": { "dir": "examples", "query": "dragon" } } } }
```

Follow edits with `node bin/bedrock-bb.js validate <out>` and `node bin/bedrock-bb.js render <out> -o preview.png`.

## Limitations

Read-only directory scan jailed to workspace root (max depth 4, max 200 items).
