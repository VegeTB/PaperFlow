import asyncio
import hashlib
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import db
from app.routes import providers as providers_route
from app.routes import translate as translate_route
from app.routes import workspace as workspace_route
from app.services import job_manager as jm_mod
from app.services import mt_translators as mt


class _MockResponse:
    def __init__(self, status_code=200, json_data=None, text=""):
        self.status_code = status_code
        self._json_data = json_data
        self.text = text

    def json(self):
        return self._json_data


class _MockAsyncClient:
    def __init__(self, handler, *args, **kwargs):
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def get(self, url, params=None, headers=None):
        return await self._handler("GET", url, params=params, headers=headers, json_body=None, data=None)

    async def post(self, url, params=None, headers=None, json=None, data=None):
        return await self._handler("POST", url, params=params, headers=headers, json_body=json, data=data)


class TestMtTranslators(unittest.TestCase):
    def test_split_blocks_into_paragraphs_two_column_and_refs(self):
        blocks = [
            {"x": 0.1, "y": 0.02, "col": "full", "text": "Header 2026"},
            {"x": 0.1, "y": 0.12, "col": "full", "text": "Attention Is All You Need"},
            {"x": 0.1, "y": 0.25, "col": "left", "text": "The dominant sequence trans-\nduction models are based"},
            {"x": 0.1, "y": 0.42, "col": "left", "text": "on complex recurrent networks."},
            {"x": 0.55, "y": 0.25, "col": "right", "text": "References"},
            {"x": 0.55, "y": 0.35, "col": "right", "text": "[1] Bahdanau et al. 2014."},
            {"x": 0.45, "y": 0.96, "col": "full", "text": "1"},
        ]
        items = mt.split_blocks_into_paragraphs(blocks, "", skip_references=True)
        # Running header & page number should be stripped
        texts = [it["source"] for it in items]
        self.assertNotIn("Header 2026", texts)
        self.assertNotIn("1", texts)
        self.assertEqual(items[0]["kind"], "title")
        # Hyphenated word rejoined and continuation merged inside left column
        self.assertIn("transduction models are based on complex recurrent networks.", items[1]["source"])
        self.assertEqual(items[2]["kind"], "heading")
        self.assertEqual(items[2]["source"], "References")
        self.assertEqual(items[3]["kind"], "reference")

    def test_all_seven_mt_engines_mocked(self):
        calls = []
        fail_clients5 = {"flag": False}

        async def handler(method, url, params=None, headers=None, json_body=None, data=None):
            calls.append((method, url, params, headers, json_body, data))
            if "clients5.google.com" in url:
                if fail_clients5["flag"]:
                    return _MockResponse(429, text="rate limited")
                return _MockResponse(200, [["注意力就是你所需要的。", "en"]])
            if "translate.googleapis.com" in url:
                return _MockResponse(200, [[["Google 回退译文。", "Attention is all you need."]]])
            if "www.bing.com/translator" in url:
                html = 'IG:"MOCK_IG" data-iid="translator.5025" var params_AbusePreventionHelper = [123456,"MOCK_TOK",360000];'
                return _MockResponse(200, text=html)
            if "www.bing.com/ttranslatev3" in url:
                self.assertEqual(params["IG"], "MOCK_IG")
                self.assertEqual(data["token"], "MOCK_TOK")
                self.assertEqual(data["key"], "123456")
                return _MockResponse(200, [{"translations": [{"text": "Bing 网页译文"}]}], text='[{"translations":[{"text":"Bing 网页译文"}]}]')
            if "cognitive.microsofttranslator.com" in url:
                return _MockResponse(200, [{"translations": [{"text": "Azure 译文"}]}])
            if "fanyi-api.baidu.com" in url:
                expected_sign = hashlib.md5(f"APP1{data['q']}{data['salt']}SEC1".encode("utf-8")).hexdigest()
                self.assertEqual(data["sign"], expected_sign)
                return _MockResponse(200, {"trans_result": [{"dst": "百度译文"}]})
            if "openapi.youdao.com" in url:
                expected_sign = hashlib.sha256(
                    f"YK1{mt._youdao_truncate(data['q'])}{data['salt']}{data['curtime']}YS1".encode("utf-8")
                ).hexdigest()
                self.assertEqual(data["sign"], expected_sign)
                self.assertEqual(data["signType"], "v3")
                return _MockResponse(200, {"errorCode": "0", "translation": ["有道译文"]})
            if "api.mymemory.translated.net" in url:
                self.assertEqual(params.get("de"), "user@example.com")
                return _MockResponse(200, {"responseStatus": 200, "responseData": {"translatedText": "记忆库译文"}})
            if "deepl.com" in url:
                self.assertEqual(headers["Authorization"], "DeepL-Auth-Key DK1")
                return _MockResponse(200, {"translations": [{"text": "DeepL 译文"}]})
            if "libretranslate.com" in url:
                return _MockResponse(200, {"translatedText": "Libre 译文"})
            return _MockResponse(404)

        mt._bing_web_cache.update({"host": "", "ig": "", "iid": "", "key": "", "token": "", "cookies": {}, "counter": 0, "exp": 0.0})

        def factory(*args, **kwargs):
            return _MockAsyncClient(handler, *args, **kwargs)

        with patch.object(mt.httpx, "AsyncClient", side_effect=factory):
            cases = [
                ({"protocol": "google_translate", "base_url": "", "api_key": "", "model": "google-free"}, "注意力就是你所需要的。"),
                # Legacy saved googleapis URL transparently tries clients5 first
                ({"protocol": "google_translate", "base_url": "https://translate.googleapis.com/translate_a/single", "api_key": "", "model": "google-free"}, "注意力就是你所需要的。"),
                # Free Bing web translator flow (even for legacy saved api-edge URL)
                ({"protocol": "bing_translate", "base_url": "https://api-edge.cognitive.microsofttranslator.com", "api_key": "", "model": "bing-edge-free"}, "Bing 网页译文"),
                # Official Azure Bing key path
                ({"protocol": "bing_translate", "base_url": "", "api_key": "azure-key", "model": "bing"}, "Azure 译文"),
                ({"protocol": "baidu_translate", "base_url": "", "api_key": "SEC1", "model": "APP1"}, "百度译文"),
                ({"protocol": "youdao_translate", "base_url": "", "api_key": "YS1", "model": "YK1"}, "有道译文"),
                ({"protocol": "mymemory_translate", "base_url": "", "api_key": "", "model": "user@example.com"}, "记忆库译文"),
                ({"protocol": "deepl_translate", "base_url": "", "api_key": "DK1", "model": "deepl-free"}, "DeepL 译文"),
                ({"protocol": "libre_translate", "base_url": "", "api_key": "", "model": "libretranslate"}, "Libre 译文"),
            ]
            for cfg, expected in cases:
                out = asyncio.run(mt.translate_with_mt(cfg, "Attention is all you need.", target_lang="zh-CN"))
                self.assertEqual(out, expected, f"Failed for {cfg['protocol']}")

            # Verify automatic fallback from clients5 (429) to gtx endpoint
            fail_clients5["flag"] = True
            fallback_out = asyncio.run(
                mt.translate_with_mt(
                    {"protocol": "google_translate", "base_url": "", "api_key": "", "model": "google-free"},
                    "Attention is all you need.",
                    target_lang="zh-CN",
                )
            )
            self.assertEqual(fallback_out, "Google 回退译文。")

    def test_routes_integration_and_ai_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            local = threading.local()
            with patch.multiple(db, DB_PATH=Path(tmp) / "mt.db", _initialized=False, _local=local, ensure_dirs=lambda: None):
                db.init_db()
                conn = db.get_connection()
                try:
                    blocks = json.dumps([
                        {"x": 0.1, "y": 0.2, "col": "full", "text": "Transformers enable parallel training."}
                    ])
                    conn.execute(
                        "INSERT INTO papers (id, title, page_count, created_at, updated_at) VALUES ('p1', 'Paper', 1, '', '')"
                    )
                    conn.execute(
                        "INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json) VALUES ('p1', 1, 'Transformers enable parallel training.', ?)",
                        (blocks,),
                    )
                    conn.execute(
                        "INSERT INTO providers (id, name, protocol, base_url, api_key, model, is_default, created_at, updated_at) "
                        "VALUES ('ai1', 'AI', 'openai_chat', 'https://example.invalid/v1', 'k', 'm', 0, '', '')"
                    )
                    conn.commit()

                    app = FastAPI()
                    app.include_router(providers_route.router)
                    app.include_router(translate_route.router)
                    app.include_router(workspace_route.router)
                    app.dependency_overrides[providers_route.require_auth] = lambda: None
                    app.dependency_overrides[translate_route.require_auth] = lambda: None
                    app.dependency_overrides[workspace_route.require_auth] = lambda: None

                    with patch.object(db, "get_connection", return_value=conn), \
                         patch.object(providers_route, "get_connection", return_value=conn), \
                         patch.object(translate_route, "get_connection", return_value=conn), \
                         patch.object(workspace_route, "get_connection", return_value=conn), \
                         patch.object(jm_mod, "get_connection", return_value=conn), \
                         patch.object(translate_route, "translate_with_mt", new=AsyncMock(return_value="Transformer 支持并行训练。")), \
                         patch.object(jm_mod, "translate_with_mt", new=AsyncMock(return_value="后台 MT 译文。")), \
                         TestClient(app) as client:

                        # Keyless Google Translate provider creation
                        created = client.post(
                            "/api/providers",
                            json={"name": "Google Free", "protocol": "google_translate", "base_url": "", "api_key": "", "model": "", "is_default": True},
                        )
                        self.assertEqual(created.status_code, 201)
                        mt_id = created.json()["id"]

                        # Page split+translate using non-AI engine
                        res = client.post("/api/papers/p1/pages/1/ai-split-translate", json={"providerId": mt_id, "mode": "split_and_translate"})
                        self.assertEqual(res.status_code, 200)
                        self.assertIn('"type": "done"', res.text)
                        self.assertIn("Transformer 支持并行训练。", res.text)

                        # Single-paragraph retranslate using MT engine
                        para_id = conn.execute("SELECT id FROM paragraphs WHERE paper_id='p1'").fetchone()["id"]
                        r2 = client.post("/api/translate/paragraph", json={"paperId": "p1", "paragraphId": para_id, "providerId": mt_id})
                        self.assertEqual(r2.status_code, 200)
                        self.assertIn('"type": "done"', r2.text)

                        # Copilot strictly rejects explicit MT provider
                        chat_mt = client.post(
                            "/api/copilot/chat",
                            json={"providerId": mt_id, "messages": [{"role": "user", "content": "Hi"}]},
                        )
                        self.assertEqual(chat_mt.status_code, 400)

                        # Deep explain strictly rejects explicit MT provider
                        exp_mt = client.post(
                            "/api/translate/explain",
                            json={"paperId": "p1", "paragraphId": para_id, "providerId": mt_id},
                        )
                        self.assertEqual(exp_mt.status_code, 400)

                        # Background job works with MT provider
                        st, cnt = asyncio.run(
                            jm_mod.process_single_page_background(
                                "p1", "Paper", 1, {"id": mt_id, "protocol": "google_translate", "model": "google-free"},
                                "split_and_translate", True, asyncio.Event(),
                            )
                        )
                        self.assertEqual(st, "ok")
                        self.assertEqual(cnt, 1)
                finally:
                    conn.close()

    def test_metadata_skip_table_preserve_and_pdf_table_extraction(self):
        from app.services.ai_splitter import _VALID_KINDS, build_page_split_translate_prompt
        from app.services.pdf_extractor import extract_pdf_pages
        import pymupdf

        self.assertIn("metadata", _VALID_KINDS)
        self.assertIn("table", _VALID_KINDS)
        sys_p, _ = build_page_split_translate_prompt("Paper", 1, "[B1 | full | y=0.10 | TABLE]\n| A | B |\n| --- | --- |\n| 1 | 2 |")
        self.assertIn('kind="metadata"', sys_p)
        self.assertIn('kind="table"', sys_p)
        self.assertIn("不要翻译", sys_p)

        # Metadata detection & table preservation in deterministic MT splitter
        md_tbl = "| Model | Accuracy |\n| --- | --- |\n| Baseline | 82.4% |\n| Ours | 91.2% |"
        blocks = [
            {"x": 0.1, "y": 0.09, "col": "full", "text": "Journal of AI Research, Vol. 12, DOI: 10.1000/xyz, Received: 2026-01-01"},
            {"x": 0.1, "y": 0.16, "col": "full", "text": "Alice Smith, Bob Lee\nDepartment of Computer Science, Example University, alice@example.edu"},
            {"x": 0.1, "y": 0.35, "col": "full", "kind": "table", "text": md_tbl},
            {"x": 0.1, "y": 0.70, "col": "full", "text": "We evaluate our approach across three public benchmarks."},
        ]
        items = mt.split_blocks_into_paragraphs(blocks)
        self.assertEqual([it["kind"] for it in items], ["metadata", "metadata", "table", "paragraph"])
        self.assertEqual(items[2]["source"], md_tbl)

        # Translate Markdown table with MT while keeping numeric cells & pipe structure intact
        fake_map = {"Model": "模型", "Accuracy": "准确率", "Baseline": "基线", "Ours": "本文方法"}
        with patch.object(mt, "_translate_single_mt", new=AsyncMock(side_effect=lambda c, p, t, l: fake_map.get(t, t))):
            translated_tbl = asyncio.run(
                mt.translate_with_mt(
                    {"protocol": "google_translate", "base_url": "", "api_key": "", "model": "google-free"},
                    md_tbl,
                    target_lang="zh-CN",
                )
            )
        self.assertEqual(
            translated_tbl,
            "| 模型 | 准确率 |\n| --- | --- |\n| 基线 | 82.4% |\n| 本文方法 | 91.2% |",
        )

        # Synthetic PDF with a real drawn grid table should extract a table block
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path = Path(tmp) / "tbl.pdf"
            with pymupdf.open() as doc:
                page = doc.new_page(width=500, height=400)
                # Draw 3x2 table grid
                xs = [50, 200, 350]
                ys = [60, 95, 130, 165]
                for x in xs:
                    page.draw_line((x, ys[0]), (x, ys[-1]))
                for y in ys:
                    page.draw_line((xs[0], y), (xs[-1], y))
                page.insert_text((65, 82), "Method", fontsize=11)
                page.insert_text((215, 82), "Score", fontsize=11)
                page.insert_text((65, 117), "Base", fontsize=11)
                page.insert_text((215, 117), "80.1", fontsize=11)
                page.insert_text((65, 152), "Ours", fontsize=11)
                page.insert_text((215, 152), "92.5", fontsize=11)
                doc.save(str(pdf_path))
            extracted = extract_pdf_pages(pdf_path)
            p_blocks = json.loads(extracted["pages"][0]["blocks_json"])
            tbl_blocks = [b for b in p_blocks if b.get("kind") == "table"]
            self.assertEqual(len(tbl_blocks), 1)
            self.assertIn("| Method | Score |", tbl_blocks[0]["text"])
            self.assertIn("92.5", tbl_blocks[0]["text"])
