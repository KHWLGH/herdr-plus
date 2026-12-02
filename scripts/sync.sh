#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
HERDR_BIN="$HOME/.herdr/bin"
DAEMON_BIN="$HERDR_BIN/plus-daemon"

if [[ "${1:-}" == "--restore" ]]; then
  [[ -x "$DAEMON_BIN" ]] && "$DAEMON_BIN" stop >/dev/null 2>&1 || true
  [[ -f "$REPO_ROOT/backups/keys.backup.json" ]] && cp "$REPO_ROOT/backups/keys.backup.json" "$HERDR_HOME/keys.json"
  command -v herdr-app >/dev/null 2>&1 && herdr-app do layout.switch --name main || true
  echo "Restored Herdr default layout."
  exit 0
fi

if command -v go >/dev/null 2>&1 && [[ -f "$REPO_ROOT/plus-daemon/go.mod" ]]; then
  mkdir -p "$HERDR_BIN"
  (cd "$REPO_ROOT/plus-daemon" && go build -ldflags="-s -w" -o "$DAEMON_BIN" ./cmd/plus-daemon)
  chmod +x "$DAEMON_BIN"
  echo "Built & deployed $DAEMON_BIN"
fi

mkdir -p "$HERDR_HOME/layouts" "$HERDR_HOME/mods" "$REPO_ROOT/backups"
[[ -f "$HERDR_HOME/keys.json" && ! -f "$REPO_ROOT/backups/keys.backup.json" ]] && cp "$HERDR_HOME/keys.json" "$REPO_ROOT/backups/keys.backup.json"

cp "$REPO_ROOT/src/layouts/herdr-plus.json" "$HERDR_HOME/layouts/"
cp "$REPO_ROOT/src/layouts/herdr-plus.svg" "$HERDR_HOME/layouts/"

for mod_dir in "$REPO_ROOT"/src/mods/*/; do
  mod_name="$(basename "$mod_dir")"
  target="$HERDR_HOME/mods/$mod_name"
  mkdir -p "$target/shared" "$target/assets"
  cp "$mod_dir"* "$target/" 2>/dev/null || true
  cp "$REPO_ROOT"/src/shared/*.js "$target/shared/"
  cp "$REPO_ROOT"/src/assets/*.svg "$target/assets/"
  echo "Synced mod: $mod_name"
done

if command -v herdr-app >/dev/null 2>&1; then
  for mod_dir in "$REPO_ROOT"/src/mods/*/; do
    mod_name="$(basename "$mod_dir")"
    herdr-app check "$HERDR_HOME/mods/$mod_name"
    echo "[PASS] check $mod_name"
  done
fi
