import re
from typing import Any, Dict, List

RIS_LINE_RE = re.compile(r"^([A-Z0-9]{2})\s{1,2}-\s?(.*)$")


def normalize_doi(raw: str) -> str:
    s = (raw or "").strip()
    s = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", s, flags=re.I)
    s = re.sub(r"^doi:\s*", "", s, flags=re.I)
    return s.strip().rstrip(".,;")


def _extract_year(raw: str) -> str:
    m = re.search(r"(19|20)\d{2}", raw or "")
    return m.group(0) if m else ""


def parse_ris_text(text: str) -> List[Dict[str, Any]]:
    """Parse standard RIS bibliography text into normalized paper metadata dicts."""
    if not text:
        return []

    cleaned = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    records: List[Dict[str, Any]] = []
    cur: Dict[str, Any] = {}
    last_tag = ""

    def flush() -> None:
        nonlocal cur, last_tag
        if not cur:
            return
        title = (cur.get("title") or "").strip()
        doi = normalize_doi(cur.get("doi") or "")
        if not title and not doi:
            cur = {}
            last_tag = ""
            return
        authors_list = cur.get("authors") or []
        keywords_list = cur.get("tags") or []
        # Deduplicate tags preserving order
        seen = set()
        dedup_tags = []
        for t in keywords_list:
            tt = t.strip()
            if tt and tt.lower() not in seen:
                seen.add(tt.lower())
                dedup_tags.append(tt)

        records.append(
            {
                "ref_type": (cur.get("ref_type") or "JOUR").strip(),
                "title": title or f"DOI: {doi}",
                "authors": ", ".join(authors_list),
                "year": _extract_year(cur.get("year") or ""),
                "venue": (cur.get("venue") or "").strip(),
                "abstract": (cur.get("abstract") or "").strip(),
                "doi": doi,
                "url": (cur.get("url") or "").strip(),
                "tags": dedup_tags,
            }
        )
        cur = {}
        last_tag = ""

    for line in cleaned.split("\n"):
        m = RIS_LINE_RE.match(line)
        if m:
            tag = m.group(1).upper()
            val = m.group(2).strip()
            if tag == "TY":
                if cur:
                    flush()
                cur = {"ref_type": val or "JOUR", "authors": [], "tags": []}
                last_tag = "TY"
                continue
            if tag == "ER":
                flush()
                continue

            if not cur:
                cur = {"ref_type": "JOUR", "authors": [], "tags": []}

            if tag in ("TI", "T1", "CT"):
                if not cur.get("title"):
                    cur["title"] = val
                    last_tag = "title"
            elif tag in ("AU", "A1", "A2"):
                if val:
                    cur["authors"].append(val)
                last_tag = "authors"
            elif tag in ("PY", "Y1", "DA"):
                if not cur.get("year") or (tag == "PY" and val):
                    cur["year"] = val
                last_tag = "year"
            elif tag in ("JO", "JF", "T2", "JA", "J1"):
                if not cur.get("venue"):
                    cur["venue"] = val
                    last_tag = "venue"
            elif tag in ("AB", "N2"):
                if val:
                    cur["abstract"] = (
                        f"{cur['abstract']}\n{val}" if cur.get("abstract") else val
                    )
                last_tag = "abstract"
            elif tag == "DO":
                if val:
                    cur["doi"] = val
                last_tag = "doi"
            elif tag == "KW":
                if val:
                    # Split semicolon/comma-only keyword lines if needed
                    cur["tags"].append(val)
                last_tag = "tags"
            elif tag in ("UR", "L1"):
                if not cur.get("url") and val:
                    cur["url"] = val
                last_tag = "url"
            else:
                last_tag = ""
        elif line.strip() and cur and last_tag in ("title", "abstract", "venue"):
            cur[last_tag] = f"{cur.get(last_tag, '')} {line.strip()}".strip()

    if cur:
        flush()

    return records
