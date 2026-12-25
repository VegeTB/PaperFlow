import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import require_auth
from ..db import db_tx, get_connection

router = APIRouter(prefix="/api", tags=["folders"], dependencies=[Depends(require_auth)])


class FolderCreate(BaseModel):
    name: str
    color: Optional[str] = "#3b82f6"
    parent_id: Optional[str] = ""


class FolderUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None


@router.get("/folders")
def list_folders():
    conn = get_connection()
    rows = conn.execute(
        """
        SELECT f.*, COUNT(pf.paper_id) AS paper_count
        FROM folders f
        LEFT JOIN paper_folders pf ON pf.folder_id = f.id
        GROUP BY f.id
        ORDER BY f.created_at ASC
        """
    ).fetchall()
    return [dict(r) for r in rows]


@router.post("/folders", status_code=201)
def create_folder(body: FolderCreate):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")
    fid = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    color = (body.color or "#3b82f6").strip() or "#3b82f6"
    with db_tx() as conn:
        conn.execute(
            "INSERT INTO folders (id, name, parent_id, color, created_at) VALUES (?, ?, ?, ?, ?)",
            (fid, name, body.parent_id or "", color, now),
        )
    return {
        "id": fid,
        "name": name,
        "parent_id": body.parent_id or "",
        "color": color,
        "created_at": now,
        "paper_count": 0,
    }


@router.patch("/folders/{folder_id}")
def update_folder(folder_id: str, body: FolderUpdate):
    conn = get_connection()
    row = conn.execute("SELECT * FROM folders WHERE id = ?", (folder_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文件夹不存在")
    name = body.name.strip() if body.name and body.name.strip() else row["name"]
    color = body.color.strip() if body.color and body.color.strip() else row["color"]
    with db_tx() as conn:
        conn.execute("UPDATE folders SET name = ?, color = ? WHERE id = ?", (name, color, folder_id))
    return {**dict(row), "name": name, "color": color}


@router.delete("/folders/{folder_id}")
def delete_folder(folder_id: str):
    with db_tx() as conn:
        cur = conn.execute("DELETE FROM folders WHERE id = ?", (folder_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="文件夹不存在")
    return {"ok": True}


@router.get("/tags")
def list_tags():
    conn = get_connection()
    rows = conn.execute(
        """
        SELECT tag, COUNT(paper_id) AS paper_count
        FROM paper_tags
        GROUP BY tag
        ORDER BY paper_count DESC, tag ASC
        """
    ).fetchall()
    return [{"tag": r["tag"], "paper_count": r["paper_count"]} for r in rows]
