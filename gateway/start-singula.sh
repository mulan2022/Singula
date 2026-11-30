#!/usr/bin/env bash
set -euo pipefail

GATEWAY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$GATEWAY_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Please install Node.js 24 or newer: https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Singula Gateway requires Node.js >= 24 (detected v${NODE_MAJOR})." >&2
  exit 1
fi

if [ ! -d "$GATEWAY_DIR/node_modules" ]; then
  echo "First run: installing Singula Gateway dependencies..."
  npm install
fi

npm run setup -- "$@"
