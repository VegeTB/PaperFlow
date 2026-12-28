"""Safe, authenticated GitHub Releases self-updater for PaperFlow."""

from __future__ import annotations

import asyncio
import hashlib
import os
import platform
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx

from ..config import (
    ALLOW_SELF_UPDATE,
    APP_VERSION,
    BACKEND_DIR,
    DATA_DIR,
    DB_PATH,
    FRONTEND_DIST_DIR,
    GITHUB_REPO,
    GITHUB_TOKEN,
    HOST,
    PORT,
    PROJECT_ROOT,
)
from ..db import checkpoint_and_close
from .job_manager import job_manager

ALLOWED_GITHUB_HOSTS = {
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "codeload.github.com",
}
_QUICKDEPLOY_ZIP_RE = re.compile(r"^PaperFlow-.*-QuickDeploy\.zip$", re.IGNORECASE)
_VERSION_RE = re.compile(r"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?")
_TAG_SAFE_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_SHA256_LINE_RE = re.compile(r"^([a-fA-F0-9]{64})\s+\*?(.+)$")
MAX_RELEASE_BYTES = 200 * 1024 * 1024
CACHE_TTL_SEC = 60.0

_check_cache: Dict[Tuple[str, str], Tuple[float, Dict[str, Any]]] = {}
_update_lock = asyncio.Lock()


def parse_version(tag: str) -> Tuple[int, int, int]:
    """Parse semver-like tag (e.g. 'v2.12.0', '2.11.2-beta') into a 3-tuple of ints."""
    m = _VERSION_RE.match((tag or "").strip())
    if not m:
        return (0, 0, 0)
    return (int(m.group(1) or 0), int(m.group(2) or 0), int(m.group(3) or 0))


def is_newer_version(latest: str, current: str) -> bool:
    return parse_version(latest) > parse_version(current)


def validate_github_download_url(url: str) -> str:
    """Allow only HTTPS URLs pointing to official GitHub release hosts."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme.lower() != "https":
        raise ValueError("更新包下载地址仅允许 HTTPS 协议")
    host = (parsed.hostname or "").strip().lower()
    if host not in ALLOWED_GITHUB_HOSTS:
        raise ValueError(f"拒绝访问非官方 GitHub 下载域名: {host}")
    return parsed.geturl()


def validate_proxy_url(proxy_url: str) -> Optional[str]:
    """Validate optional per-request HTTP/HTTPS proxy URL (never persisted)."""
    raw = (proxy_url or "").strip()
    if not raw:
        return None
    if any(ch.isspace() or ord(ch) < 32 for ch in raw):
        raise ValueError("代理地址包含非法空白或控制字符")
    parsed = urlparse(raw)
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("代理地址仅支持 http:// 或 https://")
    if not parsed.hostname:
        raise ValueError("代理地址缺少主机名")
    return raw


def _is_in_docker() -> bool:
    return Path("/.dockerenv").exists() or os.getenv("RUNNING_IN_DOCKER", "").lower() in (
        "1",
        "true",
        "yes",
    )


def _is_systemd() -> bool:
    return bool(os.getenv("INVOCATION_ID") or os.getenv("JOURNAL_STREAM"))


def detect_runtime_env() -> Dict[str, Any]:
    in_docker = _is_in_docker()
    is_systemd = _is_systemd()
    if in_docker:
        can_self_update = False
        restart_mode = "docker"
    elif not ALLOW_SELF_UPDATE:
        can_self_update = False
        restart_mode = "disabled"
    elif is_systemd:
        can_self_update = True
        restart_mode = "systemd"
    else:
        can_self_update = True
        restart_mode = "self_spawn"

    return {
        "inDocker": in_docker,
        "isSystemd": is_systemd,
        "canSelfUpdate": can_self_update,
        "restartMode": restart_mode,
        "platform": platform.system(),
        "githubRepo": GITHUB_REPO,
        "currentVersion": APP_VERSION,
        "projectRoot": str(PROJECT_ROOT),
    }


def _github_headers() -> Dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": f"PaperFlow/{APP_VERSION}",
    }
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    return headers


def _parse_release_payload(data: Dict[str, Any]) -> Dict[str, Any]:
    tag = str(data.get("tag_name") or "").strip()
    latest_version = tag.lstrip("vV") or "0.0.0"
    assets = data.get("assets") or []

    zip_asset: Optional[Dict[str, Any]] = None
    checksum_asset: Optional[Dict[str, Any]] = None
    for a in assets:
        if not isinstance(a, dict):
            continue
        name = str(a.get("name") or "")
        if _QUICKDEPLOY_ZIP_RE.match(name):
            zip_asset = a
        elif name.upper() == "SHA256SUMS.TXT":
            checksum_asset = a

    asset_url = str((zip_asset or {}).get("browser_download_url") or "").strip()
    checksum_url = str((checksum_asset or {}).get("browser_download_url") or "").strip()

    return {
        "currentVersion": APP_VERSION,
        "latestVersion": latest_version,
        "latestTag": tag,
        "hasUpdate": is_newer_version(latest_version, APP_VERSION),
        "releaseTitle": str(data.get("name") or tag or "PaperFlow Release").strip(),
        "releaseNotes": str(data.get("body") or "").strip(),
        "publishedAt": str(data.get("published_at") or "").strip(),
        "releaseUrl": str(data.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases").strip(),
        "assetName": str((zip_asset or {}).get("name") or ""),
        "assetUrl": asset_url,
        "assetSize": int((zip_asset or {}).get("size") or 0),
        "checksumUrl": checksum_url,
        "hasChecksum": bool(checksum_url),
        "env": detect_runtime_env(),
    }


async def _fetch_release_json(target_tag: Optional[str], proxy_url: Optional[str]) -> Dict[str, Any]:
    if target_tag:
        clean_tag = target_tag.strip()
        if not _TAG_SAFE_RE.match(clean_tag):
            raise ValueError("非法的版本标签格式")
        api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/tags/{clean_tag}"
    else:
        api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"

    validate_github_download_url(api_url)
    async with httpx.AsyncClient(
        headers=_github_headers(),
        proxy=proxy_url,
        timeout=httpx.Timeout(20.0, connect=10.0),
        follow_redirects=True,
    ) as client:
        r = await client.get(api_url)
        if r.status_code == 404:
            raise RuntimeError(f"未在 GitHub 仓库 {GITHUB_REPO} 找到对应 Release")
        if r.status_code == 403 and "rate limit" in (r.text or "").lower():
            raise RuntimeError("GitHub API 请求频率受限，请稍后重试或配置 GITHUB_TOKEN")
        r.raise_for_status()
        return r.json()


async def check_for_updates(force: bool = False, proxy_url: str = "") -> Dict[str, Any]:
    """Check GitHub Releases for a newer PaperFlow version (60s in-memory cache)."""
    proxy = validate_proxy_url(proxy_url)
    cache_key = (GITHUB_REPO, proxy or "")
    now = time.monotonic()
    if not force:
        cached = _check_cache.get(cache_key)
        if cached and (now - cached[0]) < CACHE_TTL_SEC:
            result = dict(cached[1])
            result["env"] = detect_runtime_env()
            return result

    data = await _fetch_release_json(None, proxy)
    parsed = _parse_release_payload(data)
    _check_cache[cache_key] = (now, parsed)
    # Strip internal download URLs only? Keep public browser_download_url for display/verification
    return {
        k: v
        for k, v in parsed.items()
        if k not in ("assetUrl", "checksumUrl")
    }


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _text_normalized_sha256(path: Path) -> str:
    raw = path.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    return hashlib.sha256(raw).hexdigest()


def _parse_checksum_for_asset(checksum_text: str, asset_name: str) -> Optional[str]:
    for line in (checksum_text or "").splitlines():
        m = _SHA256_LINE_RE.match(line.strip())
        if not m:
            continue
        digest, fname = m.group(1).lower(), Path(m.group(2).strip()).name
        if fname == asset_name:
            return digest
    return None


def safe_extract_zip(zip_path: Path, dest_dir: Path) -> Path:
    """Safely extract a zip archive rejecting symlinks, absolute paths, and path traversal."""
    dest_resolved = dest_dir.resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if not name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
                raise ValueError(f"压缩包包含非法绝对路径: {info.filename}")
            parts = name.split("/")
            if ".." in parts:
                raise ValueError(f"压缩包包含路径穿越条目: {info.filename}")
            # Reject symlinks
            if ((info.external_attr >> 16) & 0o170000) == 0o120000:
                raise ValueError(f"压缩包包含不安全的符号链接: {info.filename}")
            target = (dest_dir / name).resolve()
            if not str(target).startswith(str(dest_resolved) + os.sep) and target != dest_resolved:
                raise ValueError(f"压缩包条目越界: {info.filename}")
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst)

    # Locate the single bundle root directory containing backend/app/main.py & client/dist/index.html
    for candidate in (dest_dir, *[p for p in dest_dir.iterdir() if p.is_dir()]):
        if (candidate / "backend" / "app" / "main.py").is_file() and (
            candidate / "client" / "dist" / "index.html"
        ).is_file():
            return candidate
    raise ValueError("更新包结构无效：缺少 backend/app/main.py 或 client/dist/index.html")


def backup_database_before_update(
    db_path: Path, backups_dir: Path, from_ver: str, to_ver: str
) -> Optional[Path]:
    """Perform an online SQLite backup before applying an update."""
    if not db_path.exists():
        return None
    backups_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    safe_from = re.sub(r"[^A-Za-z0-9._-]", "_", from_ver)
    safe_to = re.sub(r"[^A-Za-z0-9._-]", "_", to_ver)
    dst_path = backups_dir / f"library_pre_update_{safe_from}_to_{safe_to}_{ts}.db"
    src = sqlite3.connect(str(db_path), timeout=15.0)
    dst = sqlite3.connect(str(dst_path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return dst_path


def _copy_dir_contents(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for item in dst.iterdir():
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item)
        else:
            item.unlink(missing_ok=True)
    for item in src.iterdir():
        target = dst / item.name
        if item.is_dir():
            shutil.copytree(item, target)
        else:
            shutil.copy2(item, target)


def swap_directory_safe(src: Path, dst: Path, rollback_backup_dir: Path) -> None:
    """Replace dst directory contents with src, saving a rollback copy first."""
    if rollback_backup_dir.exists():
        shutil.rmtree(rollback_backup_dir)
    if dst.exists():
        shutil.copytree(dst, rollback_backup_dir)
    try:
        _copy_dir_contents(src, dst)
    except PermissionError:
        # Windows fallback if directory handle is busy: overwrite files in place
        shutil.copytree(src, dst, dirs_exist_ok=True)


def _restore_directory(rollback_backup_dir: Path, dst: Path) -> None:
    if rollback_backup_dir.exists():
        try:
            _copy_dir_contents(rollback_backup_dir, dst)
        except Exception:
            shutil.copytree(rollback_backup_dir, dst, dirs_exist_ok=True)


def _normalize_and_write_launcher(src: Path, dst: Path) -> None:
    raw = src.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    norm = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    ext = dst.suffix.lower()
    if ext in (".bat", ".cmd"):
        if not norm.endswith(b"\n"):
            norm += b"\n"
        dst.write_bytes(norm.replace(b"\n", b"\r\n"))
    elif ext == ".sh":
        if norm and not norm.endswith(b"\n"):
            norm += b"\n"
        dst.write_bytes(norm)
        try:
            os.chmod(dst, 0o755)
        except OSError:
            pass
    else:
        dst.write_bytes(raw)


def _detect_uvicorn_cmd(backend_dir: Path) -> List[str]:
    cmd = [sys.executable, "-m", "uvicorn", "app.main:app", "--host", HOST, "--port", str(PORT)]
    argv = list(sys.argv)
    for flag in ("--proxy-headers",):
        if flag in argv and flag not in cmd:
            cmd.append(flag)
    for flag in ("--forwarded-allow-ips", "--workers"):
        if flag in argv:
            idx = argv.index(flag)
            if idx + 1 < len(argv):
                cmd.extend([flag, argv[idx + 1]])
    return cmd


def schedule_server_restart(backend_dir: Path, delay_sec: float = 0.8) -> str:
    """Schedule a graceful restart after SSE response flushes."""
    if _is_systemd():
        def _systemd_stop() -> None:
            time.sleep(delay_sec)
            try:
                checkpoint_and_close()
            except Exception:
                pass
            os.kill(os.getpid(), signal.SIGTERM)

        threading.Thread(target=_systemd_stop, daemon=True).start()
        return "systemd"

    old_pid = os.getpid()
    uvicorn_cmd = _detect_uvicorn_cmd(backend_dir)
    restarter_code = (
        "import os, subprocess, sys, time\n"
        f"old_pid = {old_pid}\n"
        f"cmd = {uvicorn_cmd!r}\n"
        f"cwd = {str(backend_dir)!r}\n"
        "deadline = time.monotonic() + 15.0\n"
        "while time.monotonic() < deadline:\n"
        "    try:\n"
        "        os.kill(old_pid, 0)\n"
        "    except OSError:\n"
        "        break\n"
        "    time.sleep(0.25)\n"
        "time.sleep(0.4)\n"
        "kwargs = {'cwd': cwd}\n"
        "if os.name == 'nt':\n"
        "    kwargs['creationflags'] = getattr(subprocess, 'CREATE_NEW_CONSOLE', 0x10)\n"
        "else:\n"
        "    kwargs['start_new_session'] = True\n"
        "subprocess.Popen(cmd, **kwargs)\n"
    )

    def _self_spawn() -> None:
        time.sleep(delay_sec)
        popen_kwargs: Dict[str, Any] = {"close_fds": True}
        if os.name == "nt":
            popen_kwargs["creationflags"] = (
                getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            )
        else:
            popen_kwargs["start_new_session"] = True
        subprocess.Popen([sys.executable, "-c", restarter_code], **popen_kwargs)
        try:
            checkpoint_and_close()
        except Exception:
            pass
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=_self_spawn, daemon=True).start()
    return "self_spawn"


def _step_event(step: int, stage: str, message: str, progress: int = 0) -> Dict[str, Any]:
    return {
        "type": "step",
        "step": step,
        "totalSteps": 6,
        "stage": stage,
        "message": message,
        "progress": max(0, min(100, progress)),
    }


async def apply_release_update(
    target_tag: Optional[str] = None,
    force: bool = False,
    proxy_url: str = "",
    *,
    project_root: Path = PROJECT_ROOT,
    backend_dir: Path = BACKEND_DIR,
    frontend_dist_dir: Path = FRONTEND_DIST_DIR,
    db_path: Path = DB_PATH,
    skip_pip: bool = False,
    skip_restart: bool = False,
) -> AsyncIterator[Dict[str, Any]]:
    """Stream SSE events while safely downloading, verifying, applying, and restarting an update."""
    if _update_lock.locked():
        yield {"type": "error", "message": "已有更新任务正在执行，请稍候"}
        return

    async with _update_lock:
        try:
            proxy = validate_proxy_url(proxy_url)
        except ValueError as exc:
            yield {"type": "error", "message": str(exc)}
            return

        env = detect_runtime_env()
        if not skip_restart and not env["canSelfUpdate"]:
            if env["inDocker"]:
                yield {
                    "type": "error",
                    "message": "当前运行在 Docker 容器中，不支持容器内自覆盖更新；请使用 docker compose 更新镜像。",
                }
            else:
                yield {"type": "error", "message": "当前环境已通过 ALLOW_SELF_UPDATE=0 禁用在线热更新。"}
            return

        active_jobs = job_manager.list_active_jobs() or []
        if active_jobs and not force:
            yield {
                "type": "error",
                "message": f"当前有 {len(active_jobs)} 个后台整篇翻译任务正在运行，请先等待完成或手动终止后再更新。",
            }
            return

        try:
            release_raw = await _fetch_release_json(target_tag, proxy)
            release = _parse_release_payload(release_raw)
        except Exception as exc:
            yield {"type": "error", "message": f"获取 GitHub Release 信息失败：{exc}"}
            return

        if not release["assetUrl"] or not release["assetName"]:
            yield {
                "type": "error",
                "message": f"目标版本 {release['latestTag'] or ''} 未包含预构建 QuickDeploy.zip 更新包。",
            }
            return

        try:
            asset_url = validate_github_download_url(release["assetUrl"])
            checksum_url = (
                validate_github_download_url(release["checksumUrl"])
                if release["checksumUrl"]
                else ""
            )
        except ValueError as exc:
            yield {"type": "error", "message": str(exc)}
            return

        target_ver = release["latestVersion"]
        yield _step_event(1, "backup", f"正在备份数据库（v{APP_VERSION} → v{target_ver}）...", 8)
        backup_path: Optional[Path] = None
        try:
            backup_path = await asyncio.to_thread(
                backup_database_before_update,
                db_path,
                project_root / "backups",
                APP_VERSION,
                target_ver,
            )
        except Exception as exc:
            yield {"type": "error", "message": f"数据库备份失败，已中止更新：{exc}"}
            return

        if backup_path:
            yield _step_event(1, "backup", f"已创建数据库热备：{backup_path.name}", 15)
        else:
            yield _step_event(1, "backup", "当前尚无数据库文件，跳过备份", 15)

        pip_installed = False
        with tempfile.TemporaryDirectory(prefix="paperflow_update_") as tmp:
            tmp_dir = Path(tmp)
            zip_path = tmp_dir / release["assetName"]
            extract_dir = tmp_dir / "extracted"
            rollback_dir = tmp_dir / "rollback"

            # Step 2: Stream-download zip & checksum file
            yield _step_event(2, "download", f"正在下载更新包 {release['assetName']}...", 18)
            try:
                async with httpx.AsyncClient(
                    headers={"User-Agent": f"PaperFlow/{APP_VERSION}"},
                    proxy=proxy,
                    timeout=httpx.Timeout(180.0, connect=15.0),
                    follow_redirects=True,
                ) as client:
                    async with client.stream("GET", asset_url) as r:
                        validate_github_download_url(str(r.url))
                        r.raise_for_status()
                        total = int(r.headers.get("content-length") or release["assetSize"] or 0)
                        downloaded = 0
                        last_pct = -1
                        with zip_path.open("wb") as f:
                            async for chunk in r.aiter_bytes(chunk_size=64 * 1024):
                                downloaded += len(chunk)
                                if downloaded > MAX_RELEASE_BYTES:
                                    raise ValueError("更新包超过安全大小限制（200 MB）")
                                f.write(chunk)
                                if total > 0:
                                    pct = 18 + int((downloaded / total) * 34)
                                    if pct >= last_pct + 5 or downloaded == total:
                                        last_pct = pct
                                        mb = downloaded / (1024 * 1024)
                                        tot_mb = total / (1024 * 1024)
                                        yield _step_event(
                                            2,
                                            "download",
                                            f"正在下载更新包：{mb:.1f} / {tot_mb:.1f} MB",
                                            pct,
                                        )

                    if checksum_url:
                        cr = await client.get(checksum_url)
                        validate_github_download_url(str(cr.url))
                        cr.raise_for_status()
                        expected = _parse_checksum_for_asset(cr.text, release["assetName"])
                        if not expected:
                            raise ValueError(f"SHA256SUMS.txt 中未找到 {release['assetName']} 的校验值")
                        actual = await asyncio.to_thread(_file_sha256, zip_path)
                        if actual.lower() != expected.lower():
                            raise ValueError("更新包 SHA256 校验不匹配，已拒绝安装")
                        yield _step_event(2, "download", "SHA256 完整性校验通过", 56)
                    else:
                        yield _step_event(2, "download", "下载完成（该 Release 未附带校验文件）", 56)
            except Exception as exc:
                yield {"type": "error", "message": f"下载或校验更新包失败：{exc}"}
                return

            # Step 3: Safe extract & structure validation
            yield _step_event(3, "extract", "正在安全解压并校验目录结构...", 62)
            try:
                bundle_root = await asyncio.to_thread(safe_extract_zip, zip_path, extract_dir)
            except Exception as exc:
                yield {"type": "error", "message": f"解压更新包失败：{exc}"}
                return

            # Step 4: Conditional pip install (only when requirements.txt changes)
            new_req = bundle_root / "backend" / "requirements.txt"
            old_req = backend_dir / "requirements.txt"
            if not skip_pip and new_req.is_file():
                old_hash = await asyncio.to_thread(_text_normalized_sha256, old_req) if old_req.is_file() else ""
                new_hash = await asyncio.to_thread(_text_normalized_sha256, new_req)
                if new_hash != old_hash:
                    yield _step_event(4, "deps", "检测到依赖变更，正在更新 Python 依赖...", 72)
                    try:
                        proc = await asyncio.to_thread(
                            subprocess.run,
                            [sys.executable, "-m", "pip", "install", "-r", str(new_req)],
                            capture_output=True,
                            text=True,
                            timeout=300,
                        )
                        if proc.returncode != 0:
                            err_tail = (proc.stderr or proc.stdout or "")[-400:].strip()
                            raise RuntimeError(err_tail or f"pip 退出码 {proc.returncode}")
                        pip_installed = True
                    except Exception as exc:
                        yield {"type": "error", "message": f"安装依赖失败（未修改现有程序）：{exc}"}
                        return
                else:
                    yield _step_event(4, "deps", "Python 依赖无变化，跳过 pip 安装", 74)
            else:
                yield _step_event(4, "deps", "跳过依赖安装检查", 74)

            # Step 5: Atomic swap with rollback protection
            yield _step_event(5, "swap", "正在替换后端与前端程序（保留 .env / data / 文献）...", 84)
            app_backup = rollback_dir / "backend_app"
            dist_backup = rollback_dir / "frontend_dist"
            app_swapped = False
            dist_swapped = False
            try:
                await asyncio.to_thread(
                    swap_directory_safe,
                    bundle_root / "client" / "dist",
                    frontend_dist_dir,
                    dist_backup,
                )
                dist_swapped = True
                await asyncio.to_thread(
                    swap_directory_safe,
                    bundle_root / "backend" / "app",
                    backend_dir / "app",
                    app_backup,
                )
                app_swapped = True

                # Optional backend support files
                if new_req.is_file():
                    shutil.copy2(new_req, old_req)
                new_backup_script = bundle_root / "backend" / "backup_db.py"
                if new_backup_script.is_file():
                    shutil.copy2(new_backup_script, backend_dir / "backup_db.py")
                new_tests = bundle_root / "backend" / "tests"
                if new_tests.is_dir() and (backend_dir / "tests").is_dir():
                    shutil.copytree(new_tests, backend_dir / "tests", dirs_exist_ok=True)

                # Update launchers/scripts only if already present at project_root
                for rel in (
                    "PaperFlow-Deploy.bat",
                    "paperflow-deploy.sh",
                    "start-local.bat",
                    "start-local.sh",
                    "scripts/deploy_wizard.py",
                    "scripts/deploy-ubuntu.sh",
                ):
                    src_f = bundle_root / rel
                    dst_f = project_root / rel
                    if src_f.is_file() and dst_f.exists():
                        _normalize_and_write_launcher(src_f, dst_f)
            except Exception as exc:
                if app_swapped:
                    _restore_directory(app_backup, backend_dir / "app")
                if dist_swapped:
                    _restore_directory(dist_backup, frontend_dist_dir)
                yield {"type": "error", "message": f"替换程序文件失败，已自动回滚：{exc}"}
                return

        # Clear update check cache so post-restart/reload sees fresh state
        _check_cache.clear()

        # Step 6: Schedule graceful restart
        restart_mode = "none"
        restarting = False
        if not skip_restart:
            yield _step_event(6, "restart", "程序替换完成，正在重启 PaperFlow 服务...", 96)
            restart_mode = schedule_server_restart(backend_dir)
            restarting = True
        else:
            yield _step_event(6, "restart", "程序替换完成（跳过自动重启）", 100)

        yield {
            "type": "done",
            "targetVersion": target_ver,
            "targetTag": release["latestTag"],
            "backupPath": backup_path.name if backup_path else "",
            "pipInstalled": pip_installed,
            "restarting": restarting,
            "restartMode": restart_mode,
        }
