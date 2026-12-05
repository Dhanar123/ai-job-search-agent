"""Unit tests for company portal catalog and new career-ops ATS providers."""

from __future__ import annotations

import httpx
import pytest

from providers import gem, greenhouse, lever, smartrecruiters, workable
from providers.base import strip_html
from services.filtering import FilteredJob, balance_jobs_by_company
from services.portal_catalog import (
    get_abstracted_portal_entries,
    get_pack_names,
    get_portal_abstraction_summary,
    get_portals_by_pack,
    load_curated_portals,
    load_employer_directory,
    parse_portal_input,
    resolve_company_display_name,
    search_employer_directory,
)
from services.scanner import (
    ProviderConfig,
    ScanConfig,
    get_abstracted_scan_sources,
    get_default_scan_config,
    scan_all_providers,
)
from services.validation import ListingStatus, get_provider_identifier, verify_listing_status


def test_curated_portals_and_packs_load():
    curated = load_curated_portals()
    assert len(curated) >= 120
    packs = get_pack_names()
    assert "AI Labs & Voice AI" in packs
    assert "Cybersecurity" in packs
    ai_pack = get_portals_by_pack(["AI Labs & Voice AI"])
    assert any(p.board.lower() == "anthropic" and p.ats == "greenhouse" for p in ai_pack)
    assert any(p.board.lower() == "elevenlabs" and p.ats == "ashby" for p in ai_pack)


def test_employer_directory_loads_and_searches():
    directory = load_employer_directory()
    assert len(directory) >= 15000

    matches = search_employer_directory("anthropic", limit=10)
    assert any(m.ats == "greenhouse" and m.board == "anthropic" for m in matches)

    sr_matches = search_employer_directory("freshworks", ats_filter=["smartrecruiters"], limit=10)
    assert any(m.ats == "smartrecruiters" and m.board.lower() == "freshworks" for m in sr_matches)


def test_parse_portal_input_variants():
    assert parse_portal_input("anthropic", "greenhouse") == ("greenhouse", "anthropic", "")
    assert parse_portal_input("https://job-boards.greenhouse.io/anthropic", "greenhouse") == ("greenhouse", "anthropic", "us")
    assert parse_portal_input("https://job-boards.eu.greenhouse.io/polyai", "greenhouse") == ("greenhouse", "polyai", "eu")
    assert parse_portal_input("https://jobs.ashbyhq.com/elevenlabs", "ashby") == ("ashby", "elevenlabs", "")
    assert parse_portal_input("eu:diabolocom", "lever") == ("lever", "diabolocom", "eu")
    assert parse_portal_input("https://jobs.eu.lever.co/diabolocom", "lever") == ("lever", "diabolocom", "eu")
    assert parse_portal_input("https://careers.smartrecruiters.com/freshworks", "smartrecruiters") == ("smartrecruiters", "freshworks", "")
    assert parse_portal_input("https://apply.workable.com/huggingface/", "workable") == ("workable", "huggingface", "")
    assert parse_portal_input("https://jobs.gem.com/retool", "gem") == ("gem", "retool", "")


def test_resolve_company_display_name():
    assert resolve_company_display_name("greenhouse", "gleanwork") == "Glean"
    assert resolve_company_display_name("greenhouse", "wizinc") == "Wiz"
    assert resolve_company_display_name("lever", "eu:diabolocom") == "Diabolocom"


@pytest.mark.asyncio
async def test_smartrecruiters_fetch_jobs(monkeypatch):
    sample = {
        "totalFound": 1,
        "content": [
            {
                "id": "744000164508300",
                "name": "Senior Backend Engineer",
                "company": {"identifier": "Freshworks", "name": "Freshworks"},
                "releasedDate": "2026-12-01T09:28:23.779Z",
                "location": {"fullLocation": "Chennai, , India", "remote": False, "hybrid": True},
                "typeOfEmployment": {"label": "Full-time"},
                "experienceLevel": {"label": "Mid-Senior Level"},
            }
        ],
    }

    class MockTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json=sample)

    orig_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: orig_client(transport=MockTransport()))

    jobs = await smartrecruiters.fetch_jobs("https://careers.smartrecruiters.com/freshworks")
    assert len(jobs) == 1
    assert jobs[0].title == "Senior Backend Engineer"
    assert jobs[0].company == "Freshworks"
    assert jobs[0].location == "Chennai, India (Hybrid)"
    assert jobs[0].url == "https://jobs.smartrecruiters.com/Freshworks/744000164508300"
    assert jobs[0].source == "smartrecruiters"


@pytest.mark.asyncio
async def test_workable_fetch_jobs(monkeypatch):
    sample = {
        "name": "Hugging Face",
        "jobs": [
            {
                "title": "Open-Source ML Engineer",
                "shortcode": "81B46579FE",
                "url": "https://apply.workable.com/j/81B46579FE",
                "application_url": "https://apply.workable.com/j/81B46579FE/apply",
                "published_on": "2026-11-29",
                "telecommuting": True,
                "locations": [{"city": "Paris", "region": "", "country": "France"}],
                "description": "<p>Build open-source transformers.</p>",
            }
        ],
    }

    class MockTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json=sample)

    orig_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: orig_client(transport=MockTransport()))

    jobs = await workable.fetch_jobs("huggingface")
    assert len(jobs) == 1
    assert jobs[0].company == "Hugging Face"
    assert jobs[0].location == "Paris, France (Remote)"
    assert "transformers" in jobs[0].description
    assert jobs[0].source == "workable"


@pytest.mark.asyncio
async def test_gem_fetch_jobs(monkeypatch):
    list_res = [
        {
            "data": {
                "oatsExternalJobPostings": {
                    "jobPostings": [
                        {
                            "id": "abc",
                            "extId": "4003629005",
                            "title": "Software Engineer",
                            "locations": [{"name": "San Francisco", "isRemote": False}],
                            "job": {"locationType": "HYBRID"},
                        }
                    ]
                }
            }
        }
    ]
    detail_res = [
        {
            "data": {
                "oatsExternalJobPosting": {
                    "extId": "4003629005",
                    "firstPublishedTsSec": 1733000000,
                    "descriptionHtml": "<p>Build internal tools.</p>",
                    "jobPostSectionHtml": {"introHtml": "", "outroHtml": ""},
                    "compensationHtml": "",
                }
            }
        }
    ]

    class MockTransport(httpx.AsyncBaseTransport):
        def __init__(self):
            self.calls = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            return httpx.Response(200, json=list_res if self.calls == 1 else detail_res)

    orig_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: orig_client(transport=MockTransport()))

    jobs = await gem.fetch_jobs("retool")
    assert len(jobs) == 1
    assert jobs[0].company == "Retool"
    assert jobs[0].url == "https://jobs.gem.com/retool/4003629005"
    assert "internal tools" in jobs[0].description
    assert jobs[0].source == "gem"


@pytest.mark.asyncio
async def test_lever_eu_routing_and_fallback(monkeypatch):
    requested_hosts = []

    class MockTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            requested_hosts.append(request.url.host)
            if request.url.host == "api.eu.lever.co":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "text": "Backend Engineer",
                            "categories": {"location": "Paris"},
                            "hostedUrl": "https://jobs.eu.lever.co/diabolocom/1234",
                            "descriptionPlain": "Python API",
                        }
                    ],
                )
            return httpx.Response(404)

    orig_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: orig_client(transport=MockTransport()))

    jobs = await lever.fetch_jobs("eu:diabolocom")
    assert len(jobs) == 1
    assert jobs[0].company == "Diabolocom"
    assert requested_hosts[0] == "api.eu.lever.co"


@pytest.mark.asyncio
async def test_validation_smartrecruiters_and_identifiers():
    sr_url = "https://jobs.smartrecruiters.com/Freshworks/744000164508300"
    assert get_provider_identifier({"url": sr_url, "source": "smartrecruiters"}) == "smartrecruiters:freshworks:744000164508300"
    assert get_provider_identifier({"url": "https://apply.workable.com/j/81B46579FE", "source": "workable"}) == "workable:81b46579fe"
    assert get_provider_identifier({"url": "https://jobs.gem.com/retool/4003629005", "source": "gem"}) == "gem:retool:4003629005"

    mock_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"id": "744000164508300"}))
    )
    status, meth, _ = await verify_listing_status({"url": sr_url, "source": "smartrecruiters"}, mock_client)
    assert status == ListingStatus.OPEN
    assert meth == "smartrecruiters_api"
    await mock_client.aclose()


@pytest.mark.asyncio
async def test_scanner_supports_all_new_providers(monkeypatch):
    async def _fake_gh(ident): return []
    async def _fake_sr(ident): return []
    async def _fake_wk(ident): return []
    async def _fake_gem(ident): return []

    monkeypatch.setitem(
        __import__("services.scanner", fromlist=["_PROVIDER_MAP"])._PROVIDER_MAP,
        "smartrecruiters",
        _fake_sr,
    )
    monkeypatch.setitem(
        __import__("services.scanner", fromlist=["_PROVIDER_MAP"])._PROVIDER_MAP,
        "workable",
        _fake_wk,
    )
    monkeypatch.setitem(
        __import__("services.scanner", fromlist=["_PROVIDER_MAP"])._PROVIDER_MAP,
        "gem",
        _fake_gem,
    )

    cfg = ScanConfig(
        sources=[
            ProviderConfig(provider="smartrecruiters", identifier="freshworks"),
            ProviderConfig(provider="workable", identifier="huggingface"),
            ProviderConfig(provider="gem", identifier="retool"),
        ]
    )
    jobs, errors = await scan_all_providers(cfg)
    assert errors == []
    assert jobs == []


def test_abstracted_sources_and_strip_html():
    summary = get_portal_abstraction_summary()
    assert summary["curated_companies"] >= 150
    assert summary["directory_companies"] >= 20000
    assert summary["platforms"] >= 5

    entries = get_abstracted_portal_entries()
    sources = get_abstracted_scan_sources(include_rss=True)
    cfg = get_default_scan_config(include_rss=True)
    assert len(sources) > len(entries)
    assert len(cfg.sources) == len(sources)
    providers_present = {s.provider for s in sources}
    assert {"greenhouse", "ashby", "lever", "smartrecruiters", "workable", "gem", "rss"}.issubset(providers_present)
    # Interleaving guarantees all 7 platforms appear in the first 7 sources
    assert {s.provider for s in sources[:7]} == {"greenhouse", "ashby", "lever", "smartrecruiters", "workable", "gem", "rss"}

    cleaned = strip_html("&lt;p&gt;Hello &amp; <b>World</b>&lt;/p&gt;<script>bad()</script><ul><li>Python</li></ul>")
    assert "Hello & World" in cleaned
    assert "Python" in cleaned
    assert "bad()" not in cleaned


def test_balance_jobs_by_platform_and_company():
    # Even if Greenhouse and Ashby dominate raw volume first, every platform must be represented
    jobs = (
        [FilteredJob(title=f"GH Eng {i}", company=f"GHCorp{i}", url=f"https://gh.io/{i}", source="greenhouse") for i in range(25)]
        + [FilteredJob(title=f"Ashby Eng {i}", company=f"AshbyCorp{i}", url=f"https://ash.io/{i}", source="ashby") for i in range(25)]
        + [FilteredJob(title="Lever Eng", company="CRED", url="https://jobs.lever.co/cred/1", source="lever")]
        + [FilteredJob(title="SR Eng", company="Freshworks", url="https://jobs.smartrecruiters.com/Freshworks/1", source="smartrecruiters")]
        + [FilteredJob(title="Workable Eng", company="Hugging Face", url="https://apply.workable.com/j/1", source="workable")]
        + [FilteredJob(title="Gem Eng", company="Retool", url="https://jobs.gem.com/retool/1", source="gem")]
        + [FilteredJob(title="RSS Eng", company="Sezzle", url="https://weworkremotely.com/remote-jobs/1", source="rss")]
    )
    shortlist = balance_jobs_by_company(jobs, 10)
    assert len(shortlist) == 10
    sources_present = {j.source for j in shortlist}
    assert sources_present == {"greenhouse", "ashby", "lever", "smartrecruiters", "workable", "gem", "rss"}


