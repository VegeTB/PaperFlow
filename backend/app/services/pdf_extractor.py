import hashlib
import json
import re
from pathlib import Path
from typing import Any, Dict, List

import pymupdf


def hash_text(text: str) -> str:
    return hashlib.sha256((text or "").strip().encode("utf-8")).hexdigest()[:16]


def _parse_pdf_year(raw: str) -> str:
    if not raw:
        return ""
    m = re.search(r"(19|20)\d{2}", raw)
    return m.group(0) if m else ""


def _classify_column(x0: float, x1: float, page_w: float) -> str:
    if page_w <= 0:
        return "full"
    nx0 = x0 / page_w
    nx1 = x1 / page_w
    # Spans across the middle gutter -> full-width block (title, abstract, wide caption)
    if nx0 < 0.42 and nx1 > 0.58:
        return "full"
    center = (nx0 + nx1) / 2.0
    if center < 0.50:
        return "left"
    return "right"


def _table_to_markdown(rows: List[List[Any]]) -> str:
    """Convert extracted table matrix into a clean standard Markdown pipe table."""
    cleaned: List[List[str]] = []
    max_cols = 0
    for row in rows or []:
        if not isinstance(row, (list, tuple)):
            continue
        cells = [
            re.sub(r"\s+", " ", str(c or "").replace("\u00a0", " ").replace("|", "\\|")).strip()
            for c in row
        ]
        if not any(cells):
            continue
        max_cols = max(max_cols, len(cells))
        cleaned.append(cells)
    if len(cleaned) < 2 or max_cols < 2:
        return ""
    norm_rows = [r + [""] * (max_cols - len(r)) for r in cleaned]
    # Drop completely empty spacer columns emitted by older PyMuPDF table finders
    keep_cols = [c for c in range(max_cols) if any(r[c] for r in norm_rows)]
    if len(keep_cols) < 2:
        return ""
    norm_rows = [[r[c] for c in keep_cols] for r in norm_rows]
    col_cnt = len(keep_cols)
    header = "| " + " | ".join(norm_rows[0]) + " |"
    sep = "| " + " | ".join(["---"] * col_cnt) + " |"
    body = ["| " + " | ".join(r) + " |" for r in norm_rows[1:]]
    return "\n".join([header, sep, *body])


def _bbox_overlaps_ratio(a: tuple, b: tuple) -> float:
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    ix0, iy0 = max(ax0, bx0), max(ay0, by0)
    ix1, iy1 = min(ax1, bx1), min(ay1, by1)
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(1e-6, (ax1 - ax0) * (ay1 - ay0))
    return inter / area_a


def format_blocks_for_ai(blocks: List[Dict[str, Any]]) -> str:
    """Render PyMuPDF blocks with explicit column, vertical & table hints so AI preserves layout."""
    lines: List[str] = []
    for i, b in enumerate(blocks, start=1):
        col = b.get("col", "full")
        ny = b.get("y", 0.0)
        text = (b.get("text") or "").strip()
        if not text:
            continue
        tag = f"B{i} | {col} | y={ny:.2f}"
        if b.get("kind") == "table":
            tag += " | TABLE"
        lines.append(f"[{tag}]\n{text}")
    return "\n\n".join(lines)


def extract_boundary_snippet(
    blocks_json: str,
    raw_text: str,
    side: str,
    max_chars: int = 480,
) -> str:
    """
    Extract a clean tail or head snippet from an adjacent page for cross-page context.
    Filters obvious running headers (y < 0.08, short) and footers/page numbers (y > 0.92, short).
    """
    texts: List[str] = []
    try:
        blocks = json.loads(blocks_json or "[]")
        if isinstance(blocks, list) and blocks:
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                t = (b.get("text") or "").strip()
                if not t:
                    continue
                y = float(b.get("y", 0.5))
                if y < 0.08 and len(t) < 80:
                    continue
                if y > 0.92 and (len(t) < 50 or re.fullmatch(r"[\d\s\-–—/]+", t)):
                    continue
                texts.append(t)
    except Exception:
        texts = []

    if not texts and (raw_text or "").strip():
        texts = [seg.strip() for seg in (raw_text or "").split("\n\n") if seg.strip()]

    if not texts:
        return ""

    if side == "tail":
        joined = "\n".join(texts[-3:])
        return joined[-max_chars:].strip()
    joined = "\n".join(texts[:3])
    return joined[:max_chars].strip()


def extract_pdf_pages(file_path: Path) -> Dict[str, Any]:
    """Extract PDF metadata and per-page raw layout blocks ONLY. Never invokes AI or auto-translates."""
    doc = pymupdf.open(str(file_path))
    try:
        meta = doc.metadata or {}
        meta_title = (meta.get("title") or "").strip()
        meta_author = (meta.get("author") or "").strip()
        meta_year = _parse_pdf_year(meta.get("creationDate") or "")

        is_generic_title = (
            not meta_title
            or len(meta_title) < 4
            or bool(re.search(r"\.(pdf|docx?|tex)$", meta_title, re.I))
            or bool(re.match(r"^(microsoft word|untitled|document\d*)", meta_title, re.I))
        )

        pages_out: List[Dict[str, Any]] = []
        total_chars = 0

        for page_index in range(doc.page_count):
            page = doc.load_page(page_index)
            rect = page.rect
            page_w = float(rect.width or 1.0)
            page_h = float(rect.height or 1.0)

            page_area = max(1.0, page_w * page_h)
            blocks: List[Dict[str, Any]] = []

            # 1. Detect structured tables first so raw cell fragments aren't split into prose
            table_bboxes: List[tuple] = []
            try:
                finder = page.find_tables()
                for tbl in getattr(finder, "tables", None) or []:
                    bbox = tuple(float(v) for v in tbl.bbox)
                    md = _table_to_markdown(tbl.extract())
                    if not md:
                        continue
                    tx0, ty0, tx1, ty1 = bbox
                    table_bboxes.append(bbox)
                    total_chars += len(md.replace(" ", "").replace("\n", "").replace("|", "").replace("-", ""))
                    blocks.append(
                        {
                            "x": round(max(0.0, min(1.0, tx0 / page_w)), 4),
                            "y": round(max(0.0, min(1.0, ty0 / page_h)), 4),
                            "w": round(max(0.0, min(1.0, (tx1 - tx0) / page_w)), 4),
                            "h": round(max(0.0, min(1.0, (ty1 - ty0) / page_h)), 4),
                            "col": _classify_column(tx0, tx1, page_w),
                            "kind": "table",
                            "text": md,
                        }
                    )
            except Exception:
                table_bboxes = []

            # 2. Collect large raster image regions to skip stray interior tick/label tokens
            image_bboxes: List[tuple] = []
            try:
                for img in page.get_images(full=True) or []:
                    xref = img[0]
                    for r in page.get_image_rects(xref) or []:
                        if (r.width * r.height) / page_area >= 0.02:
                            image_bboxes.append((float(r.x0), float(r.y0), float(r.x1), float(r.y1)))
            except Exception:
                image_bboxes = []

            raw_blocks = page.get_text("blocks", sort=True)
            for rb in raw_blocks:
                # rb = (x0, y0, x1, y1, text, block_no, block_type)
                if len(rb) < 7:
                    continue
                if rb[6] != 0:  # skip image blocks
                    continue
                text = (rb[4] or "").replace("\u00a0", " ").strip()
                if not text:
                    continue
                x0, y0, x1, y1 = float(rb[0]), float(rb[1]), float(rb[2]), float(rb[3])
                bbox = (x0, y0, x1, y1)
                # Skip raw text blocks already captured inside a detected table
                if any(_bbox_overlaps_ratio(bbox, tb) >= 0.55 for tb in table_bboxes):
                    continue
                # Skip tiny chart/axis labels strictly inside a large image rect (keep captions!)
                if (
                    len(text) < 25
                    and len(text.split()) <= 2
                    and not re.match(r"^(?:fig(?:ure)?|table|图|表)\s*\.?\s*\d+", text, re.I)
                    and any(_bbox_overlaps_ratio(bbox, ib) >= 0.85 for ib in image_bboxes)
                ):
                    continue
                col = _classify_column(x0, x1, page_w)
                total_chars += len(text.replace(" ", "").replace("\n", ""))
                blocks.append(
                    {
                        "x": round(max(0.0, min(1.0, x0 / page_w)), 4),
                        "y": round(max(0.0, min(1.0, y0 / page_h)), 4),
                        "w": round(max(0.0, min(1.0, (x1 - x0) / page_w)), 4),
                        "h": round(max(0.0, min(1.0, (y1 - y0) / page_h)), 4),
                        "col": col,
                        "text": text,
                    }
                )

            # Column-aware reading order for blocks preview (full top -> left -> right -> full bottom)
            left_cnt = sum(1 for b in blocks if b["col"] == "left")
            right_cnt = sum(1 for b in blocks if b["col"] == "right")
            if left_cnt >= 2 and right_cnt >= 2:
                min_col_y = min(b["y"] for b in blocks if b["col"] in ("left", "right"))
                top_full = [b for b in blocks if b["col"] == "full" and b["y"] <= min_col_y]
                left_col = [b for b in blocks if b["col"] == "left"]
                right_col = [b for b in blocks if b["col"] == "right"]
                other_full = [b for b in blocks if b["col"] == "full" and b["y"] > min_col_y]
                ordered_blocks = (
                    sorted(top_full, key=lambda b: (b["y"], b["x"]))
                    + sorted(left_col, key=lambda b: (b["y"], b["x"]))
                    + sorted(right_col, key=lambda b: (b["y"], b["x"]))
                    + sorted(other_full, key=lambda b: (b["y"], b["x"]))
                )
            else:
                ordered_blocks = sorted(blocks, key=lambda b: (b["y"], b["x"]))

            raw_text = "\n\n".join(b["text"] for b in ordered_blocks)
            pages_out.append(
                {
                    "page": page_index + 1,
                    "raw_text": raw_text,
                    "blocks_json": json.dumps(ordered_blocks, ensure_ascii=False),
                }
            )

        if not meta_year and pages_out:
            ym = re.search(r"\b(19\d{2}|20[0-3]\d)\b", pages_out[0]["raw_text"][:2000])
            if ym:
                meta_year = ym.group(1)

        return {
            "page_count": doc.page_count,
            "title": "" if is_generic_title else meta_title,
            "authors": meta_author,
            "year": meta_year,
            "is_scanned": doc.page_count > 0 and total_chars < 80,
            "pages": pages_out,
        }
    finally:
        doc.close()
