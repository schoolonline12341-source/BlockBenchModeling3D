# `bedrock-bb` Agent Skill

An [Agent Skill](https://agentskills.io/specification) packages procedural workflow knowledge, defaults, and known traps as Markdown (`SKILL.md` + on-demand `references/` + buildable `assets/`) so skills-compatible coding agents drive `bedrock-bb` reliably instead of guessing flags, skipping renders, or inventing unsupported components.

> **Trust note:** Project-level skills are instructions loaded from the repository. Always review `SKILL.md` and `references/` before trusting skills from an unfamiliar repo.

## Layout

```
skills/
├── README.md                    # this guide
├── install-skill.sh             # POSIX installer (copy into ~/.agents/skills + ~/.claude/skills)
├── install-skill.ps1            # Windows PowerShell installer (real copy; no Dev Mode required)
└── bedrock-bb/                  # canonical skill directory (single source of truth)
    ├── SKILL.md                 # thin core: frontmatter + workflow + defaults + hard rules
    ├── references/
    │   ├── workflows.md         # task recipes (mob, boss, edit, paint, animate, export)
    │   ├── traps.md             # empirically grounded gotchas & error -> fix table
    │   ├── renderer.md          # software v2 modes, SSAA, overlays, optional Blender tier
    │   └── plugins.md           # opt-in plugin gate & 6-step workflow
    └── assets/
        ├── mob-config.example.json
        └── boss-config.example.json
.agents/skills/bedrock-bb  ->  ../../skills/bedrock-bb   (symlink: Codex + Cursor)
.claude/skills/bedrock-bb  ->  ../../skills/bedrock-bb   (symlink: Claude Code + Cursor compat)
```

A plain repo-root `skills/` folder is **not** scanned automatically by agent clients; discovery happens through the project-level symlinks (or copies on Windows) under `.agents/skills/` and `.claude/skills/`, or through your user-level skill directories.

## Client discovery paths

| Client | Project path | User path |
| --- | --- | --- |
| Codex | `.agents/skills/bedrock-bb` | `~/.agents/skills/bedrock-bb` |
| Claude Code | `.claude/skills/bedrock-bb` | `~/.claude/skills/bedrock-bb` |
| Cursor | `.agents/skills/bedrock-bb` (or `.cursor/skills/`, `.claude/skills/` compat) | `~/.agents/skills/bedrock-bb` |

*(Claude Code does **not** scan `.agents/skills/`, which is why both symlinks exist pointing at `../../skills/bedrock-bb`.)*

## End-user install (user-level directories)

### macOS / Linux (POSIX shell)

```bash
# Install copies into both ~/.agents/skills and ~/.claude/skills
sh skills/install-skill.sh

# Or pick one home / force overwrite an outdated copy
sh skills/install-skill.sh --claude
sh skills/install-skill.sh --agents --force
```

Or link manually:

```bash
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s "$(pwd)/skills/bedrock-bb" ~/.agents/skills/bedrock-bb
ln -s "$(pwd)/skills/bedrock-bb" ~/.claude/skills/bedrock-bb
```

### Windows (PowerShell — copy fallback)

On Windows checkouts without Developer Mode or `core.symlinks = true`, committed Git symlinks can materialize as plain text files containing `../../skills/bedrock-bb`. Use the PowerShell installer (it always performs real copies):

```powershell
# Copy into both %USERPROFILE%\.agents\skills and %USERPROFILE%\.claude\skills
.\skills\install-skill.ps1

# Or pick one home / overwrite an outdated copy
.\skills\install-skill.ps1 -Claude
.\skills\install-skill.ps1 -Agents -Force
```

For **project-level** Windows use if symlinks did not materialize, copy `skills\bedrock-bb\` into `.agents\skills\bedrock-bb\` and `.claude\skills\bedrock-bb\` (or enable `git config core.symlinks true` with Developer Mode).

## Verify it loaded

- **Claude Code:** run `/skills` or ask `"what skills are available?"` and confirm `bedrock-bb` appears.
- **Codex:** inspect the session skills list or ask `"list available skills"` and confirm `bedrock-bb` is discovered from `.agents/skills/` or `~/.agents/skills/`.
- **Cursor:** open the Agent Skills settings panel (or ask which skills are loaded) and confirm `bedrock-bb` is listed.
- **Trigger test prompts:**
  - Should trigger: `"make me a fox mob as an .mcaddon"`, `"add horns + paint this bedrock geo and re-export"`, `"build a flying boss dragon"`, `"animate this quadruped walk cycle and show frames"`.
  - Should decline / not trigger as a Bedrock mob workflow: `"make a Java Edition model"`, `"build a block or structure"`.
