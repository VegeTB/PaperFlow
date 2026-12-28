from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .auth import is_auth_enabled
from .config import APP_VERSION, CORS_ALLOWED_ORIGINS, FRONTEND_DIST_DIR, ensure_dirs
from .db import checkpoint_and_close, init_db
from .routes import auth, folders, papers, providers, system, translate, workspace

ensure_dirs()
init_db()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dirs()
    init_db()
    yield
    checkpoint_and_close()


app = FastAPI(title="PaperFlow API", version=APP_VERSION, lifespan=lifespan)

# Allow configured origins (CORS_ALLOWED_ORIGINS), local dev, and Capacitor Android WebView
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOWED_ORIGINS,
    allow_origin_regex=r"^(https?://localhost(?::\d+)?|https?://127\.0\.0\.1(?::\d+)?|capacitor://localhost)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "version": APP_VERSION,
        "authRequired": is_auth_enabled(),
        "time": datetime.now(timezone.utc).isoformat(),
    }


app.include_router(auth.router)
app.include_router(papers.router)
app.include_router(folders.router)
app.include_router(providers.router)
app.include_router(system.router)
app.include_router(translate.router)
app.include_router(workspace.router)

# Serve built frontend SPA when available
_index_html = FRONTEND_DIST_DIR / "index.html"
if _index_html.exists():
    _assets_dir = FRONTEND_DIST_DIR / "assets"
    if _assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(_assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API route not found")
        candidate = (FRONTEND_DIST_DIR / full_path).resolve()
        if (
            full_path
            and candidate.exists()
            and candidate.is_file()
            and str(candidate).startswith(str(FRONTEND_DIST_DIR.resolve()))
        ):
            return FileResponse(str(candidate))
        return FileResponse(str(_index_html))
