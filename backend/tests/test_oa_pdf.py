import unittest
from unittest.mock import AsyncMock, patch

import httpx
import pymupdf

from app.services import doi_importer as oa


def make_pdf():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40, 40), "Open access fixture")
        return doc.tobytes()


class TestOaPdf(unittest.IsolatedAsyncioTestCase):
    async def test_pmc_lookup_prefers_canonical_pdf_and_checks_identity(self):
        def respond(req):
            if req.url.host == "www.ebi.ac.uk":
                self.assertEqual(req.url.params["query"], "EXT_ID:12345678 AND SRC:MED")
                return httpx.Response(200, json={"resultList": {"result": [
                    {"pmid": "12345678", "doi": "10.1234/wrong", "pmcid": "PMC777", "isOpenAccess": "Y", "hasPDF": "Y"},
                    {"pmid": "12345678", "doi": "10.1234/fixture", "pmcid": "PMC123", "isOpenAccess": "Y", "hasPDF": "Y",
                     "fullTextUrlList": {"fullTextUrl": [
                         {"availabilityCode": "S", "documentStyle": "pdf", "url": "https://example.org/closed.pdf"},
                         {"availabilityCode": "OA", "documentStyle": "pdf", "url": "https://example.org/open.pdf"},
                     ]}},
                ]}})
            self.assertEqual(req.url.params["prefix"], "PMC123.")
            return httpx.Response(200, text="""<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
                <CommonPrefixes><Prefix>PMC123.1/</Prefix></CommonPrefixes>
                <CommonPrefixes><Prefix>PMC123.2/</Prefix></CommonPrefixes>
                <CommonPrefixes><Prefix>PMC777.9/</Prefix></CommonPrefixes>
              </ListBucketResult>""")

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        with patch.object(oa.httpx, "AsyncClient", return_value=client):
            candidates = await oa._biomedical_oa_candidates({
                "doi": "10.1234/FIXTURE", "url": "https://pubmed.ncbi.nlm.nih.gov/12345678/",
            })
        self.assertEqual(candidates, [
            (f"{oa.PMC_OA_ARCHIVE}PMC123.2/PMC123.2.pdf", "PMC Open Access"),
            (f"{oa.PMC_OA_ARCHIVE}PMC123.1/PMC123.1.pdf", "PMC Open Access"),
            ("https://example.org/open.pdf", "Europe PMC"),
        ])

    async def test_corrupt_candidate_falls_back_and_deduplicates(self):
        bad = "https://example.org/bad.pdf"
        good = "https://example.org/good.pdf"
        pdf = make_pdf()
        with patch.object(oa, "download_pdf_bytes", AsyncMock(side_effect=[(b"%PDF-" + b"x" * 200, "bad.pdf"), (pdf, "good.pdf")])) as download, \
                patch.object(oa, "_biomedical_oa_candidates", AsyncMock(return_value=[(bad, "Europe PMC"), (good, "PMC Open Access")])), \
                patch.object(oa, "find_oa_pdf_candidates", AsyncMock()) as general:
            result = await oa.auto_fetch_oa_pdf_for_paper({}, metadata_pdf_url=bad)
        self.assertEqual(result, ((pdf, "good.pdf"), "PMC Open Access", 2))
        self.assertEqual([call.args[0] for call in download.await_args_list], [bad, good])
        general.assert_not_awaited()

    async def test_download_checks_redirect_and_rejects_html_and_oversized_responses(self):
        pdf = make_pdf()
        root = "https://example.org/"

        def respond(req):
            if req.url.path == "/redirect":
                return httpx.Response(302, headers={"Location": "/file"})
            if req.url.path == "/file":
                return httpx.Response(200, content=pdf)
            if req.url.path == "/large":
                return httpx.Response(200, headers={"Content-Length": str(oa.MAX_PDF_BYTES + 1)}, content=pdf)
            return httpx.Response(200, content=b"<html>Not a PDF</html>")

        for path, expected in [("redirect", (pdf, "file.pdf")), ("html", None), ("large", None)]:
            with self.subTest(path=path):
                client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
                with patch.object(oa.httpx, "AsyncClient", return_value=client), \
                        patch.object(oa, "validate_public_http_url", side_effect=lambda url: url) as validate:
                    self.assertEqual(await oa.download_pdf_bytes(root + path), expected)
                checked = [call.args[0] for call in validate.call_args_list]
                self.assertEqual(checked, [root + path] + ([root + "file"] if path == "redirect" else []))
