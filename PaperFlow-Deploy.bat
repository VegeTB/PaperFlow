@echo off
chcp 65001 >nul
setlocal

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "PY_CMD="
where python >nul 2>nul && python --version >nul 2>nul && set "PY_CMD=python"
if not defined PY_CMD (
  where py >nul 2>nul && py -3 --version >nul 2>nul && set "PY_CMD=py -3"
)
if not defined PY_CMD (
  echo ==================================================
  echo   PaperFlow 快速部署向导
  echo ==================================================
  echo [错误] 未检测到 Python 3。请先安装 Python 3.10+ 并勾选 "Add Python to PATH"：
  echo        https://www.python.org/downloads/
  echo.
  pause
  exit /b 1
)

%PY_CMD% "%ROOT%\scripts\deploy_wizard.py" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [提示] 向导已退出，返回码：%RC%
  pause
)
endlocal & exit /b %RC%
