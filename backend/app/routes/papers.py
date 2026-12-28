import json
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel

from ..auth import require_auth
from ..config import NOTE_IMAGES_DIR, PDF_DIR, ensure_dirs
from ..db import db_tx, get_connection
from ..services.ai_splitter import extract_metadata_with_ai
from ..services.mt_translators import AI_PROTOCOLS, is_mt_protocol
from ..services.doi_importer import (
    auto_fetch_oa_pdf_for_paper,
    download_pdf_bytes,
    extract_arxiv_id,
    fetch_arxiv_metadata,
    fetch_doi_metadata,
)
from ..services.job_manager import job_manager
from ..services.pdf_extractor import extract_pdf_pages
from ..services.ris_parser import normalize_doi, parse_ris_text

router = APIRouter(prefix="/api/papers", tags=["papers"], dependencies=[Depends(require_auth)])

MAX_UPLOAD_BYTES = 100 * 1024 * 1024


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _hydrate_paper(row: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_connection()
    pid = row["id"]
    folders = [
        dict(r)
        for r in conn.execute(
            """
            SELECT f.* FROM folders f
            INNER JOIN paper_folders pf ON pf.folder_id = f.id
            WHERE pf.paper_id = ?
            ORDER BY f.name ASC
            """,
            (pid,),
        ).fetchall()
    ]
    tags = [
        r["tag"]
        for r in conn.execute(
            "SELECT tag FROM paper_tags WHERE paper_id = ? ORDER BY tag ASC", (pid,)
        ).fetchall()
    ]
    pg_stats = conn.execute(
        """
        SELECT
          COUNT(*) AS total_pages,
          SUM(CASE WHEN ai_processed = 1 THEN 1 ELSE 0 END) AS ai_pages
        FROM paper_pages WHERE paper_id = ?
        """,
        (pid,),
    ).fetchone()
    para_stats = conn.execute(
        """
        SELECT
          COUNT(*) AS paragraph_count,
          SUM(CASE WHEN TRIM(COALESCE(translated_text, '')) != '' THEN 1 ELSE 0 END) AS translated_count
        FROM paragraphs WHERE paper_id = ?
        """,
        (pid,),
    ).fetchone()

    return {
        **row,
        "folders": folders,
        "tags": tags,
        "ai_pages_count": int(pg_stats["ai_pages"] or 0),
        "paragraph_count": int(para_stats["paragraph_count"] or 0),
        "translated_count": int(para_stats["translated_count"] or 0),
    }


def _store_pdf_and_pages(paper_id: str, pdf_bytes: bytes, filename: str) -> Dict[str, Any]:
    ensure_dirs()
    file_path = PDF_DIR / f"{paper_id}.pdf"
    temp_path = PDF_DIR / f".{paper_id}.{uuid.uuid4().hex}.tmp.pdf"
    try:
        temp_path.write_bytes(pdf_bytes)
        extracted = extract_pdf_pages(temp_path)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise
    now = _now()
    try:
        with db_tx() as conn:
            conn.execute("DELETE FROM paragraphs WHERE paper_id = ?", (paper_id,))
            conn.execute("DELETE FROM paper_pages WHERE paper_id = ?", (paper_id,))
            for pg in extracted["pages"]:
                conn.execute(
                    """
                    INSERT INTO paper_pages (paper_id, page, raw_text, blocks_json, ai_processed, ai_provider_id, ai_model, updated_at)
                    VALUES (?, ?, ?, ?, 0, '', '', ?)
                    """,
                    (paper_id, pg["page"], pg["raw_text"], pg["blocks_json"], now),
                )
            conn.execute(
                """
                UPDATE papers
                SET filename=?, file_path=?, file_size=?, has_pdf=1, page_count=?, is_scanned=?, updated_at=?
                WHERE id=?
                """,
                (
                    filename,
                    str(file_path),
                    len(pdf_bytes),
                    extracted["page_count"],
                    1 if extracted["is_scanned"] else 0,
                    now,
                    paper_id,
                ),
            )
            temp_path.replace(file_path)
    finally:
        temp_path.unlink(missing_ok=True)
    return extracted


def _create_paper_row(
    title: str,
    authors: str = "",
    year: str = "",
    venue: str = "",
    abstract: str = "",
    doi: str = "",
    arxiv_id: str = "",
    url: str = "",
    ref_type: str = "JOUR",
    tags: Optional[List[str]] = None,
    folder_id: Optional[str] = None,
) -> str:
    pid = str(uuid.uuid4())
    now = _now()
    with db_tx() as conn:
        conn.execute(
            """
            INSERT INTO papers
              (id, title, authors, year, venue, abstract, doi, arxiv_id, url, ref_type,
               filename, file_path, file_size, has_pdf, page_count, is_starred, read_status,
               is_scanned, notes, last_page, last_paragraph_id, created_at, updated_at, last_opened_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 0, 0, 0, 0, 'unread', 0, '', 1, '', ?, ?, NULL)
            """,
            (pid, title, authors, year, venue, abstract, doi, arxiv_id, url, ref_type, now, now),
        )
        if folder_id:
            conn.execute(
                "INSERT OR IGNORE INTO paper_folders (paper_id, folder_id) VALUES (?, ?)",
                (pid, folder_id),
            )
        for tag in tags or []:
            tt = tag.strip()
            if tt:
                conn.execute(
                    "INSERT OR IGNORE INTO paper_tags (paper_id, tag) VALUES (?, ?)",
                    (pid, tt),
                )
    return pid


@router.get("")
def list_papers(
    q: str = Query(default=""),
    folderId: str = Query(default=""),
    tag: str = Query(default=""),
    filter: str = Query(default="all"),
    sort: str = Query(default="updated"),
):
    where: List[str] = []
    params: List[Any] = []

    if filter == "starred":
        where.append("p.is_starred = 1")
    elif filter == "unread":
        where.append("p.read_status = 'unread'")
    elif filter == "reading":
        where.append("p.read_status = 'reading'")
    elif filter == "done":
        where.append("p.read_status = 'done'")
    elif filter == "no_pdf":
        where.append("p.has_pdf = 0")
    elif filter == "recent":
        where.append("p.last_opened_at IS NOT NULL")

    if folderId.strip():
        where.append(
            "EXISTS (SELECT 1 FROM paper_folders pf WHERE pf.paper_id = p.id AND pf.folder_id = ?)"
        )
        params.append(folderId.strip())

    if tag.strip():
        where.append("EXISTS (SELECT 1 FROM paper_tags pt WHERE pt.paper_id = p.id AND pt.tag = ?)")
        params.append(tag.strip())

    if q.strip():
        like = f"%{q.strip().lower()}%"
        where.append(
            "(LOWER(p.title) LIKE ? OR LOWER(p.authors) LIKE ? OR LOWER(p.venue) LIKE ? "
            "OR LOWER(p.abstract) LIKE ? OR LOWER(p.doi) LIKE ? OR LOWER(p.notes) LIKE ? "
            "OR LOWER(p.filename) LIKE ? OR EXISTS (SELECT 1 FROM paper_tags pt WHERE pt.paper_id = p.id AND LOWER(pt.tag) LIKE ?))"
        )
        params.extend([like] * 8)

    order_by = "p.updated_at DESC"
    if sort == "created":
        order_by = "p.created_at DESC"
    elif sort == "opened" or (filter == "recent" and sort == "updated"):
        order_by = "COALESCE(p.last_opened_at, p.created_at) DESC"
    elif sort == "year":
        order_by = "p.year DESC, p.updated_at DESC"
    elif sort == "title":
        order_by = "LOWER(p.title) ASC"

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    conn = get_connection()
    rows = conn.execute(f"SELECT p.* FROM papers p {where_sql} ORDER BY {order_by}", params).fetchall()
    return [_hydrate_paper(dict(r)) for r in rows]


@router.post("/upload", status_code=201)
async def upload_pdf(
    file: UploadFile = File(...),
    folderId: Optional[str] = Form(default=None),
):
    filename = file.filename or "paper.pdf"
    if not filename.lower().endswith(".pdf") and file.content_type != "application/pdf":
        raise HTTPException(status_code=400, detail="仅支持上传 PDF 文件")
    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="PDF 文件大小不能超过 100MB")
    if len(data) < 20 or not data.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="上传的文件不是有效的 PDF")

    fallback_title = re.sub(r"[_\-]+", " ", re.sub(r"\.pdf$", "", filename, flags=re.I)).strip() or "Untitled Paper"
    pid = _create_paper_row(title=fallback_title, folder_id=folderId.strip() if folderId else None)
    try:
        extracted = _store_pdf_and_pages(pid, data, filename)
        with db_tx() as conn:
            conn.execute(
                "UPDATE papers SET title=?, authors=?, year=? WHERE id=?",
                (
                    extracted["title"] or fallback_title,
                    extracted["authors"] or "",
                    extracted["year"] or "",
                    pid,
                ),
            )
    except Exception as exc:
        with db_tx() as conn:
            conn.execute("DELETE FROM papers WHERE id = ?", (pid,))
        (PDF_DIR / f"{pid}.pdf").unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"解析 PDF 失败: {exc}")

    row = get_connection().execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
    return _hydrate_paper(dict(row))


@router.post("/{paper_id}/attach-pdf")
async def attach_pdf(paper_id: str, file: UploadFile = File(...)):
    conn = get_connection()
    existing = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="论文不存在")
    filename = file.filename or "paper.pdf"
    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES or len(data) < 20 or not data.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="请上传有效的 PDF 文件（<=100MB）")

    _store_pdf_and_pages(paper_id, data, filename)
    row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return _hydrate_paper(dict(row))


@router.post("/{paper_id}/auto-fetch-pdf")
async def auto_fetch_pdf(paper_id: str, force: bool = Query(default=False)):
    conn = get_connection()
    existing = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="论文不存在")
    paper_dict = dict(existing)
    if paper_dict.get("has_pdf") and not force:
        return {
            "ok": True,
            "status": "already_has_pdf",
            "message": "该文献已关联 PDF",
            "paper": _hydrate_paper(paper_dict),
        }

    dl, source, tried = await auto_fetch_oa_pdf_for_paper(paper_dict)
    if not dl:
        return {
            "ok": False,
            "status": "not_found",
            "tried": tried,
            "message": (f"已尝试 {tried} 个候选链接，但未取得可用 PDF，可从期刊或机构库下载后手动上传"
                        if tried else "暂未发现可下载的 OA PDF，可从期刊或机构库下载后手动上传"),
            "paper": _hydrate_paper(paper_dict),
        }

    pdf_bytes, fname = dl
    try:
        _store_pdf_and_pages(paper_id, pdf_bytes, fname)
    except Exception as exc:
        return {
            "ok": False,
            "status": "parse_failed",
            "tried": tried,
            "message": f"下载成功但解析 PDF 失败: {exc}",
            "paper": _hydrate_paper(paper_dict),
        }

    updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return {
        "ok": True,
        "status": "attached",
        "source": source,
        "tried": tried,
        "message": f"已自动从 {source} 下载并挂接 PDF（不会自动翻译）",
        "paper": _hydrate_paper(dict(updated)),
    }


class BatchFetchPdfBody(BaseModel):
    paperIds: Optional[List[str]] = None


@router.post("/batch-fetch-pdf")
async def batch_fetch_pdf(body: BatchFetchPdfBody, request: Request):
    conn = get_connection()
    if body.paperIds:
        placeholders = ",".join("?" for _ in body.paperIds)
        rows = conn.execute(
            f"SELECT * FROM papers WHERE id IN ({placeholders}) AND has_pdf = 0 ORDER BY created_at DESC",
            body.paperIds,
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM papers WHERE has_pdf = 0 ORDER BY created_at DESC"
        ).fetchall()

    targets = [dict(r) for r in rows]

    async def event_gen():
        total = len(targets)
        yield f"data: {json.dumps({'type': 'start', 'total': total}, ensure_ascii=False)}\n\n"
        attached = 0
        not_found = 0
        for idx, paper_dict in enumerate(targets, start=1):
            if await request.is_disconnected():
                return
            dl, source, _ = await auto_fetch_oa_pdf_for_paper(paper_dict)
            status = "not_found"
            if dl:
                pdf_bytes, fname = dl
                try:
                    _store_pdf_and_pages(paper_dict["id"], pdf_bytes, fname)
                    status = "attached"
                    attached += 1
                except Exception:
                    status = "parse_failed"
                    not_found += 1
            else:
                not_found += 1
            payload = {
                "type": "progress",
                "current": idx,
                "total": total,
                "paperId": paper_dict["id"],
                "title": paper_dict["title"],
                "status": status,
                "source": source,
            }
            yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

        yield f"data: {json.dumps({'type': 'done', 'attached': attached, 'not_found': not_found, 'total': total}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


class ImportRisBody(BaseModel):
    ris_text: Optional[str] = None
    folderId: Optional[str] = None


@router.post("/import-ris", status_code=201)
async def import_ris(
    file: Optional[UploadFile] = File(default=None),
    ris_text: Optional[str] = Form(default=None),
    folderId: Optional[str] = Form(default=None),
):
    raw_text = ris_text or ""
    if file is not None:
        content = await file.read()
        try:
            raw_text = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            try:
                raw_text = content.decode("gb18030")
            except UnicodeDecodeError:
                raw_text = content.decode("utf-8-sig", errors="replace")
    if not raw_text.strip():
        raise HTTPException(status_code=400, detail="请上传 .ris 文件或粘贴 RIS 文本")

    records = parse_ris_text(raw_text)
    if not records:
        raise HTTPException(status_code=400, detail="未能从 RIS 内容中解析出任何有效文献条目")

    conn = get_connection()
    existing_dois = {
        r["doi"].lower()
        for r in conn.execute("SELECT doi FROM papers WHERE TRIM(doi) != ''").fetchall()
    }
    created_papers: List[Dict[str, Any]] = []
    skipped = 0
    fid = folderId.strip() if folderId else None

    for rec in records:
        doi_low = (rec.get("doi") or "").lower()
        if doi_low and doi_low in existing_dois:
            skipped += 1
            continue
        pid = _create_paper_row(
            title=rec["title"],
            authors=rec.get("authors", ""),
            year=rec.get("year", ""),
            venue=rec.get("venue", ""),
            abstract=rec.get("abstract", ""),
            doi=rec.get("doi", ""),
            url=rec.get("url", ""),
            ref_type=rec.get("ref_type", "JOUR"),
            tags=rec.get("tags", []),
            folder_id=fid,
        )
        if doi_low:
            existing_dois.add(doi_low)
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
        created_papers.append(_hydrate_paper(dict(row)))

    return {"imported": len(created_papers), "skipped": skipped, "papers": created_papers}


class ImportDoiBody(BaseModel):
    doi: str
    folderId: Optional[str] = None
    downloadOaPdf: bool = True


@router.post("/import-doi", status_code=201)
async def import_doi(body: ImportDoiBody):
    doi = normalize_doi(body.doi)
    if not doi:
        raise HTTPException(status_code=400, detail="请输入有效的 DOI 号")

    existing_row = get_connection().execute(
        "SELECT * FROM papers WHERE LOWER(doi) = ?", (doi.lower(),)
    ).fetchone()
    if existing_row:
        return {"paper": _hydrate_paper(dict(existing_row)), "pdf_status": "duplicate"}

    try:
        meta, oa_pdf_url = await fetch_doi_metadata(doi)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"查询 DOI 失败: {exc}")

    pid = _create_paper_row(
        title=meta["title"],
        authors=meta["authors"],
        year=meta["year"],
        venue=meta["venue"],
        abstract=meta["abstract"],
        doi=meta["doi"],
        url=meta["url"],
        ref_type=meta.get("ref_type", "JOUR"),
        tags=meta.get("tags", []),
        folder_id=body.folderId.strip() if body.folderId else None,
    )

    pdf_status = "not_requested"
    if body.downloadOaPdf:
        dl, _, _ = await auto_fetch_oa_pdf_for_paper(meta, metadata_pdf_url=oa_pdf_url)
        if dl:
            pdf_bytes, fname = dl
            try:
                _store_pdf_and_pages(pid, pdf_bytes, fname)
                pdf_status = "attached"
            except Exception:
                pdf_status = "parse_failed"
        else:
            pdf_status = "paywalled_or_unavailable"

    row = get_connection().execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
    return {"paper": _hydrate_paper(dict(row)), "pdf_status": pdf_status}


class ImportUrlBody(BaseModel):
    url: str
    folderId: Optional[str] = None


@router.post("/import-url", status_code=201)
async def import_url(body: ImportUrlBody):
    raw = body.url.strip()
    if not raw:
        raise HTTPException(status_code=400, detail="请输入 arXiv 编号/链接或 PDF 直链")
    arxiv_id = extract_arxiv_id(raw)
    meta: Dict[str, Any] = {}
    dl_url = raw
    if arxiv_id:
        meta = await fetch_arxiv_metadata(arxiv_id)
        dl_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
    elif not re.match(r"^https?://", raw, re.I):
        raise HTTPException(status_code=400, detail="请输入有效的 http/https PDF 链接或 arXiv 编号")

    try:
        dl = await download_pdf_bytes(dl_url, timeout_sec=45.0)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not dl:
        raise HTTPException(status_code=400, detail="下载 PDF 失败，请确认链接可直接下载有效的 PDF 文件")
    pdf_bytes, fname = dl
    if arxiv_id:
        fname = f"arXiv_{arxiv_id.replace('/', '_')}.pdf"

    pid = _create_paper_row(
        title=meta.get("title") or re.sub(r"\.pdf$", "", fname, flags=re.I),
        authors=meta.get("authors", ""),
        year=meta.get("year", ""),
        venue=meta.get("venue", ""),
        abstract=meta.get("abstract", ""),
        arxiv_id=meta.get("arxiv_id", ""),
        url=meta.get("url", dl_url),
        folder_id=body.folderId.strip() if body.folderId else None,
    )
    try:
        extracted = _store_pdf_and_pages(pid, pdf_bytes, fname)
        if not meta.get("title") and extracted["title"]:
            with db_tx() as conn:
                conn.execute("UPDATE papers SET title=? WHERE id=?", (extracted["title"], pid))
    except Exception as exc:
        with db_tx() as conn:
            conn.execute("DELETE FROM papers WHERE id = ?", (pid,))
        (PDF_DIR / f"{pid}.pdf").unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"解析 PDF 失败: {exc}")

    row = get_connection().execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
    return _hydrate_paper(dict(row))


class BatchActionBody(BaseModel):
    paperIds: List[str]
    action: str  # 'add_folder' | 'remove_folder' | 'add_tag' | 'set_read_status' | 'delete'
    value: Optional[str] = None


@router.post("/batch")
def batch_papers(body: BatchActionBody):
    ids = [i for i in body.paperIds if i]
    if not ids:
        return {"ok": True, "affected": 0}
    with db_tx() as conn:
        if body.action == "add_folder" and body.value:
            for pid in ids:
                conn.execute(
                    "INSERT OR IGNORE INTO paper_folders (paper_id, folder_id) VALUES (?, ?)",
                    (pid, body.value),
                )
        elif body.action == "remove_folder" and body.value:
            for pid in ids:
                conn.execute(
                    "DELETE FROM paper_folders WHERE paper_id = ? AND folder_id = ?",
                    (pid, body.value),
                )
        elif body.action == "add_tag" and body.value and body.value.strip():
            tag = body.value.strip()
            for pid in ids:
                conn.execute(
                    "INSERT OR IGNORE INTO paper_tags (paper_id, tag) VALUES (?, ?)",
                    (pid, tag),
                )
        elif body.action == "set_read_status" and body.value in ("unread", "reading", "done"):
            for pid in ids:
                conn.execute(
                    "UPDATE papers SET read_status = ?, updated_at = ? WHERE id = ?",
                    (body.value, _now(), pid),
                )
        elif body.action == "delete":
            for pid in ids:
                job_manager.cancel_job(pid)
                row = conn.execute("SELECT file_path FROM papers WHERE id = ?", (pid,)).fetchone()
                if row and row["file_path"]:
                    Path(row["file_path"]).unlink(missing_ok=True)
                shutil.rmtree(NOTE_IMAGES_DIR / pid, ignore_errors=True)
                conn.execute("DELETE FROM papers WHERE id = ?", (pid,))
        else:
            raise HTTPException(status_code=400, detail="无效的批量操作")
    return {"ok": True, "affected": len(ids)}


@router.get("/{paper_id}")
def get_paper(paper_id: str):
    row = get_connection().execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="论文不存在")
    return _hydrate_paper(dict(row))


class PaperPatch(BaseModel):
    title: Optional[str] = None
    authors: Optional[str] = None
    year: Optional[str] = None
    venue: Optional[str] = None
    abstract: Optional[str] = None
    doi: Optional[str] = None
    url: Optional[str] = None
    notes: Optional[str] = None
    is_starred: Optional[bool] = None
    read_status: Optional[str] = None
    last_page: Optional[int] = None
    last_paragraph_id: Optional[str] = None
    mark_opened: Optional[bool] = None
    tags: Optional[List[str]] = None
    folderIds: Optional[List[str]] = None


@router.patch("/{paper_id}")
def update_paper(paper_id: str, body: PaperPatch):
    conn = get_connection()
    existing = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="论文不存在")

    updates: List[str] = []
    params: List[Any] = []
    for key in ("title", "authors", "year", "venue", "abstract", "doi", "url", "notes", "last_paragraph_id"):
        val = getattr(body, key)
        if val is not None:
            updates.append(f"{key} = ?")
            params.append(val)
    if body.is_starred is not None:
        updates.append("is_starred = ?")
        params.append(1 if body.is_starred else 0)
    if body.read_status in ("unread", "reading", "done"):
        updates.append("read_status = ?")
        params.append(body.read_status)
    if body.last_page is not None and body.last_page >= 1:
        updates.append("last_page = ?")
        params.append(int(body.last_page))
    if body.mark_opened:
        updates.append("last_opened_at = ?")
        params.append(_now())

    substantive = any(
        getattr(body, k) is not None
        for k in ("title", "authors", "year", "venue", "abstract", "doi", "url", "notes", "is_starred", "read_status", "tags", "folderIds")
    )
    if substantive:
        updates.append("updated_at = ?")
        params.append(_now())

    with db_tx() as conn:
        if updates:
            params.append(paper_id)
            conn.execute(f"UPDATE papers SET {', '.join(updates)} WHERE id = ?", params)
        if body.tags is not None:
            conn.execute("DELETE FROM paper_tags WHERE paper_id = ?", (paper_id,))
            for t in body.tags:
                tt = t.strip()
                if tt:
                    conn.execute(
                        "INSERT OR IGNORE INTO paper_tags (paper_id, tag) VALUES (?, ?)",
                        (paper_id, tt),
                    )
        if body.folderIds is not None:
            conn.execute("DELETE FROM paper_folders WHERE paper_id = ?", (paper_id,))
            for fid in body.folderIds:
                if fid.strip():
                    conn.execute(
                        "INSERT OR IGNORE INTO paper_folders (paper_id, folder_id) VALUES (?, ?)",
                        (paper_id, fid.strip()),
                    )

    row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return _hydrate_paper(dict(row))


@router.delete("/{paper_id}")
def delete_paper(paper_id: str):
    job_manager.cancel_job(paper_id)
    conn = get_connection()
    row = conn.execute("SELECT file_path FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="论文不存在")
    with db_tx() as conn:
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
    if row["file_path"]:
        Path(row["file_path"]).unlink(missing_ok=True)
    shutil.rmtree(NOTE_IMAGES_DIR / paper_id, ignore_errors=True)
    return {"ok": True}


@router.get("/{paper_id}/pdf")
def serve_pdf(paper_id: str):
    row = get_connection().execute(
        "SELECT file_path, filename FROM papers WHERE id = ?", (paper_id,)
    ).fetchone()
    if not row or not row["file_path"]:
        raise HTTPException(status_code=404, detail="该文献尚未上传 PDF")
    p = Path(row["file_path"])
    if not p.exists():
        raise HTTPException(status_code=404, detail="PDF 文件丢失")
    return FileResponse(
        path=str(p),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{quote(row['filename'] or 'paper.pdf')}"
        },
    )


@router.get("/{paper_id}/pages")
def list_paper_pages(paper_id: str):
    conn = get_connection()
    rows = conn.execute(
        """
        SELECT
          pp.page,
          pp.ai_processed,
          pp.ai_provider_id,
          pp.ai_model,
          SUBSTR(pp.raw_text, 1, 140) AS raw_preview,
          (SELECT COUNT(*) FROM paragraphs pr WHERE pr.paper_id = pp.paper_id AND pr.page = pp.page) AS paragraph_count,
          (SELECT COUNT(*) FROM paragraphs pr WHERE pr.paper_id = pp.paper_id AND pr.page = pp.page AND TRIM(COALESCE(pr.translated_text, '')) != '') AS translated_count
        FROM paper_pages pp
        WHERE pp.paper_id = ?
        ORDER BY pp.page ASC
        """,
        (paper_id,),
    ).fetchall()
    return [dict(r) for r in rows]


@router.get("/{paper_id}/pages/{page_num}")
def get_paper_page_detail(paper_id: str, page_num: int):
    conn = get_connection()
    pg = conn.execute(
        "SELECT page, raw_text, ai_processed, ai_provider_id, ai_model, updated_at FROM paper_pages WHERE paper_id = ? AND page = ?",
        (paper_id, page_num),
    ).fetchone()
    if not pg:
        raise HTTPException(status_code=404, detail="该页不存在")
    paras = conn.execute(
        "SELECT * FROM paragraphs WHERE paper_id = ? AND page = ? ORDER BY idx ASC",
        (paper_id, page_num),
    ).fetchall()
    return {
        **dict(pg),
        "ai_processed": bool(pg["ai_processed"]),
        "paragraphs": [dict(p) for p in paras],
    }


@router.get("/{paper_id}/paragraphs")
def list_all_paragraphs(paper_id: str):
    rows = get_connection().execute(
        "SELECT * FROM paragraphs WHERE paper_id = ? ORDER BY page ASC, idx ASC",
        (paper_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def _make_snippet(text: str, needle_low: str, before: int = 38, after: int = 72) -> str:
    clean = re.sub(r"\s+", " ", text or "").strip()
    if not clean:
        return ""
    pos = clean.lower().find(needle_low)
    if pos == -1:
        return clean[: before + after] + ("…" if len(clean) > before + after else "")
    start = max(0, pos - before)
    end = min(len(clean), pos + len(needle_low) + after)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(clean) else ""
    return f"{prefix}{clean[start:end]}{suffix}"


@router.get("/{paper_id}/search")
def search_paper_content(
    paper_id: str,
    q: str = Query(default=""),
    scope: str = Query(default="all"),
):
    conn = get_connection()
    exists = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not exists:
        raise HTTPException(status_code=404, detail="论文不存在")

    norm_scope = scope if scope in ("all", "text", "notes") else "all"
    query = q.strip()
    if not query:
        return {"query": "", "scope": norm_scope, "total": 0, "matches": []}

    needle = query.lower()
    matches: List[Dict[str, Any]] = []
    max_matches = 400
    total = 0

    paras = conn.execute(
        "SELECT id, page, idx, source_text, translated_text, note FROM paragraphs WHERE paper_id = ? ORDER BY page ASC, idx ASC",
        (paper_id,),
    ).fetchall()

    for p in paras:
        if norm_scope in ("all", "text"):
            src = p["source_text"] or ""
            if needle in src.lower():
                total += 1
                if len(matches) < max_matches:
                    matches.append(
                        {
                            "id": f"p:{p['id']}:source",
                            "page": int(p["page"]),
                            "paragraph_id": p["id"],
                            "idx": int(p["idx"]),
                            "field": "source",
                            "snippet": _make_snippet(src, needle),
                        }
                    )
            tr = p["translated_text"] or ""
            if needle in tr.lower():
                total += 1
                if len(matches) < max_matches:
                    matches.append(
                        {
                            "id": f"p:{p['id']}:translation",
                            "page": int(p["page"]),
                            "paragraph_id": p["id"],
                            "idx": int(p["idx"]),
                            "field": "translation",
                            "snippet": _make_snippet(tr, needle),
                        }
                    )
        if norm_scope in ("all", "notes"):
            note = p["note"] or ""
            if note and needle in note.lower():
                total += 1
                if len(matches) < max_matches:
                    matches.append(
                        {
                            "id": f"p:{p['id']}:note",
                            "page": int(p["page"]),
                            "paragraph_id": p["id"],
                            "idx": int(p["idx"]),
                            "field": "note",
                            "snippet": _make_snippet(note, needle),
                        }
                    )

    if norm_scope in ("all", "notes"):
        marks = conn.execute(
            "SELECT id, page, kind, color, quote, note FROM pdf_marks WHERE paper_id = ? ORDER BY page ASC, rowid ASC",
            (paper_id,),
        ).fetchall()
        for m in marks:
            note_txt = m["note"] or ""
            quote_txt = m["quote"] or ""
            matched_in_note = bool(note_txt and needle in note_txt.lower())
            matched_in_quote = bool(quote_txt and needle in quote_txt.lower())
            if matched_in_note or matched_in_quote:
                total += 1
                if len(matches) < max_matches:
                    snippet_src = note_txt if matched_in_note else quote_txt
                    matches.append(
                        {
                            "id": f"mark:{m['id']}",
                            "page": int(m["page"]),
                            "paragraph_id": "",
                            "mark_id": m["id"],
                            "idx": -2,
                            "field": "pdf_mark",
                            "snippet": _make_snippet(snippet_src, needle),
                        }
                    )

    if norm_scope in ("all", "text"):
        raw_pages = conn.execute(
            "SELECT page, raw_text FROM paper_pages WHERE paper_id = ? AND ai_processed = 0 ORDER BY page ASC",
            (paper_id,),
        ).fetchall()
        for pg in raw_pages:
            raw = pg["raw_text"] or ""
            if needle in raw.lower():
                total += 1
                if len(matches) < max_matches:
                    matches.append(
                        {
                            "id": f"raw:{pg['page']}",
                            "page": int(pg["page"]),
                            "paragraph_id": "",
                            "idx": -1,
                            "field": "raw",
                            "snippet": _make_snippet(raw, needle),
                        }
                    )

    matches.sort(key=lambda m: (m["page"], m["idx"]))
    return {"query": query, "scope": norm_scope, "total": total, "matches": matches}


class ParagraphPatch(BaseModel):
    source_text: Optional[str] = None
    translated_text: Optional[str] = None
    note: Optional[str] = None
    is_bookmarked: Optional[bool] = None


@router.patch("/{paper_id}/paragraphs/{paragraph_id}")
def update_paragraph(paper_id: str, paragraph_id: str, body: ParagraphPatch):
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
        (paragraph_id, paper_id),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="段落不存在")

    updates = ["updated_at = ?"]
    params: List[Any] = [_now()]
    if body.source_text is not None:
        updates.append("source_text = ?")
        params.append(body.source_text)
    if body.translated_text is not None:
        updates.append("translated_text = ?")
        params.append(body.translated_text)
    if body.note is not None:
        updates.append("note = ?")
        params.append(body.note)
    if body.is_bookmarked is not None:
        updates.append("is_bookmarked = ?")
        params.append(1 if body.is_bookmarked else 0)
    params.append(paragraph_id)

    with db_tx() as conn:
        conn.execute(f"UPDATE paragraphs SET {', '.join(updates)} WHERE id = ?", params)
    updated = conn.execute("SELECT * FROM paragraphs WHERE id = ?", (paragraph_id,)).fetchone()
    return dict(updated)


class AiMetaBody(BaseModel):
    providerId: Optional[str] = None


@router.post("/{paper_id}/ai-metadata")
async def ai_extract_metadata(paper_id: str, body: AiMetaBody):
    conn = get_connection()
    paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper:
        raise HTTPException(status_code=404, detail="论文不存在")

    if body.providerId:
        prov = conn.execute("SELECT * FROM providers WHERE id = ?", (body.providerId,)).fetchone()
        if prov and is_mt_protocol(prov["protocol"]):
            raise HTTPException(status_code=400, detail="AI 补全题录需要 AI 大模型接口，不支持传统翻译引擎")
    else:
        placeholders = ",".join("?" for _ in AI_PROTOCOLS)
        prov = conn.execute(
            f"SELECT * FROM providers WHERE protocol IN ({placeholders}) ORDER BY is_default DESC, created_at ASC LIMIT 1",
            tuple(AI_PROTOCOLS),
        ).fetchone()
    if not prov:
        raise HTTPException(status_code=400, detail="请先在设置中配置至少一个 AI 大模型接口")

    pages = conn.execute(
        "SELECT raw_text FROM paper_pages WHERE paper_id = ? AND page <= 2 ORDER BY page ASC",
        (paper_id,),
    ).fetchall()
    text = "\n\n".join(p["raw_text"] for p in pages if p["raw_text"])
    if not text.strip():
        raise HTTPException(status_code=400, detail="该文献暂无 PDF 文本可供识别")

    try:
        meta = await extract_metadata_with_ai(dict(prov), text)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI 识别元数据失败: {exc}")

    with db_tx() as conn:
        conn.execute(
            """
            UPDATE papers
            SET title=?, authors=?, year=?, venue=?, abstract=?, doi=?, updated_at=?
            WHERE id=?
            """,
            (
                meta.get("title") or paper["title"],
                meta.get("authors") or paper["authors"],
                meta.get("year") or paper["year"],
                meta.get("venue") or paper["venue"],
                meta.get("abstract") or paper["abstract"],
                meta.get("doi") or paper["doi"],
                _now(),
                paper_id,
            ),
        )
        for tag in meta.get("tags") or []:
            conn.execute(
                "INSERT OR IGNORE INTO paper_tags (paper_id, tag) VALUES (?, ?)",
                (paper_id, tag),
            )
    updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return _hydrate_paper(dict(updated))


@router.get("/{paper_id}/export-markdown")
def export_markdown(paper_id: str):
    conn = get_connection()
    paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper:
        raise HTTPException(status_code=404, detail="论文不存在")
    paras = conn.execute(
        "SELECT * FROM paragraphs WHERE paper_id = ? ORDER BY page ASC, idx ASC",
        (paper_id,),
    ).fetchall()

    lines = [f"# {paper['title']}", ""]
    if paper["authors"]:
        lines.append(f"- **Authors**: {paper['authors']}")
    if paper["year"]:
        lines.append(f"- **Year**: {paper['year']}")
    if paper["venue"]:
        lines.append(f"- **Venue**: {paper['venue']}")
    if paper["doi"]:
        lines.append(f"- **DOI**: {paper['doi']}")
    if paper["arxiv_id"]:
        lines.append(f"- **arXiv**: {paper['arxiv_id']}")
    lines.append("")
    if (paper["notes"] or "").strip():
        lines.extend(["## 阅读总笔记", "", paper["notes"].strip(), ""])

    cur_page = 0
    for p in paras:
        if p["page"] != cur_page:
            cur_page = p["page"]
            lines.extend(["---", f"### Page {cur_page}", ""])
        lines.append(
            f"#### {p['source_text']}" if p["kind"] in ("title", "heading") else p["source_text"]
        )
        lines.append("")
        if (p["translated_text"] or "").strip():
            lines.append("> " + p["translated_text"].strip().replace("\n", "\n> "))
            lines.append("")
        if (p["note"] or "").strip():
            lines.append(f"**批注**：{p['note'].strip()}")
            lines.append("")

    safe = re.sub(r'[\\/:*?"<>|]', "_", paper["title"] or "paper")[:80]
    return PlainTextResponse(
        content="\n".join(lines),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(safe + '_双语.md')}"
        },
    )
