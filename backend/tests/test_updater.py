import hashlib
import io
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app.services import updater


def _build_release_zip(
    bundle_name: str = "PaperFlow-v9.9.9-QuickDeploy",
    *,
    main_content: str = "# updated main\n",
    index_html: str = "<html>v9.9.9</html>",
    requirements: str = "fastapi>=0.115.0\n",
    extra_entries: dict | None = None,
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{bundle_name}/backend/app/__init__.py", "")
        zf.writestr(f"{bundle_name}/backend/app/main.py", main_content)
        zf.writestr(f"{bundle_name}/backend/requirements.txt", requirements)
        zf.writestr(f"{bundle_name}/backend/backup_db.py", "# backup\n")
        zf.writestr(f"{bundle_name}/client/dist/index.html", index_html)
        zf.writestr(f"{bundle_name}/PaperFlow-Deploy.bat", "@echo off\necho ok\n")
        if extra_entries:
            for k, v in extra_entries.items():
                zf.writestr(k, v)
    return buf.getvalue()


class _FakeStreamResp:
    def __init__(self, url: str, content: bytes, status_code: int = 200):
        self.url = url
        self._content = content
        self.status_code = status_code
        self.headers = {"content-length": str(len(content))}

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError("err", request=httpx.Request("GET", self.url), response=httpx.Response(self.status_code))

    async def aiter_bytes(self, chunk_size: int = 65536):
        for i in range(0, len(self._content), chunk_size):
            yield self._content[i : i + chunk_size]

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None


class _FakeAsyncClient:
    def __init__(self, zip_bytes: bytes, checksum_text: str):
        self._zip = zip_bytes
        self._checksum = checksum_text

    def stream(self, method: str, url: str):
        return _FakeStreamResp(url, self._zip)

    async def get(self, url: str):
        return httpx.Response(200, text=self._checksum, request=httpx.Request("GET", url))

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None


class TestUpdater(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        updater._check_cache.clear()

    def test_version_parsing_and_comparison(self):
        self.assertEqual(updater.parse_version("v2.12.0"), (2, 12, 0))
        self.assertEqual(updater.parse_version("2.11.2-beta.1"), (2, 11, 2))
        self.assertTrue(updater.is_newer_version("v2.12.0", "2.11.2"))
        self.assertTrue(updater.is_newer_version("3.0.0", "2.99.9"))
        self.assertFalse(updater.is_newer_version("v2.12.0", "2.12.0"))
        self.assertFalse(updater.is_newer_version("v2.11.1", "2.12.0"))

    def test_github_download_url_allowlist(self):
        ok = updater.validate_github_download_url(
            "https://github.com/VegeTB/PaperFlow/releases/download/v2.12.0/PaperFlow-v2.12.0-QuickDeploy.zip"
        )
        self.assertTrue(ok.startswith("https://github.com/"))
        updater.validate_github_download_url("https://objects.githubusercontent.com/abc")
        for bad in (
            "http://github.com/VegeTB/PaperFlow/releases/download/v1/a.zip",
            "https://evil.example.com/a.zip",
            "https://127.0.0.1/a.zip",
            "file:///etc/passwd",
        ):
            with self.assertRaises(ValueError):
                updater.validate_github_download_url(bad)

        self.assertIsNone(updater.validate_proxy_url(""))
        self.assertEqual(updater.validate_proxy_url("http://127.0.0.1:7897"), "http://127.0.0.1:7897")
        with self.assertRaises(ValueError):
            updater.validate_proxy_url("socks5://127.0.0.1:1080")

    async def test_check_for_updates_parses_release_and_caches(self):
        payload = {
            "tag_name": "v9.9.9",
            "name": "PaperFlow v9.9.9",
            "body": "## Notes\n- Awesome",
            "published_at": "2026-12-28T00:00:00Z",
            "html_url": "https://github.com/VegeTB/PaperFlow/releases/tag/v9.9.9",
            "assets": [
                {
                    "name": "PaperFlow-v9.9.9-QuickDeploy.zip",
                    "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/PaperFlow-v9.9.9-QuickDeploy.zip",
                    "size": 12345,
                },
                {
                    "name": "SHA256SUMS.txt",
                    "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/SHA256SUMS.txt",
                    "size": 180,
                },
            ],
        }
        calls = 0

        def respond(req):
            nonlocal calls
            calls += 1
            return httpx.Response(200, json=payload)

        real_client_cls = httpx.AsyncClient

        def make_client(**kwargs):
            return real_client_cls(transport=httpx.MockTransport(respond))

        with patch.object(updater.httpx, "AsyncClient", side_effect=make_client):
            res1 = await updater.check_for_updates()
            res2 = await updater.check_for_updates()
            res3 = await updater.check_for_updates(force=True)

        self.assertEqual(calls, 2)
        self.assertTrue(res1["hasUpdate"])
        self.assertEqual(res1["latestVersion"], "9.9.9")
        self.assertTrue(res1["hasChecksum"])
        self.assertEqual(res1["assetName"], "PaperFlow-v9.9.9-QuickDeploy.zip")
        self.assertNotIn("assetUrl", res1)
        self.assertEqual(res2["latestVersion"], "9.9.9")
        self.assertEqual(res3["latestVersion"], "9.9.9")

    async def test_apply_update_rejects_bad_checksum_and_zip_slip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            backend = root / "backend"
            app_dir = backend / "app"
            dist_dir = root / "frontend" / "dist"
            app_dir.mkdir(parents=True)
            dist_dir.mkdir(parents=True)
            (app_dir / "main.py").write_text("# original\n", encoding="utf-8")
            (dist_dir / "index.html").write_text("<html>old</html>", encoding="utf-8")
            db_path = root / "data" / "library.db"
            db_path.parent.mkdir(parents=True)
            sqlite3.connect(str(db_path)).close()

            release_json = {
                "tag_name": "v9.9.9",
                "name": "v9.9.9",
                "assets": [
                    {
                        "name": "PaperFlow-v9.9.9-QuickDeploy.zip",
                        "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/PaperFlow-v9.9.9-QuickDeploy.zip",
                        "size": 100,
                    },
                    {
                        "name": "SHA256SUMS.txt",
                        "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/SHA256SUMS.txt",
                        "size": 100,
                    },
                ],
            }

            good_zip = _build_release_zip()
            bad_sums = f"{'0' * 64}  PaperFlow-v9.9.9-QuickDeploy.zip\n"
            with patch.object(updater, "_fetch_release_json", return_value=release_json), patch.object(
                updater.httpx, "AsyncClient", return_value=_FakeAsyncClient(good_zip, bad_sums)
            ), patch.object(updater.job_manager, "list_active_jobs", return_value=[]):
                events = [
                    ev
                    async for ev in updater.apply_release_update(
                        project_root=root,
                        backend_dir=backend,
                        frontend_dist_dir=dist_dir,
                        db_path=db_path,
                        skip_pip=True,
                        skip_restart=True,
                    )
                ]
            self.assertEqual(events[-1]["type"], "error")
            self.assertIn("SHA256", events[-1]["message"])
            self.assertEqual((app_dir / "main.py").read_text(encoding="utf-8"), "# original\n")

            # Zip Slip test
            evil_zip = _build_release_zip(extra_entries={"../evil.txt": "pwn"})
            evil_zip_path = root / "evil.zip"
            evil_zip_path.write_bytes(evil_zip)
            with self.assertRaises(ValueError):
                updater.safe_extract_zip(evil_zip_path, root / "extract_out")

    async def test_apply_update_happy_path_backup_swap_and_preserves_user_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            backend = root / "backend"
            app_dir = backend / "app"
            dist_dir = root / "frontend" / "dist"
            data_dir = root / "data"
            venv_dir = backend / ".venv"
            app_dir.mkdir(parents=True)
            dist_dir.mkdir(parents=True)
            data_dir.mkdir(parents=True)
            venv_dir.mkdir(parents=True)

            (root / ".env").write_text("ACCESS_PASSWORD=keepme\n", encoding="utf-8")
            (data_dir / "paper.pdf").write_bytes(b"%PDF-keep")
            (venv_dir / "marker.txt").write_text("venv", encoding="utf-8")
            (root / "PaperFlow-Deploy.bat").write_bytes(b"@echo off\r\necho old\r\n")
            (app_dir / "main.py").write_text("# old main\n", encoding="utf-8")
            (backend / "requirements.txt").write_text("fastapi>=0.115.0\n", encoding="utf-8")
            (dist_dir / "index.html").write_text("<html>old</html>", encoding="utf-8")

            db_path = data_dir / "library.db"
            conn = sqlite3.connect(str(db_path))
            conn.execute("CREATE TABLE t (id INT)")
            conn.execute("INSERT INTO t VALUES (42)")
            conn.commit()
            conn.close()

            new_zip = _build_release_zip(
                main_content="# new main\n",
                index_html="<html>v9.9.9</html>",
                requirements="fastapi>=0.115.0\n",
            )
            digest = hashlib.sha256(new_zip).hexdigest()
            sums = f"{digest}  PaperFlow-v9.9.9-QuickDeploy.zip\n"
            release_json = {
                "tag_name": "v9.9.9",
                "name": "v9.9.9",
                "assets": [
                    {
                        "name": "PaperFlow-v9.9.9-QuickDeploy.zip",
                        "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/PaperFlow-v9.9.9-QuickDeploy.zip",
                        "size": len(new_zip),
                    },
                    {
                        "name": "SHA256SUMS.txt",
                        "browser_download_url": "https://github.com/VegeTB/PaperFlow/releases/download/v9.9.9/SHA256SUMS.txt",
                        "size": len(sums),
                    },
                ],
            }

            with patch.object(updater, "_fetch_release_json", return_value=release_json), patch.object(
                updater.httpx, "AsyncClient", return_value=_FakeAsyncClient(new_zip, sums)
            ), patch.object(updater.job_manager, "list_active_jobs", return_value=[]):
                events = [
                    ev
                    async for ev in updater.apply_release_update(
                        project_root=root,
                        backend_dir=backend,
                        frontend_dist_dir=dist_dir,
                        db_path=db_path,
                        skip_restart=True,
                    )
                ]

            self.assertEqual(events[-1]["type"], "done")
            self.assertFalse(events[-1]["pipInstalled"])
            self.assertTrue((root / "backups" / events[-1]["backupPath"]).is_file())
            self.assertEqual((app_dir / "main.py").read_text(encoding="utf-8"), "# new main\n")
            self.assertEqual((dist_dir / "index.html").read_text(encoding="utf-8"), "<html>v9.9.9</html>")
            # Launcher preserved CRLF
            bat_bytes = (root / "PaperFlow-Deploy.bat").read_bytes()
            self.assertEqual(bat_bytes.count(b"\n"), bat_bytes.count(b"\r\n"))
            # Protected paths untouched
            self.assertEqual((root / ".env").read_text(encoding="utf-8"), "ACCESS_PASSWORD=keepme\n")
            self.assertEqual((data_dir / "paper.pdf").read_bytes(), b"%PDF-keep")
            self.assertEqual((venv_dir / "marker.txt").read_text(encoding="utf-8"), "venv")

    def test_system_update_routes_require_auth(self):
        from app import auth as auth_mod
        from app.main import app

        client = TestClient(app)
        with patch.object(auth_mod, "ACCESS_PASSWORD", "secret-pass"):
            r1 = client.get("/api/system/update/check")
            r2 = client.post("/api/system/update/apply", json={})
        self.assertEqual(r1.status_code, 401)
        self.assertEqual(r2.status_code, 401)


if __name__ == "__main__":
    unittest.main()
