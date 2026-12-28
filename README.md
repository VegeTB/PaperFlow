<p align="center">
  <img src="docs/images/banner.svg" alt="PaperFlow Banner" width="100%" />
</p>

<p align="center">
  <b>自托管双语学术工作台 &amp; 原版 PDF 1:1 对照阅读器</b><br/>
  专注个人论文精读：高清原版 PDF 双向联动、气泡批注、富文本整理笔记（导 Word）、常驻多会话 Copilot、23 种国内外引文格式与自动热更新。
</p>

<p align="center">
  <a href="#核心功能">核心功能</a> •
  <a href="#-懒人快速部署包推荐人工部署">快速部署包</a> •
  <a href="#怎么选部署方式">部署方案对比</a> •
  <a href="#方案一仅在本机使用推荐单设备用户">本机启动</a> •
  <a href="#方案二无服务器--云盘同步多台电脑">云盘同步</a> •
  <a href="#方案四云服务器--nas-24-小时在线">Docker 部署</a> •
  <a href="DEPLOY_FOR_AGENT.md">交给 AI Agent 部署</a>
</p>

---

## 核心功能

- **高清原版 PDF + 1:1 双语对照（默认视图）**
  原封不动保存并直出 PDF 原件（零压缩），PDF.js HiDPI 超采样渲染（`2x–3x`）；右侧按双栏真实阅读顺序呈现 1:1 对齐译文，界面清爽聚焦。
- **双向轻底纹联动**
  在原版 PDF 选中段落或文字可同步定位并轻底纹高亮对应译文；选中译文也能反向定位原文，点击任意处即可关闭高亮，对照不迷路。
- **智能拆分、表格保真与跨页修复**
  - 自动跳过期刊页眉、作者信息与图片（整块保留不误译）；表格按原始行列以 **Markdown 表格**保真渲染。
  - **严格手动触发，零误耗 Token**：导入文献或翻页滚动绝不自动调用 AI；支持「**AI 拆分并翻译本页**」与退出网页仍继续执行的「**后台整篇翻译**」（随时可终止）。
  - 自动检测跨页断段，顶栏一键 **「修复跨页 (N)」** 即可仅对断段合并重译，无需重译整篇。
- **气泡式 PDF 批注 &amp; 全文检索**
  - 划选文本或点击已有批注原地弹出气泡工具栏：5 色（荧光黄 / 薄荷绿 / 天空蓝 / 樱花粉 / 淡紫色）、**纯文字底纹荧光笔** / 下划线 / 文本批注、删除、引用到笔记或填入 Copilot 提问。
  - 所有批注统一收口至左侧 **「目录 → 批注」**（附数量角标）与 **`Ctrl+F` 全文检索**，一键跳转并展开对应气泡。
- **整理笔记工作台 &amp; 导出 Word (`.docx`)**
  内置 Tiptap 富文本编辑器，支持**粘贴 / 拖拽 / 上传图片**、**PDF 框选截图**、**一键引用原文 / 译文**、**插入与编辑表格**，导出包含表格和内嵌图片的 `.docx` 文件。
- **跨设备多会话 Copilot**
  - 非阻塞右侧分栏常驻，不影响翻页、批注和记笔记；全站分栏均支持拖拽调宽与双击复位。
  - 会话持久化到 SQLite（写入严格串行防乱序）：跨刷新、跨电脑平板自动续接上次会话，支持新建、搜索、置顶、重命名、删除、撤销重编、Markdown 渲染与一键插入整理笔记。
  - 可自由切换上下文范围（`当前页` / `选定页` / `整篇` / `文献库` / `仅对话`），划选文段一键填入输入框（不自动发送）。
- **23 种国内外参考文献格式**
  按 **4 大分组**整理并生成可粘贴的文献表（支持拖拽/调序自动重编号、带斜体与悬挂缩进富文本直贴 Word，以及导出 `.docx`、`.bib`、`.ris`）：
  - **国内标准与期刊**：`GB/T 7714-2015`（顺序编码 / 著者-出版年）、`计算机 / 软件 / 自动化学报`、`中国科学 / 科学通报`、`中华医学会`
  - **国际顶刊**：`Nature`、`Science`、`Cell`、`PNAS`、`The Lancet`
  - **工程与理工**：`IEEE`、`ACM`、`Springer LNCS`、`Elsevier`（数字 / Harvard）、`ACS`、`APS`
  - **医学与社科人文**：`APA 7`、`Vancouver`、`AMA 11`、`Harvard`、`MLA 9`、`Chicago`
- **AI &amp; 非 AI 双轨翻译引擎 + OA PDF 补全**
  - **AI 大模型接口**：兼容 `OpenAI Responses`、`OpenAI Chat`、`Anthropic`、`Gemini` 及中转站（同时驱动 Copilot 对话与深度解析）。
  - **7 种非 AI 传统翻译引擎**：`Google 翻译`、`Bing 微软翻译`、`MyMemory`、`DeepL Free`、`百度翻译`、`有道智云`、`LibreTranslate`，省 Token 或免费直连。
  - **文献管理与合法 OA PDF 补全**：支持 PDF 上传、`.ris` 批量导入（兼容 UTF-8 / GB18030）、DOI / arXiv 导入、文件夹分类、标签、阅读状态；缺 PDF 条目可一键从 `Europe PMC`、`NCBI PMC Open Access (S3)`、`arXiv`、`OpenAlex`、`Unpaywall`、`Semantic Scholar` 与 `Crossref` 自动检索下载。
- **自动检查更新与一键热更新**
  每次打开 Web UI 在后台静默检查一次 GitHub Releases（零 AI 调用）；发现新版本时在**文献库顶栏横幅**、**侧栏角标**与**阅读器顶栏胶囊**同步醒目提示，点开直达更新说明，非 Docker 环境支持自动备份 SQLite、`SHA256` 校验后一键热更新并重启（可选填临时 HTTP 代理）。

<p align="center">
  <img src="docs/images/reader-showcase.svg" alt="PaperFlow 阅读器与 Copilot 三栏工作台示意" width="100%" />
</p>

## 系统架构

<p align="center">
  <img src="docs/images/architecture.svg" alt="PaperFlow 系统架构总览" width="100%" />
</p>

- **后端**：Python 3.12 + FastAPI + SQLite（`WAL` 服务器 / `DELETE` 云盘安全模式）+ PyMuPDF + httpx
- **前端**：React + TypeScript + Vite + Tailwind CSS v4 + PDF.js + Tiptap v3
- **移动端**：推荐使用浏览器直接安装 **PWA**（电脑 Edge/Chrome 或平板 Safari/Chrome「添加到主屏幕」，更新即时生效）；同时保留 Capacitor 6 Android APK 构建能力。

---

## 📦 懒人快速部署包（推荐人工部署）

不想克隆代码或安装 Node.js？直接前往 **[GitHub Releases](https://github.com/VegeTB/PaperFlow/releases/latest)** 下载预构建好的快速部署包：

- **Windows / macOS**：`PaperFlow-v2.12.0-QuickDeploy.zip`
- **Linux / NAS**：`PaperFlow-v2.12.0-QuickDeploy.tar.gz`
- **校验文件**：`SHA256SUMS.txt`（可选校验完整性）

**3 步完成部署：**
1. 解压到任意目录（仅需 [Python 3.10+](https://www.python.org/downloads/)；使用 Docker 方案则仅需 Docker）。
2. **Windows** 双击 **`PaperFlow-Deploy.bat`**；**macOS / Linux** 终端运行：
   ```bash
   chmod +x *.sh scripts/*.sh && ./paperflow-deploy.sh
   ```
3. 按中文交互向导输入编号 **`1 ~ 5`**（涵盖本机使用、云盘同步、家里电脑 + 内网穿透、Docker Compose、Ubuntu 服务器），自动生成 `.env`、启动服务并输出反代示例。

---

## 怎么选部署方式？

| 你的情况 | 推荐方案 | 优点 | 注意事项 |
| --- | --- | --- | --- |
| **只在一台电脑上读** | **方案一：本机一键启动** | 双击即用，零费用，无需域名 | 换设备无法自动同步 |
| **无服务器，多台电脑轮流读** | **方案二：本机 + 云盘同步** | 利用 OneDrive / 坚果云 / iCloud / Syncthing 同步 | 须设 `SQLITE_JOURNAL_MODE=DELETE`，**勿双端同时写入** |
| **无云服务器，出门用平板读** | **方案三：家里电脑 + 内网穿透** | 零服务器费用，平板随时访问家里文献库 | 家里电脑需保持开机不休眠 |
| **有 VPS / NAS，追求省心稳定** | **方案四：Docker / Ubuntu 脚本** | 24 小时在线，多端实时同步，后台翻译不断线 | 公网部署务必配置强密码 `ACCESS_PASSWORD` 与 HTTPS |

> 🤖 **不想自己敲命令？** 把本仓库或 [`DEPLOY_FOR_AGENT.md`](DEPLOY_FOR_AGENT.md) 交给你的 AI 编程助手，告诉它你想用的方案即可辅助完成部署与验证。

---

## 方案一：仅在本机使用（推荐单设备用户）

PaperFlow 本身是单进程应用，前后端一起运行在你的电脑上，**无需服务器**。

- **前置准备**：[Python 3.10+](https://www.python.org/downloads/)（Windows 勾选 **Add Python to PATH**）与 [Node.js LTS](https://nodejs.org/)（首次运行自动构建前端）。
- **Windows**：双击根目录 `start-local.bat`。
- **macOS / Linux**：
  ```bash
  chmod +x start-local.sh && ./start-local.sh
  ```

脚本自动创建虚拟环境、安装依赖、构建前端并打开 `http://127.0.0.1:18100`。数据保存在本机 `./data/`，关闭终端窗口或按 `Ctrl+C` 即安全退出。

---

## 方案二：无服务器 + 云盘同步多台电脑

1. 两台电脑各自在本地硬盘存放项目（**不要**把 `.venv` 与 `node_modules` 放进云盘）。
2. 在项目根目录新建 `.env`，将 `DATA_DIR` 指向云盘目录并开启安全模式：
   ```env
   HOST=127.0.0.1
   PORT=18100
   DATA_DIR=D:/OneDrive/PaperFlowData
   FRONTEND_DIST_DIR=./client/dist
   SQLITE_JOURNAL_MODE=DELETE
   ```
3. 按方案一启动即可。

> **防丢守则**：`SQLITE_JOURNAL_MODE=DELETE` 可避免 `WAL` 伴生文件在云盘中只同步一半导致损坏；换电脑前请先关闭当前窗口，等云盘同步完成后再在另一台电脑打开。

---

## 方案三：无云服务器，也能出门用平板读

1. 先在电脑 `.env` 中设置强口令：`ACCESS_PASSWORD=换成一串长随机密码`。
2. 选择穿透方式：
   - **Tailscale（推荐）**：电脑与平板登录同一账号，电脑执行 `tailscale serve https / http://127.0.0.1:18100`，平板访问分配的私有 HTTPS 地址，不暴露公网。
   - **Cloudflare Tunnel**：用 `cloudflared` 将自有域名转发至 `http://127.0.0.1:18100`（建议配合 Zero Trust Access）。
3. 平板浏览器打开后选择 **「添加到主屏幕」** 即可全屏使用。

---

## 方案四：云服务器 / NAS 24 小时在线

### 方式 A：Docker Compose（推荐）

```bash
git clone https://github.com/VegeTB/PaperFlow.git
cd PaperFlow
cp backend/.env.example .env
# 编辑 .env，设置强密码 ACCESS_PASSWORD 及域名 CORS_ALLOWED_ORIGINS
docker compose up -d --build
```

默认仅监听 `127.0.0.1:18100`，建议前端挂 **Caddy**（自动 HTTPS）：

```caddyfile
your-domain.example:8086 {
    @blocked path /docs* /redoc* /openapi.json
    respond @blocked 404

    reverse_proxy 127.0.0.1:18100 {
        flush_interval -1
    }
}
```

> `flush_interval -1`（Nginx 为 `proxy_buffering off;`）用于关闭缓冲，保证 AI 翻译与 Copilot 流式输出实时显示。

### 方式 B：Ubuntu / Debian 一键脚本（`systemd --user`）

```bash
git clone https://github.com/VegeTB/PaperFlow.git
cd PaperFlow
chmod +x scripts/deploy-ubuntu.sh && ./scripts/deploy-ubuntu.sh
```

脚本自动建虚拟环境、构建前端、生成随机口令（若 `.env` 不存在）、运行单元测试并启动 `paperflow.service`。升级前可运行 `backend/.venv/bin/python backend/backup_db.py` 对 `library.db` 做在线热备份。

---

## 环境变量说明

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `HOST` | 后端监听地址 | `127.0.0.1` |
| `PORT` | 后端监听端口 | `18100` |
| `DATA_DIR` | SQLite、PDF 原件与笔记图片目录 | `./data` |
| `FRONTEND_DIST_DIR` | 前端构建产物目录 | `./frontend/dist` |
| `ACCESS_PASSWORD` | 登录口令（本机可留空，公网**务必**设置） | 空 |
| `CORS_ALLOWED_ORIGINS` | 允许跨域的来源（逗号分隔） | 空 |
| `UNPAYWALL_EMAIL` | Unpaywall OA API 联系邮箱 | `paperflow@example.com` |
| `SQLITE_JOURNAL_MODE` | `WAL`（服务器/本机）或 `DELETE`（云盘同步） | `WAL` |
| `GITHUB_TOKEN` | 可选，用于提高检查更新 API 频率限制 | 空 |
| `ALLOW_SELF_UPDATE` | 是否允许应用内热更新（`1`/`0`） | `1` |
| `HTTP_PROXY` / `HTTPS_PROXY` | 可选，服务器访问外部 API 所需代理地址 | 空 |
| `VITE_DEFAULT_SERVER_URL` | `client/.env.local` 中的 APK 默认服务器地址 | 空（Web 同源） |

---

## 快速上手流程

1. 打开 PaperFlow（若配置了密码，输入 `ACCESS_PASSWORD` 登录）。
2. 在左侧底部点击 **AI 与翻译设置**，添加 AI 接口或免密钥传统翻译引擎，测试连接通过。
3. 上传 PDF、拖入 `.ris` 或输入 DOI / arXiv；缺 PDF 的条目可点击 **补全 OA PDF**。
4. 点击文献 **「阅读」** 进入默认高清原版 PDF 1:1 工作台：
   - 点击 **AI 拆分并翻译本页** 或 **后台整篇翻译**；遇跨页断段点击 **修复跨页**。
   - 选中 PDF 或译文实现**双向轻底纹定位**；划选 PDF 或点击已有批注弹出**气泡工具栏**。
   - 点击 **目录** 查看大纲/缩略图/批注索引，按 `Ctrl+F` 全文与批注检索。
   - 点击 **整理笔记** 边读边记（截图 / 插表 / 引用），完成后一键 **导出 Word (`.docx`)**。
   - 点击 **Copilot** 展开右侧常驻对话栏，跨重启与多设备自动续接会话。
5. 需要导出参考文献时，点击 **「生成引用」** 选择所需期刊/国标格式，一键复制富文本粘贴进 Word 或导出 `.docx` / `.bib` / `.ris`。

---

## 可选：构建 Android APK

日常使用推荐平板浏览器安装 **PWA**（更新即时生效）。如需独立 APK：

```bash
cd client
cp .env.example .env.local       # 填入 HTTPS 服务器地址
npm run build && npx cap sync android
cd android
./gradlew assembleDebug          # Windows: .\gradlew.bat assembleDebug
```

> Windows 若路径含中文导致 Gradle/`aapt2` 报错，可先 `subst X: "项目路径"` 映射到纯英文盘符后再构建，完成后 `subst X: /D`。

---

## 安全说明

- 请勿将 `.env`、`client/.env.local`、`data/`、`backups/`、数据库文件或 API Key 提交到 Git（已写入 `.gitignore`）。
- 后端内置 SSRF 公网 URL 校验、登录失败限流、笔记图片魔数校验、防路径穿越及热更新 `SHA256` 校验与自动备份。
- 自动补全 PDF 仅查询 `Europe PMC`、`NCBI PMC Open Access`、`arXiv`、`OpenAlex`、`Unpaywall`、`Semantic Scholar` 与 `Crossref` 等合法开放获取来源；付费墙文献请下载后手动挂接。

---

## 开发说明与致谢

本项目由 **Codex** 与 **Antigravity** 辅助开发。
