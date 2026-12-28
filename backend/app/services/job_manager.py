import asyncio
import json
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from ..db import db_tx, get_all_settings, get_connection
from .ai_protocols import stream_completion
from .ai_splitter import (
    IncrementalJsonObjectExtractor,
    build_page_split_translate_prompt,
    get_adjacent_page_context,
)
from .mt_translators import (
    is_mt_protocol,
    split_blocks_into_paragraphs,
    translate_with_mt,
)
from .pdf_extractor import format_blocks_for_ai, hash_text


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def process_single_page_background(
    paper_id: str,
    paper_title: str,
    page_num: int,
    provider: Dict[str, Any],
    mode: str,
    skip_references: bool,
    cancel_event: asyncio.Event,
) -> Tuple[str, int]:
    """
    Process a single page via AI split + optional 1:1 translation.
    Respects cancel_event on every streamed delta and preserves existing saved paragraphs on error/truncation.
    Returns (status, paragraph_count).
    """
    conn = get_connection()
    pg = conn.execute(
        "SELECT page, raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
        (paper_id, page_num),
    ).fetchone()
    if not pg:
        return "missing", 0

    try:
        blocks = json.loads(pg["blocks_json"] or "[]")
        blocks_text = format_blocks_for_ai(blocks) if blocks else (pg["raw_text"] or "")
    except Exception:
        blocks_text = pg["raw_text"] or ""

    if not blocks_text.strip():
        # Empty / image-only page: mark processed so subsequent runs don't loop on it
        with db_tx() as wconn:
            wconn.execute(
                """
                UPDATE paper_pages
                SET ai_processed = 1, ai_provider_id = ?, ai_model = ?, updated_at = ?
                WHERE paper_id = ? AND page = ?
                """,
                (provider["id"], provider["model"], _now(), paper_id, page_num),
            )
        return "skipped_empty", 0

    provider_cfg = {**provider, "max_tokens": max(int(provider.get("max_tokens") or 4096), 4096)}
    settings = get_all_settings()
    glossary = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM glossary WHERE paper_id = '' OR paper_id = ? ORDER BY LENGTH(source_term) DESC",
            (paper_id,),
        ).fetchall()
    ]

    actual_mode = "split_only" if mode == "split_only" else "split_and_translate"
    prev_context, next_context = get_adjacent_page_context(conn, paper_id, page_num)
    system_prompt, user_prompt = build_page_split_translate_prompt(
        paper_title=paper_title or "",
        page_num=page_num,
        blocks_text=blocks_text,
        mode=actual_mode,
        target_lang=settings.get("target_lang", "zh-CN"),
        prompt_preset=settings.get("prompt_preset", "academic_accurate"),
        custom_prompt=settings.get("custom_prompt", ""),
        glossary_items=glossary,
        skip_references=skip_references,
        prev_context=prev_context,
        next_context=next_context,
    )

    old_rows = conn.execute(
        "SELECT text_hash, note, is_bookmarked FROM paragraphs WHERE paper_id = ? AND page = ?",
        (paper_id, page_num),
    ).fetchall()
    preserved: Dict[str, Dict[str, Any]] = {}
    for r in old_rows:
        if (r["note"] or "").strip() or r["is_bookmarked"]:
            preserved[r["text_hash"]] = {
                "note": r["note"] or "",
                "is_bookmarked": int(r["is_bookmarked"] or 0),
            }

    extractor = IncrementalJsonObjectExtractor()
    emitted: List[Dict[str, Any]] = []
    raw_acc = ""

    def _append_items(items: List[Dict[str, str]]) -> None:
        for item in items:
            th = hash_text(item["source"])
            pres = preserved.get(th, {"note": "", "is_bookmarked": 0})
            now = _now()
            emitted.append(
                {
                    "id": str(uuid.uuid4()),
                    "paper_id": paper_id,
                    "page": page_num,
                    "idx": len(emitted),
                    "kind": item["kind"],
                    "source_text": item["source"],
                    "translated_text": item["translation"] if actual_mode == "split_and_translate" else "",
                    "text_hash": th,
                    "provider_id": provider["id"],
                    "model": provider["model"],
                    "note": pres["note"],
                    "is_bookmarked": pres["is_bookmarked"],
                    "created_at": now,
                    "updated_at": now,
                }
            )

    if cancel_event.is_set():
        raise asyncio.CancelledError()

    if is_mt_protocol(provider["protocol"]):
        mt_items = split_blocks_into_paragraphs(
            blocks,
            pg["raw_text"] or "",
            skip_references=skip_references,
        )
        target_lang = settings.get("target_lang", "zh-CN")
        for item in mt_items:
            if cancel_event.is_set():
                raise asyncio.CancelledError()
            translated = ""
            if actual_mode == "split_and_translate" and item["kind"] != "metadata" and not (
                skip_references and item["kind"] == "reference"
            ):
                translated = await translate_with_mt(
                    provider,
                    item["source"],
                    target_lang=target_lang,
                    glossary_items=glossary,
                )
            th = hash_text(item["source"])
            pres = preserved.get(th, {"note": "", "is_bookmarked": 0})
            now = _now()
            emitted.append(
                {
                    "id": str(uuid.uuid4()),
                    "paper_id": paper_id,
                    "page": page_num,
                    "idx": len(emitted),
                    "kind": item["kind"],
                    "source_text": item["source"],
                    "translated_text": translated,
                    "text_hash": th,
                    "provider_id": provider["id"],
                    "model": provider["model"],
                    "note": pres["note"],
                    "is_bookmarked": pres["is_bookmarked"],
                    "created_at": now,
                    "updated_at": now,
                }
            )
        if not emitted:
            raise RuntimeError(f"第 {page_num} 页未提取到可翻译的文本段落")
    else:
        async for delta in stream_completion(provider_cfg, system_prompt, user_prompt):
            if cancel_event.is_set():
                raise asyncio.CancelledError()
            raw_acc += delta
            _append_items(extractor.feed(delta))

        if cancel_event.is_set():
            raise asyncio.CancelledError()

        _append_items(extractor.feed("\n"))

        if extractor.has_unclosed_object():
            raise RuntimeError(f"第 {page_num} 页 AI 输出末尾被截断，已保留原有页面内容")
        if not emitted:
            snippet = raw_acc.strip().replace("\n", " ")[:180]
            raise RuntimeError(f"第 {page_num} 页 AI 未返回有效 JSON Lines 段落: {snippet}")

    now = _now()
    with db_tx() as wconn:
        wconn.execute(
            "DELETE FROM paragraphs WHERE paper_id = ? AND page = ?",
            (paper_id, page_num),
        )
        for rec in emitted:
            wconn.execute(
                """
                INSERT INTO paragraphs
                  (id, paper_id, page, idx, kind, source_text, translated_text, text_hash,
                   provider_id, model, note, is_bookmarked, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    rec["id"],
                    rec["paper_id"],
                    rec["page"],
                    rec["idx"],
                    rec["kind"],
                    rec["source_text"],
                    rec["translated_text"],
                    rec["text_hash"],
                    rec["provider_id"],
                    rec["model"],
                    rec["note"],
                    rec["is_bookmarked"],
                    rec["created_at"],
                    rec["updated_at"],
                ),
            )
        wconn.execute(
            """
            UPDATE paper_pages
            SET ai_processed = 1, ai_provider_id = ?, ai_model = ?, updated_at = ?
            WHERE paper_id = ? AND page = ?
            """,
            (provider["id"], provider["model"], now, paper_id, page_num),
        )

    return "ok", len(emitted)


class BackgroundJobManager:
    """Single-process async job manager for persistent full-paper AI translation jobs."""

    def __init__(self) -> None:
        self._tasks: Dict[str, asyncio.Task] = {}
        self._cancel_events: Dict[str, asyncio.Event] = {}

    def _row_to_dict(self, row: Any) -> Optional[Dict[str, Any]]:
        if not row:
            return None
        return dict(row)

    def get_latest_job(self, paper_id: str) -> Optional[Dict[str, Any]]:
        row = get_connection().execute(
            "SELECT * FROM translation_jobs WHERE paper_id = ? ORDER BY created_at DESC LIMIT 1",
            (paper_id,),
        ).fetchone()
        return self._row_to_dict(row)

    def list_active_jobs(self) -> List[Dict[str, Any]]:
        rows = get_connection().execute(
            """
            SELECT j.*, p.title AS paper_title
            FROM translation_jobs j
            LEFT JOIN papers p ON p.id = j.paper_id
            WHERE j.status = 'running'
            ORDER BY j.created_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]

    def _is_paper_running(self, paper_id: str) -> bool:
        task = self._tasks.get(paper_id)
        return task is not None and not task.done()

    def start_job(
        self,
        paper_id: str,
        provider: Dict[str, Any],
        mode: str = "split_and_translate",
        skip_existing: bool = True,
        skip_references: bool = True,
    ) -> Dict[str, Any]:
        if self._is_paper_running(paper_id):
            existing = self.get_latest_job(paper_id)
            return {"already_running": True, "already_complete": False, "job": existing}

        conn = get_connection()
        paper = conn.execute("SELECT id, title, has_pdf FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise ValueError("论文不存在")
        if not paper["has_pdf"]:
            raise ValueError("该文献尚未关联 PDF 文件")

        if skip_existing:
            page_rows = conn.execute(
                "SELECT page FROM paper_pages WHERE paper_id = ? AND ai_processed = 0 ORDER BY page ASC",
                (paper_id,),
            ).fetchall()
        else:
            page_rows = conn.execute(
                "SELECT page FROM paper_pages WHERE paper_id = ? ORDER BY page ASC",
                (paper_id,),
            ).fetchall()

        target_pages = [int(r["page"]) for r in page_rows]
        if not target_pages:
            return {"already_running": False, "already_complete": True, "job": self.get_latest_job(paper_id)}

        job_id = str(uuid.uuid4())
        now = _now()
        actual_mode = "split_only" if mode == "split_only" else "split_and_translate"

        with db_tx() as wconn:
            wconn.execute(
                """
                INSERT INTO translation_jobs
                  (id, paper_id, status, mode, provider_id, model, skip_existing, skip_references,
                   total_pages, completed_pages, failed_pages, current_page, message, error,
                   created_at, updated_at, finished_at)
                VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, '', ?, ?, NULL)
                """,
                (
                    job_id,
                    paper_id,
                    actual_mode,
                    provider["id"],
                    provider["model"],
                    1 if skip_existing else 0,
                    1 if skip_references else 0,
                    len(target_pages),
                    target_pages[0],
                    f"准备处理 {len(target_pages)} 页（退出页面仍会继续）...",
                    now,
                    now,
                ),
            )

        cancel_event = asyncio.Event()
        self._cancel_events[paper_id] = cancel_event
        task = asyncio.create_task(
            self._run_job(
                job_id=job_id,
                paper_id=paper_id,
                paper_title=paper["title"] or "",
                target_pages=target_pages,
                provider=provider,
                mode=actual_mode,
                skip_references=skip_references,
                cancel_event=cancel_event,
            )
        )
        self._tasks[paper_id] = task

        return {"already_running": False, "already_complete": False, "job": self.get_latest_job(paper_id)}

    def _update_job(self, job_id: str, **fields: Any) -> None:
        if not fields:
            return
        fields["updated_at"] = _now()
        cols = ", ".join(f"{k} = ?" for k in fields.keys())
        vals = list(fields.values()) + [job_id]
        with db_tx() as wconn:
            wconn.execute(f"UPDATE translation_jobs SET {cols} WHERE id = ?", vals)

    async def _run_job(
        self,
        job_id: str,
        paper_id: str,
        paper_title: str,
        target_pages: List[int],
        provider: Dict[str, Any],
        mode: str,
        skip_references: bool,
        cancel_event: asyncio.Event,
    ) -> None:
        total = len(target_pages)
        completed = 0
        failed = 0
        consecutive_errors = 0
        last_error = ""

        try:
            for page_num in target_pages:
                if cancel_event.is_set():
                    raise asyncio.CancelledError()

                self._update_job(
                    job_id,
                    current_page=page_num,
                    completed_pages=completed,
                    failed_pages=failed,
                    message=f"正在处理第 {page_num} 页（已完成 {completed}/{total} 页）",
                )

                try:
                    await process_single_page_background(
                        paper_id=paper_id,
                        paper_title=paper_title,
                        page_num=page_num,
                        provider=provider,
                        mode=mode,
                        skip_references=skip_references,
                        cancel_event=cancel_event,
                    )
                    completed += 1
                    consecutive_errors = 0
                    self._update_job(
                        job_id,
                        completed_pages=completed,
                        failed_pages=failed,
                        message=f"已完成 {completed}/{total} 页",
                    )
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    failed += 1
                    consecutive_errors += 1
                    last_error = str(exc)[:400]
                    self._update_job(
                        job_id,
                        completed_pages=completed,
                        failed_pages=failed,
                        error=last_error,
                        message=f"第 {page_num} 页失败（已成功 {completed}/{total}，失败 {failed}）",
                    )
                    if consecutive_errors >= 3:
                        self._update_job(
                            job_id,
                            status="failed",
                            finished_at=_now(),
                            error=last_error,
                            message=f"连续失败 3 页已自动停止（成功 {completed}/{total} 页）",
                        )
                        return

            final_status = "failed" if (completed == 0 and failed > 0) else "completed"
            final_msg = (
                f"整篇处理完成（成功 {completed}/{total} 页" + (f"，失败 {failed} 页）" if failed else "）")
                if final_status == "completed"
                else f"任务失败（0/{total} 页成功）"
            )
            self._update_job(
                job_id,
                status=final_status,
                completed_pages=completed,
                failed_pages=failed,
                message=final_msg,
                finished_at=_now(),
            )
        except asyncio.CancelledError:
            self._update_job(
                job_id,
                status="cancelled",
                completed_pages=completed,
                failed_pages=failed,
                message=f"已手动终止（已完成 {completed}/{total} 页）",
                finished_at=_now(),
            )
        finally:
            if self._tasks.get(paper_id) is asyncio.current_task():
                self._tasks.pop(paper_id, None)
            if self._cancel_events.get(paper_id) is cancel_event:
                self._cancel_events.pop(paper_id, None)

    def cancel_job(self, paper_id: str) -> Optional[Dict[str, Any]]:
        ev = self._cancel_events.get(paper_id)
        if ev is not None:
            ev.set()
        task = self._tasks.get(paper_id)
        if task is not None and not task.done():
            task.cancel()

        now = _now()
        with db_tx() as wconn:
            wconn.execute(
                """
                UPDATE translation_jobs
                SET status = 'cancelled',
                    message = '已手动终止（已完成 ' || completed_pages || '/' || total_pages || ' 页）',
                    updated_at = ?,
                    finished_at = ?
                WHERE paper_id = ? AND status = 'running'
                """,
                (now, now, paper_id),
            )
        return self.get_latest_job(paper_id)


job_manager = BackgroundJobManager()
