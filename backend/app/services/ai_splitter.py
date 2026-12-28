import json
import re
from typing import Any, Dict, List, Optional, Tuple

from .ai_protocols import complete_once
from .pdf_extractor import extract_boundary_snippet

PROMPT_PRESETS: List[Dict[str, str]] = [
    {
        "id": "academic_accurate",
        "label": "学术精译（默认）",
        "description": "忠实准确、术语规范、保留公式与引用编号",
        "system": (
            "你是一名精通计算机、工程与自然科学的学术论文翻译专家。请将英文论文段落精准、专业、自然地翻译为简体中文："
            "完整保留数学公式、变量符号、LaTeX 片段、图表引用（如 Fig. 1 / Table 2）和文献引用标记（如 [1, 2]）；"
            "遇到领域专有名词可在必要时于括号中保留英文缩写。"
        ),
    },
    {
        "id": "academic_readable",
        "label": "流畅意译",
        "description": "中文行文更通顺易读，适合快速浏览",
        "system": (
            "你是一名擅长将学术论文转化为流畅中文的科学译者。请在保持原意准确的前提下，按中文阅读习惯重组长难句，"
            "使译文通顺易懂。保留公式、变量符号与引用编号。"
        ),
    },
    {
        "id": "bilingual_literal",
        "label": "逐句精读",
        "description": "贴近原文语序，适合对照学习英文学术写作",
        "system": (
            "你是一名学术英语精读助教。请采用尽量贴近英文原句结构与逻辑顺序的方式将段落译为简体中文，"
            "方便读者逐句对照学习学术写作表达。保留公式与引用编号。"
        ),
    },
]

_PRESET_MAP = {p["id"]: p["system"] for p in PROMPT_PRESETS}
_VALID_KINDS = {
    "title",
    "heading",
    "abstract",
    "paragraph",
    "caption",
    "reference",
    "metadata",
    "table",
}


def _get_style_instruction(prompt_preset: str, custom_prompt: str, target_lang: str) -> str:
    base = (custom_prompt or "").strip() or _PRESET_MAP.get(
        prompt_preset, _PRESET_MAP["academic_accurate"]
    )
    if target_lang and target_lang != "zh-CN":
        base += f"\n目标翻译语言：{target_lang}。"
    return base


def _glossary_block(text: str, glossary_items: List[Dict[str, Any]]) -> str:
    if not glossary_items:
        return ""
    lower_text = (text or "").lower()
    matched = [
        g for g in glossary_items
        if (g.get("source_term") or "").strip()
        and (g["source_term"].strip().lower() in lower_text)
    ]
    if not matched:
        return ""
    lines = [f"- {g['source_term']} => {g['target_term']}" for g in matched]
    return "\n\n请严格遵循以下术语对照：\n" + "\n".join(lines)


_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_ABBREV_END_RE = re.compile(
    r"(?:^|[\s(（\[])(?:fig|figs|eq|eqs|ref|refs|sec|tab|no|vs|al|e\.g|i\.e|et\s+al|dr|prof|mr|mrs|ms|cf|approx)\.$",
    re.IGNORECASE,
)
_HEADING_LIKE_START_RE = re.compile(
    r"^(?:\d+(?:\.\d+)*\s+[A-Z\u4e00-\u9fff]|(?:Figure|Fig\.|Table|Algorithm|Theorem|Lemma|Definition|Section|Sec\.)\s*\d+|(?:图|表|算法|定理|引理|定义)\s*\d+)",
)
_SENTENCE_END_CHARS = set(".!?。！？:：;；")
_CLOSING_WRAP_CHARS = set("\"'”’」』）】)]")
_CN_NON_TERMINAL_END = set("，、；：,;")
_CN_OPENING_START = set("（《“「『(")


def join_cross_page_text(first_text: str, second_text: str) -> str:
    """Join two paragraphs split across a page break, removing trailing soft hyphens."""
    a = (first_text or "").strip()
    b = (second_text or "").strip()
    if not a:
        return b
    if not b:
        return a
    if re.search(r"[A-Za-z][-\u2010]$", a) and re.match(r"^[a-z]", b):
        return a[:-1] + b
    # Avoid injecting an ASCII space between adjacent CJK characters/punctuation
    if (_CJK_CHAR_RE.search(a[-1]) or a[-1] in "，。、；：！？）》”’」』") and (
        _CJK_CHAR_RE.search(b[0]) or b[0] in _CN_OPENING_START
    ):
        return a + b
    return f"{a} {b}"


def _has_true_sentence_end(text: str) -> bool:
    """Return True only when text clearly terminates a sentence (bare `]` / `)` like `[12]` is NOT terminal)."""
    s = (text or "").strip()
    if not s:
        return False
    # Common academic abbreviations ending with '.' are usually mid-sentence
    if _ABBREV_END_RE.search(s):
        return False
    last = s[-1]
    if last in _SENTENCE_END_CHARS:
        return True
    if last in _CLOSING_WRAP_CHARS:
        # Walk backwards through consecutive closing quotes/brackets to check the char inside
        i = len(s) - 1
        while i >= 0 and s[i] in _CLOSING_WRAP_CHARS:
            i -= 1
        if i >= 0 and s[i] in _SENTENCE_END_CHARS:
            return True
        return False
    return False


def looks_like_cross_page_break(prev_text: str, next_text: str) -> bool:
    """Heuristically decide whether two body paragraphs on adjacent pages belong to one broken paragraph."""
    a = (prev_text or "").strip()
    b = (next_text or "").strip()
    if not a or not b:
        return False

    # 1. Hyphenated word split across page boundary
    if a[-1] in ("-", "\u2010") and re.match(r"^[A-Za-z]", b):
        return True

    # 2. Explicit lowercase / continuation punctuation start on next page
    if re.match(r"^[a-z,;)]", b):
        return True

    # 3. Chinese continuation: ends with CJK char or Chinese non-terminal comma/pause
    if (bool(_CJK_CHAR_RE.search(a[-1])) or a[-1] in _CN_NON_TERMINAL_END) and (
        bool(_CJK_CHAR_RE.search(b[0])) or b[0] in _CN_OPENING_START
    ):
        return True

    # 4. Missing true sentence-ending punctuation (handles `[12]` / `(Fig. 2)` / abbreviations)
    if not _has_true_sentence_end(a):
        if not _HEADING_LIKE_START_RE.match(b):
            return True

    return False


def find_cross_page_candidates(paragraphs: List[Dict[str, Any]]) -> List[Tuple[Dict[str, Any], Dict[str, Any]]]:
    """
    Scan all pages of a paper and find candidate cross-page broken body paragraph pairs.
    Skips trailing/leading captions, headings, titles, and references on page boundaries.
    """
    by_page: Dict[int, List[Dict[str, Any]]] = {}
    for p in paragraphs:
        pg = int(p.get("page") or 0)
        if pg <= 0:
            continue
        by_page.setdefault(pg, []).append(p)

    for pg in by_page:
        by_page[pg].sort(key=lambda r: int(r.get("idx") or 0))

    candidates: List[Tuple[Dict[str, Any], Dict[str, Any]]] = []
    for pg in sorted(by_page.keys()):
        next_pg = pg + 1
        if next_pg not in by_page:
            continue
        curr_body = [
            p
            for p in by_page[pg]
            if (p.get("kind") or "paragraph") == "paragraph" and (p.get("source_text") or "").strip()
        ]
        next_body = [
            p
            for p in by_page[next_pg]
            if (p.get("kind") or "paragraph") == "paragraph" and (p.get("source_text") or "").strip()
        ]
        if not curr_body or not next_body:
            continue
        first = curr_body[-1]
        second = next_body[0]
        if looks_like_cross_page_break(first.get("source_text") or "", second.get("source_text") or ""):
            candidates.append((first, second))
    return candidates


def get_adjacent_page_context(conn: Any, paper_id: str, page_num: int) -> Tuple[str, str]:
    """
    Collect clean context snippets from page_num - 1 (tail) and page_num + 1 (head)
    so AI can keep cross-page translation continuous without duplicating adjacent text.
    """
    prev_context = ""
    if page_num > 1:
        prev_paras = conn.execute(
            """
            SELECT source_text, translated_text FROM paragraphs
            WHERE paper_id = ? AND page = ? AND kind != 'reference'
            ORDER BY idx DESC LIMIT 2
            """,
            (paper_id, page_num - 1),
        ).fetchall()
        if prev_paras:
            parts: List[str] = []
            for r in reversed(prev_paras):
                src = (r["source_text"] or "").strip()
                tr = (r["translated_text"] or "").strip()
                if not src:
                    continue
                if tr:
                    parts.append(f"原文：{src}\n译文：{tr}")
                else:
                    parts.append(f"原文：{src}")
            prev_context = "\n---\n".join(parts)[-600:].strip()
        else:
            prev_pg = conn.execute(
                "SELECT raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
                (paper_id, page_num - 1),
            ).fetchone()
            if prev_pg:
                prev_context = extract_boundary_snippet(
                    prev_pg["blocks_json"] or "[]",
                    prev_pg["raw_text"] or "",
                    side="tail",
                    max_chars=480,
                )

    next_context = ""
    next_para = conn.execute(
        """
        SELECT source_text FROM paragraphs
        WHERE paper_id = ? AND page = ? AND kind != 'reference'
        ORDER BY idx ASC LIMIT 1
        """,
        (paper_id, page_num + 1),
    ).fetchone()
    if next_para and (next_para["source_text"] or "").strip():
        next_context = (next_para["source_text"] or "").strip()[:480]
    else:
        next_pg = conn.execute(
            "SELECT raw_text, blocks_json FROM paper_pages WHERE paper_id = ? AND page = ?",
            (paper_id, page_num + 1),
        ).fetchone()
        if next_pg:
            next_context = extract_boundary_snippet(
                next_pg["blocks_json"] or "[]",
                next_pg["raw_text"] or "",
                side="head",
                max_chars=480,
            )

    return prev_context, next_context


def build_page_split_translate_prompt(
    paper_title: str,
    page_num: int,
    blocks_text: str,
    mode: str = "split_and_translate",
    target_lang: str = "zh-CN",
    prompt_preset: str = "academic_accurate",
    custom_prompt: str = "",
    glossary_items: Optional[List[Dict[str, Any]]] = None,
    skip_references: bool = True,
    prev_context: str = "",
    next_context: str = "",
) -> Tuple[str, str]:
    style = _get_style_instruction(prompt_preset, custom_prompt, target_lang)
    g_block = _glossary_block(blocks_text, glossary_items or [])

    if mode == "split_only":
        system_prompt = (
            "你是一个顶尖的学术 PDF 版面重建专家。我会给你一页带有位置标注（left/right/full 和纵向坐标 y=0~1）的 PDF 文本块。\n"
            "请你严格按人类真实阅读顺序将其整理重组为干净的逻辑段落：\n"
            "1. 双栏论文必须先完整读完左栏（left，从上到下），再读右栏（right，从上到下）；跨栏标题/摘要/宽图注（full）按 y 坐标放在正确位置。\n"
            "2. 合并被硬换行打断的同一自然段，修复行尾连字符断词（如 algo-\\nrithm → algorithm）。\n"
            "3. 去除重复页眉、页脚、页码和无关水印噪音；**纯图片及图内坐标轴数字/短标签不要提取**（仅保留完整说明性图注 `caption`）。\n"
            "4. **期刊信息与作者信息（`metadata`）**：期刊名、卷期页码、收稿/录用/发表日期、DOI、版权声明、作者姓名、单位、邮箱、通信作者等整块合并保留。\n"
            "5. **表格（`table`）**：保留标准 Markdown 表格格式（`| 列1 | 列2 |\\n| --- | --- |\\n| ... |`），勿拆成散句。\n"
            "6. 保持原文完整，不要改写或翻译，不要漏掉任何正文段落、公式、图表标题或小节标题。\n"
            "7. 输出格式严格为 **JSON Lines (NDJSON)**：每一行一个合法的紧凑 JSON 对象，禁止使用 Markdown 代码块，禁止输出任何说明文字：\n"
            '{"kind":"title|heading|abstract|paragraph|caption|reference|metadata|table","source":"整理后的完整英文段落"}\n'
            "务必保证 JSON 字符串内双引号与换行正确转义。"
        )
    else:
        ref_rule = (
            "6. 对于 References / 参考文献条目（kind=\"reference\"），保留 source，将 translation 留空 \"\" 以节省时间。"
            if skip_references
            else "6. 对于 References 条目也给出简洁译文或保留作者/年份/标题信息。"
        )
        cross_page_rule = (
            "\n8. **跨页连贯性规则**：若下方提供了「上一页末尾参考」或「下一页开头参考」，它们仅作语境衔接与指代/术语一致参考，**绝对禁止重复输出它们**。"
            "若本页开头接续上一页未完句子，译文应自然承接主语、代词与术语；"
            "若本页末尾句子尚未结束（跨到下一页），请结合下一页开头把握中文语序，但不要把未完句强行补成完整句号。"
            if (prev_context or next_context)
            else ""
        )
        system_prompt = (
            f"{style}{g_block}\n\n"
            "任务：我将提供一页带有位置标注（left/right/full 和纵向坐标 y=0~1）的 PDF 文本块。\n"
            "请你**同时完成版面段落拆分与 1:1 对应翻译**，严格遵守：\n"
            "1. 正确识别单栏/双栏布局：双栏必须先完整读完左栏（left 从上到下），再读右栏（right 从上到下）；跨栏内容（full）按纵向位置归位。绝对禁止把左右两栏横向拼成一句话！\n"
            "2. 合并被换行切断的同一自然段，修复行尾连字符断词（如 opti-\\nmization → optimization），剔除页眉、页脚、页码噪音。\n"
            "3. 每一个逻辑段落输出一个独立对象，确保 `source`（干净英文原文）与 `translation`（对应中文译文）严格 **1 比 1 一一对应**，不得合并或错位。\n"
            "4. **期刊与作者信息（`kind=\"metadata\"`）**：期刊名、卷期页码、收稿/录用/发表日期、DOI、版权信息、作者姓名、单位、邮箱、通信作者、基金声明等，**整块合并保留在 `source`，不要翻译，`translation` 留空 `\"\"`**。\n"
            "5. **表格（`kind=\"table\"`）**：若文本块标有 `| TABLE` 或本身为表格，`source` 保持标准 Markdown 表格格式（`| 列1 | 列2 |\\n| --- | --- |\\n| ... |`），`translation` **必须严格保持相同列数、行数与 Markdown 表格语法**，仅翻译表头与文字单元格，保留数字、单位、指标名与模型缩写。\n"
            "6. **图片过滤**：纯图片区域及图片内部的坐标轴数字、图例短标**不要提取、不要翻译**；仅保留完整说明性的图注/表题（`kind=\"caption\"`）。\n"
            "7. 输出格式严格为 **JSON Lines (NDJSON)**：每一行一个合法紧凑 JSON 对象，禁止使用 ```json 代码块，禁止输出任何解释、前言或总结：\n"
            '{"kind":"title|heading|abstract|paragraph|caption|reference|metadata|table","source":"整理后的完整原文","translation":"对应的精准译文"}\n'
            "8. kind 只能取：title、heading、abstract、paragraph、caption、reference、metadata、table。\n"
            f"{ref_rule}\n"
            "9. 务必保证 JSON 字符串内的引号、反斜杠（如 LaTeX 命令 \\alpha 写作 \\\\alpha）正确转义。"
            f"{cross_page_rule}"
        )

    title_hint = f"论文标题：《{paper_title}》\n" if paper_title else ""
    ctx_parts: List[str] = []
    if prev_context.strip():
        ctx_parts.append(
            f"[上一页末尾参考（仅作上下文衔接，禁止重复输出）]\n{prev_context.strip()}"
        )
    if next_context.strip():
        ctx_parts.append(
            f"[下一页开头参考（仅作断句语义参考，禁止重复输出）]\n{next_context.strip()}"
        )
    ctx_block = ("\n\n".join(ctx_parts) + "\n\n") if ctx_parts else ""
    user_prompt = (
        f"{title_hint}当前处理：第 {page_num} 页\n"
        f"{ctx_block}"
        f"以下为本页提取的带位置标注文本块（请勿输出标注标签如 [B1 | left | y=...]）：\n\n"
        f"{blocks_text}"
    )
    return system_prompt, user_prompt


def build_single_paragraph_translate_prompt(
    source_text: str,
    paper_title: str = "",
    prev_text: str = "",
    prev_translated: str = "",
    next_text: str = "",
    target_lang: str = "zh-CN",
    prompt_preset: str = "academic_accurate",
    custom_prompt: str = "",
    glossary_items: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[str, str]:
    style = _get_style_instruction(prompt_preset, custom_prompt, target_lang)
    g_block = _glossary_block(source_text, glossary_items or [])
    is_table = bool(
        re.search(r"^\s*\|.+\|\s*\n\s*\|[\s:\-|]+\|\s*$", source_text or "", re.M)
    )
    table_rule = (
        "\n注意：待翻译内容是 Markdown 表格，必须严格保持相同的列数、行数、表头分隔行与竖线 `|` 格式，"
        "仅翻译表头与文本单元格，保留数字、单位、指标名与缩写。"
        if is_table
        else ""
    )
    system_prompt = (
        f"{style}{g_block}{table_rule}\n\n"
        "严格仅输出译文正文，不要输出任何前言、解释、标题或引号。"
    )
    ctx = []
    if paper_title:
        ctx.append(f"论文标题（仅作参考）：{paper_title}")
    if prev_text:
        ctx.append(f"上一段末尾原文（仅作指代与术语连贯参考）：{prev_text[-260:]}")
    if prev_translated:
        ctx.append(f"上一段末尾译文（保持术语与语气一致）：{prev_translated[-220:]}")
    if next_text:
        ctx.append(f"下一段开头原文（仅作跨页语序与语义参考，勿翻译此部分）：{next_text[:260]}")
    user_prompt = (
        "\n".join(ctx) + "\n\n请翻译以下段落：\n" + source_text
        if ctx
        else source_text
    )
    return system_prompt, user_prompt


def build_explain_prompt(source_text: str, paper_title: str = "") -> Tuple[str, str]:
    system_prompt = (
        "你是一名耐心的学术论文精读导师。请用简洁清晰的简体中文（不超过 200 字）帮助理解该段落：\n"
        "1. 一句话概括本段核心意思；\n"
        "2. 如含关键术语、长难句或方法要点，用 1-3 条简短要点说明。"
    )
    user_prompt = (
        f"论文：《{paper_title}》\n\n请解读以下段落：\n{source_text}"
        if paper_title
        else f"请解读以下段落：\n{source_text}"
    )
    return system_prompt, user_prompt


class IncrementalJsonObjectExtractor:
    """
    Stateful streaming parser that extracts complete JSON objects from LLM output deltas.
    Handles pure NDJSON, markdown-fenced blocks, and accidental JSON arrays `[ {...}, {...} ]`.
    """

    def __init__(self) -> None:
        self._buf = ""
        self._in_str = False
        self._escape = False
        self._depth = 0
        self._obj_start = -1

    def feed(self, chunk: str) -> List[Dict[str, str]]:
        if not chunk:
            return []
        self._buf += chunk
        results: List[Dict[str, str]] = []
        i = 0
        length = len(self._buf)

        # Resume scanning from beginning of current buffer safely by resetting state when _obj_start == -1
        self._in_str = False
        self._escape = False
        self._depth = 0
        start_idx = -1
        consumed_up_to = 0

        while i < length:
            ch = self._buf[i]
            if self._in_str:
                if self._escape:
                    self._escape = False
                elif ch == "\\":
                    self._escape = True
                elif ch == '"':
                    self._in_str = False
            else:
                if ch == '"' and self._depth > 0:
                    self._in_str = True
                elif ch == "{":
                    if self._depth == 0:
                        start_idx = i
                    self._depth += 1
                elif ch == "}" and self._depth > 0:
                    self._depth -= 1
                    if self._depth == 0 and start_idx != -1:
                        raw_obj = self._buf[start_idx : i + 1]
                        parsed = self._try_parse_paragraph(raw_obj)
                        if parsed is not None:
                            results.append(parsed)
                        consumed_up_to = i + 1
                        start_idx = -1
            i += 1

        if consumed_up_to > 0:
            self._buf = self._buf[consumed_up_to:]
        elif len(self._buf) > 50000 and start_idx == -1:
            # Prevent unbounded garbage buffering
            self._buf = ""

        # Recompute unclosed-object state on remaining buffer using string-aware scan
        in_str = False
        esc = False
        depth = 0
        for ch in self._buf:
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"' and depth > 0:
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}" and depth > 0:
                    depth -= 1
        self._depth = depth
        self._in_str = in_str
        self._escape = esc

        return results

    def has_unclosed_object(self) -> bool:
        """True if the buffered tail ends inside an unclosed JSON object (string-aware)."""
        return self._depth > 0

    def _try_parse_paragraph(self, raw: str) -> Optional[Dict[str, str]]:
        data = None
        try:
            data = json.loads(raw)
        except Exception:
            # Common LLM slip: unescaped single backslash inside LaTeX (\alpha, \sum, etc.)
            try:
                fixed = re.sub(r'\\(?!["\\/bfnrtu])', r"\\\\", raw)
                data = json.loads(fixed)
            except Exception:
                return None

        if not isinstance(data, dict):
            return None
        source = data.get("source")
        if not isinstance(source, str) or not source.strip():
            return None
        kind = str(data.get("kind") or "paragraph").strip().lower()
        if kind not in _VALID_KINDS:
            kind = "paragraph"
        translation = data.get("translation")
        return {
            "kind": kind,
            "source": source.strip(),
            "translation": translation.strip() if isinstance(translation, str) else "",
        }


async def extract_metadata_with_ai(
    provider: Dict[str, Any], first_pages_text: str
) -> Dict[str, Any]:
    system_prompt = (
        "你是一个学术论文元数据提取器。根据提供的论文前两页文本，返回合法的 JSON 对象，"
        "不要包含 Markdown 代码块或任何多余文字。"
        '字段：{"title": string, "authors": string, "year": string, "venue": string, "abstract": string, "doi": string, "tags": string[]}。'
        '其中 authors 用逗号分隔，tags 给出 2-5 个简洁主题标签；找不到的字段填 "" 或 []。'
    )
    raw = await complete_once(
        {**provider, "temperature": 0, "max_tokens": 1200},
        system_prompt,
        f"请提取以下论文文本的元数据：\n\n{first_pages_text[:6000]}",
        timeout_sec=45.0,
    )
    cleaned = (raw or "").strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.I)
    if fence:
        cleaned = fence.group(1).strip()
    s = cleaned.find("{")
    e = cleaned.rfind("}")
    if s != -1 and e > s:
        cleaned = cleaned[s : e + 1]
    parsed = json.loads(cleaned)
    tags = parsed.get("tags") if isinstance(parsed.get("tags"), list) else []
    return {
        "title": str(parsed.get("title") or "").strip(),
        "authors": str(parsed.get("authors") or "").strip(),
        "year": str(parsed.get("year") or "").strip(),
        "venue": str(parsed.get("venue") or "").strip(),
        "abstract": str(parsed.get("abstract") or "").strip(),
        "doi": str(parsed.get("doi") or "").strip(),
        "tags": [str(t).strip() for t in tags if isinstance(t, str) and t.strip()][:6],
    }
