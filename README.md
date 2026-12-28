<p align="center">
  <img src="docs/images/banner.svg" alt="PaperFlow Banner" width="100%" />
</p>

<p align="center">
  <b>自托管 AI 学术文献库 &amp; 双栏智能拆分 1:1 双语阅读器</b><br/>
  面向个人学术阅读场景：从双栏拆分翻译、高清 PDF 气泡批注、富文本整理笔记（导出 Word），到跨设备多会话 Copilot，一应俱全。
</p>

<p align="center">
  <a href="#-懒人快速部署包推荐人工部署">快速部署包</a> •
  <a href="#怎么选部署方式">部署方案对比</a> •
  <a href="#核心功能">核心功能</a> •
  <a href="#方案一仅在本机使用推荐单设备用户">本机一键启动</a> •
  <a href="#方案二无服务器--云盘同步多台电脑">云盘同步</a> •
  <a href="#方案四云服务器--nas-24-小时在线">Docker 部署</a> •
  <a href="DEPLOY_FOR_AGENT.md">交给 AI Agent 部署</a>
</p>

---

## 核心功能

- **双栏论文 1:1 智能拆分与翻译**
  基于 PyMuPDF 版面坐标识别左栏 / 右栏 / 通栏，由 AI 按真实阅读顺序拆分段落并流式输出 1:1 对齐译文，彻底告别双栏论文横向读串。
- **严格手动触发，零误耗 Token**
  导入 PDF、RIS、DOI、arXiv 或翻页滚动都**不会**自动调用 AI；只有主动点击「AI 拆分并翻译本页」或「后台整篇翻译」才会发起请求。
- **跨页语义连贯与一键合并**
  拆分与重译会自动携带相邻页上下文；遇到跨页截断的长段落，可一键合并为完整段落并重译。
- **后台整篇翻译任务**
  一键在后台逐页拆分翻译整篇文献，退出阅读页或关闭浏览器仍继续执行，随时可手动终止。
- **高清原版 PDF + 气泡式批注**
  - 原封不动保存并直出 PDF 原件（零压缩），PDF.js HiDPI 超采样渲染（`2x–3x`）。
  - 选中文本或**直接点击已有批注**，在原地弹出**气泡工具栏**：5 种颜色（荧光黄 / 薄荷绿 / 天空蓝 / 樱花粉 / 淡紫色）、**纯文字底纹荧光笔** / 下划线 / 文本批注、删除、引用到笔记或填入 Copilot 提问。
  - 所有批注统一收口到左侧**「目录 → 批注」索引**与顶部**文内检索（`Ctrl+F`）**，点击即可直达并展开对应气泡。
- **整理笔记工作台 &amp; 导出 Word (`.docx`)**
  内置 Tiptap 富文本编辑器，支持**粘贴 / 拖拽 / 上传图片**、**PDF 区域框选截图**、**一键引用原文/译文**、**插入与编辑表格**，并可导出包含表格和内嵌图片的 `.docx` 文件。
- **跨设备多会话 Copilot**
  - 以**非阻塞右侧分栏**常驻，不影响翻页、批注和记笔记。
  - 会话持久化到 SQLite 数据库：刷新网页、重开 PWA、切换电脑和平板都能**自动回到上次会话**；支持**新建会话、搜索历史、置顶、重命名、删除**。
  - 可自由选择上下文范围（`当前页` / `选定页` / `整篇` / `文献库` / `仅对话`），划选文段一键填入提问框（不自动发送），支持完整 **Markdown 渲染**、首字等待动画、**撤销 / 撤回重编**，并可将任意回复**一键插入整理笔记**。
- **全站分栏可拖拽调整**
  文献库左右栏、目录侧栏、1:1 双栏比例、三栏/上下分屏布局与 Copilot 宽度均支持拖拽调节、双击复位和布局预设。
- **多格式参考文献整理与导出**
  内置 `GB/T 7714-2015（顺序编码 / 著者-出版年）`、`IEEE`、`APA 7th`、`Nature`、`Science`、`MLA 9th`、`Chicago`、`Vancouver` 共 9 种常用学术引用格式。支持多选文献调整顺序并实时重编号、复制合并文中引用（如 `[1-3]` 或 `(Author, Year)`）、**带斜体与悬挂缩进的富文本一键粘贴进 Word / WPS**，以及导出 `.docx`、`.bib`（BibTeX）与 `.ris` 文件。
- **专业学术文献库管理 &amp; AI / 非 AI 双轨翻译引擎**
  - 支持 PDF 上传、`.ris` 批量导入（兼容 UTF-8 / GB18030）、DOI / arXiv 导入、文件夹分类、标签、阅读状态、合法开放获取（OA）PDF 自动下载。
  - **AI 大模型接口**：兼容 `OpenAI Responses`、`OpenAI Chat`、`Anthropic`、`Gemini` 及中转站（同时驱动 Copilot 对话与深度解析）。
  - **7 种非 AI 传统翻译引擎（省 Token / 可免费直连）**：内置 `Google 翻译（免密钥）`、`Bing 微软翻译（免密钥 / 可填 Azure Key）`、`MyMemory（免密钥开源记忆库）`、`DeepL Free`、`百度翻译开放平台`、`有道智云翻译` 与 `LibreTranslate（开源可自建）`，配合版面分栏规则实现零 AI 成本 1:1 拆分翻译。
- **应用内检查更新与一键热更新**
  侧栏左下角与「设置 → 服务器与账号」均提供**「检查更新」**窗口，手动检查 GitHub Releases 最新版本、查看更新说明；非 Docker 环境支持自动备份 SQLite 数据库、校验 `SHA256`、保留 `.env` / 文献 / 批注 / 笔记后一键热更新并自动重启服务（可选填临时 HTTP 代理）。

<p align="center">
  <img src="docs/images/reader-showcase.svg" alt="PaperFlow Reader Preview" width="100%" />
</p>

## 系统架构

<p align="center">
  <img src="docs/images/architecture.svg" alt="PaperFlow Architecture" width="100%" />
</p>

- **后端**：Python 3.12 + FastAPI + SQLite（支持 `WAL` 与云盘安全 `DELETE` 模式）+ PyMuPDF + httpx
- **前端**：React + TypeScript + Vite + Tailwind CSS v4 + PDF.js + Tiptap v3
- **移动端**：推荐使用**浏览器直接安装 PWA**（电脑 Edge/Chrome 或平板 Safari/Chrome「添加到主屏幕」即可像原生 App 一样使用，免折腾安装包）；也保留 Capacitor 6 Android APK 构建能力。

---

## 📦 懒人快速部署包（推荐人工部署）

如果你不想克隆代码或安装 Node.js，直接去 **[GitHub Releases](https://github.com/VegeTB/PaperFlow/releases/latest)** 下载预构建好的快速部署压缩包即可：

- **Windows / macOS**：下载 `PaperFlow-v2.12.0-QuickDeploy.zip`
- **Linux / NAS**：下载 `PaperFlow-v2.12.0-QuickDeploy.tar.gz`
- **校验文件**：`SHA256SUMS.txt`（可选校验完整性）

**使用方法（3 步搞定）：**
1. 解压压缩包到任意目录（只需装好 [Python 3.10+](https://www.python.org/downloads/)；使用 Docker 部署则只需 Docker）。
2. **Windows** 双击 **`PaperFlow-Deploy.bat`**；**macOS / Linux** 终端运行：
   ```bash
   chmod +x *.sh scripts/*.sh && ./paperflow-deploy.sh
   ```
3. 按中文交互向导输入编号 **`1 ~ 5`**（覆盖本机使用、云盘同步、家里电脑 + 内网穿透、Docker Compose、Ubuntu 服务器部署），向导会自动配置 `.env`、准备环境、启动服务并打印反代配置！


---

## 怎么选部署方式？

| 你的情况 | 推荐方案 | 优点 | 注意事项 |
| --- | --- | --- | --- |
| **只在一台电脑上读** | **方案一：本机一键启动** | 双击脚本即用，零服务器费用，无需域名 | 换设备无法自动同步 |
| **没有服务器，多台电脑轮流读** | **方案二：本机 + 云盘同步** | 利用 OneDrive / 坚果云 / iCloud / Syncthing 免费同步 | 必须开启 `SQLITE_JOURNAL_MODE=DELETE`，且**不能两台电脑同时打开写入** |
| **没有云服务器，出门想用平板读** | **方案三：家里电脑 + 内网穿透** | 无需花钱买云服务器，平板也能连回家里的文献库 | 家里电脑需要保持开机不休眠 |
| **有 VPS / NAS，追求省心稳定** | **方案四：Docker / Ubuntu 脚本** | 24 小时在线，电脑平板实时同步，后台整篇翻译不断线 | 公网部署务必配置强密码 `ACCESS_PASSWORD` 和 HTTPS |

> 🤖 **不想自己敲命令？** 直接把这个仓库地址或 [`DEPLOY_FOR_AGENT.md`](DEPLOY_FOR_AGENT.md) 交给你的 AI 编程助手（Codex / Antigravity / Claude Code / Cursor 等），告诉它你想要哪一种方案，它就能按手册帮你一步步部署并完成验证。

---

## 方案一：仅在本机使用（推荐单设备用户）

**不需要任何服务器！** PaperFlow 本身是单进程程序，后端和前端可以一起跑在你的个人电脑上。

### 前置准备（只需装一次）
- [Python 3.10+](https://www.python.org/downloads/)（Windows 安装时请勾选 **Add Python to PATH**）
- [Node.js LTS](https://nodejs.org/)（首次运行自动构建前端页面用）

### 启动方式
- **Windows 用户**：下载项目后，直接**双击根目录的 `start-local.bat`**。
- **macOS / Linux 用户**：
  ```bash
  chmod +x start-local.sh
  ./start-local.sh
  ```

脚本会自动创建虚拟环境、安装依赖、构建前端并自动打开浏览器 `http://127.0.0.1:18100`。  
所有论文 PDF、译文、批注、笔记和 Copilot 对话都会安全保存在本机 `./data/` 目录中。

> 想停掉服务？直接关闭黑色终端窗口（Windows）或按 `Ctrl+C`（macOS / Linux），程序会在退出时自动安全刷新并关闭数据库。

---

## 方案二：无服务器 + 云盘同步多台电脑

如果你没有云服务器，但有 **OneDrive / 坚果云 / iCloud Drive / Dropbox / Syncthing**，可以把数据目录放进云盘，实现两台电脑之间免费接力阅读。

### 配置方法
1. 两台电脑各自在本地硬盘下载/克隆一份 PaperFlow（**不要**把 `.venv` 和 `node_modules` 放进云盘）。
2. 在项目根目录新建一个 `.env` 文件，填写云盘里的数据路径并开启云盘安全模式：
   ```env
   HOST=127.0.0.1
   PORT=18100
   DATA_DIR=D:/OneDrive/PaperFlowData
   FRONTEND_DIST_DIR=./client/dist
   SQLITE_JOURNAL_MODE=DELETE
   ```
   *(macOS 示例：`DATA_DIR=/Users/你的用户名/Library/Mobile Documents/com~apple~CloudDocs/PaperFlowData`)*
3. 像方案一一样双击 `start-local.bat` 或运行 `./start-local.sh`。

### 必看防丢数据守则
- **为什么要设 `SQLITE_JOURNAL_MODE=DELETE`？** 默认的 `WAL` 模式会产生 `.db-wal` / `.db-shm` 伴生文件，云盘容易只同步一半导致数据库损坏；`DELETE` 模式每次提交都写回单个 `library.db` 文件，配合程序退出时的自动清理，安全得多。
- **切勿两台电脑同时开着写**：换电脑前先关闭上一台电脑上的 PaperFlow 窗口，等云盘图标显示“已同步完成”，再在另一台电脑打开。
- 手机 / 平板无法在云盘里直接运行 Python 后端，所以**如果核心需求是“平板随时随地读”**，请看方案三或方案四。

---

## 方案三：无云服务器，也能出门用平板读

利用**内网穿透 / 虚拟局域网**把家里电脑的 `18100` 端口安全地映射给平板：

1. 在电脑的 `.env` 中先设置一个**强密码**：
   ```env
   ACCESS_PASSWORD=换成一串长随机密码
   ```
2. 选择一种穿透工具（推荐程度从高到低）：
   - **Tailscale（最推荐、最安全）**：电脑和平板都安装 Tailscale 并登录同一账号；在电脑执行 `tailscale serve https / http://127.0.0.1:18100`，平板浏览器访问分配的私有 HTTPS 地址即可，**完全不暴露到公网**。
   - **Cloudflare Tunnel**：适合有自己域名的用户，使用 `cloudflared` 将域名转发到 `http://127.0.0.1:18100`（无需公网 IP 或路由器开端口），建议搭配 Cloudflare Zero Trust Access 加一层保护。
3. 平板用 Safari / Chrome 打开地址，点击 **「添加到主屏幕」**，即可获得接近原生 App 的全屏体验。

---

## 方案四：云服务器 / NAS 24 小时在线

### 方式 A：Docker Compose 一键部署（最省心）

```bash
git clone https://github.com/VegeTB/PaperFlow.git
cd PaperFlow
cp backend/.env.example .env
# 编辑 .env，将 ACCESS_PASSWORD 改为强密码，CORS_ALLOWED_ORIGINS 改为你的 HTTPS 域名
docker compose up -d --build
```

默认仅监听本机 `127.0.0.1:18100`，推荐在前面挂 **Caddy**（自动 HTTPS）对外提供访问：

```caddyfile
your-domain.example:8086 {
    @blocked path /docs* /redoc* /openapi.json
    respond @blocked 404

    reverse_proxy 127.0.0.1:18100 {
        flush_interval -1
    }
}
```

> **重要**：`flush_interval -1`（Nginx 则是 `proxy_buffering off;`）用于关闭反向代理缓冲，确保 AI 翻译和 Copilot 的流式打字效果实时输出。

### 方式 B：Ubuntu / Debian 一键脚本（systemd --user）

```bash
git clone https://github.com/VegeTB/PaperFlow.git
cd PaperFlow
chmod +x scripts/deploy-ubuntu.sh
./scripts/deploy-ubuntu.sh
```

脚本会自动创建虚拟环境、安装依赖、构建前端、在 `.env` 不存在时自动生成随机密码、跑通全部单元测试并注册启动 `paperflow.service`。

> **备份与升级**：升级前建议先执行 `backend/.venv/bin/python backend/backup_db.py`，它会对 `library.db` 做在线热备份（兼容 WAL，自动保留最近 10 份）。

---

## 环境变量说明

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `HOST` | 后端监听地址 | `127.0.0.1` |
| `PORT` | 后端监听端口 | `18100` |
| `DATA_DIR` | SQLite、PDF 原件与笔记图片目录 | `./data` |
| `FRONTEND_DIST_DIR` | 前端构建产物目录 | `./frontend/dist` |
| `ACCESS_PASSWORD` | 登录口令（本机可留空，公网**务必**设置） | 空 |
| `CORS_ALLOWED_ORIGINS` | 允许跨域的 Web/APK 来源（逗号分隔） | 空 |
| `UNPAYWALL_EMAIL` | 调用 Unpaywall OA API 时的联系邮箱 | `paperflow@example.com` |
| `SQLITE_JOURNAL_MODE` | `WAL`（服务器/本机）或 `DELETE`（云盘同步安全模式） | `WAL` |
| `VITE_DEFAULT_SERVER_URL` | `client/.env.local` 中的 APK 默认服务器地址 | 空（Web 自动同源） |

---

## 快速上手流程

1. 打开浏览器访问 PaperFlow（设置密码后输入 `ACCESS_PASSWORD` 登录）。
2. 点击右上角 **设置 → AI 接口**，添加你的模型接口（OpenAI Responses / Chat、Anthropic、Gemini），点「测试连接」确认可用。
3. 上传 PDF、导入 `.ris` 文件或输入 DOI / arXiv 编号；缺失 PDF 的条目可点击 **自动下载 OA PDF**。
4. 进入阅读界面：
   - 点击 **AI 拆分并翻译本页** 或 **后台整篇翻译**。
   - 在 PDF 上拖选文本即可弹出**气泡工具栏**做荧光笔底纹、下划线、批注、引用或问 Copilot；点击已有批注可随时改色、改类型、加注释或删除。
   - 点击 **目录** 打开「大纲 / 缩略图 / 批注」侧栏，或按 `Ctrl+F` 检索原文、译文与所有批注。
   - 点击 **整理笔记** 边读边写（支持粘贴/框选截图、插入表格），完成后可一键 **导出 Word (`.docx`)**。
   - 点击 **Copilot** 展开右侧非阻塞对话栏，跨重启/跨设备续接历史会话，并可将回复一键插入笔记。

---

## 可选：构建 Android APK

日常使用推荐直接通过平板浏览器安装 **PWA**（更新即时生效）。如果仍需要独立 APK：

```bash
cd client
cp .env.example .env.local       # 填入你的 HTTPS 服务器地址
npm run build
npx cap sync android
cd android
./gradlew assembleDebug          # Windows: .\gradlew.bat assembleDebug
```

> Windows 上若项目路径含中文导致 Gradle/`aapt2` 报错，可先 `subst X: "你的项目路径"` 映射到纯英文盘符后再构建，完成后 `subst X: /D`。

---

## 安全说明

- 请勿将 `.env`、`client/.env.local`、`data/`、`backups/`、数据库文件或 API Key 提交到 Git（已在 `.gitignore` 中排除）。
- 服务端已内置 SSRF 公网 URL 校验、登录失败限流、笔记图片魔数校验与防路径穿越，以及数据库热备份脚本。
- 自动下载 PDF 功能仅查询 arXiv、OpenAlex、Unpaywall、Semantic Scholar 与 Crossref 的合法开放获取（OA）来源，付费墙文献请通过机构权限下载后手动挂接。

---

## 开发说明与致谢

本项目由 **Codex** 与 **Antigravity** 辅助开发。
