import json
import re
import time
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx


def normalize_base_url(raw: str) -> str:
    return (raw or "").strip().rstrip("/")


def _parse_custom_headers(headers_json: Optional[str]) -> Dict[str, str]:
    if not headers_json or not headers_json.strip():
        return {}
    try:
        parsed = json.loads(headers_json)
        if not isinstance(parsed, dict):
            return {}
        return {str(k).strip(): str(v) for k, v in parsed.items() if str(k).strip() and isinstance(v, str)}
    except Exception:
        return {}


def build_protocol_request(
    provider: Dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    stream: bool,
) -> Tuple[str, Dict[str, str], Dict[str, Any]]:
    protocol = provider.get("protocol", "openai_chat")
    base = normalize_base_url(provider.get("base_url", ""))
    api_key = (provider.get("api_key") or "").strip()
    model = (provider.get("model") or "").strip()
    custom_headers = _parse_custom_headers(provider.get("headers_json"))

    temp_raw = provider.get("temperature")
    temp: Optional[float] = None
    if temp_raw is not None and temp_raw != "":
        try:
            temp = float(temp_raw)
        except Exception:
            temp = None

    max_tokens_raw = provider.get("max_tokens")
    max_tokens: Optional[int] = None
    if max_tokens_raw is not None and max_tokens_raw != "":
        try:
            mt = int(max_tokens_raw)
            if mt > 0:
                max_tokens = mt
        except Exception:
            max_tokens = None

    if protocol == "openai_responses":
        url = base if re.search(r"/responses$", base, re.I) else f"{base}/responses"
        body: Dict[str, Any] = {
            "model": model,
            "instructions": system_prompt,
            "input": user_prompt,
            "stream": stream,
        }
        if temp is not None:
            body["temperature"] = temp
        if max_tokens is not None:
            body["max_output_tokens"] = max_tokens
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        headers.update(custom_headers)
        return url, headers, body

    if protocol == "openai_chat":
        url = base if re.search(r"/chat/completions$", base, re.I) else f"{base}/chat/completions"
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": user_prompt})
        body = {"model": model, "messages": messages, "stream": stream}
        if temp is not None:
            body["temperature"] = temp
        if max_tokens is not None:
            body["max_tokens"] = max_tokens
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        headers.update(custom_headers)
        return url, headers, body

    if protocol == "anthropic":
        if re.search(r"/messages$", base, re.I):
            url = base
        elif re.search(r"/v\d+$", base, re.I):
            url = f"{base}/messages"
        else:
            url = f"{base}/v1/messages"
        body = {
            "model": model,
            "system": system_prompt,
            "messages": [{"role": "user", "content": user_prompt}],
            "max_tokens": max_tokens or 4096,
            "stream": stream,
        }
        if temp is not None:
            body["temperature"] = temp
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
        }
        if api_key:
            headers["x-api-key"] = api_key
        headers.update(custom_headers)
        return url, headers, body

    # gemini
    gemini_base = base or "https://generativelanguage.googleapis.com/v1beta"
    action = "streamGenerateContent?alt=sse" if stream else "generateContent"
    url = f"{gemini_base}/models/{quote(model, safe='')}:{action}"
    gen_cfg: Dict[str, Any] = {}
    if temp is not None:
        gen_cfg["temperature"] = temp
    if max_tokens is not None:
        gen_cfg["maxOutputTokens"] = max_tokens
    body = {"contents": [{"role": "user", "parts": [{"text": user_prompt}]}]}
    if system_prompt:
        body["systemInstruction"] = {"parts": [{"text": system_prompt}]}
    if gen_cfg:
        body["generationConfig"] = gen_cfg
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["x-goog-api-key"] = api_key
    headers.update(custom_headers)
    return url, headers, body


def extract_non_stream_text(protocol: str, obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    if protocol == "openai_responses":
        if isinstance(obj.get("output_text"), str):
            return obj["output_text"]
        out = obj.get("output")
        if isinstance(out, list):
            parts = []
            for item in out:
                if not isinstance(item, dict):
                    continue
                content = item.get("content")
                if isinstance(content, list):
                    for c in content:
                        if isinstance(c, dict) and isinstance(c.get("text"), str):
                            parts.append(c["text"])
            if parts:
                return "".join(parts)
        return ""

    if protocol == "openai_chat":
        choices = obj.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            msg = choices[0].get("message")
            if isinstance(msg, dict):
                c = msg.get("content")
                if isinstance(c, str):
                    return c
                if isinstance(c, list):
                    return "".join(
                        p.get("text", "") for p in c if isinstance(p, dict) and isinstance(p.get("text"), str)
                    )
        return ""

    if protocol == "anthropic":
        content = obj.get("content")
        if isinstance(content, list):
            return "".join(
                c.get("text", "")
                for c in content
                if isinstance(c, dict) and c.get("type") == "text" and isinstance(c.get("text"), str)
            )
        return ""

    # gemini
    cands = obj.get("candidates")
    if isinstance(cands, list) and cands and isinstance(cands[0], dict):
        content = cands[0].get("content")
        if isinstance(content, dict) and isinstance(content.get("parts"), list):
            return "".join(
                p.get("text", "") for p in content["parts"] if isinstance(p, dict) and isinstance(p.get("text"), str)
            )
    return ""


def extract_delta_from_sse_line(
    protocol: str, event_name: str, data_str: str
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """Returns (delta, completed_fallback, error_message)."""
    trimmed = (data_str or "").strip()
    if not trimmed or trimmed == "[DONE]":
        return None, None, None
    try:
        obj = json.loads(trimmed)
    except Exception:
        return None, None, None
    if not isinstance(obj, dict):
        return None, None, None

    if obj.get("type") == "error" or event_name == "error":
        err_obj = obj.get("error") if isinstance(obj.get("error"), dict) else obj
        msg = err_obj.get("message") if isinstance(err_obj.get("message"), str) else json.dumps(err_obj, ensure_ascii=False)[:300]
        return None, None, msg

    if protocol == "openai_responses":
        ev_type = obj.get("type") if isinstance(obj.get("type"), str) else event_name
        if ev_type == "response.output_text.delta" and isinstance(obj.get("delta"), str):
            return obj["delta"], None, None
        if ev_type == "response.completed" and isinstance(obj.get("response"), dict):
            text = extract_non_stream_text("openai_responses", obj["response"])
            return None, text or None, None
        if isinstance(obj.get("delta"), str) and not obj.get("type"):
            return obj["delta"], None, None
        return None, None, None

    if protocol == "openai_chat":
        choices = obj.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            delta_obj = choices[0].get("delta")
            if isinstance(delta_obj, dict) and isinstance(delta_obj.get("content"), str):
                return delta_obj["content"], None, None
            fb = extract_non_stream_text("openai_chat", obj)
            if fb:
                return None, fb, None
        return None, None, None

    if protocol == "anthropic":
        ev_type = obj.get("type") if isinstance(obj.get("type"), str) else event_name
        if ev_type == "content_block_delta" and isinstance(obj.get("delta"), dict):
            d = obj["delta"]
            if d.get("type") == "text_delta" and isinstance(d.get("text"), str):
                return d["text"], None, None
        return None, None, None

    text = extract_non_stream_text("gemini", obj)
    return text or None, None, None


def _normalize_chat_messages(
    messages: List[Dict[str, str]],
    *,
    merge_consecutive: bool = False,
) -> List[Dict[str, str]]:
    cleaned: List[Dict[str, str]] = []
    for msg in messages:
        role = "assistant" if msg.get("role") == "assistant" else "user"
        content = str(msg.get("content") or "").strip()
        if not content:
            continue
        if merge_consecutive and cleaned and cleaned[-1]["role"] == role:
            cleaned[-1]["content"] = f"{cleaned[-1]['content']}\n\n{content}"
        else:
            cleaned.append({"role": role, "content": content})
    if merge_consecutive and cleaned and cleaned[0]["role"] == "assistant":
        cleaned.insert(0, {"role": "user", "content": "请参考以下历史对话上下文。"})
    return cleaned


def build_chat_protocol_request(
    provider: Dict[str, Any],
    system_prompt: str,
    messages: List[Dict[str, str]],
    stream: bool,
) -> Tuple[str, Dict[str, str], Dict[str, Any]]:
    """Build native multi-turn chat requests across all 4 supported protocols."""
    protocol = provider.get("protocol", "openai_chat")
    base = normalize_base_url(provider.get("base_url", ""))
    api_key = (provider.get("api_key") or "").strip()
    model = (provider.get("model") or "").strip()
    custom_headers = _parse_custom_headers(provider.get("headers_json"))

    temp_raw = provider.get("temperature")
    temp: Optional[float] = None
    if temp_raw is not None and temp_raw != "":
        try:
            temp = float(temp_raw)
        except Exception:
            temp = None

    max_tokens_raw = provider.get("max_tokens")
    max_tokens: Optional[int] = None
    if max_tokens_raw is not None and max_tokens_raw != "":
        try:
            mt = int(max_tokens_raw)
            if mt > 0:
                max_tokens = mt
        except Exception:
            max_tokens = None

    if protocol == "openai_responses":
        norm = _normalize_chat_messages(messages, merge_consecutive=False)
        url = base if re.search(r"/responses$", base, re.I) else f"{base}/responses"
        body: Dict[str, Any] = {
            "model": model,
            "instructions": system_prompt,
            "input": [{"role": m["role"], "content": m["content"]} for m in norm],
            "stream": stream,
        }
        if temp is not None:
            body["temperature"] = temp
        if max_tokens is not None:
            body["max_output_tokens"] = max_tokens
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        headers.update(custom_headers)
        return url, headers, body

    if protocol == "openai_chat":
        norm = _normalize_chat_messages(messages, merge_consecutive=False)
        url = base if re.search(r"/chat/completions$", base, re.I) else f"{base}/chat/completions"
        out_messages: List[Dict[str, str]] = []
        if system_prompt:
            out_messages.append({"role": "system", "content": system_prompt})
        out_messages.extend(norm)
        body = {"model": model, "messages": out_messages, "stream": stream}
        if temp is not None:
            body["temperature"] = temp
        if max_tokens is not None:
            body["max_tokens"] = max_tokens
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        headers.update(custom_headers)
        return url, headers, body

    if protocol == "anthropic":
        norm = _normalize_chat_messages(messages, merge_consecutive=True)
        if re.search(r"/messages$", base, re.I):
            url = base
        elif re.search(r"/v\d+$", base, re.I):
            url = f"{base}/messages"
        else:
            url = f"{base}/v1/messages"
        body = {
            "model": model,
            "system": system_prompt,
            "messages": norm,
            "max_tokens": max_tokens or 4096,
            "stream": stream,
        }
        if temp is not None:
            body["temperature"] = temp
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
        }
        if api_key:
            headers["x-api-key"] = api_key
        headers.update(custom_headers)
        return url, headers, body

    # gemini
    norm = _normalize_chat_messages(messages, merge_consecutive=True)
    gemini_base = base or "https://generativelanguage.googleapis.com/v1beta"
    action = "streamGenerateContent?alt=sse" if stream else "generateContent"
    url = f"{gemini_base}/models/{quote(model, safe='')}:{action}"
    gen_cfg: Dict[str, Any] = {}
    if temp is not None:
        gen_cfg["temperature"] = temp
    if max_tokens is not None:
        gen_cfg["maxOutputTokens"] = max_tokens
    body = {
        "contents": [
            {
                "role": "model" if m["role"] == "assistant" else "user",
                "parts": [{"text": m["content"]}],
            }
            for m in norm
        ]
    }
    if system_prompt:
        body["systemInstruction"] = {"parts": [{"text": system_prompt}]}
    if gen_cfg:
        body["generationConfig"] = gen_cfg
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["x-goog-api-key"] = api_key
    headers.update(custom_headers)
    return url, headers, body


def format_request_error(exc: Exception) -> str:
    """Ensure network/HTTP exceptions always produce a clear, non-empty diagnostic message."""
    raw = str(exc).strip()
    if raw:
        return raw
    name = type(exc).__name__
    cause = exc.__cause__ or exc.__context__
    cause_detail = f"{type(cause).__name__}: {cause}".strip(": ") if cause else ""
    if isinstance(exc, httpx.ConnectError):
        extra = f"（{cause_detail}；若服务器访问海外接口受限，请检查 .env 中的 HTTP_PROXY / HTTPS_PROXY）" if cause_detail else "（若服务器访问海外接口受限，请检查 .env 中的 HTTP_PROXY / HTTPS_PROXY）"
        return f"{name}: 无法连接目标接口{extra}"
    if isinstance(exc, httpx.TimeoutException):
        return f"{name}: 请求目标接口超时"
    if isinstance(exc, httpx.ProxyError):
        return f"{name}: 代理连接失败{f'（{cause_detail}）' if cause_detail else ''}"
    return f"{name}{f'（{cause_detail}）' if cause_detail else ''}"


async def _stream_request(
    protocol: str,
    url: str,
    headers: Dict[str, str],
    body: Dict[str, Any],
) -> AsyncIterator[str]:
    timeout = httpx.Timeout(connect=20.0, read=180.0, write=30.0, pool=15.0)
    emitted_any = False
    completed_fallback = ""

    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            async with client.stream("POST", url, headers=headers, json=body) as resp:
                if resp.status_code >= 400:
                    err_bytes = await resp.aread()
                    err_text = err_bytes.decode("utf-8", errors="replace").replace("\n", " ").strip()[:500]
                    raise RuntimeError(f"HTTP {resp.status_code}: {err_text}")

                ctype = (resp.headers.get("content-type") or "").lower()
                if "application/json" in ctype:
                    raw = (await resp.aread()).decode("utf-8", errors="replace")
                    text = extract_non_stream_text(protocol, json.loads(raw))
                    if not text:
                        raise RuntimeError("接口返回了 JSON，但未能从中提取文本内容")
                    yield text
                    return

                cur_event = ""
                async for raw_line in resp.aiter_lines():
                    line = raw_line.rstrip("\r")
                    if not line:
                        cur_event = ""
                        continue
                    if line.startswith(":"):
                        continue
                    if line.startswith("event:"):
                        cur_event = line[6:].strip()
                        continue
                    if line.startswith("data:"):
                        delta, fallback, err = extract_delta_from_sse_line(protocol, cur_event, line[5:])
                        if err:
                            raise RuntimeError(f"模型接口报错: {err}")
                        if delta:
                            emitted_any = True
                            yield delta
                        elif fallback:
                            completed_fallback = fallback
    except httpx.HTTPError as exc:
        raise RuntimeError(format_request_error(exc)) from exc

    if not emitted_any and completed_fallback:
        yield completed_fallback


async def stream_completion(
    provider: Dict[str, Any],
    system_prompt: str,
    user_prompt: str,
) -> AsyncIterator[str]:
    protocol = provider.get("protocol", "openai_chat")
    url, headers, body = build_protocol_request(provider, system_prompt, user_prompt, stream=True)
    async for chunk in _stream_request(protocol, url, headers, body):
        yield chunk


async def stream_chat_completion(
    provider: Dict[str, Any],
    system_prompt: str,
    messages: List[Dict[str, str]],
) -> AsyncIterator[str]:
    protocol = provider.get("protocol", "openai_chat")
    url, headers, body = build_chat_protocol_request(provider, system_prompt, messages, stream=True)
    async for chunk in _stream_request(protocol, url, headers, body):
        yield chunk


async def complete_once(
    provider: Dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    timeout_sec: float = 40.0,
) -> str:
    protocol = provider.get("protocol", "openai_chat")
    url, headers, body = build_protocol_request(provider, system_prompt, user_prompt, stream=False)
    timeout = httpx.Timeout(connect=15.0, read=timeout_sec, write=20.0, pool=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            resp = await client.post(url, headers=headers, json=body)
            if resp.status_code >= 400:
                err_text = resp.text.replace("\n", " ").strip()[:500]
                raise RuntimeError(f"HTTP {resp.status_code}: {err_text}")
            ctype = (resp.headers.get("content-type") or "").lower()
            if "text/event-stream" in ctype:
                chunks = []
                fb = ""
                ev = ""
                for raw_line in resp.text.split("\n"):
                    line = raw_line.rstrip("\r")
                    if not line:
                        ev = ""
                        continue
                    if line.startswith("event:"):
                        ev = line[6:].strip()
                        continue
                    if line.startswith("data:"):
                        d, f, _ = extract_delta_from_sse_line(protocol, ev, line[5:])
                        if d:
                            chunks.append(d)
                        elif f:
                            fb = f
                return "".join(chunks) or fb
            return extract_non_stream_text(protocol, resp.json())
    except httpx.HTTPError as exc:
        raise RuntimeError(format_request_error(exc)) from exc


async def test_provider_connection(provider: Dict[str, Any]) -> Dict[str, Any]:
    start = time.monotonic()
    try:
        test_cfg = {**provider, "max_tokens": 64, "temperature": 0}
        reply = await complete_once(
            test_cfg,
            "You are a connectivity test assistant. Reply briefly.",
            "Reply with OK.",
            timeout_sec=25.0,
        )
        ms = int((time.monotonic() - start) * 1000)
        return {
            "ok": True,
            "latencyMs": ms,
            "reply": (reply or "").strip()[:120] or "(connected, empty text)",
        }
    except Exception as exc:
        ms = int((time.monotonic() - start) * 1000)
        return {"ok": False, "latencyMs": ms, "error": format_request_error(exc)}


def mask_api_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "****"
    return f"{key[:4]}***{key[-4:]}"


def to_public_provider(row: Dict[str, Any]) -> Dict[str, Any]:
    key = row.get("api_key") or ""
    return {
        "id": row["id"],
        "name": row["name"],
        "protocol": row["protocol"],
        "base_url": row["base_url"],
        "api_key_masked": mask_api_key(key),
        "has_api_key": bool(key),
        "model": row["model"],
        "headers_json": row.get("headers_json") or "{}",
        "temperature": row.get("temperature"),
        "max_tokens": row.get("max_tokens") or 4096,
        "is_default": bool(row.get("is_default")),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
