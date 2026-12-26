from __future__ import annotations

import io
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple
from xml.sax.saxutils import escape

import pymupdf

from ..config import NOTE_IMAGES_DIR

_FONT_CN = "Microsoft YaHei"
_FONT_LATIN = "Calibri"
_FONT_MONO = "Consolas"
_NOTE_IMAGE_SRC_RE = re.compile(
    r"^/api/papers/([A-Za-z0-9_-]+)/note-images/([a-f0-9]{32}\.(?:png|jpg|webp|gif))$"
)
_MAX_IMG_EMU_WIDTH = 5_300_000  # ~5.8 inches (fits A4 with 1-inch margins)
_EMU_PER_PX = 9_525  # 96 DPI


def _xml_text(text: str) -> str:
    return escape(text or "", {'"': "&quot;"})


def _run_xml(
    text: str,
    *,
    bold: bool = False,
    italic: bool = False,
    strike: bool = False,
    underline: bool = False,
    code: bool = False,
    color: str | None = None,
    size_half_pt: int | None = None,
) -> str:
    if text == "":
        return ""
    rpr_parts: List[str] = []
    if code:
        rpr_parts.append(
            f'<w:rFonts w:ascii="{_FONT_MONO}" w:hAnsi="{_FONT_MONO}" w:eastAsia="{_FONT_CN}" w:cs="{_FONT_MONO}"/>'
        )
        rpr_parts.append('<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>')
        rpr_parts.append(f'<w:color w:val="{color or "0F172A"}"/>')
        if size_half_pt is None:
            size_half_pt = 19
    else:
        rpr_parts.append(
            f'<w:rFonts w:ascii="{_FONT_LATIN}" w:hAnsi="{_FONT_LATIN}" w:eastAsia="{_FONT_CN}" w:cs="{_FONT_CN}"/>'
        )
        if color:
            rpr_parts.append(f'<w:color w:val="{color}"/>')
    if bold:
        rpr_parts.append("<w:b/><w:bCs/>")
    if italic:
        rpr_parts.append("<w:i/><w:iCs/>")
    if strike:
        rpr_parts.append("<w:strike/>")
    if underline:
        rpr_parts.append('<w:u w:val="single"/>')
    if size_half_pt is not None:
        rpr_parts.append(f'<w:sz w:val="{size_half_pt}"/><w:szCs w:val="{size_half_pt}"/>')
    rpr = f"<w:rPr>{''.join(rpr_parts)}</w:rPr>"
    t_attr = (
        ' xml:space="preserve"'
        if (text.startswith(" ") or text.endswith(" ") or "  " in text)
        else ""
    )
    return f'<w:r>{rpr}<w:t{t_attr}>{_xml_text(text)}</w:t></w:r>'


def _inline_nodes_xml(
    content: List[Dict[str, Any]] | None,
    *,
    default_color: str | None = None,
    default_size: int | None = None,
    bold_override: bool = False,
) -> str:
    if not content:
        return ""
    parts: List[str] = []
    for node in content:
        if not isinstance(node, dict):
            continue
        ntype = node.get("type")
        if ntype == "hardBreak":
            parts.append("<w:r><w:br/></w:r>")
            continue
        if ntype != "text":
            continue
        text = str(node.get("text") or "")
        marks = {
            m.get("type")
            for m in (node.get("marks") or [])
            if isinstance(m, dict) and isinstance(m.get("type"), str)
        }
        parts.append(
            _run_xml(
                text,
                bold=bold_override or ("bold" in marks),
                italic="italic" in marks,
                strike="strike" in marks,
                underline="underline" in marks,
                code="code" in marks,
                color=default_color,
                size_half_pt=default_size,
            )
        )
    return "".join(parts)


def _paragraph_xml(
    inner_xml: str,
    *,
    style: str | None = None,
    space_before: int | None = None,
    space_after: int | None = None,
    line: int = 300,
    left_indent: int | None = None,
    hanging: int | None = None,
    shading: str | None = None,
    left_border: str | None = None,
    bottom_border: str | None = None,
    num_id: int | None = None,
    ilvl: int = 0,
    keep_next: bool = False,
    align: str | None = None,
) -> str:
    ppr: List[str] = []
    if style:
        ppr.append(f'<w:pStyle w:val="{style}"/>')
    if num_id is not None:
        ppr.append(f'<w:numPr><w:ilvl w:val="{min(max(ilvl, 0), 4)}"/><w:numId w:val="{num_id}"/></w:numPr>')
    if align:
        ppr.append(f'<w:jc w:val="{align}"/>')
    if left_border or bottom_border:
        borders: List[str] = []
        if left_border:
            borders.append(f'<w:left w:val="single" w:sz="18" w:space="10" w:color="{left_border}"/>')
        if bottom_border:
            borders.append(f'<w:bottom w:val="single" w:sz="6" w:space="6" w:color="{bottom_border}"/>')
        ppr.append(f"<w:pBdr>{''.join(borders)}</w:pBdr>")
    if shading:
        ppr.append(f'<w:shd w:val="clear" w:color="auto" w:fill="{shading}"/>')
    spacing_attrs = [f'w:line="{line}"', 'w:lineRule="auto"']
    if space_before is not None:
        spacing_attrs.append(f'w:before="{space_before}"')
    if space_after is not None:
        spacing_attrs.append(f'w:after="{space_after}"')
    ppr.append(f'<w:spacing {" ".join(spacing_attrs)}/>')
    if left_indent is not None or hanging is not None:
        ind_attrs: List[str] = []
        if left_indent is not None:
            ind_attrs.append(f'w:left="{left_indent}"')
        if hanging is not None:
            ind_attrs.append(f'w:hanging="{hanging}"')
        ppr.append(f'<w:ind {" ".join(ind_attrs)}/>')
    if keep_next:
        ppr.append("<w:keepNext/>")
    return f"<w:p><w:pPr>{''.join(ppr)}</w:pPr>{inner_xml}</w:p>"


class _MediaCollector:
    def __init__(self, expected_paper_id: str) -> None:
        self.expected_paper_id = expected_paper_id
        self.files: List[Tuple[str, bytes, str]] = []  # (zip_name, bytes, content_type)
        self.rels: List[Tuple[str, str]] = []  # (rId, target)
        self.extensions: Dict[str, str] = {}
        self._seq = 0

    def register_image(self, src: str, alt: str) -> Tuple[str, int, int, int] | None:
        m = _NOTE_IMAGE_SRC_RE.match(src or "")
        if not m:
            return None
        pid, filename = m.group(1), m.group(2)
        if pid != self.expected_paper_id:
            return None
        img_path = (NOTE_IMAGES_DIR / pid / filename).resolve()
        try:
            img_path.relative_to(NOTE_IMAGES_DIR.resolve())
        except ValueError:
            return None
        if not img_path.exists() or not img_path.is_file():
            return None

        raw = img_path.read_bytes()
        ext = Path(filename).suffix.lower().lstrip(".")
        try:
            pix = pymupdf.Pixmap(raw)
            px_w, px_h = max(1, int(pix.width)), max(1, int(pix.height))
            if ext not in ("png", "jpg"):
                if pix.n - pix.alpha > 3:
                    pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                raw = pix.tobytes("png")
                ext = "png"
        except Exception:
            # Fallback if Pixmap fails on unusual bytes
            px_w, px_h = 640, 360

        self._seq += 1
        media_name = f"image{self._seq}.{ext}"
        rel_id = f"rIdImg{self._seq}"
        content_type = "image/jpeg" if ext == "jpg" else f"image/{ext}"
        zip_ext = "jpeg" if ext == "jpg" else ext
        if ext == "jpg":
            media_name = f"image{self._seq}.jpeg"
            self.extensions["jpeg"] = "image/jpeg"
        else:
            self.extensions[zip_ext] = content_type

        self.files.append((f"word/media/{media_name}", raw, content_type))
        self.rels.append((rel_id, f"media/{media_name}"))

        cx = min(_MAX_IMG_EMU_WIDTH, px_w * _EMU_PER_PX)
        cy = max(1, int(cx * (px_h / max(1, px_w))))
        return rel_id, self._seq, cx, cy


def _image_drawing_xml(rel_id: str, doc_pr_id: int, cx: int, cy: int, alt: str) -> str:
    safe_alt = _xml_text((alt or "image")[:120])
    return (
        "<w:r><w:drawing>"
        '<wp:inline distT="0" distB="0" distL="0" distR="0" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
        f'<wp:extent cx="{cx}" cy="{cy}"/>'
        f'<wp:docPr id="{doc_pr_id}" name="Picture {doc_pr_id}" descr="{safe_alt}"/>'
        "<wp:cNvGraphicFramePr>"
        '<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>'
        "</wp:cNvGraphicFramePr>"
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        "<pic:nvPicPr>"
        f'<pic:cNvPr id="{doc_pr_id}" name="Picture {doc_pr_id}" descr="{safe_alt}"/>'
        "<pic:cNvPicPr/>"
        "</pic:nvPicPr>"
        "<pic:blipFill>"
        f'<a:blip r:embed="{rel_id}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>'
        "<a:stretch><a:fillRect/></a:stretch>"
        "</pic:blipFill>"
        "<pic:spPr>"
        f'<a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        "</pic:spPr>"
        "</pic:pic>"
        "</a:graphicData>"
        "</a:graphic>"
        "</wp:inline>"
        "</w:drawing></w:r>"
    )


def _render_table(node: Dict[str, Any], media: _MediaCollector) -> str:
    rows = [r for r in (node.get("content") or []) if isinstance(r, dict) and r.get("type") == "tableRow"]
    if not rows:
        return ""

    # Determine column count from first row
    max_cols = 1
    for r in rows:
        cols = 0
        for c in r.get("content") or []:
            if isinstance(c, dict) and c.get("type") in ("tableCell", "tableHeader"):
                span = int((c.get("attrs") or {}).get("colspan") or 1)
                cols += max(1, span)
        if cols > max_cols:
            max_cols = cols

    total_twips = 9026  # A4 printable width (11906 - 2*1440)
    col_twips = max(800, total_twips // max_cols)
    grid = "".join(f'<w:gridCol w:w="{col_twips}"/>' for _ in range(max_cols))

    rows_xml: List[str] = []
    for r in rows:
        cells = [
            c for c in (r.get("content") or [])
            if isinstance(c, dict) and c.get("type") in ("tableCell", "tableHeader")
        ]
        cells_xml: List[str] = []
        for c in cells:
            is_header = c.get("type") == "tableHeader"
            attrs = c.get("attrs") or {}
            colspan = max(1, int(attrs.get("colspan") or 1))
            cell_w = col_twips * colspan
            tcpr = [f'<w:tcW w:w="{cell_w}" w:type="dxa"/>']
            if colspan > 1:
                tcpr.append(f'<w:gridSpan w:val="{colspan}"/>')
            if is_header:
                tcpr.append('<w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>')
            tcpr.append(
                '<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/>'
                '<w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>'
            )
            tcpr.append('<w:vAlign w:val="center"/>')

            inner_blocks = _render_blocks(
                c.get("content") if isinstance(c.get("content"), list) else [],
                media=media,
                bold_override=is_header,
                compact=True,
            )
            if not inner_blocks:
                inner_blocks = [_paragraph_xml("", space_before=0, space_after=0, line=240)]
            cells_xml.append(f"<w:tc><w:tcPr>{''.join(tcpr)}</w:tcPr>{''.join(inner_blocks)}</w:tc>")
        rows_xml.append(f"<w:tr>{''.join(cells_xml)}</w:tr>")

    tbl_pr = (
        "<w:tblPr>"
        f'<w:tblW w:w="{total_twips}" w:type="dxa"/>'
        "<w:tblBorders>"
        '<w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
        '<w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
        '<w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        "</w:tblBorders>"
        '<w:tblLayout w:type="fixed"/>'
        "</w:tblPr>"
    )
    spacer = _paragraph_xml("", space_before=0, space_after=80, line=120)
    return f"<w:tbl>{tbl_pr}<w:tblGrid>{grid}</w:tblGrid>{''.join(rows_xml)}</w:tbl>{spacer}"


def _render_blocks(
    nodes: List[Dict[str, Any]],
    *,
    media: _MediaCollector,
    list_depth: int = 0,
    active_num_id: int | None = None,
    in_blockquote: bool = False,
    bold_override: bool = False,
    compact: bool = False,
) -> List[str]:
    out: List[str] = []
    for node in nodes:
        if not isinstance(node, dict):
            continue
        kind = node.get("type")
        content = node.get("content") if isinstance(node.get("content"), list) else []

        if kind == "image":
            attrs = node.get("attrs") or {}
            src = str(attrs.get("src") or "")
            alt = str(attrs.get("alt") or "")
            reg = media.register_image(src, alt)
            if reg is not None:
                rel_id, doc_pr_id, cx, cy = reg
                out.append(
                    _paragraph_xml(
                        _image_drawing_xml(rel_id, doc_pr_id, cx, cy, alt),
                        space_before=80,
                        space_after=40,
                        line=240,
                        align="center",
                    )
                )
                if alt:
                    out.append(
                        _paragraph_xml(
                            _run_xml(alt, italic=True, color="64748B", size_half_pt=18),
                            space_before=0,
                            space_after=100,
                            line=240,
                            align="center",
                        )
                    )
            continue

        if kind == "table":
            tbl_xml = _render_table(node, media)
            if tbl_xml:
                out.append(tbl_xml)
            continue

        if kind == "heading":
            level = (node.get("attrs") or {}).get("level", 2)
            if level not in (1, 2, 3):
                level = 2
            style = f"Heading{level}"
            size = {1: 32, 2: 26, 3: 23}[level]
            color = {1: "0F172A", 2: "0F766E", 3: "1E293B"}[level]
            runs = _inline_nodes_xml(content, default_color=color, default_size=size)
            out.append(
                _paragraph_xml(
                    runs,
                    style=style,
                    space_before=240 if level <= 2 else 180,
                    space_after=100,
                    keep_next=True,
                )
            )
            continue

        if kind == "paragraph":
            if in_blockquote:
                runs = _inline_nodes_xml(content, default_color="334155", default_size=21, bold_override=bold_override)
                out.append(
                    _paragraph_xml(
                        runs,
                        left_indent=360 + list_depth * 240,
                        left_border="0D9488",
                        shading="F0FDFA",
                        space_before=40,
                        space_after=60,
                        line=320,
                    )
                )
            elif active_num_id is not None:
                runs = _inline_nodes_xml(content, default_size=21, bold_override=bold_override)
                out.append(
                    _paragraph_xml(
                        runs,
                        num_id=active_num_id,
                        ilvl=max(0, list_depth - 1),
                        left_indent=360 + max(0, list_depth - 1) * 320,
                        hanging=240,
                        space_before=30,
                        space_after=60,
                        line=300,
                    )
                )
            else:
                runs = _inline_nodes_xml(content, default_size=20 if compact else 21, bold_override=bold_override)
                out.append(
                    _paragraph_xml(
                        runs,
                        space_before=0 if compact else 40,
                        space_after=0 if compact else 100,
                        line=240 if compact else 320,
                    )
                )
            continue

        if kind == "blockquote":
            rendered = _render_blocks(
                content,
                media=media,
                list_depth=list_depth,
                active_num_id=None,
                in_blockquote=True,
            )
            if rendered:
                out.extend(rendered)
            continue

        if kind in ("bulletList", "orderedList"):
            num_id = 1 if kind == "bulletList" else 2
            for item in content:
                if not isinstance(item, dict) or item.get("type") != "listItem":
                    continue
                item_content = item.get("content") if isinstance(item.get("content"), list) else []
                out.extend(
                    _render_blocks(
                        item_content,
                        media=media,
                        list_depth=list_depth + 1,
                        active_num_id=num_id,
                        in_blockquote=in_blockquote,
                    )
                )
            continue

        if kind == "codeBlock":
            raw_lines = "".join(
                str(child.get("text") or "")
                for child in content
                if isinstance(child, dict) and child.get("type") == "text"
            ).split("\n")
            if not raw_lines:
                raw_lines = [""]
            for i, line in enumerate(raw_lines):
                run = _run_xml(line or " ", code=True, color="0F172A", size_half_pt=19)
                out.append(
                    _paragraph_xml(
                        run,
                        left_indent=240,
                        shading="F1F5F9",
                        left_border="94A3B8",
                        space_before=60 if i == 0 else 0,
                        space_after=80 if i == len(raw_lines) - 1 else 0,
                        line=260,
                    )
                )
            continue

        if kind == "horizontalRule":
            out.append(
                _paragraph_xml(
                    "",
                    bottom_border="CBD5E1",
                    space_before=120,
                    space_after=120,
                    line=120,
                )
            )
            continue

        if content:
            out.extend(
                _render_blocks(
                    content,
                    media=media,
                    list_depth=list_depth,
                    active_num_id=active_num_id,
                    in_blockquote=in_blockquote,
                    bold_override=bold_override,
                    compact=compact,
                )
            )

    return out


_RELS_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

_STYLES_XML = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="{_FONT_LATIN}" w:hAnsi="{_FONT_LATIN}" w:eastAsia="{_FONT_CN}" w:cs="{_FONT_CN}"/>
        <w:sz w:val="21"/><w:szCs w:val="21"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr><w:spacing w:after="100" w:line="320" w:lineRule="auto"/></w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:rPr><w:b/><w:bCs/><w:sz w:val="36"/><w:szCs w:val="36"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:rPr><w:b/><w:bCs/><w:sz w:val="26"/><w:szCs w:val="26"/><w:color w:val="0F766E"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:rPr><w:b/><w:bCs/><w:sz w:val="23"/><w:szCs w:val="23"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
</w:styles>"""

_NUMBERING_XML = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:multiLevelType w:val="hybridMultilevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="240"/></w:pPr><w:rPr><w:rFonts w:ascii="{_FONT_LATIN}" w:hAnsi="{_FONT_LATIN}" w:eastAsia="{_FONT_CN}"/></w:rPr></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="◦"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="780" w:hanging="240"/></w:pPr><w:rPr><w:rFonts w:ascii="{_FONT_LATIN}" w:hAnsi="{_FONT_LATIN}" w:eastAsia="{_FONT_CN}"/></w:rPr></w:lvl>
    <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="▪"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1140" w:hanging="240"/></w:pPr><w:rPr><w:rFonts w:ascii="{_FONT_LATIN}" w:hAnsi="{_FONT_LATIN}" w:eastAsia="{_FONT_CN}"/></w:rPr></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:multiLevelType w:val="hybridMultilevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="240"/></w:pPr></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="780" w:hanging="240"/></w:pPr></w:lvl>
    <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%3."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1140" w:hanging="240"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>"""


def build_study_note_docx(paper: Dict[str, Any], document: Dict[str, Any]) -> bytes:
    """Convert paper metadata + Tiptap study-note JSON (incl. tables & note images) into a valid OOXML .docx."""
    paper_id = str(paper.get("id") or "")
    title = str(paper.get("title") or "未命名论文").strip()
    meta_items: List[str] = []
    if paper.get("authors"):
        meta_items.append(f"作者：{paper['authors']}")
    if paper.get("year"):
        meta_items.append(f"年份：{paper['year']}")
    if paper.get("venue"):
        meta_items.append(f"来源：{paper['venue']}")
    if paper.get("doi"):
        meta_items.append(f"DOI：{paper['doi']}")
    export_date = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")
    meta_items.append(f"导出时间：{export_date}")

    media = _MediaCollector(paper_id)

    body_parts: List[str] = [
        _paragraph_xml(
            _run_xml(f"{title} — 学习笔记", bold=True, color="0F172A", size_half_pt=36),
            style="Title",
            space_before=0,
            space_after=100,
            line=360,
        )
    ]
    for meta_line in meta_items:
        body_parts.append(
            _paragraph_xml(
                _run_xml(meta_line, color="475569", size_half_pt=19),
                space_before=0,
                space_after=30,
                line=260,
            )
        )
    body_parts.append(
        _paragraph_xml(
            "",
            bottom_border="CBD5E1",
            space_before=80,
            space_after=180,
            line=100,
        )
    )

    content = document.get("content") if isinstance(document.get("content"), list) else []
    rendered = _render_blocks(content, media=media)
    if not rendered:
        rendered.append(_paragraph_xml(_run_xml("（暂无笔记内容）", color="94A3B8", italic=True)))
    body_parts.extend(rendered)

    body_parts.append(
        '<w:sectPr>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
        '</w:sectPr>'
    )

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:body>{"".join(body_parts)}</w:body>'
        '</w:document>'
    )

    extra_defaults = "".join(
        f'  <Default Extension="{ext}" ContentType="{ctype}"/>\n'
        for ext, ctype in media.extensions.items()
    )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        '  <Default Extension="xml" ContentType="application/xml"/>\n'
        f"{extra_defaults}"
        '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>\n'
        '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n'
        '  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>\n'
        '</Types>'
    )

    extra_rels = "".join(
        f'  <Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{target}"/>\n'
        for rid, target in media.rels
    )
    doc_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>\n'
        '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>\n'
        f"{extra_rels}"
        '</Relationships>'
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", _RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", doc_rels_xml)
        zf.writestr("word/styles.xml", _STYLES_XML)
        zf.writestr("word/numbering.xml", _NUMBERING_XML)
        zf.writestr("word/document.xml", document_xml)
        for zip_name, raw_bytes, _ctype in media.files:
            zf.writestr(zip_name, raw_bytes)
    return buf.getvalue()


def build_bibliography_docx(
    style_name: str,
    heading: str,
    entries: List[Dict[str, Any]],
) -> bytes:
    """Build a valid OOXML Word (.docx) bibliography with hanging indents and italics."""
    body_parts: List[str] = [
        _paragraph_xml(
            _run_xml(heading or "参考文献", bold=True, color="0F172A", size_half_pt=32),
            style="Title",
            space_before=0,
            space_after=80,
            line=320,
        ),
        _paragraph_xml(
            _run_xml(
                f"格式：{style_name} · 共 {len(entries)} 篇",
                color="64748B",
                size_half_pt=18,
            ),
            bottom_border="CBD5E1",
            space_before=0,
            space_after=180,
            line=260,
        ),
    ]

    for entry in entries:
        segments = entry.get("segments") if isinstance(entry, dict) else []
        runs: List[str] = []
        for seg in segments or []:
            if not isinstance(seg, dict):
                continue
            text = str(seg.get("text") or "")
            if not text:
                continue
            rpr_parts: List[str] = [
                '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun" w:cs="Times New Roman"/>',
                '<w:color w:val="0F172A"/>',
                '<w:sz w:val="21"/><w:szCs w:val="21"/>',
            ]
            if seg.get("bold"):
                rpr_parts.append("<w:b/><w:bCs/>")
            if seg.get("italic"):
                rpr_parts.append("<w:i/><w:iCs/>")
            t_attr = (
                ' xml:space="preserve"'
                if (text.startswith(" ") or text.endswith(" ") or "  " in text)
                else ""
            )
            runs.append(f'<w:r><w:rPr>{"".join(rpr_parts)}</w:rPr><w:t{t_attr}>{_xml_text(text)}</w:t></w:r>')
        body_parts.append(
            _paragraph_xml(
                "".join(runs),
                space_before=0,
                space_after=90,
                line=360,
                left_indent=420,
                hanging=420,
            )
        )

    body_parts.append(
        '<w:sectPr>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>'
        '</w:sectPr>'
    )

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:body>{"".join(body_parts)}</w:body>'
        '</w:document>'
    )

    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        '  <Default Extension="xml" ContentType="application/xml"/>\n'
        '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>\n'
        '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n'
        '  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>\n'
        '</Types>'
    )

    doc_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>\n'
        '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>\n'
        '</Relationships>'
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml)
        zf.writestr("_rels/.rels", _RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", doc_rels_xml)
        zf.writestr("word/styles.xml", _STYLES_XML)
        zf.writestr("word/numbering.xml", _NUMBERING_XML)
        zf.writestr("word/document.xml", document_xml)
    return buf.getvalue()
