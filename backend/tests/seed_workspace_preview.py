"""Create the synthetic browser fixture in a new, explicitly isolated DATA_DIR."""

import os

import pymupdf

from app.config import DATA_DIR
from app.db import db_tx, init_db
from app.routes.papers import _create_paper_row, _store_pdf_and_pages
from app.services.pdf_extractor import hash_text


def main():
    if not os.environ.get("DATA_DIR") or DATA_DIR.exists():
        raise SystemExit("Set DATA_DIR to a new, non-existent preview directory")
    init_db()
    source = "This source sentence has a matching translation."
    with pymupdf.open() as doc:
        page = doc.new_page(width=595, height=760)
        page.insert_text((55, 90), "PaperFlow browser fixture", fontsize=22)
        page.insert_text((55, 145), source, fontsize=15)
        page = doc.new_page(width=595, height=760)
        page.insert_text((55, 90), "Second page source text", fontsize=22)
        paper_id = _create_paper_row("PaperFlow browser fixture")
        _store_pdf_and_pages(paper_id, doc.tobytes(), "fixture.pdf")
    with db_tx() as conn:
        conn.execute(
            """INSERT INTO paragraphs (id, paper_id, page, idx, kind, source_text, translated_text,
                                       text_hash, created_at, updated_at)
               VALUES ('fixture-paragraph', ?, 1, 0, 'paragraph', ?, ?, ?, '', '')""",
            (paper_id, source, "This is the fixture translation.", hash_text(source)),
        )
        conn.execute("UPDATE paper_pages SET ai_processed=1 WHERE paper_id=? AND page=1", (paper_id,))
    print(f"Created test fixture {paper_id}")


if __name__ == "__main__":
    main()
