#!/bin/sh
# Idempotent POSIX installer for the bedrock-bb Agent Skill.
# Copies skills/bedrock-bb/ into ~/.agents/skills/bedrock-bb and/or ~/.claude/skills/bedrock-bb.
# Refuses to overwrite a differing existing directory unless --force is passed.
# Usage: sh skills/install-skill.sh [--agents] [--claude] [--force]
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SRC="$SCRIPT_DIR/bedrock-bb"
if [ ! -f "$SRC/SKILL.md" ]; then
  echo "Error: canonical skill missing at $SRC/SKILL.md" >&2
  exit 1
fi

DO_AGENTS=0
DO_CLAUDE=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --agents) DO_AGENTS=1 ;;
    --claude) DO_CLAUDE=1 ;;
    --force) FORCE=1 ;;
    -h|--help)
      echo "Usage: sh skills/install-skill.sh [--agents] [--claude] [--force]"
      exit 0
      ;;
    *)
      echo "Error: unknown option '$arg'" >&2
      exit 1
      ;;
  esac
done

if [ "$DO_AGENTS" -eq 0 ] && [ "$DO_CLAUDE" -eq 0 ]; then
  DO_AGENTS=1
  DO_CLAUDE=1
fi

install_one() {
  DEST="$1"
  PARENT="$(dirname -- "$DEST")"
  mkdir -p "$PARENT"
  if [ -e "$DEST" ] || [ -L "$DEST" ]; then
    if [ -d "$DEST" ] && diff -qr "$SRC" "$DEST" >/dev/null 2>&1; then
      echo "Already up to date: $DEST"
      return 0
    fi
    if [ "$FORCE" -ne 1 ]; then
      echo "Refusing to overwrite differing existing skill at $DEST (re-run with --force)." >&2
      exit 1
    fi
    rm -rf "$DEST"
  fi
  cp -R "$SRC" "$DEST"
  echo "Installed: $DEST"
}

if [ "$DO_AGENTS" -eq 1 ]; then
  install_one "$HOME/.agents/skills/bedrock-bb"
fi
if [ "$DO_CLAUDE" -eq 1 ]; then
  install_one "$HOME/.claude/skills/bedrock-bb"
fi
