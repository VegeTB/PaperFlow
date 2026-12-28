import asyncio
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from app.services.ai_protocols import (
    build_protocol_request,
    extract_delta_from_sse_line,
    extract_non_stream_text,
)
from app.services.ai_splitter import IncrementalJsonObjectExtractor
from app.services.doi_importer import (
    _title_similarity,
    find_oa_pdf_candidates,
    validate_public_http_url,
)
from app.services.ris_parser import normalize_doi, parse_ris_text
from app.routes.papers import _store_pdf_and_pages


class TestRisParser(unittest.TestCase):
    def test_multi_record_ris_with_bom(self):
        sample = (
            "\ufeffTY  - JOUR\r\n"
            "TI  - Attention Is All You Need\r\n"
            "AU  - Vaswani, Ashish\r\n"
            "AU  - Shazeer, Noam\r\n"
            "PY  - 2017/12/06\r\n"
            "JO  - NeurIPS\r\n"
            "DO  - https://doi.org/10.5555/3295222.3295349\r\n"
            "KW  - Transformer\r\n"
            "KW  - Attention\r\n"
            "AB  - The dominant sequence transduction models\r\n"
            "      are based on complex recurrent networks.\r\n"
            "ER  -\r\n"
            "\r\n"
            "TY  - CONF\r\n"
            "T1  - BERT: Pre-training of Deep Bidirectional Transformers\r\n"
            "A1  - Devlin, Jacob\r\n"
            "Y1  - 2019\r\n"
            "T2  - NAACL\r\n"
            "DO  - doi:10.18653/v1/N19-1423\r\n"
            "ER  -\r\n"
        )
        recs = parse_ris_text(sample)
        self.assertEqual(len(recs), 2)
        self.assertEqual(recs[0]["title"], "Attention Is All You Need")
        self.assertEqual(recs[0]["year"], "2017")
        self.assertEqual(recs[0]["authors"], "Vaswani, Ashish, Shazeer, Noam")
        self.assertEqual(recs[0]["doi"], "10.5555/3295222.3295349")
        self.assertEqual(recs[0]["tags"], ["Transformer", "Attention"])
        self.assertIn("recurrent networks", recs[0]["abstract"])
        self.assertEqual(recs[1]["venue"], "NAACL")
        self.assertEqual(recs[1]["doi"], "10.18653/v1/N19-1423")

    def test_normalize_doi(self):
        self.assertEqual(normalize_doi("https://doi.org/10.1038/s41586-021-03819-2."), "10.1038/s41586-021-03819-2")
        self.assertEqual(normalize_doi("DOI: 10.1145/1234.5678"), "10.1145/1234.5678")


class TestAiProtocols(unittest.TestCase):
    def test_build_requests(self):
        url, headers, body = build_protocol_request(
            {"protocol": "openai_responses", "base_url": "https://api.openai.com/v1/", "api_key": "sk-1", "model": "gpt-4.1-mini", "max_tokens": 2048},
            "SYS",
            "USR",
            True,
        )
        self.assertEqual(url, "https://api.openai.com/v1/responses")
        self.assertEqual(headers["Authorization"], "Bearer sk-1")
        self.assertEqual(body["instructions"], "SYS")
        self.assertEqual(body["max_output_tokens"], 2048)

        url2, h2, b2 = build_protocol_request(
            {"protocol": "anthropic", "base_url": "https://api.anthropic.com", "api_key": "ant", "model": "claude-sonnet-4-20250514"},
            "SYS",
            "USR",
            True,
        )
        self.assertEqual(url2, "https://api.anthropic.com/v1/messages")
        self.assertEqual(h2["x-api-key"], "ant")
        self.assertEqual(b2["system"], "SYS")

        url3, _, _ = build_protocol_request(
            {"protocol": "gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta", "api_key": "gm", "model": "gemini-2.5-flash"},
            "SYS",
            "USR",
            True,
        )
        self.assertTrue(url3.endswith(":streamGenerateContent?alt=sse"))

    def test_sse_extraction(self):
        d, _, _ = extract_delta_from_sse_line("openai_responses", "response.output_text.delta", json.dumps({"type": "response.output_text.delta", "delta": "你好"}))
        self.assertEqual(d, "你好")
        d2, _, _ = extract_delta_from_sse_line("openai_chat", "", json.dumps({"choices": [{"delta": {"content": "世界"}}]}))
        self.assertEqual(d2, "世界")
        d3, _, _ = extract_delta_from_sse_line("anthropic", "content_block_delta", json.dumps({"type": "content_block_delta", "delta": {"type": "text_delta", "text": "测试"}}))
        self.assertEqual(d3, "测试")
        self.assertEqual(extract_non_stream_text("gemini", {"candidates": [{"content": {"parts": [{"text": "OK"}]}}]}), "OK")

    def test_format_request_error_non_empty(self):
        import httpx
        from app.services.ai_protocols import format_request_error

        msg = format_request_error(httpx.ConnectError(""))
        self.assertTrue(msg)
        self.assertIn("ConnectError", msg)
        self.assertIn("HTTP_PROXY", msg)


class TestIncrementalJsonExtractor(unittest.TestCase):
    def test_streaming_ndjson_and_latex_escapes(self):
        ext = IncrementalJsonObjectExtractor()
        out = []
        chunks = [
            '```json\n{"kind":"heading","source":"1. Intro',
            'duction","translation":"1. 引言"}\n',
            '{"kind":"paragraph","source":"We compute \\alpha + \\beta.","translation":"我们计算 \\alpha + \\beta。"}\n```',
        ]
        for c in chunks:
            out.extend(ext.feed(c))
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["kind"], "heading")
        self.assertEqual(out[0]["translation"], "1. 引言")
        self.assertIn("\\alpha", out[1]["source"])

    def test_nested_objects_and_truncated_tail(self):
        ext = IncrementalJsonObjectExtractor()
        out = ext.feed('{"kind":"paragraph","source":"value {x}","translation":"值"}\n{"source":"unfinished {a}')
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["source"], "value {x}")
        # Balanced nested braces inside an unclosed JSON object still must report unclosed!
        self.assertTrue(ext.has_unclosed_object())


class TestSsrfGuard(unittest.TestCase):
    def test_blocks_private_and_non_http_urls(self):
        for bad in (
            "file:///etc/passwd",
            "ftp://example.com/a.pdf",
            "http://127.0.0.1:18088/api/health",
            "http://10.0.0.1/internal.pdf",
            "http://169.254.169.254/latest/meta-data/",
        ):
            with self.assertRaises(ValueError, msg=bad):
                validate_public_http_url(bad)

    def test_allows_public_ip_url(self):
        fake_addr = [(2, 1, 6, "", ("93.184.216.34", 443))]
        with patch("app.services.doi_importer.socket.getaddrinfo", return_value=fake_addr):
            self.assertEqual(
                validate_public_http_url("https://example.org/paper.pdf"),
                "https://example.org/paper.pdf",
            )


class TestRisGbkDecode(unittest.TestCase):
    def test_gb18030_chinese_ris(self):
        raw = "TY  - JOUR\nTI  - 深度学习在论文阅读中的应用\nPY  - 2025\nER  -\n".encode("gb18030")
        decoded = raw.decode("gb18030")
        recs = parse_ris_text(decoded)
        self.assertEqual(len(recs), 1)
        self.assertIn("深度学习", recs[0]["title"])


class TestOaPdfResolver(unittest.IsolatedAsyncioTestCase):
    def test_title_similarity(self):
        self.assertGreaterEqual(
            _title_similarity("Attention Is All You Need", "Attention is all you need!"),
            0.95,
        )
        self.assertLess(
            _title_similarity("Attention Is All You Need", "Deep Residual Learning for Image Recognition"),
            0.4,
        )

    async def test_find_oa_pdf_candidates_from_arxiv_and_unpaywall_and_rejects_mismatch(self):
        def fake_resp(status, payload):
            m = MagicMock()
            m.status_code = status
            m.json.return_value = payload
            return m

        async def fake_get(url, params=None):
            if "api.openalex.org/works/https://doi.org/" in url:
                return fake_resp(200, {"best_oa_location": {"pdf_url": "https://oa.example.org/paper.pdf"}})
            if "api.unpaywall.org" in url:
                return fake_resp(200, {"best_oa_location": {"url_for_pdf": "https://unpaywall.example.org/p.pdf"}})
            if "api.semanticscholar.org" in url:
                return fake_resp(200, {"externalIds": {"ArXiv": "2312.00001"}, "openAccessPdf": {"url": "https://s2.example.org/p.pdf"}})
            if "api.crossref.org" in url:
                return fake_resp(200, {"message": {"link": [{"content-type": "application/pdf", "URL": "https://cr.example.org/p.pdf"}]}})
            return fake_resp(404, {})

        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=None)
        mock_client.get = AsyncMock(side_effect=fake_get)

        with patch("app.services.doi_importer.httpx.AsyncClient", return_value=mock_client):
            cands = await find_oa_pdf_candidates({
                "doi": "10.1000/test",
                "title": "Sample Paper",
                "url": "https://arxiv.org/abs/1706.03762",
            })
        urls = [u for u, _ in cands]
        self.assertEqual(urls[0], "https://arxiv.org/pdf/1706.03762.pdf")
        self.assertIn("https://oa.example.org/paper.pdf", urls)
        self.assertIn("https://unpaywall.example.org/p.pdf", urls)
        self.assertIn("https://arxiv.org/pdf/2312.00001.pdf", urls)
        self.assertIn("https://cr.example.org/p.pdf", urls)


class TestBackgroundJobManager(unittest.IsolatedAsyncioTestCase):
    async def test_full_paper_job_completes_and_can_be_cancelled(self):
        import app.db as db_mod
        from app.services.job_manager import BackgroundJobManager

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "test.db"
            old_db_path = db_mod.DB_PATH
            old_init = db_mod._initialized
            if hasattr(db_mod._local, "conn"):
                db_mod._local.conn.close()
                delattr(db_mod._local, "conn")

            try:
                db_mod.DB_PATH = db_path
                db_mod._initialized = False
                db_mod.init_db()
                conn = db_mod.get_connection()
                now = "2026-12-26T00:00:00Z"
                conn.execute(
                    """
                    INSERT INTO papers (id, title, has_pdf, page_count, created_at, updated_at)
                    VALUES ('p1', 'Test Paper', 1, 2, ?, ?)
                    """,
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json, ai_processed, updated_at)
                    VALUES ('p1', 1, 'Page one body', '[]', 0, ?), ('p1', 2, 'Page two body', '[]', 0, ?)
                    """,
                    (now, now),
                )
                conn.commit()

                async def fake_stream(provider, sys_p, usr_p):
                    yield '{"kind":"paragraph","source":"Hello world.","translation":"你好世界。"}\n'
                    await asyncio.sleep(0.01)

                mgr = BackgroundJobManager()
                prov = {"id": "prov1", "protocol": "openai_chat", "base_url": "https://x", "api_key": "k", "model": "m"}
                with patch("app.services.job_manager.stream_completion", side_effect=fake_stream):
                    res = mgr.start_job("p1", prov, skip_existing=True)
                    self.assertFalse(res["already_running"])
                    self.assertFalse(res["already_complete"])
                    task = mgr._tasks["p1"]
                    await task

                job = mgr.get_latest_job("p1")
                self.assertEqual(job["status"], "completed")
                self.assertEqual(job["completed_pages"], 2)
                paras = conn.execute("SELECT COUNT(*) FROM paragraphs WHERE paper_id = 'p1'").fetchone()[0]
                self.assertEqual(paras, 2)

                # Reset page 2 and test cancellation mid-stream
                conn.execute("UPDATE paper_pages SET ai_processed = 0 WHERE paper_id = 'p1' AND page = 2")
                conn.execute("DELETE FROM paragraphs WHERE paper_id = 'p1' AND page = 2")
                conn.commit()

                started = asyncio.Event()
                async def slow_stream(provider, sys_p, usr_p):
                    started.set()
                    yield '{"kind":"paragraph","source":"Slow","translation":"慢"}\n'
                    await asyncio.sleep(5)

                with patch("app.services.job_manager.stream_completion", side_effect=slow_stream):
                    mgr.start_job("p1", prov, skip_existing=True)
                    await asyncio.wait_for(started.wait(), timeout=2)
                    cancelled = mgr.cancel_job("p1")
                    self.assertEqual(cancelled["status"], "cancelled")
                    await asyncio.sleep(0.05)

                # Page 1 must remain intact
                p1_cnt = conn.execute("SELECT COUNT(*) FROM paragraphs WHERE paper_id = 'p1' AND page = 1").fetchone()[0]
                self.assertEqual(p1_cnt, 1)
            finally:
                if hasattr(db_mod._local, "conn"):
                    db_mod._local.conn.close()
                    delattr(db_mod._local, "conn")
                db_mod.DB_PATH = old_db_path
                db_mod._initialized = old_init


class TestPdfReplacement(unittest.TestCase):
    def test_parse_failure_keeps_existing_pdf(self):
        with tempfile.TemporaryDirectory() as tmp:
            pdf_dir = Path(tmp)
            existing = pdf_dir / "paper-id.pdf"
            existing.write_bytes(b"old-pdf")
            with patch("app.routes.papers.PDF_DIR", pdf_dir), patch(
                "app.routes.papers.ensure_dirs"
            ), patch("app.routes.papers.extract_pdf_pages", side_effect=ValueError("bad pdf")):
                with self.assertRaises(ValueError):
                    _store_pdf_and_pages("paper-id", b"new-pdf", "new.pdf")
            self.assertEqual(existing.read_bytes(), b"old-pdf")
            self.assertEqual(list(pdf_dir.iterdir()), [existing])


class TestPaperSearch(unittest.TestCase):
    def test_search_text_notes_and_raw_pages(self):
        import app.db as db_mod
        from app.routes.papers import search_paper_content

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "search.db"
            old_db_path = db_mod.DB_PATH
            old_init = db_mod._initialized
            if hasattr(db_mod._local, "conn"):
                db_mod._local.conn.close()
                delattr(db_mod._local, "conn")

            try:
                db_mod.DB_PATH = db_path
                db_mod._initialized = False
                db_mod.init_db()
                conn = db_mod.get_connection()
                now = "2026-12-26T00:00:00Z"
                conn.execute(
                    "INSERT INTO papers (id, title, has_pdf, page_count, created_at, updated_at) VALUES ('ps1', 'Transformer Paper', 1, 2, ?, ?)",
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json, ai_processed, updated_at)
                    VALUES ('ps1', 1, 'split page raw', '[]', 1, ?),
                           ('ps1', 2, 'Unprocessed page discusses Attention mechanism deeply.', '[]', 0, ?)
                    """,
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO paragraphs (id, paper_id, page, idx, kind, source_text, translated_text, text_hash, note, created_at, updated_at)
                    VALUES ('para1', 'ps1', 1, 0, 'paragraph', 'Self-attention is powerful.', '自注意力机制非常强大。', 'h1', 'Important attention note!', ?, ?)
                    """,
                    (now, now),
                )
                conn.commit()

                all_res = search_paper_content("ps1", q="attention", scope="all")
                self.assertEqual(all_res["total"], 3)
                fields = {m["field"] for m in all_res["matches"]}
                self.assertEqual(fields, {"source", "note", "raw"})

                notes_res = search_paper_content("ps1", q="attention", scope="notes")
                self.assertEqual(notes_res["total"], 1)
                self.assertEqual(notes_res["matches"][0]["paragraph_id"], "para1")
                self.assertEqual(notes_res["matches"][0]["field"], "note")

                zh_res = search_paper_content("ps1", q="自注意力", scope="text")
                self.assertEqual(zh_res["total"], 1)
                self.assertEqual(zh_res["matches"][0]["field"], "translation")
            finally:
                if hasattr(db_mod._local, "conn"):
                    db_mod._local.conn.close()
                    delattr(db_mod._local, "conn")
                db_mod.DB_PATH = old_db_path
                db_mod._initialized = old_init


class TestCrossPageContinuity(unittest.IsolatedAsyncioTestCase):
    def test_extract_boundary_snippet_filters_headers_and_footers(self):
        from app.services.pdf_extractor import extract_boundary_snippet

        blocks = [
            {"y": 0.02, "text": "IEEE TRANSACTIONS ON AI"},
            {"y": 0.14, "text": "continues cleanly from the previous page."},
            {"y": 0.84, "text": "The model achieves state-of-the-art perfor-"},
            {"y": 0.96, "text": "12"},
        ]
        head = extract_boundary_snippet(json.dumps(blocks), "", side="head", max_chars=200)
        tail = extract_boundary_snippet(json.dumps(blocks), "", side="tail", max_chars=200)
        self.assertNotIn("IEEE TRANSACTIONS", head)
        self.assertIn("continues cleanly", head)
        self.assertTrue(tail.endswith("perfor-"))
        self.assertNotIn("\n12", tail)

    def test_join_cross_page_text_and_prompt_context(self):
        from app.services.ai_splitter import build_page_split_translate_prompt, join_cross_page_text

        self.assertEqual(
            join_cross_page_text("achieves high perfor-", "mance on benchmarks."),
            "achieves high performance on benchmarks.",
        )
        self.assertEqual(
            join_cross_page_text("The transformer model", "uses self-attention."),
            "The transformer model uses self-attention.",
        )
        sys_p, usr_p = build_page_split_translate_prompt(
            paper_title="Test",
            page_num=2,
            blocks_text="[B1 | full | y=0.10]\nmance improves.",
            prev_context="原文：achieves high perfor-",
            next_context="Next section begins here.",
        )
        self.assertIn("跨页连贯性规则", sys_p)
        self.assertIn("上一页末尾参考", usr_p)
        self.assertIn("下一页开头参考", usr_p)

    async def test_merge_cross_page_paragraphs(self):
        import app.db as db_mod
        from app.routes.translate import MergeCrossPageBody, merge_cross_page_paragraphs

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "merge.db"
            old_db_path = db_mod.DB_PATH
            old_init = db_mod._initialized
            if hasattr(db_mod._local, "conn"):
                db_mod._local.conn.close()
                delattr(db_mod._local, "conn")

            try:
                db_mod.DB_PATH = db_path
                db_mod._initialized = False
                db_mod.init_db()
                conn = db_mod.get_connection()
                now = "2026-12-26T00:00:00Z"
                conn.execute(
                    "INSERT INTO papers (id, title, has_pdf, page_count, created_at, updated_at) VALUES ('pm1', 'Merge Paper', 1, 2, ?, ?)",
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO providers (id, name, protocol, base_url, api_key, model, is_default, created_at, updated_at)
                    VALUES ('pv1', 'Mock', 'openai_chat', 'https://x', 'k', 'm1', 1, ?, ?)
                    """,
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO paragraphs (id, paper_id, page, idx, kind, source_text, translated_text, text_hash, note, is_bookmarked, created_at, updated_at)
                    VALUES
                      ('f1', 'pm1', 1, 0, 'paragraph', 'We observe a strong improve-', '我们观察到显著改', 'h1', 'Note A', 0, ?, ?),
                      ('s1', 'pm1', 2, 0, 'paragraph', 'ment across all tasks.', '进。', 'h2', 'Note B', 1, ?, ?),
                      ('s2', 'pm1', 2, 1, 'paragraph', 'Next paragraph.', '下一段。', 'h3', '', 0, ?, ?)
                    """,
                    (now, now, now, now, now, now),
                )
                conn.commit()

                with patch(
                    "app.routes.translate.complete_once",
                    new=AsyncMock(return_value="我们观察到所有任务上都有显著改进。"),
                ):
                    res = await merge_cross_page_paragraphs(
                        "pm1",
                        MergeCrossPageBody(
                            firstParagraphId="f1",
                            secondParagraphId="s1",
                            retranslate=True,
                        ),
                    )
                self.assertEqual(res["deletedId"], "s1")
                self.assertEqual(
                    res["merged"]["source_text"],
                    "We observe a strong improvement across all tasks.",
                )
                self.assertEqual(res["merged"]["translated_text"], "我们观察到所有任务上都有显著改进。")
                self.assertEqual(res["merged"]["note"], "Note A\nNote B")
                self.assertEqual(res["merged"]["is_bookmarked"], 1)

                p2_rows = conn.execute(
                    "SELECT id, idx FROM paragraphs WHERE paper_id = 'pm1' AND page = 2 ORDER BY idx ASC"
                ).fetchall()
                self.assertEqual([(r["id"], r["idx"]) for r in p2_rows], [("s2", 0)])
            finally:
                if hasattr(db_mod._local, "conn"):
                    db_mod._local.conn.close()
                    delattr(db_mod._local, "conn")
                db_mod.DB_PATH = old_db_path
                db_mod._initialized = old_init

    def test_cross_page_detection_heuristics_and_skip_non_body(self):
        from app.services.ai_splitter import (
            find_cross_page_candidates,
            join_cross_page_text,
            looks_like_cross_page_break,
        )

        # Citation bracket without terminal period MUST be detected
        self.assertTrue(
            looks_like_cross_page_break(
                "This phenomenon was reported previously [12]",
                "Subsequent studies further confirmed the trend.",
            )
        )
        self.assertTrue(
            looks_like_cross_page_break(
                "As shown in the ablation curve (Fig. 2)",
                "The latency drops sharply after pruning.",
            )
        )
        # Abbreviation ending with period
        self.assertTrue(
            looks_like_cross_page_break(
                "Similar results were obtained by Zhang et al.",
                "Moreover, our method requires less memory.",
            )
        )
        # Hyphen break and lowercase continuation
        self.assertTrue(
            looks_like_cross_page_break(
                "achieves high perfor-",
                "mance on all benchmarks.",
            )
        )
        self.assertTrue(
            looks_like_cross_page_break(
                "The encoder output is projected",
                "into a shared latent space.",
            )
        )
        # Chinese continuation & CJK join without ASCII space
        self.assertTrue(
            looks_like_cross_page_break(
                "实验结果表明该方法在低资源场景下具有显著的",
                "泛化能力与鲁棒性。",
            )
        )
        self.assertEqual(
            join_cross_page_text("该方法在低资源场景下具有显著的", "泛化能力。"),
            "该方法在低资源场景下具有显著的泛化能力。",
        )
        # True sentence endings MUST NOT false-trigger
        self.assertFalse(
            looks_like_cross_page_break(
                "This concludes the derivation.",
                "Next we evaluate the model on ImageNet.",
            )
        )
        self.assertFalse(
            looks_like_cross_page_break(
                'He termed this effect "saturation."',
                "The remaining experiments follow the same setup.",
            )
        )
        self.assertFalse(
            looks_like_cross_page_break(
                "All models converged within 20 epochs (see Table 1.)",
                "Finally, we discuss limitations.",
            )
        )
        self.assertFalse(
            looks_like_cross_page_break(
                "本节总结了核心实验结论。",
                "下一节讨论局限性。",
            )
        )
        # Skip trailing caption on page 1 and leading heading/caption on page 2
        paras = [
            {"id": "p1_b1", "page": 1, "idx": 0, "kind": "paragraph", "source_text": "The proposed architecture outperforms baselines [4]"},
            {"id": "p1_cap", "page": 1, "idx": 1, "kind": "caption", "source_text": "Fig. 1. Overview of the pipeline."},
            {"id": "p2_h", "page": 2, "idx": 0, "kind": "heading", "source_text": "TABLE I SUMMARY"},
            {"id": "p2_b1", "page": 2, "idx": 1, "kind": "paragraph", "source_text": "because it preserves fine-grained spatial cues."},
            {"id": "p2_b2", "page": 2, "idx": 2, "kind": "paragraph", "source_text": "Complete sentence on page two."},
            {"id": "p3_b1", "page": 3, "idx": 0, "kind": "paragraph", "source_text": "Fresh paragraph on page three."},
        ]
        cands = find_cross_page_candidates(paras)
        self.assertEqual([(a["id"], b["id"]) for a, b in cands], [("p1_b1", "p2_b1")])

    async def test_cross_page_candidates_and_fix_all_three_page_chain(self):
        import app.db as db_mod
        from app.routes.translate import (
            FixAllCrossPageBody,
            fix_all_cross_page_paragraphs,
            get_cross_page_candidates,
        )

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "batch_merge.db"
            old_db_path = db_mod.DB_PATH
            old_init = db_mod._initialized
            if hasattr(db_mod._local, "conn"):
                db_mod._local.conn.close()
                delattr(db_mod._local, "conn")

            try:
                db_mod.DB_PATH = db_path
                db_mod._initialized = False
                db_mod.init_db()
                conn = db_mod.get_connection()
                now = "2026-12-27T00:00:00Z"
                conn.execute(
                    "INSERT INTO papers (id, title, has_pdf, page_count, created_at, updated_at) VALUES ('pc1', 'Chain Paper', 1, 4, ?, ?)",
                    (now, now),
                )
                conn.execute(
                    """
                    INSERT INTO paragraphs (id, paper_id, page, idx, kind, source_text, translated_text, text_hash, note, is_bookmarked, created_at, updated_at)
                    VALUES
                      ('c1', 'pc1', 1, 0, 'paragraph', 'First chunk spans across [3]', '第一段', 'h1', 'N1', 0, ?, ?),
                      ('c1_cap', 'pc1', 1, 1, 'caption', 'Fig. 1. Caption.', '图1', 'hc', '', 0, ?, ?),
                      ('c2', 'pc1', 2, 0, 'paragraph', 'middle chunk continues with', '第二段', 'h2', 'N2', 1, ?, ?),
                      ('c2_other', 'pc1', 2, 1, 'paragraph', 'Actually wait keep this separate', '第二页另一段', 'h2b', '', 0, ?, ?),
                      ('c3', 'pc1', 3, 0, 'paragraph', 'and finishes cleanly.', '第三段', 'h3', '', 0, ?, ?),
                      ('c3_tail', 'pc1', 3, 1, 'paragraph', 'Standalone sentence on page three.', '独立段。', 'h4', '', 0, ?, ?),
                      ('c4', 'pc1', 4, 0, 'paragraph', 'New paragraph on page four.', '第四页新段。', 'h5', '', 0, ?, ?)
                    """,
                    (now, now, now, now, now, now, now, now, now, now, now, now, now, now),
                )
                # Simplify page 2 so c1 -> c2 -> c3 is a true 3-page chain
                conn.execute("DELETE FROM paragraphs WHERE id = 'c2_other'")
                conn.commit()

                scan = get_cross_page_candidates("pc1")
                self.assertEqual(scan["count"], 2)
                self.assertEqual(
                    [(c["firstParagraphId"], c["secondParagraphId"]) for c in scan["candidates"]],
                    [("c1", "c2"), ("c2", "c3")],
                )

                res = await fix_all_cross_page_paragraphs(
                    "pc1",
                    FixAllCrossPageBody(retranslate=False),
                )
                self.assertEqual(res["total"], 2)
                self.assertEqual(res["fixed"], 2)
                self.assertEqual(res["failed"], 0)

                merged = conn.execute("SELECT source_text, note, is_bookmarked FROM paragraphs WHERE id = 'c1'").fetchone()
                self.assertEqual(
                    merged["source_text"],
                    "First chunk spans across [3] middle chunk continues with and finishes cleanly.",
                )
                self.assertEqual(merged["note"], "N1\nN2")
                self.assertEqual(merged["is_bookmarked"], 1)

                # c2 and c3 deleted, c3_tail re-indexed to 0 on page 3, c4 untouched
                p3_rows = conn.execute(
                    "SELECT id, idx FROM paragraphs WHERE paper_id = 'pc1' AND page = 3 ORDER BY idx ASC"
                ).fetchall()
                self.assertEqual([(r["id"], r["idx"]) for r in p3_rows], [("c3_tail", 0)])
                p4_rows = conn.execute(
                    "SELECT id FROM paragraphs WHERE paper_id = 'pc1' AND page = 4"
                ).fetchall()
                self.assertEqual([r["id"] for r in p4_rows], ["c4"])
            finally:
                if hasattr(db_mod._local, "conn"):
                    db_mod._local.conn.close()
                    delattr(db_mod._local, "conn")
                db_mod.DB_PATH = old_db_path
                db_mod._initialized = old_init


if __name__ == "__main__":
    unittest.main()
