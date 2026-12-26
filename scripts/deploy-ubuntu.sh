#!/usr/bin/env bash
set -euo pipefail

# PaperFlow Ubuntu/Debian 一键部署脚本（systemd --user + 可选 Caddy HTTPS）
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "=== PaperFlow 服务器部署目录: $APP_DIR ==="

# 1. 环境检查
for cmd in python3 node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[错误] 缺少依赖命令: $cmd"
    echo "       Ubuntu/Debian 可先执行：sudo apt update && sudo apt install -y python3 python3-venv nodejs npm"
    exit 1
  fi
done

# 2. 创建后端虚拟环境并安装依赖
if [ ! -x "$APP_DIR/backend/.venv/bin/python" ]; then
  echo ">>> 创建 Python 虚拟环境..."
  python3 -m venv "$APP_DIR/backend/.venv"
fi
echo ">>> 安装后端依赖..."
"$APP_DIR/backend/.venv/bin/python" -m pip install --upgrade pip >/dev/null
"$APP_DIR/backend/.venv/bin/python" -m pip install -r "$APP_DIR/backend/requirements.txt"

# 3. 构建前端产物
echo ">>> 构建前端 SPA..."
(
  cd "$APP_DIR/client"
  npm ci
  npm run build
)

# 4. 仅在 .env 不存在时从模板创建（绝不覆盖现有配置！）
ENV_FILE="$APP_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  GEN_PW="$("$APP_DIR/backend/.venv/bin/python" -c "import secrets; print(secrets.token_urlsafe(18))")"
  cat > "$ENV_FILE" <<EOF
HOST=127.0.0.1
PORT=18100
DATA_DIR=$APP_DIR/data
FRONTEND_DIST_DIR=$APP_DIR/client/dist
ACCESS_PASSWORD=$GEN_PW
CORS_ALLOWED_ORIGINS=
UNPAYWALL_EMAIL=paperflow@example.com
SQLITE_JOURNAL_MODE=WAL
EOF
  chmod 600 "$ENV_FILE"
  echo ">>> 已生成初始配置: $ENV_FILE"
  echo ">>> 自动生成的登录口令已写入 .env 中的 ACCESS_PASSWORD（请自行查看并按需修改 CORS_ALLOWED_ORIGINS）"
else
  echo ">>> 检测到已有 .env，跳过覆盖。"
fi

# 5. 运行后端单元测试
echo ">>> 运行后端单元测试..."
(
  cd "$APP_DIR/backend"
  .venv/bin/python -m unittest discover -s tests -v
)

# 6. 写入并启动 systemd --user 服务
mkdir -p "$HOME/.config/systemd/user"
SERVICE_FILE="$HOME/.config/systemd/user/paperflow.service"
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=PaperFlow AI Bilingual Paper Reader
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR/backend
EnvironmentFile=$APP_DIR/.env
ExecStart=$APP_DIR/backend/.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 18100
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now paperflow.service
systemctl --user restart paperflow.service
sleep 2

echo ">>> 服务状态: $(systemctl --user is-active paperflow.service)"
echo ">>> 本机健康检查: $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18100/api/health)"
echo ""
echo "=== 部署完成！如需公网 HTTPS 访问，推荐在 Caddyfile 中加入 ==="
cat <<'CADDY'
your-domain.example:8086 {
    @blocked path /docs* /redoc* /openapi.json
    respond @blocked 404

    reverse_proxy 127.0.0.1:18100 {
        flush_interval -1
    }
}
CADDY
echo "（提示：若服务器重启后希望未登录 SSH 也自动运行用户服务，可执行：sudo loginctl enable-linger $USER）"
