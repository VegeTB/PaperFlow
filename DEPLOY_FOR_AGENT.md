# PaperFlow — AI Agent 自动部署手册

> **给 AI 编程助手（Codex / Antigravity / Claude Code / Cursor 等）的专用说明**  
> 本文件采用结构化、可执行、无歧义的指令格式，帮助你根据用户的真实需求安全完成 PaperFlow 的部署、升级与验证。

---

## 0. 先向用户确认部署场景（只问一次）

如果用户尚未说明目标环境，请先确认属于以下哪一类：

| 代号 | 场景 | 推荐方案 |
| --- | --- | --- |
| **A** | 只在一台个人电脑上读论文，不需要跨设备 | 本机一键启动（`start-local.bat` / `start-local.sh`） |
| **B** | 没有云服务器，但想在多台电脑之间同步 | 本机部署 + 云盘同步 `data/`（`SQLITE_JOURNAL_MODE=DELETE`） |
| **C** | 没有云服务器，但想出门用平板/手机远程读 | 家里电脑运行 + Tailscale（私网最稳）或 Cloudflare Tunnel |
| **D** | 有 24 小时在线的 Linux VPS / NAS | Docker Compose（首选）或 `scripts/deploy-ubuntu.sh`（systemd + Caddy） |

---

## 1. 强制安全规范（绝不可违反）

1. **绝不覆盖用户数据与密钥**：升级或重装时严禁覆盖已有的 `.env`、`data/`、`backend/.venv/`、`backups/`。
2. **先备份再升级**：任何服务端升级或重启前，务必先运行：
   ```bash
   python backend/backup_db.py
   ```
3. **公网必设强密码**：只要服务通过公网 IP、域名或 Cloudflare Tunnel 暴露，`.env` 中**必须**设置强随机 `ACCESS_PASSWORD`，并把 `CORS_ALLOWED_ORIGINS` 设为真实 HTTPS Origin。
4. **公网必屏蔽调试文档 & 关闭 SSE 缓冲**：
   - 反向代理必须将 `/docs*`、`/redoc*`、`/openapi.json` 返回 `404`。
   - 反向代理必须关闭缓冲以支持流式翻译与 Copilot SSE（Caddy：`flush_interval -1`；Nginx：`proxy_buffering off; proxy_cache off;`）。
5. **不打印密钥**：检查 `.env` 时只读取并校验状态，禁止在日志或回复中回显 `ACCESS_PASSWORD` 或任何 API Key。
6. **不推送敏感文件到 Git**：确保 `.env`、`client/.env.local`、`data/`、`backups/`、`*.db*`、`*.apk` 未被追踪。

---

## 2. 项目架构与关键路径

> **预构建包提示**：如果用户是从 [GitHub Releases](https://github.com/VegeTB/PaperFlow/releases/latest) 下载的 `PaperFlow-*-QuickDeploy` 压缩包，里面**已经预构建了 `client/dist/`**，并且自带 `Dockerfile`（单阶段运行镜像）、`PaperFlow-Deploy.bat` 和 `paperflow-deploy.sh` —— 目标机器**无需安装 Node.js / npm**，可直接运行 `scripts/deploy_wizard.py`、`scripts/deploy-ubuntu.sh` 或 `docker compose up -d --build`。

- `backend/`：FastAPI + SQLite + PyMuPDF + httpx（`requirements.txt` 仅有 6 个核心包，无重型编译依赖）
  - `backend/app/main.py`：后端 API 与前端 SPA 静态资源单进程托管入口
  - `backend/backup_db.py`：兼容 WAL 的 SQLite 在线热备份脚本（保留最近 10 份）
  - `backend/tests/`：标准库 `unittest` 测试套件（目标：全部 `OK`）
- `client/`：React + TypeScript + Vite + Tailwind CSS v4 + PDF.js + Tiptap v3
  - 构建产物输出到 `client/dist/`
- `data/`（运行时生成）：
  - `library.db`（文献元数据、段落译文、PDF 批注、整理笔记、Copilot 会话历史、AI 模型配置）
  - `pdfs/`（未压缩原始 PDF 文件）
  - `note_images/`（整理笔记内粘贴/截图上传的图片）

### 环境变量表

| 变量 | 作用 | 默认值 |
| --- | --- | --- |
| `HOST` | 监听地址 | `127.0.0.1` |
| `PORT` | 监听端口 | `18100` |
| `DATA_DIR` | 数据目录（SQLite + PDF + 笔记图片） | `./data` |
| `FRONTEND_DIST_DIR` | 前端 `dist` 目录 | `./frontend/dist` |
| `ACCESS_PASSWORD` | 登录密码（本机可空，公网**必填**） | 空 |
| `CORS_ALLOWED_ORIGINS` | 允许的跨域来源（逗号分隔） | 空 |
| `UNPAYWALL_EMAIL` | OA PDF 自动下载联系邮箱 | `paperflow@example.com` |
| `SQLITE_JOURNAL_MODE` | `WAL`（服务器/本机）或 `DELETE`（云盘同步安全模式） | `WAL` |

---

## 3. 分场景执行步骤

### 场景 A：本机单人部署

**前置要求**：Python 3.10+、Node.js 18+（若尚未构建 `client/dist`）。

- **Windows**：直接执行或提示用户双击根目录 `start-local.bat`。
- **macOS / Linux**：
  ```bash
  chmod +x start-local.sh
  ./start-local.sh
  ```
- **验收**：打开 `http://127.0.0.1:18100`，`GET /api/health` 返回 `{"ok": true, ...}`。

### 场景 B：本机 + 云盘同步多台电脑（无服务器）

1. 在云盘同步目录（如 OneDrive / 坚果云 / iCloud Drive / Syncthing）中建立数据目录，例如 `/path/to/CloudDrive/PaperFlowData`。
2. 在项目根目录创建 `.env`：
   ```env
   HOST=127.0.0.1
   PORT=18100
   DATA_DIR=/path/to/CloudDrive/PaperFlowData
   FRONTEND_DIST_DIR=/path/to/PaperFlow/client/dist
   SQLITE_JOURNAL_MODE=DELETE
   ```
   > **关键**：云盘同步场景**必须**使用 `SQLITE_JOURNAL_MODE=DELETE`，避免多机同步丢失 `.db-wal` / `.db-shm` 伴生文件导致数据库损坏。
3. 使用前等待云盘同步完成；用完后**关闭 PaperFlow 窗口/进程**（服务端会在退出时自动执行 `checkpoint_and_close()` 关闭连接），再让云盘上传。**不要在两台电脑同时打开写入**。
4. 若需同步多台电脑的“应用本身”，只需把代码各自 clone 到本地硬盘，**只把 `DATA_DIR` 放进云盘**（不要把 `.venv` 或 `node_modules` 放进云盘）。

### 场景 C：家里电脑 + 内网穿透（给平板/手机用）

1. 先按场景 A 确认本机可访问，并在 `.env` 中设置强密码 `ACCESS_PASSWORD=...`。
2. 推荐方案（二选一）：
   - **Tailscale（私网零暴露，最安全）**：电脑和平板都安装 Tailscale 并登录同一账号；在 `.env` 设置 `HOST=0.0.0.0`（或使用 `tailscale serve https / http://127.0.0.1:18100`）；平板浏览器访问分配的 HTTPS 地址并「添加到主屏幕」作为 PWA 使用。
   - **Cloudflare Tunnel（公网 HTTPS）**：使用 `cloudflared tunnel` 将域名转发到 `http://127.0.0.1:18100`，无需公网 IP 或开端口；记得配置 Zero Trust Access 或确保 `ACCESS_PASSWORD` 为强随机密码。
3. 提示用户：电脑需保持开机且不休眠，才能在外访问。

### 场景 D：Linux VPS / NAS 生产部署

#### 方式 D1：Docker Compose（最省心）

```bash
cp backend/.env.example .env
# 编辑 .env：填写强密码 ACCESS_PASSWORD、CORS_ALLOWED_ORIGINS 等
docker compose up -d --build
```

验证：
```bash
curl -sS http://127.0.0.1:18100/api/health
```

#### 方式 D2：Ubuntu/Debian 原生 `systemd --user`

```bash
chmod +x scripts/deploy-ubuntu.sh
./scripts/deploy-ubuntu.sh
```

脚本会自动创建 `backend/.venv`、构建 `client/dist`、在 `.env` 不存在时生成随机 `ACCESS_PASSWORD`、跑通 `unittest`、注册并启动 `paperflow.service`。

如需公网 HTTPS，配置 **Caddy**（自动申请 TLS 证书）：
```caddyfile
your-domain.example:8086 {
    @blocked path /docs* /redoc* /openapi.json
    respond @blocked 404

    reverse_proxy 127.0.0.1:18100 {
        flush_interval -1
    }
}
```

或使用 **Nginx**：
```nginx
location ~ ^/(docs|redoc|openapi\.json) {
    return 404;
}
location / {
    proxy_pass http://127.0.0.1:18100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    chunked_transfer_encoding on;
    proxy_read_timeout 600s;
}
```

---

## 4. 原地升级流程（保留所有数据）

```bash
# 1. 热备份数据库
backend/.venv/bin/python backend/backup_db.py

# 2. 更新代码（Docker: docker compose up -d --build；原生: git pull + 重新 build 前端）
#    严禁删除或覆盖 .env / data/ / backups/

# 3. 跑测试
cd backend && .venv/bin/python -m unittest discover -s tests -v

# 4. 重启服务
systemctl --user restart paperflow.service
```

---

## 5. 必做验收清单

部署完成后逐项确认并向用户报告真实结果：

- [ ] 后端单元测试全部通过：`python -m unittest discover -s tests -v`
- [ ] `GET /api/health` → `200` 且返回 `"ok": true`
- [ ] `GET /` → `200`（前端 SPA 正常加载）
- [ ] 公网反代 `GET /docs` → `404`
- [ ] 设置密码后，未鉴权 `GET /api/papers` → `401`
- [ ] （可选）`GET /api/copilot/sessions` 未鉴权 → `401`
- [ ] 提醒用户浏览器「刷新 / 重新安装 PWA」并在 **设置 → AI 接口** 中填写自己的 API Key（模型配置保存在 `library.db` 中）

---

## 6. 常见问题排查

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| AI 翻译/Copilot 等很久后一次性蹦出全段文字 | 反向代理缓冲了 SSE 流 | Caddy 加 `flush_interval -1`；Nginx 加 `proxy_buffering off; proxy_cache off;` |
| 云盘同步后数据库报错 `database disk image is malformed` | WAL 模式的 `-wal`/`-shm` 未同步完或双机同时写入 | 设 `SQLITE_JOURNAL_MODE=DELETE`，用完关闭进程等待同步完再换机 |
| 前端报 CORS 错误 | `CORS_ALLOWED_ORIGINS` 与实际访问域名/端口不一致 | 在 `.env` 中填入完整 `https://域名:端口` 并重启 |
| 更新后平板 PWA 仍是旧界面 | Service Worker 缓存旧资源 | 浏览器硬刷新，或关闭 PWA 后重新打开；若仍旧则清除站点缓存 |
| Windows 打包 APK 报 `aapt2` / 中文路径错 | Android Gradle 不兼容中文路径 | `subst X: "项目绝对路径"` 映射纯英文盘符后再构建 |
