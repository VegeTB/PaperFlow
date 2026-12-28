import json
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..auth import require_auth
from ..db import db_tx, get_all_settings, get_connection
from ..services.ai_protocols import complete_once, format_request_error, stream_completion
from ..services.ai_splitter import (
    PROMPT_PRESETS,
    IncrementalJsonObjectExtractor,
    build_explain_prompt,
    build_page_split_translate_prompt,
    build_single_paragraph_translate_prompt,
    find_cross_page_candidates,
    get_adjacent_page_context,
    join_cross_page_text,
)
from ..services.job_manager import job_manager
from ..services.mt_translators import (
    AI_PROTOCOLS,
    is_mt_protocol,
    split_blocks_into_paragraphs,
    translate_with_mt,
)
from ..services.pdf_extractor import (
    extract_boundary_snippet,
    format_blocks_for_ai,
    hash_text,
)

router = APIRouter(prefix="/api", tags=["translate"], dependencies=[Depends(require_auth)])


def _sse(payload: Dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_provider(provider_id: Optional[str], require_ai: bool = False) -> Optional[Dict[str, Any]]:
    conn = get_connection()
    if provider_id and provider_id.strip():
        row = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id.strip(),)).fetchone()
        if row:
            cfg = dict(row)
            if require_ai and is_mt_protocol(cfg["protocol"]):
                raise HTTPException(
                    status_code=400,
                    detail="此功能需要 AI 大模型接口，当前选择的是非 AI 传统翻译引擎",
                )
            return cfg
    if require_ai:
        placeholders = ",".join("?" for _ in AI_PROTOCOLS)
        row = conn.execute(
            f"SELECT * FROM providers WHERE protocol IN ({placeholders}) ORDER BY is_default DESC, created_at ASC LIMIT 1",
            tuple(AI_PROTOCOLS),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT * FROM providers ORDER BY is_default DESC, created_at ASC LIMIT 1"
        ).fetchone()
    return dict(row) if row else None


class PageSplitTranslateBody(BaseModel):
    providerId: Optional[str] = None
    mode: str = "split_and_translate"  # 'split_and_translate' | 'split_only'
    skipReferences: bool = True


@router.post("/papers/{paper_id}/pages/{page_num}/ai-split-translate")
async def ai_split_translate_page(
    paper_id: str,
    page_num: int,
    body: PageSplitTranslateBody,
    request: Request,
):
    """User-triggered SSE endpoint: AI splits a PDF page into clean reading-order paragraphs and 1:1 translations."""
    conn = get_connection()
    paper = conn.execute("SELECT id, title FROM papers WHERE id = ?", (paper_id,)).fetchone()
    pg = conn.execute(
        "SELECT page, raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
        (paper_id, page_num),
    ).fetchone()
    if not paper or not pg:
        raise HTTPException(status_code=404, detail="论文或页面不存在")

    provider = _resolve_provider(body.providerId)
    if not provider:
        raise HTTPException(status_code=400, detail="请先在设置中添加并配置至少一个 AI 模型接口")

    # Ensure generous max_tokens for full-page JSONLines output
    provider_cfg = {**provider, "max_tokens": max(int(provider.get("max_tokens") or 4096), 4096)}
    settings = get_all_settings()
    glossary = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM glossary WHERE paper_id = '' OR paper_id = ? ORDER BY LENGTH(source_term) DESC",
            (paper_id,),
        ).fetchall()
    ]

    try:
        blocks = json.loads(pg["blocks_json"] or "[]")
        blocks_text = format_blocks_for_ai(blocks) if blocks else pg["raw_text"]
    except Exception:
        blocks_text = pg["raw_text"]

    if not (blocks_text or "").strip():
        raise HTTPException(status_code=400, detail="本页无可用文本（可能是纯图片或扫描页）")

    mode = "split_only" if body.mode == "split_only" else "split_and_translate"
    prev_context, next_context = get_adjacent_page_context(conn, paper_id, page_num)
    system_prompt, user_prompt = build_page_split_translate_prompt(
        paper_title=paper["title"] or "",
        page_num=page_num,
        blocks_text=blocks_text,
        mode=mode,
        target_lang=settings.get("target_lang", "zh-CN"),
        prompt_preset=settings.get("prompt_preset", "academic_accurate"),
        custom_prompt=settings.get("custom_prompt", ""),
        glossary_items=glossary,
        skip_references=body.skipReferences,
        prev_context=prev_context,
        next_context=next_context,
    )

    async def event_gen():
        use_mt = is_mt_protocol(provider["protocol"])
        yield _sse(
            {
                "type": "status",
                "message": (
                    f"正在按版面拆分并使用 {provider['name']} 翻译本页..."
                    if use_mt and mode == "split_and_translate"
                    else f"正在按版面拆分本页段落..."
                    if use_mt
                    else "正在由 AI 智能拆分并翻译本页..."
                    if mode == "split_and_translate"
                    else "正在由 AI 智能拆分本页段落..."
                ),
                "providerName": provider["name"],
                "model": provider["model"],
            }
        )

        # Preserve existing notes/bookmarks for identical source text_hash on re-run
        old_rows = get_connection().execute(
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

        try:
            if use_mt:
                mt_items = split_blocks_into_paragraphs(
                    blocks,
                    pg["raw_text"] or "",
                    skip_references=body.skipReferences,
                )
                target_lang = settings.get("target_lang", "zh-CN")
                for item in mt_items:
                    if await request.is_disconnected():
                        return
                    translated = ""
                    if mode == "split_and_translate" and item["kind"] != "metadata" and not (
                        body.skipReferences and item["kind"] == "reference"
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
                    rec = {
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
                    emitted.append(rec)
                    yield _sse({"type": "paragraph", "paragraph": rec})
                if not emitted:
                    yield _sse({"type": "error", "error": "本页未提取到可翻译的文本段落。"})
                    return
            else:
                async for delta in stream_completion(provider_cfg, system_prompt, user_prompt):
                    if await request.is_disconnected():
                        return
                    raw_acc += delta
                    items = extractor.feed(delta)
                    for item in items:
                        th = hash_text(item["source"])
                        pres = preserved.get(th, {"note": "", "is_bookmarked": 0})
                        now = _now()
                        rec = {
                            "id": str(uuid.uuid4()),
                            "paper_id": paper_id,
                            "page": page_num,
                            "idx": len(emitted),
                            "kind": item["kind"],
                            "source_text": item["source"],
                            "translated_text": item["translation"] if mode == "split_and_translate" else "",
                            "text_hash": th,
                            "provider_id": provider["id"],
                            "model": provider["model"],
                            "note": pres["note"],
                            "is_bookmarked": pres["is_bookmarked"],
                            "created_at": now,
                            "updated_at": now,
                        }
                        emitted.append(rec)
                        yield _sse({"type": "paragraph", "paragraph": rec})

                # Flush any trailing complete object once
                for item in extractor.feed("\n"):
                    th = hash_text(item["source"])
                    pres = preserved.get(th, {"note": "", "is_bookmarked": 0})
                    now = _now()
                    rec = {
                        "id": str(uuid.uuid4()),
                        "paper_id": paper_id,
                        "page": page_num,
                        "idx": len(emitted),
                        "kind": item["kind"],
                        "source_text": item["source"],
                        "translated_text": item["translation"] if mode == "split_and_translate" else "",
                        "text_hash": th,
                        "provider_id": provider["id"],
                        "model": provider["model"],
                        "note": pres["note"],
                        "is_bookmarked": pres["is_bookmarked"],
                        "created_at": now,
                        "updated_at": now,
                    }
                    emitted.append(rec)
                    yield _sse({"type": "paragraph", "paragraph": rec})

                if extractor.has_unclosed_object():
                    yield _sse({"type": "error", "error": "AI 输出末尾被截断，已保留原有页面内容。请提高模型输出上限后重试。"})
                    return

                if not emitted:
                    snippet = raw_acc.strip().replace("\n", " ")[:220]
                    yield _sse(
                        {
                            "type": "error",
                            "error": f"AI 未返回有效的 JSON Lines 段落，请尝试换用指令遵循更强的模型。片段: {snippet}",
                        }
                    )
                    return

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

            yield _sse(
                {
                    "type": "done",
                    "count": len(emitted),
                    "mode": mode,
                    "providerId": provider["id"],
                    "model": provider["model"],
                }
            )
        except Exception as exc:
            yield _sse({"type": "error", "error": format_request_error(exc)})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


class SingleTranslateBody(BaseModel):
    paperId: str
    paragraphId: str
    providerId: Optional[str] = None


@router.post("/translate/paragraph")
async def translate_single_paragraph(body: SingleTranslateBody):
    conn = get_connection()
    paper = conn.execute("SELECT id, title FROM papers WHERE id = ?", (body.paperId,)).fetchone()
    para = conn.execute(
        "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
        (body.paragraphId, body.paperId),
    ).fetchone()
    if not paper or not para:
        raise HTTPException(status_code=404, detail="论文或段落不存在")

    provider = _resolve_provider(body.providerId)
    if not provider:
        raise HTTPException(status_code=400, detail="请先配置翻译或 AI 模型接口")

    prev_text = ""
    prev_translated = ""
    if para["idx"] > 0:
        prev_para = conn.execute(
            "SELECT source_text, translated_text FROM paragraphs WHERE paper_id = ? AND page = ? AND idx = ?",
            (body.paperId, para["page"], para["idx"] - 1),
        ).fetchone()
        if prev_para:
            prev_text = prev_para["source_text"] or ""
            prev_translated = prev_para["translated_text"] or ""
    elif para["page"] > 1:
        prev_para = conn.execute(
            "SELECT source_text, translated_text FROM paragraphs WHERE paper_id = ? AND page = ? AND kind != 'reference' ORDER BY idx DESC LIMIT 1",
            (body.paperId, para["page"] - 1),
        ).fetchone()
        if prev_para:
            prev_text = prev_para["source_text"] or ""
            prev_translated = prev_para["translated_text"] or ""
        else:
            prev_pg = conn.execute(
                "SELECT raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
                (body.paperId, para["page"] - 1),
            ).fetchone()
            if prev_pg:
                prev_text = extract_boundary_snippet(
                    prev_pg["blocks_json"] or "[]",
                    prev_pg["raw_text"] or "",
                    side="tail",
                    max_chars=360,
                )

    next_text = ""
    last_idx_row = conn.execute(
        "SELECT MAX(idx) AS max_idx FROM paragraphs WHERE paper_id = ? AND page = ?",
        (body.paperId, para["page"]),
    ).fetchone()
    is_last_on_page = last_idx_row and int(para["idx"]) == int(last_idx_row["max_idx"] or 0)
    src_stripped = (para["source_text"] or "").rstrip()
    if is_last_on_page and src_stripped and src_stripped[-1] not in ".!?。！？:\"'”’)]":
        next_para = conn.execute(
            "SELECT source_text FROM paragraphs WHERE paper_id = ? AND page = ? AND kind != 'reference' ORDER BY idx ASC LIMIT 1",
            (body.paperId, para["page"] + 1),
        ).fetchone()
        if next_para:
            next_text = next_para["source_text"] or ""
        else:
            next_pg = conn.execute(
                "SELECT raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
                (body.paperId, para["page"] + 1),
            ).fetchone()
            if next_pg:
                next_text = extract_boundary_snippet(
                    next_pg["blocks_json"] or "[]",
                    next_pg["raw_text"] or "",
                    side="head",
                    max_chars=360,
                )

    settings = get_all_settings()
    glossary = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM glossary WHERE paper_id = '' OR paper_id = ? ORDER BY LENGTH(source_term) DESC",
            (body.paperId,),
        ).fetchall()
    ]

    system_prompt, user_prompt = build_single_paragraph_translate_prompt(
        source_text=para["source_text"],
        paper_title=paper["title"] or "",
        prev_text=prev_text,
        prev_translated=prev_translated,
        next_text=next_text,
        target_lang=settings.get("target_lang", "zh-CN"),
        prompt_preset=settings.get("prompt_preset", "academic_accurate"),
        custom_prompt=settings.get("custom_prompt", ""),
        glossary_items=glossary,
    )

    async def event_gen():
        full = ""
        try:
            if is_mt_protocol(provider["protocol"]):
                translated = await translate_with_mt(
                    provider,
                    para["source_text"],
                    target_lang=settings.get("target_lang", "zh-CN"),
                    glossary_items=glossary,
                )
                full = translated
                if translated:
                    yield _sse({"type": "delta", "delta": translated})
            else:
                async for delta in stream_completion(provider, system_prompt, user_prompt):
                    full += delta
                    yield _sse({"type": "delta", "delta": delta})
            trimmed = full.strip()
            if trimmed:
                with db_tx() as wconn:
                    wconn.execute(
                        "UPDATE paragraphs SET translated_text=?, provider_id=?, model=?, updated_at=? WHERE id=?",
                        (trimmed, provider["id"], provider["model"], _now(), para["id"]),
                    )
            yield _sse(
                {
                    "type": "done",
                    "text": trimmed,
                    "providerId": provider["id"],
                    "model": provider["model"],
                }
            )
        except Exception as exc:
            yield _sse({"type": "error", "error": format_request_error(exc)})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/translate/explain")
async def explain_paragraph(body: SingleTranslateBody):
    conn = get_connection()
    paper = conn.execute("SELECT title FROM papers WHERE id = ?", (body.paperId,)).fetchone()
    para = conn.execute(
        "SELECT source_text FROM paragraphs WHERE id = ? AND paper_id = ?",
        (body.paragraphId, body.paperId),
    ).fetchone()
    if not para:
        raise HTTPException(status_code=404, detail="段落不存在")
    provider = _resolve_provider(body.providerId, require_ai=True)
    if not provider:
        raise HTTPException(status_code=400, detail="请先配置至少一个 AI 大模型接口")

    system_prompt, user_prompt = build_explain_prompt(
        source_text=para["source_text"],
        paper_title=paper["title"] if paper else "",
    )

    async def event_gen():
        full = ""
        try:
            async for delta in stream_completion(provider, system_prompt, user_prompt):
                full += delta
                yield _sse({"type": "delta", "delta": delta})
            yield _sse({"type": "done", "text": full.strip()})
        except Exception as exc:
            yield _sse({"type": "error", "error": format_request_error(exc)})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/settings")
def get_settings():
    return {**get_all_settings(), "presets": PROMPT_PRESETS}


class SettingsBody(BaseModel):
    target_lang: Optional[str] = None
    prompt_preset: Optional[str] = None
    custom_prompt: Optional[str] = None


@router.put("/settings")
def save_settings(body: SettingsBody):
    for key in ("target_lang", "prompt_preset", "custom_prompt"):
        val = getattr(body, key)
        if val is not None:
            with db_tx() as conn:
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (key, val),
                )
    return {**get_all_settings(), "presets": PROMPT_PRESETS}


@router.get("/glossary")
def list_glossary(paperId: str = Query(default="")):
    conn = get_connection()
    if paperId.strip():
        rows = conn.execute(
            "SELECT * FROM glossary WHERE paper_id = '' OR paper_id = ? ORDER BY created_at DESC",
            (paperId.strip(),),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM glossary ORDER BY paper_id ASC, created_at DESC"
        ).fetchall()
    return [dict(r) for r in rows]


class GlossaryCreate(BaseModel):
    source_term: str
    target_term: str
    paper_id: Optional[str] = ""


@router.post("/glossary", status_code=201)
def add_glossary(body: GlossaryCreate):
    src = body.source_term.strip()
    tgt = body.target_term.strip()
    if not src or not tgt:
        raise HTTPException(status_code=400, detail="请填写原文术语与目标译法")
    gid = str(uuid.uuid4())
    now = _now()
    pid = (body.paper_id or "").strip()
    with db_tx() as conn:
        conn.execute(
            "INSERT INTO glossary (id, paper_id, source_term, target_term, created_at) VALUES (?, ?, ?, ?, ?)",
            (gid, pid, src, tgt, now),
        )
    return {"id": gid, "paper_id": pid, "source_term": src, "target_term": tgt, "created_at": now}


@router.delete("/glossary/{glossary_id}")
def delete_glossary(glossary_id: str):
    with db_tx() as conn:
        conn.execute("DELETE FROM glossary WHERE id = ?", (glossary_id,))
    return {"ok": True}


class FullTranslateJobBody(BaseModel):
    providerId: Optional[str] = None
    mode: str = "split_and_translate"
    skipExisting: bool = True
    skipReferences: bool = True


@router.post("/papers/{paper_id}/jobs/full-translate")
async def start_full_translate_job(paper_id: str, body: FullTranslateJobBody):
    provider = _resolve_provider(body.providerId)
    if not provider:
        raise HTTPException(status_code=400, detail="请先在设置中添加并配置至少一个 AI 模型接口")
    try:
        return job_manager.start_job(
            paper_id=paper_id,
            provider=provider,
            mode=body.mode,
            skip_existing=body.skipExisting,
            skip_references=body.skipReferences,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/papers/{paper_id}/jobs/latest")
def get_latest_paper_job(paper_id: str):
    return {"job": job_manager.get_latest_job(paper_id)}


@router.post("/papers/{paper_id}/jobs/cancel")
def cancel_paper_job(paper_id: str):
    job = job_manager.cancel_job(paper_id)
    return {"ok": True, "job": job}


@router.get("/jobs/active")
def list_active_jobs():
    return job_manager.list_active_jobs()


class MergeCrossPageBody(BaseModel):
    firstParagraphId: str
    secondParagraphId: str
    providerId: Optional[str] = None
    retranslate: bool = True


class FixAllCrossPageBody(BaseModel):
    providerId: Optional[str] = None
    retranslate: bool = True


async def _merge_cross_page_pair(
    paper_id: str,
    paper_title: str,
    first: Any,
    second: Any,
    provider_id_override: Optional[str] = None,
    retranslate: bool = True,
) -> Dict[str, Any]:
    conn = get_connection()
    merged_source = join_cross_page_text(first["source_text"] or "", second["source_text"] or "")
    merged_hash = hash_text(merged_source)
    notes = [n.strip() for n in (first["note"] or "", second["note"] or "") if n.strip()]
    merged_note = "\n".join(notes)
    merged_bookmarked = max(int(first["is_bookmarked"] or 0), int(second["is_bookmarked"] or 0))
    merged_trans = "\n".join(
        t.strip() for t in (first["translated_text"] or "", second["translated_text"] or "") if t.strip()
    )
    provider_id = first["provider_id"] or ""
    model = first["model"] or ""

    if retranslate:
        provider = _resolve_provider(provider_id_override)
        if provider:
            prev_para = conn.execute(
                "SELECT source_text, translated_text FROM paragraphs WHERE paper_id = ? AND page = ? AND idx = ?",
                (paper_id, first["page"], int(first["idx"]) - 1),
            ).fetchone()
            settings = get_all_settings()
            glossary = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM glossary WHERE paper_id = '' OR paper_id = ? ORDER BY LENGTH(source_term) DESC",
                    (paper_id,),
                ).fetchall()
            ]
            system_prompt, user_prompt = build_single_paragraph_translate_prompt(
                source_text=merged_source,
                paper_title=paper_title or "",
                prev_text=prev_para["source_text"] if prev_para else "",
                prev_translated=prev_para["translated_text"] if prev_para else "",
                target_lang=settings.get("target_lang", "zh-CN"),
                prompt_preset=settings.get("prompt_preset", "academic_accurate"),
                custom_prompt=settings.get("custom_prompt", ""),
                glossary_items=glossary,
            )
            if is_mt_protocol(provider["protocol"]):
                translated = (
                    await translate_with_mt(
                        provider,
                        merged_source,
                        target_lang=settings.get("target_lang", "zh-CN"),
                        glossary_items=glossary,
                        timeout_sec=45.0,
                    )
                ).strip()
            else:
                translated = (await complete_once(provider, system_prompt, user_prompt, timeout_sec=60.0)).strip()
            if translated:
                merged_trans = translated
                provider_id = provider["id"]
                model = provider["model"]

    now = _now()
    with db_tx() as wconn:
        wconn.execute(
            """
            UPDATE paragraphs
            SET source_text = ?, translated_text = ?, text_hash = ?,
                note = ?, is_bookmarked = ?, provider_id = ?, model = ?, updated_at = ?
            WHERE id = ? AND paper_id = ?
            """,
            (
                merged_source,
                merged_trans,
                merged_hash,
                merged_note,
                merged_bookmarked,
                provider_id,
                model,
                now,
                first["id"],
                paper_id,
            ),
        )
        wconn.execute(
            "DELETE FROM paragraphs WHERE id = ? AND paper_id = ?",
            (second["id"], paper_id),
        )
        remaining = wconn.execute(
            "SELECT id FROM paragraphs WHERE paper_id = ? AND page = ? ORDER BY idx ASC",
            (paper_id, second["page"]),
        ).fetchall()
        for new_idx, r in enumerate(remaining):
            wconn.execute(
                "UPDATE paragraphs SET idx = ? WHERE id = ?",
                (new_idx, r["id"]),
            )

    updated = conn.execute("SELECT * FROM paragraphs WHERE id = ?", (first["id"],)).fetchone()
    return {"merged": dict(updated), "deletedId": second["id"]}


@router.get("/papers/{paper_id}/paragraphs/cross-page-candidates")
def get_cross_page_candidates(paper_id: str):
    conn = get_connection()
    paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper:
        raise HTTPException(status_code=404, detail="文献不存在")
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, page, idx, kind, source_text FROM paragraphs WHERE paper_id = ? ORDER BY page ASC, idx ASC",
            (paper_id,),
        ).fetchall()
    ]
    candidates = find_cross_page_candidates(rows)
    return {
        "count": len(candidates),
        "candidates": [
            {
                "firstPage": int(first["page"]),
                "secondPage": int(second["page"]),
                "firstParagraphId": first["id"],
                "secondParagraphId": second["id"],
                "firstTail": (first["source_text"] or "").strip()[-80:],
                "secondHead": (second["source_text"] or "").strip()[:80],
            }
            for first, second in candidates
        ],
    }


@router.post("/papers/{paper_id}/paragraphs/fix-all-cross-page")
async def fix_all_cross_page_paragraphs(paper_id: str, body: FixAllCrossPageBody):
    conn = get_connection()
    paper = conn.execute("SELECT id, title FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper:
        raise HTTPException(status_code=404, detail="文献不存在")
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM paragraphs WHERE paper_id = ? ORDER BY page ASC, idx ASC",
            (paper_id,),
        ).fetchall()
    ]
    candidates = find_cross_page_candidates(rows)
    if not candidates:
        return {"fixed": 0, "failed": 0, "total": 0, "errors": []}

    fixed = 0
    errors: List[str] = []
    # Descending page order ensures 3+ page chains fold cleanly into the earliest page
    for first_cand, second_cand in reversed(candidates):
        first = conn.execute(
            "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
            (first_cand["id"], paper_id),
        ).fetchone()
        second = conn.execute(
            "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
            (second_cand["id"], paper_id),
        ).fetchone()
        if not first or not second:
            continue
        if int(second["page"]) != int(first["page"]) + 1:
            continue
        try:
            await _merge_cross_page_pair(
                paper_id=paper_id,
                paper_title=paper["title"] or "",
                first=first,
                second=second,
                provider_id_override=body.providerId,
                retranslate=body.retranslate,
            )
            fixed += 1
        except Exception as exc:
            errors.append(f"P{first['page']}→P{second['page']}: {exc}")

    return {"fixed": fixed, "failed": len(errors), "total": len(candidates), "errors": errors}


@router.post("/papers/{paper_id}/paragraphs/merge-cross-page")
async def merge_cross_page_paragraphs(paper_id: str, body: MergeCrossPageBody):
    if body.firstParagraphId == body.secondParagraphId:
        raise HTTPException(status_code=400, detail="不能合并同一段落")

    conn = get_connection()
    paper = conn.execute("SELECT id, title FROM papers WHERE id = ?", (paper_id,)).fetchone()
    first = conn.execute(
        "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
        (body.firstParagraphId, paper_id),
    ).fetchone()
    second = conn.execute(
        "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
        (body.secondParagraphId, paper_id),
    ).fetchone()
    if not paper or not first or not second:
        raise HTTPException(status_code=404, detail="待合并的段落不存在")
    if int(second["page"]) != int(first["page"]) + 1:
        raise HTTPException(status_code=400, detail="仅支持合并相邻跨页的两个段落")

    try:
        return await _merge_cross_page_pair(
            paper_id=paper_id,
            paper_title=paper["title"] or "",
            first=first,
            second=second,
            provider_id_override=body.providerId,
            retranslate=body.retranslate,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"合并重译失败（未改动原段落）: {exc}")
