import importlib.util
import unittest
from pathlib import Path

_WIZARD_PATH = Path(__file__).resolve().parents[2] / "scripts" / "deploy_wizard.py"
_SPEC = importlib.util.spec_from_file_location("deploy_wizard", str(_WIZARD_PATH))
assert _SPEC and _SPEC.loader
deploy_wizard = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(deploy_wizard)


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
