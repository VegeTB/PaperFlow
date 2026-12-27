@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo ==================================================
echo   PaperFlow 本机一键启动脚本 (Windows)
echo ==================================================

REM 1. 检测 Python
set "PY_CMD="
where python >nul 2>nul && python --version >nul 2>nul && set "PY_CMD=python"
if not defined PY_CMD (
  where py >nul 2>nul && py -3 --version >nul 2>nul && set "PY_CMD=py -3"
)
if not defined PY_CMD (
  echo [错误] 未检测到 Python 3。请先安装 Python 3.10+ 并勾选 "Add Python to PATH"：
  echo        https://www.python.org/downloads/
  pause
  exit /b 1
)

REM 2. 首次运行创建后端虚拟环境并安装依赖
if not exist "%ROOT%\backend\.venv\Scripts\python.exe" (
  echo [1/3] 首次运行：正在创建 Python 虚拟环境...
  %PY_CMD% -m venv "%ROOT%\backend\.venv"
  if errorlevel 1 (
    echo [错误] 创建虚拟环境失败。
    pause
    exit /b 1
  )
)

"%ROOT%\backend\.venv\Scripts\python.exe" -c "import fastapi, uvicorn, fitz, httpx, dotenv" >nul 2>nul
if errorlevel 1 (
  echo [1/3] 正在安装后端依赖（首次可能需要 1-3 分钟）...
  "%ROOT%\backend\.venv\Scripts\python.exe" -m pip install -r "%ROOT%\backend\requirements.txt"
  if errorlevel 1 (
    echo [错误] 后端依赖安装失败，请检查网络连接。
    pause
    exit /b 1
  )
)

REM 3. 若前端构建产物不存在则自动构建
if not exist "%ROOT%\client\dist\index.html" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo [错误] 未找到 frontend/client 构建产物，且未检测到 Node.js/npm。
    echo        请先安装 Node.js LTS (https://nodejs.org/) 或使用预构建发布包。
    pause
    exit /b 1
  )
  echo [2/3] 首次运行：正在构建前端界面...
  pushd "%ROOT%\client"
  if exist "package-lock.json" (
    call npm ci
  ) else (
    call npm install
  )
  if errorlevel 1 (
    popd
    echo [错误] npm 依赖安装失败。
    pause
    exit /b 1
  )
  call npm run build
  if errorlevel 1 (
    popd
    echo [错误] 前端构建失败。
    pause
    exit /b 1
  )
  popd
)

REM 4. 设置默认环境变量（若根目录存在 .env 则由后端自动加载覆盖）
if not defined HOST set "HOST=127.0.0.1"
if not defined PORT set "PORT=18100"
if not defined FRONTEND_DIST_DIR set "FRONTEND_DIST_DIR=%ROOT%\client\dist"
if not defined DATA_DIR set "DATA_DIR=%ROOT%\data"
if not defined SQLITE_JOURNAL_MODE set "SQLITE_JOURNAL_MODE=WAL"

echo [3/3] 正在启动 PaperFlow 服务...
echo       浏览器地址：http://127.0.0.1:%PORT%
echo       数据目录：%DATA_DIR%
echo       提示：关闭此黑色窗口即可安全停止服务并刷新数据库。
echo.

REM 延迟 2 秒自动打开浏览器
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:%PORT%"

pushd "%ROOT%\backend"
"%ROOT%\backend\.venv\Scripts\python.exe" -m uvicorn app.main:app --host %HOST% --port %PORT%
popd

endlocal
