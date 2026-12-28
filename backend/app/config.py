import os
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

# Load .env from project root (/home/vege/paperflow/.env) or backend/.env
if (PROJECT_ROOT / ".env").exists():
    load_dotenv(PROJECT_ROOT / ".env")
if (BACKEND_DIR / ".env").exists():
    load_dotenv(BACKEND_DIR / ".env")

APP_VERSION = "2.12.0"

PORT = int(os.getenv("PORT", "18100"))
HOST = os.getenv("HOST", "127.0.0.1")

GITHUB_REPO = os.getenv("GITHUB_REPO", "VegeTB/PaperFlow").strip() or "VegeTB/PaperFlow"
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "").strip()
ALLOW_SELF_UPDATE = os.getenv("ALLOW_SELF_UPDATE", "1").strip().lower() not in (
    "0",
    "false",
    "no",
)

_raw_data_dir = os.getenv("DATA_DIR", str(PROJECT_ROOT / "data"))
DATA_DIR = Path(_raw_data_dir).resolve()
PDF_DIR = DATA_DIR / "pdfs"
NOTE_IMAGES_DIR = DATA_DIR / "note_images"
DB_PATH = DATA_DIR / "library.db"

_raw_frontend_dir = os.getenv(
    "FRONTEND_DIST_DIR", str(PROJECT_ROOT / "frontend" / "dist")
)
FRONTEND_DIST_DIR = Path(_raw_frontend_dir).resolve()

ACCESS_PASSWORD = os.getenv("ACCESS_PASSWORD", "").strip()

_raw_cors = os.getenv("CORS_ALLOWED_ORIGINS", "")
CORS_ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in _raw_cors.split(",")
    if origin.strip()
]

UNPAYWALL_EMAIL = os.getenv("UNPAYWALL_EMAIL", "paperflow@example.com").strip() or "paperflow@example.com"

_raw_journal = os.getenv("SQLITE_JOURNAL_MODE", "WAL").strip().upper()
SQLITE_JOURNAL_MODE = (
    _raw_journal if _raw_journal in ("WAL", "DELETE", "TRUNCATE") else "WAL"
)


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PDF_DIR.mkdir(parents=True, exist_ok=True)
    NOTE_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
