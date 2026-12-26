#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=================================================="
echo "  PaperFlow 本机一键启动脚本 (macOS / Linux)"
echo "=================================================="

# 1. 检测 Python 3
if command -v python3 >/dev/null 2>&1; then
  PY_CMD="python3"
elif command -v python >/dev/null 2>&1; then
  PY_CMD="python"
else
  echo "[错误] 未检测到 Python 3，请先安装 Python 3.10+。"
  exit 1
fi

# 2. 创建后端虚拟环境并安装依赖
if [ ! -x "$ROOT/backend/.venv/bin/python" ]; then
  echo "[1/3] 首次运行：正在创建 Python 虚拟环境..."
  "$PY_CMD" -m venv "$ROOT/backend/.venv"
fi

if ! "$ROOT/backend/.venv/bin/python" -c "import fastapi, uvicorn, fitz, httpx, dotenv" >/dev/null 2>&1; then
  echo "[1/3] 正在安装后端依赖..."
  "$ROOT/backend/.venv/bin/python" -m pip install -r "$ROOT/backend/requirements.txt"
fi

# 3. 若前端产物不存在则自动构建
if [ ! -f "$ROOT/client/dist/index.html" ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "[错误] 未找到 client/dist 构建产物，且未检测到 Node.js/npm。"
    echo "       请先安装 Node.js LTS (https://nodejs.org/)。"
    exit 1
  fi
  echo "[2/3] 首次运行：正在构建前端界面..."
  (
    cd "$ROOT/client"
    if [ -f package-lock.json ]; then
      npm ci
    else
      npm install
    fi
    npm run build
  )
fi

# 4. 读取可选 .env 并设置本机默认值
if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-18100}"
export FRONTEND_DIST_DIR="${FRONTEND_DIST_DIR:-$ROOT/client/dist}"
export DATA_DIR="${DATA_DIR:-$ROOT/data}"
export SQLITE_JOURNAL_MODE="${SQLITE_JOURNAL_MODE:-WAL}"

URL="http://127.0.0.1:${PORT}"
echo "[3/3] 正在启动 PaperFlow 服务：$URL"
echo "      数据目录：$DATA_DIR"
echo "      按 Ctrl+C 安全停止服务（会自动刷新数据库）。"
echo ""

(
  sleep 2
  if command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
) &

cd "$ROOT/backend"
exec "$ROOT/backend/.venv/bin/python" -m uvicorn app.main:app --host "$HOST" --port "$PORT"
