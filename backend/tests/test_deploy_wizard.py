import importlib.util
import tempfile
import unittest
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_WIZARD_PATH = _PROJECT_ROOT / "scripts" / "deploy_wizard.py"
_SPEC = importlib.util.spec_from_file_location("deploy_wizard", str(_WIZARD_PATH))
assert _SPEC and _SPEC.loader
deploy_wizard = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(deploy_wizard)

_BUNDLE_PATH = _PROJECT_ROOT / "scripts" / "build_release_bundle.py"
_BUNDLE_SPEC = importlib.util.spec_from_file_location("build_release_bundle", str(_BUNDLE_PATH))
assert _BUNDLE_SPEC and _BUNDLE_SPEC.loader
build_release_bundle = importlib.util.module_from_spec(_BUNDLE_SPEC)
_BUNDLE_SPEC.loader.exec_module(build_release_bundle)


class TestDeployWizard(unittest.TestCase):
    def test_build_env_values_all_modes(self):
        m1 = deploy_wizard.build_env_values("1", port="18100")
        self.assertEqual(m1["HOST"], "127.0.0.1")
        self.assertEqual(m1["SQLITE_JOURNAL_MODE"], "WAL")
        self.assertEqual(m1["ACCESS_PASSWORD"], "")

        m2 = deploy_wizard.build_env_values("2", data_dir="D:/OneDrive/PaperFlowData")
        self.assertEqual(m2["SQLITE_JOURNAL_MODE"], "DELETE")
        self.assertEqual(m2["DATA_DIR"], "D:/OneDrive/PaperFlowData")

        m3 = deploy_wizard.build_env_values("3")
        self.assertEqual(m3["SQLITE_JOURNAL_MODE"], "WAL")
        self.assertGreaterEqual(len(m3["ACCESS_PASSWORD"]), 16)

        m4 = deploy_wizard.build_env_values("4", bind_host="0.0.0.0")
        self.assertEqual(m4["BIND_HOST"], "0.0.0.0")
        self.assertEqual(m4["HOST"], "0.0.0.0")
        self.assertEqual(m4["DATA_DIR"], "/app/data")
        self.assertEqual(m4["FRONTEND_DIST_DIR"], "/app/frontend/dist")
        self.assertGreaterEqual(len(m4["ACCESS_PASSWORD"]), 16)

        m5 = deploy_wizard.build_env_values("5", cors_origins="https://paper.example:8086")
        self.assertEqual(m5["HOST"], "127.0.0.1")
        self.assertEqual(m5["CORS_ALLOWED_ORIGINS"], "https://paper.example:8086")
        self.assertGreaterEqual(len(m5["ACCESS_PASSWORD"]), 16)

        with self.assertRaises(ValueError):
            deploy_wizard.build_env_values("99")

    def test_format_env_file_round_trip(self):
        values = deploy_wizard.build_env_values("2", port="18200", data_dir="/cloud/pf")
        text = deploy_wizard.format_env_file(values)
        parsed = {}
        for line in text.splitlines():
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            parsed[k] = v
        self.assertEqual(parsed["PORT"], "18200")
        self.assertEqual(parsed["DATA_DIR"], "/cloud/pf")
        self.assertEqual(parsed["SQLITE_JOURNAL_MODE"], "DELETE")

    def test_reverse_proxy_snippets(self):
        caddy = deploy_wizard.render_caddy_snippet("paper.example:8086", "18100")
        self.assertIn("flush_interval -1", caddy)
        self.assertIn("/docs*", caddy)
        self.assertIn("404", caddy)
        self.assertIn("127.0.0.1:18100", caddy)

        nginx = deploy_wizard.render_nginx_snippet("18100")
        self.assertIn("proxy_buffering off;", nginx)
        self.assertIn("proxy_cache off;", nginx)
        self.assertIn("return 404;", nginx)
        self.assertIn("127.0.0.1:18100", nginx)

    def test_repo_launcher_line_endings(self):
        for rel in ("PaperFlow-Deploy.bat", "start-local.bat"):
            raw = (_PROJECT_ROOT / rel).read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), f"{rel} should not have UTF-8 BOM")
            crlf = raw.count(b"\r\n")
            self.assertGreater(crlf, 0, f"{rel} should contain CRLF endings")
            self.assertEqual(raw.count(b"\n"), crlf, f"{rel} has bare LF line endings")
            self.assertEqual(raw.count(b"\r"), crlf, f"{rel} has bare CR line endings")
            self.assertTrue(raw.endswith(b"\r\n"), f"{rel} should end with CRLF")

        for rel in ("paperflow-deploy.sh", "start-local.sh", "scripts/deploy-ubuntu.sh"):
            raw = (_PROJECT_ROOT / rel).read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), f"{rel} should not have UTF-8 BOM")
            self.assertNotIn(b"\r", raw, f"{rel} should use LF line endings only")

    def test_release_bundle_line_ending_normalization_and_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bat = root / "test.bat"
            sh = root / "test.sh"
            bat.write_bytes(b"\xef\xbb\xbf@echo off\necho \xe4\xb8\xad\xe6\x96\x87\npause")
            sh.write_bytes(b"\xef\xbb\xbf#!/bin/sh\r\necho ok\r\n")

            with self.assertRaises(RuntimeError):
                build_release_bundle.audit_bundle(root)

            build_release_bundle.normalize_script_line_endings(root)
            bat_raw = bat.read_bytes()
            self.assertFalse(bat_raw.startswith(b"\xef\xbb\xbf"))
            self.assertEqual(bat_raw.count(b"\n"), bat_raw.count(b"\r\n"))
            self.assertEqual(bat_raw.count(b"\r"), bat_raw.count(b"\r\n"))
            self.assertTrue(bat_raw.endswith(b"\r\n"))

            sh_raw = sh.read_bytes()
            self.assertFalse(sh_raw.startswith(b"\xef\xbb\xbf"))
            self.assertNotIn(b"\r", sh_raw)
            self.assertTrue(sh_raw.endswith(b"\n"))

            build_release_bundle.audit_bundle(root)

            # Audit must reject bare LF .bat and CRLF .sh
            bat.write_bytes(b"@echo off\necho bad\n")
            with self.assertRaises(RuntimeError):
                build_release_bundle.audit_bundle(root)

            bat.write_bytes(b"@echo off\r\necho ok\r\n")
            sh.write_bytes(b"#!/bin/sh\r\necho bad\r\n")
            with self.assertRaises(RuntimeError):
                build_release_bundle.audit_bundle(root)
