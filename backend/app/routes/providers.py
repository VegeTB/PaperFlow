import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import require_auth
from ..db import db_tx, get_connection
from ..services.ai_protocols import test_provider_connection, to_public_provider
from ..services.mt_translators import (
    ALL_VALID_PROTOCOLS,
    MT_DEFAULT_ENDPOINTS,
    MT_DEFAULT_MODELS,
    is_mt_protocol,
    test_mt_connection,
)

router = APIRouter(prefix="/api/providers", tags=["providers"], dependencies=[Depends(require_auth)])

VALID_PROTOCOLS = ALL_VALID_PROTOCOLS


def _norm_headers(raw: Optional[str]) -> str:
    if not raw or not raw.strip():
        return "{}"
    try:
        obj = json.loads(raw)
        if isinstance(obj, dict):
            return json.dumps(obj, ensure_ascii=False)
    except Exception:
        pass
    return "{}"


class ProviderBody(BaseModel):
    name: str = ""
    protocol: str = "openai_chat"
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    headers_json: Optional[str] = "{}"
    temperature: Optional[float] = 0.2
    max_tokens: Optional[int] = 4096
    is_default: Optional[bool] = None
    id: Optional[str] = None


@router.get("")
def list_providers():
    conn = get_connection()
    rows = conn.execute(
        "SELECT * FROM providers ORDER BY is_default DESC, created_at ASC"
    ).fetchall()
    return [to_public_provider(dict(r)) for r in rows]


@router.post("", status_code=201)
def create_provider(body: ProviderBody):
    name = body.name.strip()
    protocol = body.protocol.strip()
    base_url = body.base_url.strip()
    model = body.model.strip()
    api_key = body.api_key.strip()
    if protocol not in VALID_PROTOCOLS:
        raise HTTPException(status_code=400, detail="无效的接口协议类型")
    if is_mt_protocol(protocol):
        base_url = base_url or MT_DEFAULT_ENDPOINTS.get(protocol, "")
        model = model or MT_DEFAULT_MODELS.get(protocol, "")
        if protocol in ("baidu_translate", "youdao_translate") and (not model or not api_key):
            raise HTTPException(status_code=400, detail="请填写 APP ID 与密钥 Secret Key")
        if protocol == "deepl_translate" and not api_key:
            raise HTTPException(status_code=400, detail="请填写 DeepL Auth Key")
    if not name or not base_url or not model:
        raise HTTPException(status_code=400, detail="请填写名称、有效协议、Base URL 和模型/ID")

    conn = get_connection()
    cnt = conn.execute("SELECT COUNT(*) AS c FROM providers").fetchone()["c"]
    is_default = bool(body.is_default) or cnt == 0
    pid = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    with db_tx() as conn:
        if is_default:
            conn.execute("UPDATE providers SET is_default = 0")
        conn.execute(
            """
            INSERT INTO providers
              (id, name, protocol, base_url, api_key, model, headers_json, temperature, max_tokens, is_default, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                name,
                protocol,
                base_url,
                body.api_key.strip(),
                model,
                _norm_headers(body.headers_json),
                body.temperature if body.temperature is not None else 0.2,
                body.max_tokens if body.max_tokens and body.max_tokens > 0 else 4096,
                1 if is_default else 0,
                now,
                now,
            ),
        )
    row = conn.execute("SELECT * FROM providers WHERE id = ?", (pid,)).fetchone()
    return to_public_provider(dict(row))


@router.post("/test-draft")
async def test_draft(body: ProviderBody):
    protocol = body.protocol.strip()
    base_url = body.base_url.strip()
    model = body.model.strip()
    api_key = body.api_key.strip()
    if not api_key and body.id:
        conn = get_connection()
        existing = conn.execute("SELECT api_key FROM providers WHERE id = ?", (body.id,)).fetchone()
        if existing and existing["api_key"]:
            api_key = existing["api_key"]
    if protocol not in VALID_PROTOCOLS:
        return {"ok": False, "latencyMs": 0, "error": "请选择有效的协议类型"}
    if is_mt_protocol(protocol):
        base_url = base_url or MT_DEFAULT_ENDPOINTS.get(protocol, "")
        model = model or MT_DEFAULT_MODELS.get(protocol, "")
        return await test_mt_connection(
            {
                "protocol": protocol,
                "base_url": base_url,
                "api_key": api_key,
                "model": model,
                "headers_json": _norm_headers(body.headers_json),
            }
        )
    if not base_url or not model:
        return {"ok": False, "latencyMs": 0, "error": "请填写有效的协议、Base URL 和模型 ID"}
    return await test_provider_connection(
        {
            "protocol": protocol,
            "base_url": base_url,
            "api_key": api_key,
            "model": model,
            "headers_json": _norm_headers(body.headers_json),
        }
    )


@router.patch("/{provider_id}")
def update_provider(provider_id: str, body: ProviderBody):
    conn = get_connection()
    existing = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="模型配置不存在")
    ex = dict(existing)

    name = body.name.strip() if body.name.strip() else ex["name"]
    protocol = body.protocol.strip() if body.protocol.strip() in VALID_PROTOCOLS else ex["protocol"]
    base_url = body.base_url.strip() if body.base_url.strip() else ex["base_url"]
    api_key = body.api_key.strip() if body.api_key.strip() else ex["api_key"]
    model = body.model.strip() if body.model.strip() else ex["model"]
    headers_json = _norm_headers(body.headers_json) if body.headers_json is not None else ex["headers_json"]
    temperature = body.temperature if body.temperature is not None else ex["temperature"]
    max_tokens = body.max_tokens if body.max_tokens and body.max_tokens > 0 else ex["max_tokens"]
    is_default = bool(body.is_default) if body.is_default is not None else bool(ex["is_default"])
    now = datetime.now(timezone.utc).isoformat()

    with db_tx() as conn:
        if is_default:
            conn.execute("UPDATE providers SET is_default = 0")
        conn.execute(
            """
            UPDATE providers
            SET name=?, protocol=?, base_url=?, api_key=?, model=?, headers_json=?,
                temperature=?, max_tokens=?, is_default=?, updated_at=?
            WHERE id=?
            """,
            (name, protocol, base_url, api_key, model, headers_json, temperature, max_tokens, 1 if is_default else 0, now, provider_id),
        )
    row = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
    return to_public_provider(dict(row))


@router.delete("/{provider_id}")
def delete_provider(provider_id: str):
    conn = get_connection()
    existing = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="模型配置不存在")
    with db_tx() as conn:
        conn.execute("DELETE FROM providers WHERE id = ?", (provider_id,))
        if existing["is_default"]:
            nxt = conn.execute("SELECT id FROM providers ORDER BY created_at ASC LIMIT 1").fetchone()
            if nxt:
                conn.execute("UPDATE providers SET is_default = 1 WHERE id = ?", (nxt["id"],))
    return {"ok": True}


@router.post("/{provider_id}/test")
async def test_saved(provider_id: str):
    conn = get_connection()
    row = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在")
    cfg = dict(row)
    if is_mt_protocol(cfg["protocol"]):
        return await test_mt_connection(cfg)
    return await test_provider_connection(cfg)
