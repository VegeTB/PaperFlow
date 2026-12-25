import sqlite3
import threading
from contextlib import contextmanager
from typing import Dict, Iterator

from .config import DB_PATH, ensure_dirs

_local = threading.local()
_init_lock = threading.Lock()
_initialized = False


def get_connection() -> sqlite3.Connection:
    ensure_dirs()
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA busy_timeout=15000;")
        conn.execute("PRAGMA foreign_keys=ON;")
        _local.conn = conn
    return conn


@contextmanager
def db_tx() -> Iterator[sqlite3.Connection]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def init_db() -> None:
    global _initialized
    with _init_lock:
        if _initialized:
            return
        ensure_dirs()
        conn = get_connection()
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS folders (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              parent_id TEXT DEFAULT '',
              color TEXT DEFAULT '#3b82f6',
              created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS papers (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              authors TEXT DEFAULT '',
              year TEXT DEFAULT '',
              venue TEXT DEFAULT '',
              abstract TEXT DEFAULT '',
              doi TEXT DEFAULT '',
              arxiv_id TEXT DEFAULT '',
              url TEXT DEFAULT '',
              ref_type TEXT DEFAULT 'JOUR',
              filename TEXT DEFAULT '',
              file_path TEXT DEFAULT '',
              file_size INTEGER DEFAULT 0,
              has_pdf INTEGER DEFAULT 0,
              page_count INTEGER DEFAULT 0,
              is_starred INTEGER DEFAULT 0,
              read_status TEXT DEFAULT 'unread',
              is_scanned INTEGER DEFAULT 0,
              notes TEXT DEFAULT '',
              last_page INTEGER DEFAULT 1,
              last_paragraph_id TEXT DEFAULT '',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              last_opened_at TEXT
            );

            CREATE TABLE IF NOT EXISTS paper_folders (
              paper_id TEXT NOT NULL,
              folder_id TEXT NOT NULL,
              PRIMARY KEY (paper_id, folder_id),
              FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE,
              FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS paper_tags (
              paper_id TEXT NOT NULL,
              tag TEXT NOT NULL,
              PRIMARY KEY (paper_id, tag),
              FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS paper_pages (
              paper_id TEXT NOT NULL,
              page INTEGER NOT NULL,
              raw_text TEXT NOT NULL,
              blocks_json TEXT NOT NULL,
              ai_processed INTEGER DEFAULT 0,
              ai_provider_id TEXT DEFAULT '',
              ai_model TEXT DEFAULT '',
              updated_at TEXT,
              PRIMARY KEY (paper_id, page),
              FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS paragraphs (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL,
              page INTEGER NOT NULL,
              idx INTEGER NOT NULL,
              kind TEXT NOT NULL,
              source_text TEXT NOT NULL,
              translated_text TEXT DEFAULT '',
              text_hash TEXT NOT NULL,
              provider_id TEXT DEFAULT '',
              model TEXT DEFAULT '',
              note TEXT DEFAULT '',
              is_bookmarked INTEGER DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_paragraphs_paper_page
              ON paragraphs(paper_id, page, idx);

            CREATE TABLE IF NOT EXISTS providers (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              protocol TEXT NOT NULL,
              base_url TEXT NOT NULL,
              api_key TEXT NOT NULL,
              model TEXT NOT NULL,
              headers_json TEXT DEFAULT '{}',
              temperature REAL DEFAULT 0.2,
              max_tokens INTEGER DEFAULT 4096,
              is_default INTEGER DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS glossary (
              id TEXT PRIMARY KEY,
              paper_id TEXT DEFAULT '',
              source_term TEXT NOT NULL,
              target_term TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS translation_jobs (
              id TEXT PRIMARY KEY,
              paper_id TEXT NOT NULL,
              status TEXT NOT NULL,
              mode TEXT DEFAULT 'split_and_translate',
              provider_id TEXT DEFAULT '',
              model TEXT DEFAULT '',
              skip_existing INTEGER DEFAULT 1,
              skip_references INTEGER DEFAULT 1,
              total_pages INTEGER DEFAULT 0,
              completed_pages INTEGER DEFAULT 0,
              failed_pages INTEGER DEFAULT 0,
              current_page INTEGER DEFAULT 0,
              message TEXT DEFAULT '',
              error TEXT DEFAULT '',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              finished_at TEXT,
              FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_jobs_paper
              ON translation_jobs(paper_id, created_at DESC);
            """
        )
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('target_lang', 'zh-CN')"
        )
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('prompt_preset', 'academic_accurate')"
        )
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('custom_prompt', '')"
        )
        # Mark stale running jobs left over from a previous server restart as interrupted
        from datetime import datetime, timezone
        now_iso = datetime.now(timezone.utc).isoformat()
        conn.execute(
            """
            UPDATE translation_jobs
            SET status = 'interrupted',
                message = '服务重启导致任务中断，可重新点击继续未完成页面',
                updated_at = ?,
                finished_at = ?
            WHERE status = 'running'
            """,
            (now_iso, now_iso),
        )
        conn.commit()
        _initialized = True


def get_all_settings() -> Dict[str, str]:
    conn = get_connection()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {row["key"]: row["value"] for row in rows}


def set_setting(key: str, value: str) -> None:
    with db_tx() as conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
