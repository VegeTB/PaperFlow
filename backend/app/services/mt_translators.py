from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from typing import Any, Dict, List, Optional

import httpx

AI_PROTOCOLS = {"openai_responses", "openai_chat", "anthropic", "gemini"}
MT_PROTOCOLS = {
    "google_translate",
    "bing_translate",
    "baidu_translate",
    "youdao_translate",
    "mymemory_translate",
    "deepl_translate",
    "libre_translate",
}
ALL_VALID_PROTOCOLS = AI_PROTOCOLS | MT_PROTOCOLS
KEYLESS_MT_PROTOCOLS = {
    "google_translate",
    "bing_translate",
    "mymemory_translate",
    "libre_translate",
}

MT_DEFAULT_ENDPOINTS: Dict[str, str] = {
    "google_translate": "https://clients5.google.com/translate_a/t",
    "bing_translate": "https://www.bing.com/translator",
    "baidu_translate": "https://fanyi-api.baidu.com/api/trans/vip/translate",
    "youdao_translate": "https://openapi.youdao.com/api",
    "mymemory_translate": "https://api.mymemory.translated.net/get",
    "deepl_translate": "https://api-free.deepl.com/v2/translate",
    "libre_translate": "https://libretranslate.com/translate",
}

MT_DEFAULT_MODELS: Dict[str, str] = {
    "google_translate": "google-free",
    "bing_translate": "bing-web-free",
    "baidu_translate": "",
    "youdao_translate": "",
    "mymemory_translate": "mymemory-free",
    "deepl_translate": "deepl-free",
    "libre_translate": "libretranslate",
}

_CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
_REF_HEAD_RE = re.compile(r"^(?:\d+\.?\s*)?(?:references|bibliography|参考文献)\s*$", re.I)
_CAPTION_RE = re.compile(r"^(?:fig(?:ure)?|table|algorithm|图|表)\s*\.?\s*\d+", re.I)
_ABSTRACT_RE = re.compile(r"^(?:abstract|摘要)\b", re.I)
_NUM_HEAD_RE = re.compile(r"^(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+[A-Z\u4e00-\u9fff][^\n]{1,78}$")

_BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# Simple in-memory cache for Bing Web free translator session
_bing_web_cache: Dict[str, Any] = {
    "host": "",
    "ig": "",
    "iid": "",
    "key": "",
    "token": "",
    "cookies": {},
    "counter": 0,
    "exp": 0.0,
}

_BAIDU_ERRORS: Dict[str, str] = {
    "52001": "百度翻译请求超时，请重试",
    "52002": "百度翻译系统错误，请稍后重试",
    "52003": "百度翻译 APP ID 未授权，请检查配置",
    "54000": "百度翻译缺少必填参数",
    "54001": "百度翻译签名错误，请核对 Secret Key",
    "54003": "百度翻译调用频率过高，请稍后再试",
    "54004": "百度翻译账户余额不足",
    "54005": "长文本请求过于频繁，请稍后再试",
    "58000": "客户端 IP 非法，请在百度开放平台检查白名单",
    "58001": "百度翻译暂不支持该语言方向",
    "58002": "百度翻译服务已关闭，请前往控制台开启",
}

_YOUDAO_ERRORS: Dict[str, str] = {
    "101": "有道翻译缺少必填参数",
    "102": "有道翻译不支持该语言",
    "108": "有道应用 ID 无效",
    "110": "有道应用未绑定文本翻译服务",
    "113": "翻译文本为空",
    "202": "有道签名校验失败，请核对 appKey / appSecret",
    "401": "有道账户欠费或额度已用尽",
    "411": "有道访问频率受限，请稍后重试",
}


def is_mt_protocol(protocol: str) -> bool:
    return (protocol or "").strip() in MT_PROTOCOLS


def _parse_headers(raw: str | None) -> Dict[str, str]:
    if not raw or not raw.strip():
        return {}
    try:
        obj = json.loads(raw)
        if isinstance(obj, dict):
            return {str(k): str(v) for k, v in obj.items() if str(k).strip()}
    except Exception:
        pass
    return {}


def _clean_block_text(text: str) -> str:
    s = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not s:
        return ""
    # Rejoin hyphenated line breaks in English academic PDFs (e.g., "trans-\nformer")
    s = re.sub(r"([A-Za-z])-\n([a-z])", r"\1\2", s)
    # Tightly join CJK wrapped lines, space-join Latin wrapped lines
    def _join_nl(match: re.Match[str]) -> str:
        left, right = match.group(1), match.group(2)
        if _CJK_RE.search(left) or _CJK_RE.search(right):
            return f"{left}{right}"
        return f"{left} {right}"

    s = re.sub(r"([^\n])\n([^\n])", _join_nl, s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    s = re.sub(r"\n{2,}", "\n", s)
    return s.strip()


_METADATA_RE = re.compile(
    r"(?:@[\w.-]+\.\w+|corresponding\s+author|received\s*:?\s*\d|accepted\s*:?\s*\d|"
    r"published\s*:?\s*(?:online|\d)|available\s+online|copyright|all\s+rights\s+reserved|"
    r"issn\s*:?\s*\d|isbn\s*:?\s*\d|journal\s+homepage|article\s+info|preprint\s+submitted|"
    r"©\s*\d{4}|\bdoi\s*[:/]|\b10\.\d{4,9}/|vol\.\s*\d+|pp\.\s*\d+|"
    r"收稿日期|修回日期|网络首发|通信作者|通讯作者|作者简介|基金项目|中图分类号|文献标志码|"
    r"文章编号|版权所有)",
    re.I,
)
_AFFIL_RE = re.compile(
    r"\b(?:university|department|institute|school\s+of|laboratory|college\s+of|faculty\s+of|academy\s+of)\b",
    re.I,
)


def _looks_like_metadata(text: str, y: float, idx: int) -> bool:
    t = (text or "").strip()
    if not t:
        return False
    # Strong explicit metadata signals (email, copyright, dates, funding, etc.)
    if _METADATA_RE.search(t) and len(t) <= 650:
        return True
    # Affiliations / author lines near top of page (don't swallow long body paragraphs)
    if (y <= 0.42 or idx <= 3) and _AFFIL_RE.search(t) and len(t) <= 500:
        if not re.search(r"\b(?:we\s+propose|in\s+this\s+paper|our\s+results|experiments\s+show)\b", t, re.I):
            return True
    return False


def is_markdown_table(text: str) -> bool:
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return False
    if not (lines[0].startswith("|") and lines[0].endswith("|")):
        return False
    sep = lines[1].strip("|").replace(" ", "")
    return bool(sep) and all(ch in "-:|" for ch in sep) and "-" in sep


def _split_md_row(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    # Split on unescaped pipes
    cells = re.split(r"(?<!\\)\|", s)
    return [c.strip() for c in cells]


def _should_skip_table_cell(cell: str) -> bool:
    c = (cell or "").strip()
    if not c or c in ("-", "—", "–", "N/A", "n/a", "NA"):
        return True
    # Skip pure numbers, percentages, metrics, citations, and math symbols
    if re.fullmatch(r"[\d\s.,+\-–—−±×÷*/%=<>()\[\]{}^_:;~`'\"°]+", c):
        return True
    if not re.search(r"[A-Za-z\u4e00-\u9fff]{2,}", c):
        return True
    return False


def _classify_paragraph_kind(
    text: str, is_first_block: bool, in_refs: bool, y: float = 0.5, idx: int = 0
) -> str:
    t = text.strip()
    if is_markdown_table(t):
        return "table"
    if _REF_HEAD_RE.match(t):
        return "heading"
    if in_refs:
        return "reference"
    if _CAPTION_RE.match(t) and len(t) < 600:
        return "caption"
    if _ABSTRACT_RE.match(t) and len(t) < 2500:
        return "abstract"
    if _looks_like_metadata(t, y, idx):
        return "metadata"
    if is_first_block and len(t) <= 180 and not t.endswith((".", "。", "!", "?")):
        return "title"
    if len(t) <= 85 and not t.endswith((".", "。", ";", "；")):
        if _NUM_HEAD_RE.match(t) or (len(t.split()) <= 10 and t[0].isupper()):
            return "heading"
    return "paragraph"


def split_blocks_into_paragraphs(
    blocks: List[Dict[str, Any]],
    raw_text: str = "",
    skip_references: bool = True,
) -> List[Dict[str, str]]:
    """
    Deterministic, column-aware paragraph splitter for non-AI translation engines.
    Uses PyMuPDF layout coordinates already ordered by pdf_extractor.py.
    Preserves structured Markdown tables and marks journal/author metadata blocks.
    """
    raw_items: List[Dict[str, Any]] = []
    if blocks:
        for b in blocks:
            if not isinstance(b, dict):
                continue
            y = float(b.get("y", 0.5))
            if b.get("kind") == "table":
                table_text = str(b.get("text") or "").strip()
                if table_text:
                    raw_items.append({"col": str(b.get("col", "full")), "text": table_text, "y": y, "kind": "table"})
                continue
            text = _clean_block_text(str(b.get("text") or ""))
            if not text:
                continue
            # Filter obvious running headers/footers/page numbers
            if y < 0.06 and len(text) < 70:
                continue
            if y > 0.94 and (len(text) < 55 or re.fullmatch(r"[\d\s\-–—/]+", text)):
                continue
            raw_items.append({"col": str(b.get("col", "full")), "text": text, "y": y, "kind": ""})
    elif (raw_text or "").strip():
        for chunk in re.split(r"\n{2,}", raw_text):
            if is_markdown_table(chunk.strip()):
                raw_items.append({"col": "full", "text": chunk.strip(), "y": 0.5, "kind": "table"})
                continue
            text = _clean_block_text(chunk)
            if text:
                raw_items.append({"col": "full", "text": text, "y": 0.5, "kind": ""})

    if not raw_items:
        return []

    # Merge short continuation blocks in the same column when sentence clearly didn't end
    merged: List[Dict[str, Any]] = []
    for item in raw_items:
        if not merged or item.get("kind") == "table" or merged[-1].get("kind") == "table":
            merged.append(item)
            continue
        prev = merged[-1]
        pt = prev["text"].rstrip()
        nt = item["text"].lstrip()
        same_col = prev["col"] == item["col"]
        looks_heading = bool(
            _REF_HEAD_RE.match(pt)
            or _CAPTION_RE.match(pt)
            or _NUM_HEAD_RE.match(pt)
            or _looks_like_metadata(pt, prev.get("y", 0.5), len(merged) - 1)
            or (len(pt) <= 60 and pt.istitle())
        )
        next_special = (
            _REF_HEAD_RE.match(nt)
            or _CAPTION_RE.match(nt)
            or _ABSTRACT_RE.match(nt)
            or _looks_like_metadata(nt, item.get("y", 0.5), len(merged))
        )
        if (
            same_col
            and not looks_heading
            and not next_special
            and len(pt) > 20
            and pt[-1] not in ".!?。！？:\"'”’)]"
            and re.match(r"^[a-z,;(\[]", nt)
        ):
            prev["text"] = f"{pt[:-1]}{nt}" if pt.endswith("-") and nt[:1].islower() else f"{pt} {nt}"
        else:
            merged.append(item)

    result: List[Dict[str, str]] = []
    in_refs = False
    for idx, item in enumerate(merged):
        text = item["text"].strip()
        if not text:
            continue
        if item.get("kind") == "table":
            result.append({"kind": "table", "source": text})
            continue
        if _REF_HEAD_RE.match(text):
            result.append({"kind": "heading", "source": text})
            in_refs = True
            continue
        kind = _classify_paragraph_kind(
            text,
            is_first_block=(idx == 0),
            in_refs=in_refs,
            y=float(item.get("y", 0.5)),
            idx=idx,
        )
        result.append({"kind": kind, "source": text})
    return result


def _split_long_text(text: str, max_chars: int = 3500, max_bytes: int = 0) -> List[str]:
    clean = (text or "").strip()
    if not clean:
        return []

    def _fits(s: str) -> bool:
        if len(s) > max_chars:
            return False
        if max_bytes > 0 and len(s.encode("utf-8")) > max_bytes:
            return False
        return True

    if _fits(clean):
        return [clean]

    sentences = re.split(r"(?<=[.!?。！？;；])\s+", clean)
    chunks: List[str] = []
    cur = ""
    for sent in sentences:
        if not sent:
            continue
        candidate = f"{cur} {sent}".strip() if cur else sent
        if _fits(candidate):
            cur = candidate
            continue
        if cur:
            chunks.append(cur)
            cur = ""
        if _fits(sent):
            cur = sent
            continue
        # Hard split oversized single sentence
        buf = ""
        for ch in sent:
            if _fits(buf + ch):
                buf += ch
            else:
                if buf:
                    chunks.append(buf)
                buf = ch
        cur = buf
    if cur:
        chunks.append(cur)
    return chunks


def _norm_lang_google(target_lang: str) -> str:
    m = {"zh-cn": "zh-CN", "zh": "zh-CN", "zh-hans": "zh-CN", "zh-tw": "zh-TW", "zh-hant": "zh-TW"}
    return m.get((target_lang or "zh-CN").lower(), target_lang or "zh-CN")


def _norm_lang_bing(target_lang: str) -> str:
    m = {"zh-cn": "zh-Hans", "zh": "zh-Hans", "zh-hans": "zh-Hans", "zh-tw": "zh-Hant", "zh-hant": "zh-Hant"}
    return m.get((target_lang or "zh-CN").lower(), target_lang or "zh-Hans")


def _norm_lang_baidu(target_lang: str) -> str:
    m = {
        "zh-cn": "zh", "zh": "zh", "zh-hans": "zh",
        "zh-tw": "cht", "zh-hant": "cht",
        "en": "en", "en-us": "en", "en-gb": "en",
        "ja": "jp", "ko": "kor", "fr": "fra", "de": "de", "es": "spa", "ru": "ru",
    }
    return m.get((target_lang or "zh-CN").lower(), "zh")


def _norm_lang_youdao(target_lang: str) -> str:
    m = {
        "zh-cn": "zh-CHS", "zh": "zh-CHS", "zh-hans": "zh-CHS",
        "zh-tw": "zh-CHT", "zh-hant": "zh-CHT",
        "en": "en", "en-us": "en", "ja": "ja", "ko": "ko",
        "fr": "fr", "de": "de", "es": "es", "ru": "ru",
    }
    return m.get((target_lang or "zh-CN").lower(), "zh-CHS")


def _norm_lang_deepl(target_lang: str) -> str:
    m = {
        "zh-cn": "ZH-HANS", "zh": "ZH-HANS", "zh-hans": "ZH-HANS",
        "zh-tw": "ZH-HANT", "zh-hant": "ZH-HANT",
        "en": "EN-US", "en-us": "EN-US", "en-gb": "EN-GB",
        "ja": "JA", "ko": "KO", "fr": "FR", "de": "DE", "es": "ES", "ru": "RU",
    }
    return m.get((target_lang or "zh-CN").lower(), "ZH-HANS")


def _norm_lang_libre(target_lang: str) -> str:
    m = {"zh-cn": "zh", "zh": "zh", "zh-hans": "zh", "zh-tw": "zh", "en-us": "en", "en-gb": "en"}
    tl = (target_lang or "zh-CN").lower()
    return m.get(tl, tl.split("-")[0] or "zh")


def _youdao_truncate(q: str) -> str:
    size = len(q)
    if size <= 20:
        return q
    return f"{q[:10]}{size}{q[-10:]}"


def _apply_glossary_hint(text: str, glossary_items: Optional[List[Dict[str, Any]]]) -> str:
    if not glossary_items or not text:
        return text
    out = text
    for item in glossary_items:
        src = (item.get("source_term") or "").strip()
        tgt = (item.get("target_term") or "").strip()
        if not src or not tgt:
            continue
        # Only replace exact case-insensitive matches for short explicit terms that survived untouched
        if len(src) >= 3 and re.search(re.escape(src), out, re.I):
            out = re.sub(rf"\b{re.escape(src)}\b", tgt, out, flags=re.I)
    return out


def _parse_google_clients5(data: Any) -> str:
    if isinstance(data, list):
        parts: List[str] = []
        for item in data:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, list) and item and isinstance(item[0], str):
                parts.append(item[0])
        return "".join(parts).strip()
    return ""


async def _translate_google(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    raw_base = (provider.get("base_url") or "").strip()
    is_default_host = (
        not raw_base
        or "translate.googleapis.com" in raw_base
        or "clients5.google.com" in raw_base
        or "translate.google.com" in raw_base
    )
    if is_default_host:
        candidates = [
            ("clients5", "https://clients5.google.com/translate_a/t"),
            ("gtx", "https://translate.googleapis.com/translate_a/single"),
        ]
    else:
        url = raw_base
        kind = "clients5" if "translate_a/t" in url else "gtx"
        if kind == "gtx" and "translate_a/single" not in url:
            url = url.rstrip("/") + "/translate_a/single"
        candidates = [(kind, url)]

    tl = _norm_lang_google(target_lang)
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=1400):
        chunk_out: Optional[str] = None
        last_err = ""
        for kind, url in candidates:
            params = (
                {"client": "dict-chrome-ex", "sl": "auto", "tl": tl, "q": chunk}
                if kind == "clients5"
                else {"client": "gtx", "sl": "auto", "tl": tl, "dt": "t", "q": chunk}
            )
            for attempt in range(2):
                try:
                    res = await client.get(
                        url,
                        params=params,
                        headers={"User-Agent": _BROWSER_UA},
                    )
                    if res.status_code != 200:
                        last_err = f"HTTP {res.status_code}"
                        break
                    data = res.json()
                    if kind == "clients5":
                        parsed = _parse_google_clients5(data)
                    else:
                        if not isinstance(data, list) or not data or not isinstance(data[0], list):
                            last_err = "返回格式异常"
                            break
                        parsed = "".join(
                            str(seg[0]) for seg in data[0] if isinstance(seg, list) and seg and seg[0]
                        ).strip()
                    if parsed:
                        chunk_out = parsed
                        break
                    last_err = "返回内容为空"
                    break
                except (httpx.ConnectError, httpx.TimeoutException, httpx.RemoteProtocolError) as exc:
                    last_err = f"{type(exc).__name__}"
                    if attempt == 0:
                        continue
                    break
                except Exception as exc:
                    last_err = str(exc)
                    break
            if chunk_out is not None:
                break
        if chunk_out is None:
            raise RuntimeError(f"Google 翻译暂不可达（{last_err}）")
        results.append(chunk_out)
    return " ".join(r for r in results if r).strip()


async def _get_bing_web_session(
    client: httpx.AsyncClient,
    host: str,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    now = time.time()
    if (
        not force_refresh
        and _bing_web_cache["host"] == host
        and _bing_web_cache["token"]
        and _bing_web_cache["ig"]
        and now < float(_bing_web_cache["exp"])
    ):
        _bing_web_cache["counter"] = int(_bing_web_cache["counter"]) + 1
        return dict(_bing_web_cache)

    last_err = ""
    for attempt in range(2):
        try:
            page = await client.get(
                f"{host}/translator",
                headers={"User-Agent": _BROWSER_UA, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"},
            )
            if page.status_code != 200:
                last_err = f"HTTP {page.status_code}"
                continue
            html = page.text
            ig_m = re.search(r'IG:"([^"]+)"', html)
            iid_m = re.search(r'data-iid="([^"]+)"', html)
            abuse_m = re.search(
                r'var\s+params_AbusePreventionHelper\s*=\s*\[(\d+),\s*"([^"]+)",\s*(\d+)\]',
                html,
            )
            if not ig_m or not abuse_m:
                last_err = "未能解析 Bing 翻译会话令牌"
                continue
            expiry_ms = int(abuse_m.group(3))
            ttl = max(60.0, min(480.0, expiry_ms / 1000.0 - 30.0))
            cookies = dict(getattr(page, "cookies", {}) or {})
            _bing_web_cache.update(
                {
                    "host": host,
                    "ig": ig_m.group(1),
                    "iid": iid_m.group(1) if iid_m else "translator.5025",
                    "key": abuse_m.group(1),
                    "token": abuse_m.group(2),
                    "cookies": cookies,
                    "counter": 1,
                    "exp": now + ttl,
                }
            )
            return dict(_bing_web_cache)
        except (httpx.ConnectError, httpx.TimeoutException, httpx.RemoteProtocolError) as exc:
            last_err = type(exc).__name__
            if attempt == 0:
                continue
    raise RuntimeError(f"初始化 Bing 翻译会话失败（{last_err}）")


async def _translate_bing(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    api_key = (provider.get("api_key") or "").strip()
    custom_headers = _parse_headers(provider.get("headers_json"))
    to_lang = _norm_lang_bing(target_lang)
    results: List[str] = []

    if api_key:
        raw_base = (provider.get("base_url") or "").strip() or "https://api.cognitive.microsofttranslator.com"
        url = raw_base.rstrip("/")
        if "/translate" not in url:
            url = f"{url}/translate"
        headers = {
            "Ocp-Apim-Subscription-Key": api_key,
            "Content-Type": "application/json",
            **custom_headers,
        }
        for chunk in _split_long_text(text, max_chars=4500):
            res = await client.post(
                url,
                params={"api-version": "3.0", "to": to_lang},
                headers=headers,
                json=[{"Text": chunk}],
            )
            if res.status_code != 200:
                raise RuntimeError(f"Bing/Azure 翻译失败 (HTTP {res.status_code}): {res.text[:160]}")
            data = res.json()
            results.append(data[0]["translations"][0]["text"].strip())
    else:
        raw_base = (provider.get("base_url") or "").strip()
        if (
            not raw_base
            or "api-edge.cognitive.microsofttranslator.com" in raw_base
            or "www.bing.com" in raw_base
            or "cn.bing.com" in raw_base
        ):
            host = "https://www.bing.com"
        else:
            host = raw_base.rstrip("/")
            if host.endswith("/translator"):
                host = host[: -len("/translator")]

        for chunk in _split_long_text(text, max_chars=950):
            translated_chunk: Optional[str] = None
            last_err = ""
            for attempt in range(2):
                sess = await _get_bing_web_session(client, host, force_refresh=(attempt > 0))
                if sess.get("cookies") and hasattr(client, "cookies"):
                    client.cookies.update(sess["cookies"])
                res = await client.post(
                    f"{host}/ttranslatev3",
                    params={
                        "isVertical": "1",
                        "IG": sess["ig"],
                        "IID": f"{sess['iid']}.{sess['counter']}",
                    },
                    headers={
                        "User-Agent": _BROWSER_UA,
                        "Referer": f"{host}/translator",
                        "Origin": host,
                        **custom_headers,
                    },
                    data={
                        "fromLang": "auto-detect",
                        "to": to_lang,
                        "text": chunk,
                        "token": sess["token"],
                        "key": sess["key"],
                        "tryFetchingGenderDebiasedTranslations": "true",
                    },
                )
                if res.status_code != 200:
                    last_err = f"HTTP {res.status_code}"
                    continue
                raw_text = (res.text or "").strip()
                if not raw_text:
                    last_err = "Bing 返回空响应"
                    continue
                try:
                    data = res.json()
                except Exception:
                    last_err = "Bing 返回非 JSON 内容"
                    continue
                if isinstance(data, dict) and data.get("statusCode"):
                    last_err = f"Bing 错误 {data.get('statusCode')}"
                    continue
                if (
                    isinstance(data, list)
                    and data
                    and isinstance(data[0], dict)
                    and data[0].get("translations")
                ):
                    translated_chunk = str(data[0]["translations"][0].get("text") or "").strip()
                    if translated_chunk:
                        break
                last_err = "Bing 返回格式异常"
            if not translated_chunk:
                raise RuntimeError(f"Bing 翻译暂不可达（{last_err}）")
            results.append(translated_chunk)
    return " ".join(r for r in results if r).strip()


async def _translate_baidu(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    appid = (provider.get("model") or "").strip()
    secret = (provider.get("api_key") or "").strip()
    if not appid or not secret:
        raise RuntimeError("百度翻译需要填写 APP ID（在模型/ID栏）与密钥 Secret Key（在 API Key 栏）")
    url = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["baidu_translate"]
    to_lang = _norm_lang_baidu(target_lang)
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=2000):
        salt = str(uuid.uuid4().int)[:10]
        sign = hashlib.md5(f"{appid}{chunk}{salt}{secret}".encode("utf-8")).hexdigest()
        res = await client.post(
            url,
            data={"q": chunk, "from": "auto", "to": to_lang, "appid": appid, "salt": salt, "sign": sign},
        )
        if res.status_code != 200:
            raise RuntimeError(f"百度翻译请求失败 (HTTP {res.status_code})")
        data = res.json()
        if data.get("error_code"):
            code = str(data["error_code"])
            raise RuntimeError(_BAIDU_ERRORS.get(code, f"百度翻译错误 {code}: {data.get('error_msg', '')}"))
        trans = "\n".join(str(it.get("dst") or "") for it in (data.get("trans_result") or []))
        results.append(trans.strip())
    return " ".join(r for r in results if r).strip()


async def _translate_youdao(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    app_key = (provider.get("model") or "").strip()
    app_secret = (provider.get("api_key") or "").strip()
    if not app_key or not app_secret:
        raise RuntimeError("有道翻译需要填写应用 ID appKey（在模型/ID栏）与应用密钥 appSecret（在 API Key 栏）")
    url = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["youdao_translate"]
    to_lang = _norm_lang_youdao(target_lang)
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=3000):
        salt = str(uuid.uuid4())
        curtime = str(int(time.time()))
        sign_str = f"{app_key}{_youdao_truncate(chunk)}{salt}{curtime}{app_secret}"
        sign = hashlib.sha256(sign_str.encode("utf-8")).hexdigest()
        res = await client.post(
            url,
            data={
                "q": chunk,
                "from": "auto",
                "to": to_lang,
                "appKey": app_key,
                "salt": salt,
                "sign": sign,
                "signType": "v3",
                "curtime": curtime,
            },
        )
        if res.status_code != 200:
            raise RuntimeError(f"有道翻译请求失败 (HTTP {res.status_code})")
        data = res.json()
        code = str(data.get("errorCode", "0"))
        if code != "0":
            raise RuntimeError(_YOUDAO_ERRORS.get(code, f"有道翻译错误码: {code}"))
        trans = " ".join(str(x) for x in (data.get("translation") or []))
        results.append(trans.strip())
    return " ".join(r for r in results if r).strip()


async def _translate_mymemory(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    url = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["mymemory_translate"]
    tl = _norm_lang_google(target_lang)
    model_email = (provider.get("model") or "").strip()
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=450, max_bytes=450):
        src_lang = "zh-CN" if _CJK_RE.search(chunk) and tl.lower().startswith("en") else "en"
        if src_lang.lower() == tl.lower():
            src_lang = "zh-CN" if tl.lower().startswith("en") else "en"
        params: Dict[str, str] = {"q": chunk, "langpair": f"{src_lang}|{tl}"}
        if "@" in model_email:
            params["de"] = model_email
        res = await client.get(url, params=params)
        if res.status_code != 200:
            raise RuntimeError(f"MyMemory 翻译请求失败 (HTTP {res.status_code})")
        data = res.json()
        status = data.get("responseStatus")
        if status not in (200, "200", None):
            raise RuntimeError(f"MyMemory 翻译异常: {data.get('responseDetails') or status}")
        translated = str((data.get("responseData") or {}).get("translatedText") or "").strip()
        results.append(translated)
    return " ".join(r for r in results if r).strip()


async def _translate_deepl(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    api_key = (provider.get("api_key") or "").strip()
    if not api_key:
        raise RuntimeError("DeepL 翻译需要填写 Auth Key（支持 DeepL Free 免费 API Key）")
    raw_base = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["deepl_translate"]
    url = raw_base.rstrip("/")
    if not url.endswith("/translate"):
        url = f"{url}/v2/translate" if not url.endswith("/v2") else f"{url}/translate"
    to_lang = _norm_lang_deepl(target_lang)
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=4500):
        res = await client.post(
            url,
            headers={"Authorization": f"DeepL-Auth-Key {api_key}", "Content-Type": "application/json"},
            json={"text": [chunk], "target_lang": to_lang},
        )
        if res.status_code != 200:
            raise RuntimeError(f"DeepL 翻译失败 (HTTP {res.status_code}): {res.text[:160]}")
        data = res.json()
        translations = data.get("translations") or []
        results.append("".join(str(t.get("text") or "") for t in translations).strip())
    return " ".join(r for r in results if r).strip()


async def _translate_libre(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    raw_base = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["libre_translate"]
    url = raw_base.rstrip("/")
    if not url.endswith("/translate"):
        url = f"{url}/translate"
    to_lang = _norm_lang_libre(target_lang)
    api_key = (provider.get("api_key") or "").strip()
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=3500):
        payload: Dict[str, Any] = {
            "q": chunk,
            "source": "auto",
            "target": to_lang,
            "format": "text",
        }
        if api_key:
            payload["api_key"] = api_key
        res = await client.post(url, json=payload, headers={"Content-Type": "application/json"})
        if res.status_code != 200:
            raise RuntimeError(f"LibreTranslate 请求失败 (HTTP {res.status_code}): {res.text[:160]}")
        data = res.json()
        results.append(str(data.get("translatedText") or "").strip())
    return " ".join(r for r in results if r).strip()


async def _translate_single_mt(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    proto = (provider.get("protocol") or "").strip()
    if proto == "google_translate":
        return await _translate_google(client, provider, text, target_lang)
    if proto == "bing_translate":
        return await _translate_bing(client, provider, text, target_lang)
    if proto == "baidu_translate":
        return await _translate_baidu(client, provider, text, target_lang)
    if proto == "youdao_translate":
        return await _translate_youdao(client, provider, text, target_lang)
    if proto == "mymemory_translate":
        return await _translate_mymemory(client, provider, text, target_lang)
    if proto == "deepl_translate":
        return await _translate_deepl(client, provider, text, target_lang)
    if proto == "libre_translate":
        return await _translate_libre(client, provider, text, target_lang)
    raise RuntimeError(f"不支持的非 AI 翻译引擎: {proto}")


async def translate_markdown_table_with_mt(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    md_table: str,
    target_lang: str = "zh-CN",
    glossary_items: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Translate text cells in a Markdown pipe table while strictly preserving columns/rows."""
    lines = [ln.strip() for ln in (md_table or "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return md_table
    out_lines: List[str] = []
    cache: Dict[str, str] = {}
    for row_idx, line in enumerate(lines):
        if row_idx == 1:
            out_lines.append(line)
            continue
        cells = _split_md_row(line)
        translated_cells: List[str] = []
        for cell in cells:
            if _should_skip_table_cell(cell):
                translated_cells.append(cell)
                continue
            if cell in cache:
                translated_cells.append(cache[cell])
                continue
            raw_cell = cell.replace("\\|", "|")
            tr = (await _translate_single_mt(client, provider, raw_cell, target_lang)).strip()
            tr = _apply_glossary_hint(tr, glossary_items).replace("|", "\\|").replace("\n", " ")
            final = tr or cell
            cache[cell] = final
            translated_cells.append(final)
        out_lines.append("| " + " | ".join(translated_cells) + " |")
    return "\n".join(out_lines)


async def translate_with_mt(
    provider: Dict[str, Any],
    text: str,
    target_lang: str = "zh-CN",
    glossary_items: Optional[List[Dict[str, Any]]] = None,
    timeout_sec: float = 30.0,
) -> str:
    clean = (text or "").strip()
    if not clean:
        return ""
    async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=True) as client:
        if is_markdown_table(clean):
            return await translate_markdown_table_with_mt(
                client, provider, clean, target_lang=target_lang, glossary_items=glossary_items
            )
        out = await _translate_single_mt(client, provider, clean, target_lang)
    return _apply_glossary_hint(out, glossary_items)


async def test_mt_connection(provider: Dict[str, Any]) -> Dict[str, Any]:
    start = time.perf_counter()
    try:
        reply = await translate_with_mt(
            provider,
            "Attention is all you need.",
            target_lang="zh-CN",
            timeout_sec=15.0,
        )
        ms = int((time.perf_counter() - start) * 1000)
        if not reply:
            return {"ok": False, "latencyMs": ms, "error": "引擎返回为空"}
        return {"ok": True, "latencyMs": ms, "reply": reply}
    except Exception as exc:
        ms = int((time.perf_counter() - start) * 1000)
        return {"ok": False, "latencyMs": ms, "error": str(exc)}
