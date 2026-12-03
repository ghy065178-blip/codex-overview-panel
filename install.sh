#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${CODEX_OVERVIEW_REPO:-https://github.com/ghy065178-blip/codex-overview-panel.git}"
CODEX_HOME_DIR="${CODEX_HOME:-$HOME/.codex}"
INSTALL_DIR="$CODEX_HOME_DIR/plugins/local/codex-overview-panel"

if ! command -v node >/dev/null 2>&1; then
  echo "错误：未检测到 Node.js，请先安装 Node.js >= 22.5.0 (https://nodejs.org)。" >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "错误：未检测到 git，请先安装 git。" >&2
  exit 1
fi

mkdir -p "$(dirname "$INSTALL_DIR")"

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "正在更新已安装的 codex-overview-panel ..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  rm -rf "$INSTALL_DIR"
  echo "正在克隆 codex-overview-panel 到 $INSTALL_DIR ..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

node "$INSTALL_DIR/scripts/install.mjs"
