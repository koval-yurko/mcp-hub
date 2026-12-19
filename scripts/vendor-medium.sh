#!/usr/bin/env bash
# Clones and builds the pinned medium-reader-mcp into vendor/. Run from the repo root.
set -euo pipefail
COMMIT=e5141b717624b0416748ade1c4fa8fcc247ed654
DIR=vendor/medium-reader-mcp
[ -d "$DIR/.git" ] || git clone --quiet https://github.com/wkbaran/medium-reader-mcp.git "$DIR"
git -C "$DIR" fetch --quiet origin
git -C "$DIR" checkout --quiet --detach "$COMMIT"
(cd "$DIR" && npm ci --ignore-scripts --no-audit --no-fund && npm run build)
[ "$(git -C "$DIR" rev-parse HEAD)" = "$COMMIT" ] && [ -f "$DIR/dist/cli.js" ] || { echo "vendor build check failed" >&2; exit 1; }
echo "medium-reader-mcp $COMMIT built"
