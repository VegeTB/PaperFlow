#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if command -v python3 >/dev/null 2>&1; then
  PY_CMD="python3"
elif command -v python >/dev/null 2>&1; then
  PY_CMD="python"
else
  echo "[错误] 未检测到 Python 3，请先安装 Python 3.10+。"
  exit 1
fi

exec "$PY_CMD" "$ROOT/scripts/deploy_wizard.py" "$@"
