import io
import json
import tempfile
import threading
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import db
from app.routes import workspace
from app.services.ai_protocols import build_chat_protocol_request


class TestWorkspace(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        local = threading.local()
        self.enterContext(patch.multiple(db, DB_PATH=Path(tmp) / "test.db", _initialized=False, _local=local, ensure_dirs=lambda: None))
        db.init_db()
        conn = db.get_connection()
        self.addCleanup(conn.close)
        self.enterContext(patch.object(db, "get_connection", return_value=conn))
        self.enterContext(patch.object(workspace, "get_connection", return_value=conn))
        conn.execute("INSERT INTO papers (id, title, authors, year, venue, page_count, created_at, updated_at) VALUES ('p', 'Fixture', 'Alice Smith', '2026', 'NeurIPS', 2, '', '')")
        conn.execute("INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json) VALUES ('p', 1, 'Sample source page 1', '[]')")
        conn.execute("INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json) VALUES ('p', 2, 'Sample source page 2', '[]')")
        conn.execute("INSERT INTO providers (id,name,protocol,base_url,api_key,model,is_default,created_at,updated_at) VALUES ('m','Mock','openai_chat','https://example.invalid','local-test','m',1,'','')")
        conn.commit()
        self.enterContext(patch("app.auth.ACCESS_PASSWORD", "test-password"))
        app = FastAPI()
        app.include_router(workspace.router)
        self.client = self.enterContext(TestClient(app))
        app.dependency_overrides[workspace.require_auth] = lambda: None
        self.app = app

    def test_marks_create_edit_delete_and_cascade(self):
        path = "/api/papers/p/pdf-marks"
        mark = {"page": 1, "kind": "comment", "color": "emerald", "quote": "Sample", "note": "My note", "rects": [[.1, .2, .3, .04]]}
        self.assertEqual(self.client.post(path, json={**mark, "rects": [[.9, .2, .3, .04]]}).status_code, 422)
        self.assertEqual(self.client.post(path, json={**mark, "page": 99}).status_code, 404)
        created = self.client.post(path, json=mark)
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["color"], "emerald")
        item_path = f"{path}/{created.json()['id']}"
        self.assertEqual(self.client.get(path).json()[0]["color"], "emerald")

        # Partial note-only PATCH remains backwards compatible
        p1 = self.client.patch(item_path, json={"note": "Edited"})
        self.assertEqual(p1.status_code, 200)
        self.assertTrue(p1.json()["ok"])
        self.assertEqual(p1.json()["note"], "Edited")

        # Full PATCH updating kind, color, and note
        p2 = self.client.patch(item_path, json={"kind": "underline", "color": "sky", "note": "Updated note"})
        self.assertEqual(p2.status_code, 200)
        row = self.client.get(path).json()[0]
        self.assertEqual(row["kind"], "underline")
        self.assertEqual(row["color"], "sky")
        self.assertEqual(row["note"], "Updated note")

        self.assertEqual(self.client.delete(item_path).status_code, 200)
        self.assertEqual(self.client.get(path).json(), [])

        # Highlight with attached note & comment with empty note are both allowed
        hl = self.client.post(path, json={"page": 1, "kind": "highlight", "quote": "Q1", "note": "Attached", "rects": [[.1, .2, .2, .03]]})
        self.assertEqual(hl.status_code, 201)
        self.assertEqual(hl.json()["color"], "amber")
        self.assertEqual(hl.json()["note"], "Attached")

        cm = self.client.post(path, json={"page": 1, "kind": "comment", "quote": "Q2", "note": "", "rects": [[.1, .3, .2, .03]]})
        self.assertEqual(cm.status_code, 201)

        with db.db_tx() as conn:
            conn.execute("DELETE FROM paper_pages WHERE paper_id='p'")
        self.assertEqual(self.client.get(path).json(), [])

    def test_pdf_marks_migration_and_note_search(self):
        import sqlite3
        from app.routes import papers as papers_route

        # Test idempotent migration on legacy pdf_marks schema without color column
        with tempfile.TemporaryDirectory() as mig_tmp:
            mig_db = Path(mig_tmp) / "legacy.db"
            c = sqlite3.connect(str(mig_db))
            c.executescript(
                """
                CREATE TABLE papers (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE paper_pages (paper_id TEXT NOT NULL, page INTEGER NOT NULL, raw_text TEXT NOT NULL, blocks_json TEXT NOT NULL, PRIMARY KEY (paper_id, page));
                CREATE TABLE pdf_marks (id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, page INTEGER NOT NULL, kind TEXT NOT NULL, quote TEXT NOT NULL, note TEXT NOT NULL, rects_json TEXT NOT NULL);
                INSERT INTO papers VALUES ('lp', 'Legacy Paper', '', '');
                INSERT INTO paper_pages VALUES ('lp', 1, 'Legacy text', '[]');
                INSERT INTO pdf_marks VALUES ('m1', 'lp', 1, 'highlight', 'Old quote', 'Old note', '[[0.1,0.1,0.2,0.03]]');
                """
            )
            c.commit()
            c.close()

            mig_local = threading.local()
            mig_conn = sqlite3.connect(str(mig_db))
            mig_conn.row_factory = sqlite3.Row
            try:
                with patch.multiple(db, DB_PATH=mig_db, _initialized=False, _local=mig_local, ensure_dirs=lambda: None), \
                     patch.object(db, "get_connection", return_value=mig_conn):
                    db.init_db()
                    cols = {r["name"] for r in mig_conn.execute("PRAGMA table_info(pdf_marks)").fetchall()}
                    self.assertIn("color", cols)
                    row = mig_conn.execute("SELECT color, note FROM pdf_marks WHERE id='m1'").fetchone()
                    self.assertEqual(row["color"], "amber")
                    self.assertEqual(row["note"], "Old note")
            finally:
                mig_conn.close()

        # Verify GET /api/papers/{id}/search?scope=notes returns pdf_mark hits
        created = self.client.post(
            "/api/papers/p/pdf-marks",
            json={"page": 1, "kind": "comment", "color": "violet", "quote": "Attention mechanism", "note": "My annotation keyword", "rects": [[.1, .2, .3, .04]]},
        )
        self.assertEqual(created.status_code, 201)
        mark_id = created.json()["id"]

        search_app = FastAPI()
        search_app.include_router(papers_route.router)
        search_app.dependency_overrides[papers_route.require_auth] = lambda: None
        with patch.object(papers_route, "get_connection", return_value=db.get_connection()), TestClient(search_app) as sc:
            res = sc.get("/api/papers/p/search", params={"q": "My annotation", "scope": "notes"})
            self.assertEqual(res.status_code, 200)
            matches = res.json()["matches"]
            self.assertEqual(len(matches), 1)
            self.assertEqual(matches[0]["field"], "pdf_mark")
            self.assertEqual(matches[0]["mark_id"], mark_id)
            self.assertEqual(matches[0]["page"], 1)

    def test_study_note_round_trip_revision_conflict_and_docx_export(self):
        path = "/api/papers/p/study-note"
        self.assertEqual(self.client.get(path).json()["revision"], 0)
        document = {
            "type": "doc",
            "content": [
                {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": "核心结论", "marks": [{"type": "bold"}]}]},
                {"type": "heading", "attrs": {"level": 3}, "content": [{"type": "text", "text": "子标题"}]},
                {"type": "paragraph", "content": [
                    {"type": "text", "text": "重点观察："},
                    {"type": "text", "text": "Attention", "marks": [{"type": "italic"}]},
                    {"type": "text", "text": " 机制显著加速训练。"},
                ]},
                {"type": "blockquote", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "[第 1 页] Quoted text & <symbols>"}]}]},
                {"type": "bulletList", "content": [
                    {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "条目一"}]}]},
                ]},
            ],
        }
        self.assertEqual(self.client.put(path, json={"document": document, "revision": 0}).json(), {"revision": 1})
        self.assertEqual(self.client.put(path, json={"document": document, "revision": 0}).status_code, 409)
        self.assertEqual(self.client.put(path, json={"document": document, "revision": 1}).json(), {"revision": 2})
        self.assertEqual(self.client.get(path).json(), {"document": document, "revision": 2})
        invalid = {"type": "doc", "content": [{"type": "image", "attrs": {"src": "https://example.invalid"}}]}
        self.assertEqual(self.client.put(path, json={"document": invalid, "revision": 2}).status_code, 422)

        # GET saved note as .docx
        docx_get = self.client.get(f"{path}/export-docx")
        self.assertEqual(docx_get.status_code, 200)
        self.assertIn("wordprocessingml.document", docx_get.headers["content-type"])
        with zipfile.ZipFile(io.BytesIO(docx_get.content)) as zf:
            names = set(zf.namelist())
            for required in ("[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml"):
                self.assertIn(required, names)
                ET.fromstring(zf.read(required))
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn("Fixture", doc_xml)
            self.assertIn("核心结论", doc_xml)
            self.assertIn("子标题", doc_xml)
            self.assertIn("Attention", doc_xml)
            self.assertIn("Quoted text &amp; &lt;symbols&gt;", doc_xml)
            self.assertIn("条目一", doc_xml)

        # POST unsaved live draft as .docx
        live_doc = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "未保存实时草稿"}]}]}
        docx_post = self.client.post(f"{path}/export-docx", json={"document": live_doc})
        self.assertEqual(docx_post.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(docx_post.content)) as zf:
            self.assertIn("未保存实时草稿", zf.read("word/document.xml").decode("utf-8"))

    def test_copilot_multiturn_contexts_quote_and_auth(self):
        calls = []

        async def stream_chat(_provider, system, messages):
            calls.append((system, messages))
            yield "Mock reply"

        body = {
            "paperId": "p",
            "page": 1,
            "messages": [
                {"role": "user", "content": "First question"},
                {"role": "assistant", "content": "First answer"},
                {"role": "user", "content": "Explain this quote"},
            ],
            "quote": {"text": "Key sentence from P1", "page": 1, "sourceKind": "pdf", "paperTitle": "Fixture"},
        }
        with patch.object(workspace, "stream_chat_completion", stream_chat):
            self.client.get("/api/papers/p/study-note")
            self.assertEqual(calls, [])

            # current_page + quote + native multi-turn history
            res = self.client.post("/api/copilot/chat", json=body)
            self.assertIn('"type": "done"', res.text)
            self.assertIn("Mock reply", res.text)
            sys_p, msgs = calls[-1]
            self.assertIn("Sample source page 1", sys_p)
            self.assertNotIn("Sample source page 2", sys_p)
            self.assertEqual(len(msgs), 3)
            self.assertIn("Key sentence from P1", msgs[-1]["content"])

            # full_paper mode includes both pages
            res = self.client.post("/api/copilot/chat", json={**body, "contextMode": "full_paper", "quote": None})
            self.assertEqual(res.status_code, 200)
            sys_full, _ = calls[-1]
            self.assertIn("Sample source page 1", sys_full)
            self.assertIn("Sample source page 2", sys_full)

            # page_range mode
            res = self.client.post("/api/copilot/chat", json={**body, "contextMode": "page_range", "pageRange": "2", "quote": None})
            self.assertEqual(res.status_code, 200)
            sys_rng, _ = calls[-1]
            self.assertNotIn("Sample source page 1", sys_rng)
            self.assertIn("Sample source page 2", sys_rng)

            # includeContext=False sends no paper body
            res = self.client.post("/api/copilot/chat", json={**body, "includeContext": False, "quote": None})
            self.assertEqual(res.status_code, 200)
            self.assertNotIn("Sample source page", calls[-1][0])

            # library mode
            res = self.client.post("/api/copilot/chat", json={"messages": [{"role": "user", "content": "Classify"}], "libraryIds": ["p"]})
            self.assertEqual(res.status_code, 200)
            self.assertIn("Fixture", calls[-1][0])

        self.app.dependency_overrides.clear()
        self.assertEqual(self.client.post("/api/copilot/chat", json=body).status_code, 401)

    def test_build_chat_protocol_request_all_protocols(self):
        msgs = [
            {"role": "assistant", "content": "Earlier reply"},
            {"role": "user", "content": "Q1"},
            {"role": "user", "content": "Q2"},
            {"role": "assistant", "content": "A1"},
            {"role": "user", "content": "Q3"},
        ]
        _, _, oc = build_chat_protocol_request({"protocol": "openai_chat", "base_url": "https://x/v1", "api_key": "k", "model": "m"}, "SYS", msgs, True)
        self.assertEqual(oc["messages"][0], {"role": "system", "content": "SYS"})
        self.assertEqual(len(oc["messages"]), 6)

        _, _, orsp = build_chat_protocol_request({"protocol": "openai_responses", "base_url": "https://x/v1", "api_key": "k", "model": "m"}, "SYS", msgs, True)
        self.assertEqual(orsp["instructions"], "SYS")
        self.assertIsInstance(orsp["input"], list)

        _, _, ant = build_chat_protocol_request({"protocol": "anthropic", "base_url": "https://x", "api_key": "k", "model": "m"}, "SYS", msgs, True)
        # Must start with user and strictly alternate: [0]=intro user, [1]=Earlier reply assistant, [2]=Q1+Q2 user, [3]=A1 assistant, [4]=Q3 user
        self.assertEqual(ant["messages"][0]["role"], "user")
        for a, b in zip(ant["messages"], ant["messages"][1:]):
            self.assertNotEqual(a["role"], b["role"])
        self.assertEqual(ant["messages"][1]["content"], "Earlier reply")
        self.assertIn("Q1\n\nQ2", ant["messages"][2]["content"])

        _, _, gem = build_chat_protocol_request({"protocol": "gemini", "base_url": "https://x/v1beta", "api_key": "k", "model": "m"}, "SYS", msgs, True)
        self.assertEqual(gem["contents"][0]["role"], "user")
        self.assertEqual(gem["contents"][1]["role"], "model")
        self.assertEqual(gem["contents"][2]["role"], "user")
        self.assertIn("Q1\n\nQ2", gem["contents"][2]["parts"][0]["text"])

    def test_note_image_upload_table_and_docx_media_export(self):
        import pymupdf
        from app.services import docx_exporter

        with tempfile.TemporaryDirectory() as img_tmp:
            img_root = Path(img_tmp) / "note_images"
            with patch.object(workspace, "NOTE_IMAGES_DIR", img_root), \
                 patch.object(workspace, "ensure_dirs", lambda: img_root.mkdir(parents=True, exist_ok=True)), \
                 patch.object(docx_exporter, "NOTE_IMAGES_DIR", img_root):

                # Reject non-image bytes
                bad = self.client.post(
                    "/api/papers/p/note-images",
                    files={"file": ("evil.png", b"not a real png", "image/png")},
                )
                self.assertEqual(bad.status_code, 400)

                # Create real 16x12 PNG via PyMuPDF
                pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 16, 12), False)
                pix.clear_with(120)
                png_bytes = pix.tobytes("png")

                up = self.client.post(
                    "/api/papers/p/note-images",
                    files={"file": ("snip.png", png_bytes, "image/png")},
                )
                self.assertEqual(up.status_code, 201)
                img_url = up.json()["url"]
                self.assertEqual(self.client.get(img_url).status_code, 200)
                self.assertEqual(self.client.get("/api/papers/p/note-images/../../etc/passwd").status_code, 404)

                # Save note with table + uploaded image
                doc = {
                    "type": "doc",
                    "content": [
                        {"type": "image", "attrs": {"src": img_url, "alt": "第 1 页截图"}},
                        {
                            "type": "table",
                            "content": [
                                {
                                    "type": "tableRow",
                                    "content": [
                                        {"type": "tableHeader", "attrs": {"colspan": 1, "rowspan": 1, "colwidth": None, "align": None}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "方法"}]}]},
                                        {"type": "tableHeader", "attrs": {"colspan": 1, "rowspan": 1, "colwidth": None, "align": "center"}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "分数"}]}]},
                                    ],
                                },
                                {
                                    "type": "tableRow",
                                    "content": [
                                        {"type": "tableCell", "attrs": {"colspan": 1, "rowspan": 1}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Transformer"}]}]},
                                        {"type": "tableCell", "attrs": {"colspan": 1, "rowspan": 1}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "28.4"}]}]},
                                    ],
                                },
                            ],
                        },
                    ],
                }
                saved = self.client.put("/api/papers/p/study-note", json={"document": doc, "revision": 0})
                self.assertEqual(saved.status_code, 200)

                # External image src must still be rejected
                ext_doc = {"type": "doc", "content": [{"type": "image", "attrs": {"src": "https://evil.example/a.png"}}]}
                self.assertEqual(self.client.put("/api/papers/p/study-note", json={"document": ext_doc, "revision": 1}).status_code, 422)

                # Export DOCX containing table & embedded media image
                docx_res = self.client.get("/api/papers/p/study-note/export-docx")
                self.assertEqual(docx_res.status_code, 200)
                with zipfile.ZipFile(io.BytesIO(docx_res.content)) as zf:
                    names = set(zf.namelist())
                    self.assertIn("word/media/image1.png", names)
                    doc_xml = zf.read("word/document.xml").decode("utf-8")
                    self.assertIn("<w:tbl>", doc_xml)
                    self.assertIn("<w:drawing>", doc_xml)
                    self.assertIn("Transformer", doc_xml)
                    self.assertIn("28.4", doc_xml)
                    ET.fromstring(zf.read("word/document.xml"))
                    ET.fromstring(zf.read("word/_rels/document.xml.rels"))
                    ET.fromstring(zf.read("[Content_Types].xml"))

    def test_copilot_sessions_crud_search_active_and_auth(self):
        base = "/api/copilot/sessions"
        # Empty initial state
        empty = self.client.get(base)
        self.assertEqual(empty.status_code, 200)
        self.assertEqual(empty.json(), {"sessions": [], "activeSessionId": None})

        # Create session 1 (default title 新会话)
        s1_res = self.client.post(base, json={})
        self.assertEqual(s1_res.status_code, 201)
        s1 = s1_res.json()
        self.assertEqual(s1["title"], "新会话")
        self.assertEqual(s1["messages"], [])
        self.assertEqual(self.client.get(base).json()["activeSessionId"], s1["id"])

        # Sync messages with quote and paper metadata -> auto-title + relatedPapers
        msgs = [
            {
                "id": "u1",
                "role": "user",
                "content": "Explain attention scaling in detail",
                "contextBadge": "Fixture · 第 1 页",
                "quote": {"text": "Scaled dot-product", "page": 1, "sourceKind": "pdf", "paperTitle": "Fixture"},
                "paperId": "p",
                "paperTitle": "Fixture",
            },
            {
                "id": "a1",
                "role": "assistant",
                "content": "Scaling by sqrt(dk) prevents softmax saturation.",
                "modelBadge": "Mock",
                "paperId": "p",
                "paperTitle": "Fixture",
            },
        ]
        synced = self.client.put(
            f"{base}/{s1['id']}/messages",
            json={"messages": msgs, "title": "Explain attention scaling", "lastProviderId": "m"},
        )
        self.assertEqual(synced.status_code, 200)
        s1_data = synced.json()
        self.assertEqual(s1_data["title"], "Explain attention scaling")
        self.assertEqual(s1_data["messageCount"], 2)
        self.assertEqual(s1_data["relatedPapers"], [{"id": "p", "title": "Fixture"}])
        self.assertIn("Scaling by sqrt(dk)", s1_data["preview"])

        # Round-trip read
        loaded = self.client.get(f"{base}/{s1['id']}").json()
        self.assertEqual(len(loaded["messages"]), 2)
        self.assertEqual(loaded["messages"][0]["quote"]["text"], "Scaled dot-product")
        self.assertEqual(loaded["lastProviderId"], "m")

        # Undo/shrink simulation
        shrunk = self.client.put(f"{base}/{s1['id']}/messages", json={"messages": msgs[:1]}).json()
        self.assertEqual(shrunk["messageCount"], 1)
        self.assertIn("Explain attention scaling", shrunk["preview"])

        # Restore full 2 messages for search test
        self.client.put(f"{base}/{s1['id']}/messages", json={"messages": msgs})

        # Create session 2 -> becomes active
        s2 = self.client.post(base, json={"title": "Literature sorting"}).json()
        self.assertEqual(self.client.get(base).json()["activeSessionId"], s2["id"])

        # PATCH s1: rename, pin, setActive
        patched = self.client.patch(
            f"{base}/{s1['id']}",
            json={"title": "自定义标题", "isPinned": True, "setActive": True, "lastProviderId": "m"},
        )
        self.assertEqual(patched.status_code, 200)
        listed = self.client.get(base).json()
        self.assertEqual(listed["activeSessionId"], s1["id"])
        self.assertEqual(listed["sessions"][0]["id"], s1["id"])
        self.assertTrue(listed["sessions"][0]["isPinned"])

        # Empty title rejected
        self.assertEqual(self.client.patch(f"{base}/{s1['id']}", json={"title": "   "}).status_code, 422)

        # Search by title and by message content
        by_title = self.client.get(base, params={"q": "自定义"}).json()["sessions"]
        self.assertEqual([s["id"] for s in by_title], [s1["id"]])
        by_content = self.client.get(base, params={"q": "softmax saturation"}).json()["sessions"]
        self.assertEqual([s["id"] for s in by_content], [s1["id"]])

        # Delete s1 cascades messages and moves activeSessionId to s2
        deleted = self.client.delete(f"{base}/{s1['id']}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json()["nextActiveSessionId"], s2["id"])
        self.assertEqual(self.client.get(f"{base}/{s1['id']}").status_code, 404)
        self.assertEqual(self.client.get(base).json()["activeSessionId"], s2["id"])

        # Unauthenticated requests rejected
        self.app.dependency_overrides.clear()
        self.assertEqual(self.client.get(base).status_code, 401)
        self.assertEqual(self.client.post(base, json={}).status_code, 401)

    def test_bibliography_docx_export_and_auth(self):
        payload = {
            "styleName": "IEEE",
            "heading": "参考文献",
            "entries": [
                {
                    "segments": [
                        {"text": '[1] A. Vaswani et al., "Attention Is All You Need," '},
                        {"text": "NeurIPS", "italic": True},
                        {"text": ", 2017."},
                    ]
                },
                {
                    "segments": [
                        {"text": '[2] J. Devlin et al., "BERT," '},
                        {"text": "NAACL", "italic": True},
                        {"text": ", 2019."},
                    ]
                },
            ],
        }
        res = self.client.post("/api/citations/export-docx", json=payload)
        self.assertEqual(res.status_code, 200)
        self.assertIn("wordprocessingml.document", res.headers["content-type"])
        with zipfile.ZipFile(io.BytesIO(res.content)) as zf:
            for req_name in ("[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml"):
                self.assertIn(req_name, zf.namelist())
                ET.fromstring(zf.read(req_name))
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            self.assertIn('<w:ind w:left="420" w:hanging="420"/>', doc_xml)
            self.assertIn("<w:i/>", doc_xml)
            self.assertIn("Attention Is All You Need", doc_xml)
            self.assertIn("NeurIPS", doc_xml)
            self.assertIn("BERT", doc_xml)

        self.app.dependency_overrides.clear()
        self.assertEqual(self.client.post("/api/citations/export-docx", json=payload).status_code, 401)


class TestCloudSyncDb(unittest.TestCase):
    def test_sqlite_delete_journal_mode_and_checkpoint(self):
        with tempfile.TemporaryDirectory() as jtmp:
            jdb = Path(jtmp) / "cloud_sync.db"
            jlocal = threading.local()
            with patch.multiple(
                db,
                DB_PATH=jdb,
                SQLITE_JOURNAL_MODE="DELETE",
                _local=jlocal,
                _initialized=False,
                ensure_dirs=lambda: None,
            ):
                conn = db.get_connection()
                mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
                self.assertEqual(str(mode).lower(), "delete")
                db.checkpoint_and_close()
                self.assertIsNone(getattr(jlocal, "conn", None))
