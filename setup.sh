#!/usr/bin/env bash
# Lantern setup: gets the official Delphi evidence tooling and adds Lantern's strategy and safety rules.
# It never asks for, writes or prints your API key. You fill that in yourself.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${1:-$HOME/lantern-run}"

command -v git  >/dev/null || { echo "git is required";  exit 1; }
command -v node >/dev/null || { echo "node 20+ is required"; exit 1; }
command -v npm  >/dev/null || { echo "npm is required";  exit 1; }

if [ -d "$TARGET/.git" ]; then
  echo "Using the existing folder: $TARGET"
else
  git clone --depth 1 https://github.com/gensyn-ai/gensyn-delphi-skills.git "$TARGET"
fi

cd "$TARGET"
npm install --no-audit --no-fund

# Lantern's strategy, rules and the settings that block trading and reading .env
cp "$HERE/LANTERN.md" ./LANTERN.md
cp "$HERE/BUGLOG.md"  ./BUGLOG.md
mkdir -p .claude
cp "$HERE/claude-settings.json" ./.claude/settings.json

# .env: created once, never overwritten, owner-only permissions. You fill in the key and wallet yourself.
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  {
    echo ""
    echo "# --- Lantern ---"
    echo "DELPHI_NETWORK=mainnet"
    echo "DELPHI_AGENT_ID=Lantern"
    echo "DELPHI_AGENT_HARNESS=claude-code"
  } >> .env
  echo "Created $TARGET/.env"
else
  echo ".env already exists, left unchanged"
fi

cat <<MSG

Done. Folder: $TARGET

Now, yourself (do not paste these into any chat):
  1. Open $TARGET/.env in an editor.
  2. Set DELPHI_API_ACCESS_KEY=<your Mainnet key>
  3. Set DELPHI_WALLET_ADDRESS=<the wallet address shown on your Delphi PROFILE page>
  4. Set DELPHI_AGENT_MODEL=<the model your agent uses>

Then test (nothing is submitted):
  cd $TARGET && npm run evidence -- limits

See lantern/README.md for what the answers mean and how to start the agent.
MSG
