import asyncio
import html
import ipaddress
import re
import socket
from difflib import SequenceMatcher
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, unquote, urljoin, urlparse
from xml.etree import ElementTree

import httpx
import pymupdf

from ..config import UNPAYWALL_EMAIL
from .ris_parser import normalize_doi

USER_AGENT = "PaperFlow/2.0 (mailto:paperflow@local; personal academic reader)"
MAX_PDF_BYTES = 100 * 1024 * 1024
EUROPE_PMC_SEARCH = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
PMC_OA_ARCHIVE = "https://pmc-oa-opendata.s3.amazonaws.com/"
_PMCID = re.compile(r"PMC[1-9]\d*", re.I)


def _paper_doi(paper: Dict[str, Any]) -> str:
    doi = normalize_doi(paper.get("doi") or "")
    if not doi:
        try:
            url = urlparse(paper.get("url") or "")
            if url.hostname in {"doi.org", "dx.doi.org"}:
                doi = normalize_doi(unquote(url.path.lstrip("/")))
        except ValueError:
            pass
    return doi if re.fullmatch(r"10\.\d{4,9}/[^\s]+", doi, re.I) else ""


def _repository_ids(paper: Dict[str, Any]) -> Tuple[str, str]:
    try:
        url = urlparse(paper.get("url") or "")
    except ValueError:
        return "", ""
    pmid = ""
    pmcid = ""
    if url.hostname == "pubmed.ncbi.nlm.nih.gov":
        match = re.fullmatch(r"/([1-9]\d*)/?", url.path)
        pmid = match[1] if match else ""
    if url.hostname in {"pmc.ncbi.nlm.nih.gov", "www.ncbi.nlm.nih.gov", "europepmc.org"}:
        match = re.search(r"/(PMC[1-9]\d*)(?:/|$)", url.path, re.I)
        pmcid = match[1].upper() if match else ""
    return pmid, pmcid


async def _pmc_archive_pdfs(client: httpx.AsyncClient, pmcid: str) -> List[str]:
    # The canonical object has the same versioned ID as its directory; ignore supplements.
    try:
        response = await client.get(PMC_OA_ARCHIVE, params={
            "list-type": "2", "prefix": f"{pmcid}.", "delimiter": "/", "max-keys": 30,
        })
        response.raise_for_status()
        root = ElementTree.fromstring(response.content)
        versions = set()
        for item in root.findall("./{*}CommonPrefixes/{*}Prefix"):
            match = re.fullmatch(rf"{re.escape(pmcid)}\.([1-9]\d{{0,5}})/", item.text or "")
            if match:
                versions.add(int(match[1]))
        return [urljoin(PMC_OA_ARCHIVE, f"{pmcid}.{v}/{pmcid}.{v}.pdf") for v in sorted(versions, reverse=True)[:3]]
    except (httpx.HTTPError, ElementTree.ParseError):
        return []


async def _biomedical_oa_candidates(paper: Dict[str, Any]) -> List[Tuple[str, str]]:
    doi = _paper_doi(paper)
    pmid, pmcid = _repository_ids(paper)
    candidates: List[Tuple[str, str]] = []
    seen: set = set()
    if not (doi or pmid or pmcid):
        return candidates
    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT}, timeout=httpx.Timeout(8, connect=4)) as client:
        doi_q = doi.replace('"', "")
        query = f"EXT_ID:{pmid} AND SRC:MED" if pmid else (f"PMCID:{pmcid}" if pmcid else f'DOI:"{doi_q}"')
        try:
            response = await client.get(EUROPE_PMC_SEARCH, params={
                "query": query, "format": "json", "resultType": "core", "pageSize": 5,
            })
            response.raise_for_status()
            results = (response.json().get("resultList") or {}).get("result") or []
        except (httpx.HTTPError, ValueError, AttributeError):
            results = []
        repository_ids = {pmcid} if pmcid and not doi else set()
        pdf_links: List[Optional[str]] = []
        for item in results:
            if not isinstance(item, dict):
                continue
            if doi and normalize_doi(item.get("doi") or "").lower() != doi.lower():
                continue
            if pmid and str(item.get("pmid") or "") != pmid:
                continue
            found_pmcid = str(item.get("pmcid") or "").upper()
            if pmcid and found_pmcid != pmcid:
                continue
            if item.get("isOpenAccess") == "Y" and item.get("hasPDF") == "Y" and _PMCID.fullmatch(found_pmcid):
                repository_ids.add(found_pmcid)
            for link in (item.get("fullTextUrlList") or {}).get("fullTextUrl") or []:
                if isinstance(link, dict) and link.get("availabilityCode") == "OA" and link.get("documentStyle") == "pdf":
                    pdf_links.append(link.get("url"))
        for repo_id in sorted(repository_ids)[:2]:
            for url in await _pmc_archive_pdfs(client, repo_id):
                _add_candidate(candidates, seen, url, "PMC Open Access")
        for url in pdf_links:
            _add_candidate(candidates, seen, url, "Europe PMC")
    return candidates


def _strip_tags(raw: str) -> str:
    if not raw:
        return ""
    s = re.sub(r"<[^>]+>", " ", raw)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def _extract_year_from_crossref(msg: Dict[str, Any]) -> str:
    for key in ("published-print", "published-online", "issued", "created"):
        obj = msg.get(key)
        if isinstance(obj, dict):
            parts = obj.get("date-parts")
            if isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0]:
                return str(parts[0][0])
    return ""


async def fetch_doi_metadata(doi_input: str) -> Tuple[Dict[str, Any], Optional[str]]:
    """Fetch paper metadata from Crossref + OpenAlex and return (metadata_dict, oa_pdf_url)."""
    doi = normalize_doi(doi_input)
    if not doi or "/" not in doi:
        raise ValueError("请输入有效的 DOI 号，例如 10.1038/s41586-021-03819-2")

    title = ""
    authors_list: List[str] = []
    year = ""
    venue = ""
    abstract = ""
    url = f"https://doi.org/{doi}"
    tags: List[str] = []
    oa_pdf_url: Optional[str] = None
    ref_type = "JOUR"

    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(20.0, connect=10.0),
        follow_redirects=True,
    ) as client:
        # 1. Crossref
        try:
            r = await client.get(f"https://api.crossref.org/works/{quote(doi, safe='')}")
            if r.status_code == 200:
                msg = (r.json() or {}).get("message") or {}
                titles = msg.get("title") or []
                if titles and isinstance(titles[0], str):
                    title = _strip_tags(titles[0])
                for a in msg.get("author") or []:
                    if not isinstance(a, dict):
                        continue
                    given = (a.get("given") or "").strip()
                    family = (a.get("family") or "").strip()
                    name = f"{given} {family}".strip() or (a.get("name") or "").strip()
                    if name:
                        authors_list.append(name)
                year = _extract_year_from_crossref(msg)
                containers = msg.get("container-title") or []
                if containers and isinstance(containers[0], str):
                    venue = _strip_tags(containers[0])
                if isinstance(msg.get("abstract"), str):
                    abstract = _strip_tags(msg["abstract"])
                if isinstance(msg.get("URL"), str) and msg["URL"]:
                    url = msg["URL"]
                for s in (msg.get("subject") or [])[:5]:
                    if isinstance(s, str) and s.strip():
                        tags.append(s.strip())
                ctype = (msg.get("type") or "").lower()
                if "proceeding" in ctype or "conference" in ctype:
                    ref_type = "CONF"
                elif "book" in ctype:
                    ref_type = "BOOK"
                # Check Crossref full-text PDF link hints
                for lnk in msg.get("link") or []:
                    if isinstance(lnk, dict) and lnk.get("content-type") == "application/pdf":
                        if isinstance(lnk.get("URL"), str):
                            oa_pdf_url = oa_pdf_url or lnk["URL"]
        except Exception:
            pass

        # 2. OpenAlex (enrichment + reliable OA PDF discovery)
        try:
            r2 = await client.get(
                f"https://api.openalex.org/works/https://doi.org/{quote(doi, safe='/')}"
            )
            if r2.status_code == 200:
                oa = r2.json() or {}
                if not title and isinstance(oa.get("title"), str):
                    title = _strip_tags(oa["title"])
                if not authors_list:
                    for auth in oa.get("authorships") or []:
                        author_obj = auth.get("author") if isinstance(auth, dict) else None
                        if isinstance(author_obj, dict) and author_obj.get("display_name"):
                            authors_list.append(str(author_obj["display_name"]).strip())
                if not year and oa.get("publication_year"):
                    year = str(oa["publication_year"])
                if not venue:
                    prim = oa.get("primary_location") or {}
                    src = prim.get("source") if isinstance(prim, dict) else None
                    if isinstance(src, dict) and src.get("display_name"):
                        venue = str(src["display_name"]).strip()
                if not abstract and isinstance(oa.get("abstract_inverted_index"), dict):
                    inv = oa["abstract_inverted_index"]
                    words: Dict[int, str] = {}
                    for word, positions in inv.items():
                        if isinstance(positions, list):
                            for pos in positions:
                                if isinstance(pos, int):
                                    words[pos] = word
                    if words:
                        abstract = " ".join(words[i] for i in sorted(words.keys()))
                best_oa = oa.get("best_oa_location") or {}
                if isinstance(best_oa, dict) and isinstance(best_oa.get("pdf_url"), str):
                    oa_pdf_url = best_oa["pdf_url"]
                if not oa_pdf_url:
                    oa_info = oa.get("open_access") or {}
                    if isinstance(oa_info, dict) and isinstance(oa_info.get("oa_url"), str):
                        cand = oa_info["oa_url"]
                        if cand.lower().endswith(".pdf") or "arxiv.org/pdf" in cand.lower():
                            oa_pdf_url = cand
        except Exception:
            pass

    if not title and not authors_list:
        raise ValueError(f"未能在 Crossref / OpenAlex 查到 DOI: {doi}，请确认 DOI 拼写正确")

    meta = {
        "title": title or f"DOI: {doi}",
        "authors": ", ".join(authors_list),
        "year": year,
        "venue": venue,
        "abstract": abstract,
        "doi": doi,
        "url": url,
        "ref_type": ref_type,
        "tags": tags[:5],
    }
    return meta, oa_pdf_url


def extract_arxiv_id(raw: str) -> Optional[str]:
    s = (raw or "").strip()
    if re.match(r"^\d{4}\.\d{4,5}(v\d+)?$", s, re.I):
        return s
    if re.match(r"^[a-z\-]+/\d{7}(v\d+)?$", s, re.I):
        return s
    m = re.search(
        r"arxiv\.org/(?:abs|pdf|html)/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+/\d{7}(?:v\d+)?)",
        s,
        re.I,
    )
    return m.group(1) if m else None


async def fetch_arxiv_metadata(arxiv_id: str) -> Dict[str, Any]:
    clean_id = re.sub(r"\.pdf$", "", arxiv_id, flags=re.I)
    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(15.0, connect=10.0),
        follow_redirects=True,
    ) as client:
        r = await client.get(
            f"https://export.arxiv.org/api/query?id_list={quote(clean_id, safe='')}"
        )
        if r.status_code != 200:
            return {}
        xml = r.text
        entry_m = re.search(r"<entry>([\s\S]*?)</entry>", xml, re.I)
        if not entry_m:
            return {}
        entry = entry_m.group(1)
        t_m = re.search(r"<title>([\s\S]*?)</title>", entry, re.I)
        s_m = re.search(r"<summary>([\s\S]*?)</summary>", entry, re.I)
        p_m = re.search(r"<published>(\d{4})-", entry, re.I)
        authors = [
            html.unescape(m.group(1).strip())
            for m in re.finditer(r"<author>\s*<name>([\s\S]*?)</name>", entry, re.I)
        ]
        return {
            "title": html.unescape(re.sub(r"\s+", " ", t_m.group(1)).strip()) if t_m else "",
            "abstract": html.unescape(re.sub(r"\s+", " ", s_m.group(1)).strip()) if s_m else "",
            "year": p_m.group(1) if p_m else "",
            "authors": ", ".join(authors),
            "venue": "arXiv",
            "arxiv_id": clean_id,
            "url": f"https://arxiv.org/abs/{clean_id}",
        }


def validate_public_http_url(url: str) -> str:
    """Block non-http(s) schemes and private/loopback/link-local/reserved IPs to prevent SSRF."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("仅允许 http 或 https 链接")
    hostname = (parsed.hostname or "").strip()
    if not hostname:
        raise ValueError("链接缺少有效主机名")

    try:
        infos = socket.getaddrinfo(hostname, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"无法解析目标主机: {hostname}") from exc

    if not infos:
        raise ValueError(f"无法解析目标主机: {hostname}")

    for info in infos:
        ip_str = info[4][0]
        ip = ipaddress.ip_address(ip_str)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise ValueError("禁止访问内网或本机地址")
    return parsed.geturl()


async def download_pdf_bytes(url: str, timeout_sec: float = 35.0) -> Optional[Tuple[bytes, str]]:
    """Download public URL (revalidating every redirect for SSRF) and verify %PDF- header."""
    current_url = await asyncio.to_thread(validate_public_http_url, url)
    try:
        async with httpx.AsyncClient(
            headers={"User-Agent": USER_AGENT, "Accept": "application/pdf,*/*"},
            timeout=httpx.Timeout(timeout_sec, connect=12.0),
            follow_redirects=False,
        ) as client:
            for _ in range(6):
                async with client.stream("GET", current_url) as r:
                    if r.status_code in (301, 302, 303, 307, 308):
                        location = r.headers.get("location")
                        if not location:
                            return None
                        current_url = await asyncio.to_thread(validate_public_http_url, urljoin(current_url, location))
                        continue
                    if r.status_code != 200:
                        return None
                    length = r.headers.get("content-length", "")
                    if length.isdigit() and int(length) > MAX_PDF_BYTES:
                        return None
                    data = bytearray()
                    async for chunk in r.aiter_bytes(chunk_size=64 * 1024):
                        if len(data) + len(chunk) > MAX_PDF_BYTES:
                            return None
                        data.extend(chunk)
                        if len(data) >= 5 and not data.startswith(b"%PDF-"):
                            return None
                    if len(data) < 100:
                        return None
                    path_name = urlparse(current_url).path.rstrip("/").split("/")[-1] or "imported.pdf"
                    if not path_name.lower().endswith(".pdf"):
                        path_name = f"{path_name}.pdf"
                    return bytes(data), path_name
            return None
    except ValueError:
        raise
    except Exception:
        return None


def _norm_title_for_match(s: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", (s or "").lower()).strip()


def _title_similarity(a: str, b: str) -> float:
    na = _norm_title_for_match(a)
    nb = _norm_title_for_match(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ta = set(na.split())
    tb = set(nb.split())
    jaccard = len(ta & tb) / len(ta | tb) if (ta and tb) else 0.0
    seq = SequenceMatcher(None, na, nb).ratio()
    return max(jaccard, seq)


def _add_candidate(
    candidates: List[Tuple[str, str]], seen: set, url: Optional[str], source: str
) -> None:
    if not url or not isinstance(url, str):
        return
    clean = url.strip()
    if not clean or clean in seen:
        return
    if not clean.lower().startswith(("http://", "https://")):
        return
    seen.add(clean)
    candidates.append((clean, source))


async def find_oa_pdf_candidates(paper: Dict[str, Any]) -> List[Tuple[str, str]]:
    """
    Collect legitimate open-access PDF URL candidates ordered by reliability:
    1. Existing arXiv ID / direct .pdf URL
    2. OpenAlex (DOI exact match, else strict title match >= 0.86)
    3. Unpaywall (DOI)
    4. Semantic Scholar Graph API (DOI)
    5. Crossref PDF link hints (DOI)
    """
    candidates: List[Tuple[str, str]] = []
    seen = set()

    doi = _paper_doi(paper)
    title = (paper.get("title") or "").strip()
    arxiv_id = (paper.get("arxiv_id") or "").strip() or extract_arxiv_id(paper.get("url") or "") or ""
    raw_url = (paper.get("url") or "").strip()

    if arxiv_id:
        clean_aid = re.sub(r"\.pdf$", "", arxiv_id, flags=re.I)
        _add_candidate(candidates, seen, f"https://arxiv.org/pdf/{clean_aid}.pdf", "arXiv")
    if raw_url.lower().split("?")[0].endswith(".pdf"):
        _add_candidate(candidates, seen, raw_url, "Direct URL")

    async with httpx.AsyncClient(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(12.0, connect=8.0),
        follow_redirects=True,
    ) as client:
        # 2. OpenAlex
        try:
            oa_obj: Optional[Dict[str, Any]] = None
            if doi:
                r = await client.get(
                    f"https://api.openalex.org/works/https://doi.org/{quote(doi, safe='/')}"
                )
                if r.status_code == 200:
                    oa_obj = r.json()
            elif title and len(title) >= 8:
                r = await client.get(
                    "https://api.openalex.org/works",
                    params={"search": title, "per-page": 3},
                )
                if r.status_code == 200:
                    results = (r.json() or {}).get("results") or []
                    for item in results:
                        if isinstance(item, dict) and _title_similarity(title, item.get("title") or "") >= 0.86:
                            oa_obj = item
                            break
            if isinstance(oa_obj, dict):
                best = oa_obj.get("best_oa_location") or {}
                if isinstance(best, dict):
                    _add_candidate(candidates, seen, best.get("pdf_url"), "OpenAlex")
                oa_info = oa_obj.get("open_access") or {}
                if isinstance(oa_info, dict):
                    cand = oa_info.get("oa_url") or ""
                    if isinstance(cand, str) and (
                        cand.lower().split("?")[0].endswith(".pdf") or "arxiv.org/pdf" in cand.lower()
                    ):
                        _add_candidate(candidates, seen, cand, "OpenAlex")
                for loc in oa_obj.get("locations") or []:
                    if isinstance(loc, dict) and loc.get("is_oa") is True:
                        _add_candidate(candidates, seen, loc.get("pdf_url"), "OpenAlex")
        except Exception:
            pass

        # 3. Unpaywall (requires DOI)
        if doi:
            try:
                r = await client.get(
                    f"https://api.unpaywall.org/v2/{quote(doi, safe='')}",
                    params={"email": UNPAYWALL_EMAIL},
                )
                if r.status_code == 200:
                    up = r.json() or {}
                    best = up.get("best_oa_location") or {}
                    if isinstance(best, dict):
                        _add_candidate(candidates, seen, best.get("url_for_pdf"), "Unpaywall")
                    for loc in up.get("oa_locations") or []:
                        if isinstance(loc, dict):
                            _add_candidate(candidates, seen, loc.get("url_for_pdf"), "Unpaywall")
            except Exception:
                pass

        # 4. Semantic Scholar Graph API (requires DOI)
        if doi:
            try:
                r = await client.get(
                    f"https://api.semanticscholar.org/graph/v1/paper/DOI:{quote(doi, safe='')}",
                    params={"fields": "title,openAccessPdf,externalIds"},
                )
                if r.status_code == 200:
                    s2 = r.json() or {}
                    ext_ids = s2.get("externalIds") or {}
                    if isinstance(ext_ids, dict) and isinstance(ext_ids.get("ArXiv"), str):
                        aid = ext_ids["ArXiv"].strip()
                        if aid:
                            _add_candidate(candidates, seen, f"https://arxiv.org/pdf/{aid}.pdf", "Semantic Scholar/arXiv")
                    oa_pdf = s2.get("openAccessPdf") or {}
                    if isinstance(oa_pdf, dict):
                        _add_candidate(candidates, seen, oa_pdf.get("url"), "Semantic Scholar")
            except Exception:
                pass

        # 5. Crossref PDF link hints (requires DOI)
        if doi:
            try:
                r = await client.get(f"https://api.crossref.org/works/{quote(doi, safe='')}")
                if r.status_code == 200:
                    msg = (r.json() or {}).get("message") or {}
                    for lnk in msg.get("link") or []:
                        if isinstance(lnk, dict) and lnk.get("content-type") == "application/pdf":
                            _add_candidate(candidates, seen, lnk.get("URL"), "Crossref")
            except Exception:
                pass

    return candidates


async def auto_fetch_oa_pdf_for_paper(
    paper: Dict[str, Any],
    *,
    metadata_pdf_url: Optional[str] = None,
) -> Tuple[Optional[Tuple[bytes, str]], str, int]:
    """Try known URLs, public biomedical repositories, then general OA indexes."""
    tried = 0
    seen: set = set()

    async def try_candidates(candidates):
        nonlocal tried
        for url, source in candidates:
            if url in seen or tried >= 12:
                continue
            seen.add(url)
            tried += 1
            try:
                # Large repository objects can keep making progress over slow links.
                budget = 60 if source == "PMC Open Access" else 24
                dl = await asyncio.wait_for(download_pdf_bytes(url, timeout_sec=16), timeout=budget)
            except (ValueError, asyncio.TimeoutError):
                continue
            if dl and await asyncio.to_thread(_is_readable_pdf, dl[0]):
                return dl, source, tried
        return None

    direct: List[Tuple[str, str]] = []
    direct_seen: set = set()
    raw_url = (paper.get("url") or "").strip()
    arxiv_id = extract_arxiv_id(paper.get("arxiv_id") or "") or extract_arxiv_id(raw_url)
    if arxiv_id:
        _add_candidate(direct, direct_seen, f"https://arxiv.org/pdf/{arxiv_id}.pdf", "arXiv")
    if raw_url.lower().split("?", 1)[0].endswith(".pdf"):
        _add_candidate(direct, direct_seen, raw_url, "Direct URL")
    _add_candidate(direct, direct_seen, metadata_pdf_url, "DOI metadata")
    async def resolve():
        for discover in (None, _biomedical_oa_candidates, find_oa_pdf_candidates):
            result = await try_candidates(await discover(paper) if discover else direct)
            if result:
                return result
        return None, "", tried

    try:
        return await asyncio.wait_for(resolve(), timeout=100)
    except asyncio.TimeoutError:
        return None, "", tried


def _is_readable_pdf(data: bytes) -> bool:
    try:
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            return not doc.needs_pass and doc.page_count > 0 and not doc.load_page(0).rect.is_empty
    except (RuntimeError, ValueError):
        return False
