#!/usr/bin/env bash
set -euo pipefail

TREND_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$TREND_ROOT"

if ! command -v node >/dev/null 2>&1; then
  echo 'TrendHarness requires Node.js >= 24.9.0.' >&2
  exit 1
fi
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 9) ? 0 : 1)'; then
  echo 'TrendHarness requires Node.js >= 24.9.0; check node --version.' >&2
  exit 1
fi
if [[ ! -d node_modules/tsx || ! -f apps/web/dist/index.html ]]; then
  echo 'Install dependencies and build the checkout before starting TrendHarness.' >&2
  echo 'Run: pnpm install --frozen-lockfile && pnpm run build' >&2
  exit 1
fi

# The fork owns its local state; it never selects the personal ~/.dsh home.
export DSH_HOME="${TRENDHARNESS_HOME:-$TREND_ROOT/.local/harness}"
mkdir -p "$DSH_HOME"
node "$TREND_ROOT/trendharness/prepare-profile.mjs"
exec node --env-file-if-exists=.env.local --import tsx/esm apps/cli/src/bin.ts web \
  --patch "$TREND_ROOT/trendharness/providers.patch.yml" \
  --patch "$TREND_ROOT/trendharness/cordis.patch.yml" \
  "$@" --host 127.0.0.1 --port "${TRENDHARNESS_PORT:-3081}" --no-open
