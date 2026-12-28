import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..auth import require_auth
from ..services.updater import apply_release_update, check_for_updates

router = APIRouter(prefix="/api/system", tags=["system"], dependencies=[Depends(require_auth)])


def _sse(payload: Dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.get("/update/check")
async def get_update_check(
    force: bool = Query(default=False),
    proxyUrl: str = Query(default=""),
):
    try:
        return await check_for_updates(force=force, proxy_url=proxyUrl)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"检查 GitHub 更新失败：{exc}（如网络受限，可在窗口内填写临时 HTTP 代理地址后重试）",
        )


class ApplyUpdateBody(BaseModel):
    targetTag: Optional[str] = None
    force: bool = False
    proxyUrl: str = ""


@router.post("/update/apply")
async def post_update_apply(body: ApplyUpdateBody):
    async def event_gen():
        async for ev in apply_release_update(
            target_tag=body.targetTag,
            force=body.force,
            proxy_url=body.proxyUrl,
        ):
            yield _sse(ev)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )
