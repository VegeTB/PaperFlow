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
    "google_translate": "https://translate.googleapis.com/translate_a/single",
    "bing_translate": "https://api-edge.cognitive.microsofttranslator.com",
    "baidu_translate": "https://fanyi-api.baidu.com/api/trans/vip/translate",
    "youdao_translate": "https://openapi.youdao.com/api",
    "mymemory_translate": "https://api.mymemory.translated.net/get",
    "deepl_translate": "https://api-free.deepl.com/v2/translate",
    "libre_translate": "https://libretranslate.com/translate",
}

MT_DEFAULT_MODELS: Dict[str, str] = {
    "google_translate": "google-free",
    "bing_translate": "bing-edge-free",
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

# Simple in-memory cache for Bing Edge free auth JWT
_bing_jwt_cache: Dict[str, Any] = {"token": "", "exp": 0.0}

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


def _classify_paragraph_kind(text: str, is_first_block: bool, in_refs: bool) -> str:
    t = text.strip()
    if _REF_HEAD_RE.match(t):
        return "heading"
    if in_refs:
        return "reference"
    if _CAPTION_RE.match(t) and len(t) < 600:
        return "caption"
    if _ABSTRACT_RE.match(t) and len(t) < 2500:
        return "abstract"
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
    """
    raw_items: List[Dict[str, Any]] = []
    if blocks:
        for b in blocks:
            if not isinstance(b, dict):
                continue
            text = _clean_block_text(str(b.get("text") or ""))
            if not text:
                continue
            y = float(b.get("y", 0.5))
            # Filter obvious running headers/footers/page numbers
            if y < 0.06 and len(text) < 70:
                continue
            if y > 0.94 and (len(text) < 55 or re.fullmatch(r"[\d\s\-–—/]+", text)):
                continue
            raw_items.append({"col": str(b.get("col", "full")), "text": text})
    elif (raw_text or "").strip():
        for chunk in re.split(r"\n{2,}", raw_text):
            text = _clean_block_text(chunk)
            if text:
                raw_items.append({"col": "full", "text": text})

    if not raw_items:
        return []

    # Merge short continuation blocks in the same column when sentence clearly didn't end
    merged: List[Dict[str, Any]] = []
    for item in raw_items:
        if not merged:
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
            or (len(pt) <= 60 and pt.istitle())
        )
        next_special = _REF_HEAD_RE.match(nt) or _CAPTION_RE.match(nt) or _ABSTRACT_RE.match(nt)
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
        if _REF_HEAD_RE.match(text):
            result.append({"kind": "heading", "source": text})
            in_refs = True
            continue
        kind = _classify_paragraph_kind(text, is_first_block=(idx == 0), in_refs=in_refs)
        if skip_references and kind == "reference":
            result.append({"kind": "reference", "source": text})
        else:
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


async def _translate_google(
    client: httpx.AsyncClient,
    provider: Dict[str, Any],
    text: str,
    target_lang: str,
) -> str:
    base_url = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["google_translate"]
    if "translate_a/single" not in base_url:
        base_url = base_url.rstrip("/") + "/translate_a/single"
    tl = _norm_lang_google(target_lang)
    results: List[str] = []
    for chunk in _split_long_text(text, max_chars=3800):
        res = await client.get(
            base_url,
            params={"client": "gtx", "sl": "auto", "tl": tl, "dt": "t", "q": chunk},
            headers={"User-Agent": "Mozilla/5.0"},
        )
        if res.status_code != 200:
            raise RuntimeError(f"Google 翻译请求失败 (HTTP {res.status_code})")
        data = res.json()
        if not isinstance(data, list) or not data or not isinstance(data[0], list):
            raise RuntimeError("Google 翻译返回格式异常")
        seg_text = "".join(str(seg[0]) for seg in data[0] if isinstance(seg, list) and seg and seg[0])
        results.append(seg_text.strip())
    return " ".join(r for r in results if r).strip()


async def _get_bing_edge_token(client: httpx.AsyncClient, force_refresh: bool = False) -> str:
    now = time.time()
    if not force_refresh and _bing_jwt_cache["token"] and now < float(_bing_jwt_cache["exp"]):
        return str(_bing_jwt_cache["token"])
    res = await client.get(
        "https://edge.microsoft.com/translate/auth",
        headers={"User-Agent": "Mozilla/5.0"},
    )
    if res.status_code != 200 or not res.text.strip():
        raise RuntimeError(f"获取 Bing 翻译临时令牌失败 (HTTP {res.status_code})")
    token = res.text.strip()
    _bing_jwt_cache["token"] = token
    _bing_jwt_cache["exp"] = now + 480.0
    return token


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
        raw_base = (provider.get("base_url") or "").strip() or MT_DEFAULT_ENDPOINTS["bing_translate"]
        url = raw_base.rstrip("/")
        if "/translate" not in url:
            url = f"{url}/translate"
        token = await _get_bing_edge_token(client)
        for chunk in _split_long_text(text, max_chars=4500):
            res = await client.post(
                url,
                params={"from": "", "to": to_lang, "api-version": "3.0", "includeSentenceLength": "false"},
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", **custom_headers},
                json=[{"Text": chunk}],
            )
            if res.status_code == 401:
                token = await _get_bing_edge_token(client, force_refresh=True)
                res = await client.post(
                    url,
                    params={"from": "", "to": to_lang, "api-version": "3.0", "includeSentenceLength": "false"},
                    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", **custom_headers},
                    json=[{"Text": chunk}],
                )
            if res.status_code != 200:
                raise RuntimeError(f"Bing 翻译请求失败 (HTTP {res.status_code})")
            data = res.json()
            results.append(data[0]["translations"][0]["text"].strip())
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
    proto = (provider.get("protocol") or "").strip()
    async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=True) as client:
        if proto == "google_translate":
            out = await _translate_google(client, provider, clean, target_lang)
        elif proto == "bing_translate":
            out = await _translate_bing(client, provider, clean, target_lang)
        elif proto == "baidu_translate":
            out = await _translate_baidu(client, provider, clean, target_lang)
        elif proto == "youdao_translate":
            out = await _translate_youdao(client, provider, clean, target_lang)
        elif proto == "mymemory_translate":
            out = await _translate_mymemory(client, provider, clean, target_lang)
        elif proto == "deepl_translate":
            out = await _translate_deepl(client, provider, clean, target_lang)
        elif proto == "libre_translate":
            out = await _translate_libre(client, provider, clean, target_lang)
        else:
            raise RuntimeError(f"不支持的非 AI 翻译引擎: {proto}")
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
