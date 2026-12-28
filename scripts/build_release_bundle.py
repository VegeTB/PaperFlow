#!/usr/bin/env python3
"""Build clean, pre-built, zero-secret PaperFlow Quick-Deploy Release archives."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import tarfile
import tempfile
import zipfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_NAME_RE = re.compile(
    r"(^|/)\.env($|\.(?!example$))|\.local$|\.apk$|\.db($|-)|_HANDOFF\.md$",
    re.IGNORECASE,
)
FORBIDDEN_CONTENT_RE = re.compile(
    r"sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]+|AIza[A-Za-z0-9_-]+|BEGIN (?:RSA|OPENSSH|EC) PRIVATE KEY",
    re.IGNORECASE,
)
TEXT_EXTS = {
    ".py", ".js", ".mjs", ".css", ".html", ".json", ".md", ".txt",
    ".sh", ".bat", ".yml", ".yaml", ".example", ".svg", ".webmanifest",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def copy_clean_tree(src: Path, dst: Path) -> None:
    def _ignore(_dir: str, names: list[str]) -> set[str]:
        skip = set()
        for n in names:
            if n in ("__pycache__", ".venv", "node_modules", ".git") or n.endswith((".pyc", ".pyo", ".db", ".db-wal", ".db-shm")):
                skip.add(n)
        return skip

    shutil.copytree(src, dst, ignore=_ignore)


def normalize_script_line_endings(stage_root: Path) -> None:
    """Enforce CRLF (no BOM) for Windows batch scripts and LF (no BOM) for shell scripts."""
    for p in stage_root.rglob("*"):
        if not p.is_file():
            continue
        ext = p.suffix.lower()
        if ext in (".bat", ".cmd"):
            raw = p.read_bytes()
            if raw.startswith(b"\xef\xbb\xbf"):
                raw = raw[3:]
            normalized = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if not normalized.endswith(b"\n"):
                normalized += b"\n"
            p.write_bytes(normalized.replace(b"\n", b"\r\n"))
        elif ext == ".sh":
            raw = p.read_bytes()
            if raw.startswith(b"\xef\xbb\xbf"):
                raw = raw[3:]
            normalized = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if normalized and not normalized.endswith(b"\n"):
                normalized += b"\n"
            p.write_bytes(normalized)


def audit_bundle(stage_root: Path, extra_deny_regex: str = "") -> None:
    extra_re = re.compile(extra_deny_regex, re.IGNORECASE) if extra_deny_regex.strip() else None
    for p in stage_root.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(stage_root).as_posix()
        if FORBIDDEN_NAME_RE.search(rel):
            raise RuntimeError(f"Forbidden file detected in release bundle: {rel}")
        ext = p.suffix.lower()
        if ext in (".bat", ".cmd"):
            raw = p.read_bytes()
            if raw.startswith(b"\xef\xbb\xbf"):
                raise RuntimeError(f"UTF-8 BOM detected in Windows batch file: {rel}")
            crlf_count = raw.count(b"\r\n")
            if raw.count(b"\n") != crlf_count or raw.count(b"\r") != crlf_count:
                raise RuntimeError(f"Non-CRLF line ending detected in Windows batch file: {rel}")
            if not raw.endswith(b"\r\n"):
                raise RuntimeError(f"Missing trailing CRLF in Windows batch file: {rel}")
        elif ext == ".sh":
            raw = p.read_bytes()
            if raw.startswith(b"\xef\xbb\xbf"):
                raise RuntimeError(f"UTF-8 BOM detected in shell script: {rel}")
            if b"\r" in raw:
                raise RuntimeError(f"CR byte detected in shell script: {rel}")
        # Skip minified third-party/compiled bundles in assets/ for regex noise, still check HTML/configs/src
        if ext in TEXT_EXTS and "/assets/" not in f"/{rel}":
            text = p.read_text(encoding="utf-8", errors="ignore")
            m = FORBIDDEN_CONTENT_RE.search(text)
            if m:
                raise RuntimeError(f"Forbidden string '{m.group(0)}' detected in {rel}")
            if extra_re:
                em = extra_re.search(text)
                if em:
                    raise RuntimeError(f"Custom deny match '{em.group(0)}' detected in {rel}")


def build_quickstart_txt(version: str) -> str:
    return (
        f"PaperFlow {version} 快速部署包（预构建免装 Node.js）\n"
        "============================================================\n\n"
        "一、前置要求\n"
        "- 仅需 Python 3.10+（或使用 Docker 部署则仅需 Docker）\n"
        "- Windows 安装 Python 时请务必勾选 \"Add Python to PATH\"\n\n"
        "二、一键启动向导（覆盖全部 5 种部署方式）\n"
        "- Windows：直接双击 PaperFlow-Deploy.bat\n"
        "- macOS / Linux：终端执行 chmod +x *.sh scripts/*.sh && ./paperflow-deploy.sh\n\n"
        "向导选项说明：\n"
        "  [1] 本机单人使用（双击即用，自动打开浏览器 http://127.0.0.1:18100）\n"
        "  [2] 本机 + 云盘同步多台电脑（自动开启 SQLITE_JOURNAL_MODE=DELETE）\n"
        "  [3] 家里电脑 + 内网穿透（Tailscale / Cloudflare Tunnel，平板远程读）\n"
        "  [4] Docker Compose 部署（VPS / NAS，自带预构建 Dockerfile）\n"
        "  [5] Ubuntu / Debian 服务器原生部署（systemd + Caddy / Nginx）\n"
        "  [6] 仅生成/更新 .env 配置文件\n\n"
        "三、跳过向导直接本机启动\n"
        "- Windows：双击 start-local.bat\n"
        "- macOS / Linux：执行 ./start-local.sh\n\n"
        "四、进阶文档\n"
        "- 完整说明见 README.md\n"
        "- 想交给 AI 编程助手自动部署见 DEPLOY_FOR_AGENT.md\n\n"
        "五、安全提示\n"
        "- 任何公网或远程访问场景请务必设置强密码 ACCESS_PASSWORD。\n"
        "- 升级前建议运行 backend/.venv/bin/python backend/backup_db.py 备份数据库。\n"
    )


def create_zip(bundle_dir: Path, zip_path: Path) -> None:
    parent = bundle_dir.parent
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in sorted(bundle_dir.rglob("*")):
            arcname = p.relative_to(parent).as_posix()
            if p.is_dir():
                continue
            info = zipfile.ZipInfo.from_file(p, arcname=arcname)
            info.compress_type = zipfile.ZIP_DEFLATED
            # Preserve Unix executable flag for .sh scripts
            if p.suffix == ".sh":
                info.external_attr = 0o100755 << 16
            else:
                info.external_attr = 0o100644 << 16
            zf.writestr(info, p.read_bytes())


def create_tar_gz(bundle_dir: Path, tar_path: Path) -> None:
    parent = bundle_dir.parent
    with tarfile.open(tar_path, "w:gz") as tf:
        for p in sorted(bundle_dir.rglob("*")):
            if p.is_dir():
                continue
            arcname = p.relative_to(parent).as_posix()
            ti = tf.gettarinfo(str(p), arcname=arcname)
            ti.mode = 0o755 if p.suffix == ".sh" else 0o644
            with p.open("rb") as f:
                tf.addfile(ti, f)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", default="v2.12.0")
    parser.add_argument("--out", default="release-dist")
    parser.add_argument("--deny-regex", default=os.getenv("RELEASE_DENY_REGEX", ""))
    args = parser.parse_args()

    version = args.version.strip()
    out_dir = (PROJECT_ROOT / args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    client_dist = PROJECT_ROOT / "client" / "dist"
    if not (client_dist / "index.html").exists():
        raise SystemExit("client/dist/index.html not found. Run `npm run build` in client/ first.")

    bundle_name = f"PaperFlow-{version}-QuickDeploy"
    with tempfile.TemporaryDirectory() as tmp:
        stage_root = Path(tmp) / bundle_name
        stage_root.mkdir(parents=True, exist_ok=True)

        # Top-level launchers & docs
        for rel in (
            "PaperFlow-Deploy.bat",
            "paperflow-deploy.sh",
            "start-local.bat",
            "start-local.sh",
            "README.md",
            "DEPLOY_FOR_AGENT.md",
            "docker-compose.yml",
            ".dockerignore",
        ):
            shutil.copy2(PROJECT_ROOT / rel, stage_root / rel)

        # Pre-built Dockerfile so `docker compose up -d --build` skips Node.js
        shutil.copy2(PROJECT_ROOT / "Dockerfile.prebuilt", stage_root / "Dockerfile")
        (stage_root / "快速上手说明.txt").write_text(build_quickstart_txt(version), encoding="utf-8")

        # Scripts
        scripts_dst = stage_root / "scripts"
        scripts_dst.mkdir(parents=True, exist_ok=True)
        for rel in ("scripts/deploy_wizard.py", "scripts/deploy-ubuntu.sh"):
            shutil.copy2(PROJECT_ROOT / rel, stage_root / rel)

        # Backend (clean, no .venv/.env/data)
        backend_dst = stage_root / "backend"
        backend_dst.mkdir(parents=True, exist_ok=True)
        copy_clean_tree(PROJECT_ROOT / "backend" / "app", backend_dst / "app")
        copy_clean_tree(PROJECT_ROOT / "backend" / "tests", backend_dst / "tests")
        for fname in ("requirements.txt", "backup_db.py", ".env.example"):
            shutil.copy2(PROJECT_ROOT / "backend" / fname, backend_dst / fname)

        # Pre-built frontend SPA
        copy_clean_tree(client_dist, stage_root / "client" / "dist")

        # Enforce platform line endings and audit before archiving
        normalize_script_line_endings(stage_root)
        audit_bundle(stage_root, args.deny_regex)
        print("AUDIT_BUNDLE=CLEAN")

        zip_path = out_dir / f"{bundle_name}.zip"
        tar_path = out_dir / f"{bundle_name}.tar.gz"
        create_zip(stage_root, zip_path)
        create_tar_gz(stage_root, tar_path)

        sums_lines = [
            f"{sha256_file(zip_path)}  {zip_path.name}",
            f"{sha256_file(tar_path)}  {tar_path.name}",
        ]
        sums_path = out_dir / "SHA256SUMS.txt"
        sums_path.write_text("\n".join(sums_lines) + "\n", encoding="utf-8")

        print(f"ZIP={zip_path} ({zip_path.stat().st_size} bytes)")
        print(f"TAR_GZ={tar_path} ({tar_path.stat().st_size} bytes)")
        print(f"SHA256SUMS={sums_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
