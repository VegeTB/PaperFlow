<p align="center">
  <img src="docs/images/banner.svg" alt="PaperFlow Banner" width="100%" />
</p>

<p align="center">
  <b>自托管 AI 学术文献库 &amp; 双栏智能拆分 1:1 双语阅读器</b><br/>
  面向个人学术阅读场景，统一部署在你的服务器上，电脑 Web 端与安卓平板 APK 实时共享同一套文献与译文。
</p>

---

## 核心特性

- **双栏论文 1:1 智能拆分与翻译**
  基于 PyMuPDF 提取版面坐标线索（左栏 / 右栏 / 通栏），由 AI 按真实阅读顺序重组段落并流式输出 1:1 对齐译文，告别传统 PDF 切块“横向读串”。
- **严格手动触发，零误耗 Token**
  导入 PDF、RIS、DOI、arXiv 或翻页滚动都**不会**自动触发翻译；只有点击“AI 拆分并翻译本页”或“后台整篇翻译”才会调用模型。
- **跨页语义连贯与一键合并**
  AI 拆分翻译与单段重译会自动携带上一页末尾/下一页开头作为上下文（不会重复输出）；对于被分页切断的段落，阅读页顶部提供一键「合并为完整段落并重译」。
- **后台整篇翻译任务**
  一键在服务器后台按页拆分翻译整篇文献，退出阅读页或关闭浏览器仍继续执行，随时可手动终止。
- **无极滚动与高效导航**
  - `1:1 分屏`、`沉浸流` 与 `原版 PDF` 三种模式均支持连续无极滚动，点击「上一页 / 下一页」或页码自动定位到目标页顶端。
  - **目录抽屉（大纲 / 缩略图 / 批注）**：懒加载真实 PDF 页面缩略图，一键跳转；自动汇总章节标题与书签；支持按关键词检索本文批注。
  - **本文检索（`Ctrl+F` / `Cmd+F`）**：支持检索「全部」「原文/译文」「仅批注」及未拆分原始文本，自动跳转并高亮命中位置。
- **高清原版 PDF 渲染**
  服务端原封不动保存并直出原始 PDF 字节（零压缩）；前端采用 PDF.js HiDPI 超采样（`2x–3x`）与首次加载自动适宽渲染。
- **Mendeley 风格文献管理**
  支持 PDF 上传、`.ris` 批量导入（兼容 UTF-8 / GB18030 与 DOI 去重）、DOI 单篇导入、arXiv/直链导入、文件夹分类、标签、阅读状态，以及合法开放获取（OA）PDF 自动下载。
- **多协议 AI 网关**
  兼容 `OpenAI Responses`、`OpenAI Chat Completions`、`Anthropic Messages`、`Google Gemini` 及兼容中转站，支持流式输出、术语表与自定义提示词。

<p align="center">
  <img src="docs/images/reader-showcase.svg" alt="PaperFlow Reader Preview" width="100%" />
</p>

## 系统架构

<p align="center">
  <img src="docs/images/architecture.svg" alt="PaperFlow Architecture" width="100%" />
</p>

- **后端**：Python 3.12 + FastAPI + SQLite (WAL) + PyMuPDF + httpx
- **前端**：React + TypeScript + Vite + Tailwind CSS v4 + PDF.js
- **移动端**：Capacitor 6 Android APK（与 Web 共享同一套前端代码）
- **部署**：Linux `systemd --user` + Caddy 反向代理（HTTPS + SSE 零缓冲透传）

---

## 快速开始

### 1. 本地开发运行

```bash
# 1) 启动后端
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example ../.env          # 修改 ACCESS_PASSWORD / CORS_ALLOWED_ORIGINS
uvicorn app.main:app --host 127.0.0.1 --port 18100 --reload

# 2) 构建或开发前端（新终端）
cd client
npm install
cp .env.example .env.local       # APK 可填默认服务器地址，Web 可留空同源访问
npm run dev
```

生产环境单进程托管只需先执行 `npm --prefix client run build`，并在 `.env` 中设置 `FRONTEND_DIST_DIR=/path/to/client/dist`。

### 2. Linux 服务器部署（systemd + Caddy）

参考环境变量模板 [backend/.env.example](backend/.env.example)，在服务器项目根目录创建 `.env`（建议 `chmod 600 .env`）：

```env
HOST=127.0.0.1
PORT=18100
DATA_DIR=/home/your-user/paperflow/data
FRONTEND_DIST_DIR=/home/your-user/paperflow/client/dist
ACCESS_PASSWORD=请替换为强密码
CORS_ALLOWED_ORIGINS=https://your-domain:8086
UNPAYWALL_EMAIL=your-email@example.com
```

Caddy 示例配置（开启 SSE 零缓冲并屏蔽 `/docs` 文档入口）：

```caddyfile
:8086 {
    @blocked path /docs* /redoc* /openapi.json
    respond @blocked 404

    reverse_proxy 127.0.0.1:18100 {
        flush_interval -1
    }
}
```

> 建议定期使用 `backend/backup_db.py` 对 `data/library.db` 进行在线热备份（安全兼容 SQLite WAL）。

### 3. 构建 Android APK

```bash
cd client
cp .env.example .env.local       # 将 VITE_DEFAULT_SERVER_URL 设为你的 HTTPS 服务地址
npm run build
npx cap sync android
cd android
./gradlew assembleDebug          # Windows: .\gradlew.bat assembleDebug
```

> **提示**：Windows 上若项目路径包含中文，Gradle/`aapt2` 会报错；可使用 `subst X: "你的项目路径"` 映射到纯英文盘符后再构建，完成后执行 `subst X: /D`。

---

## 环境变量说明

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `HOST` | 后端监听地址 | `127.0.0.1` |
| `PORT` | 后端监听端口 | `18100` |
| `DATA_DIR` | SQLite 数据库与 PDF 原件目录 | `./data` |
| `FRONTEND_DIST_DIR` | 前端构建产物目录 | `./frontend/dist` |
| `ACCESS_PASSWORD` | 登录访问口令（公网部署**务必**设置） | 空（仅建议本机调试） |
| `CORS_ALLOWED_ORIGINS` | 允许跨域的 Web/APK 来源（逗号分隔） | 空 |
| `UNPAYWALL_EMAIL` | 调用 Unpaywall OA API 时的联系邮箱 | `paperflow@example.com` |
| `VITE_DEFAULT_SERVER_URL` | 前端 `client/.env.local` 中的 APK 默认服务器地址 | 空（Web 自动同源） |

---

## 使用流程

1. 打开 Web 端或 APK，输入 `ACCESS_PASSWORD` 登录（APK 首次登录可在登录页填写并测试服务器地址）。
2. 点击右上角 **设置 → AI 接口**，添加至少一个模型（支持 OpenAI Responses / Chat、Anthropic、Gemini），点击「测试连接」确认可用。
3. 在文献库中上传 PDF、导入 `.ris` 文件或输入 DOI / arXiv 编号；对于没有 PDF 的条目，可点击 **自动下载 OA PDF**。
4. 点击进入阅读界面：
   - 点击 **AI 拆分并翻译本页**，流式生成双栏 1:1 段落对照；或点击 **后台整篇翻译** 在服务器端持续处理整篇。
   - 点击 **目录** 展开「大纲 / 缩略图 / 批注」侧栏快速跳转。
   - 按 `Ctrl+F`（或点击 **检索**）搜索原文、译文、未拆分文本或个人批注，高亮定位。
   - 阅读完成后可导出为 **双语 Markdown**（含全部译文与批注）。

---

## 许可证与安全说明

- 请勿将 `.env`、`client/.env.local`、`data/`、数据库文件或 API Key 提交到 Git 仓库（已在 `.gitignore` 中排除）。
- 服务端已内置 SSRF 公网 URL 校验、登录失败限流与数据库热备份脚本。
- 自动下载 PDF 功能仅查询 arXiv、OpenAlex、Unpaywall、Semantic Scholar 与 Crossref 的合法开放获取（OA）来源，付费墙文献请通过机构权限下载后手动挂接。
