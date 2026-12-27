"""Integration tests for the FastAPI backend API endpoints."""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from api.server import app
from providers.base import JobPosting
from services.alumni.schemas import (
    AlumniCandidate,
    AlumniPipelineReport,
    CompanyAlumniResult,
    CompanyGroup,
    EducationRecord,
    EvidenceItem,
    VerificationStatus,
)
from services.candidate_profile import CandidateProfile
from services.filtering import FilteredJob
from services.matching import AIEligibility, MatchResult
from services.validation import ListingStatus, ValidatedJobResult, ValidationReport

client = TestClient(app)


def test_health_endpoint() -> None:
    for path in ("/health", "/api/health"):
        response = client.get(path)
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "ok"
        assert data["service"] == "ai-job-search-agent-backend"
        assert isinstance(data["portals_active"], int)
        assert data["portals_active"] > 0
        assert "portal_summary" in data


def test_resume_parse_rejects_non_pdf() -> None:
    response = client.post(
        "/api/resume/parse",
        files={"file": ("resume.txt", b"hello world", "text/plain")},
    )
    assert response.status_code == 400
    assert "pdf" in response.json()["detail"].lower()


def test_resume_parse_rejects_empty_pdf() -> None:
    response = client.post(
        "/api/resume/parse",
        files={"file": ("empty.pdf", b"", "application/pdf")},
    )
    assert response.status_code == 400


def test_resume_parse_success_with_mocked_extractor() -> None:
    mock_profile = CandidateProfile(
        name="Aarav Kumar",
        skills=["Python", "FastAPI", "React"],
        total_experience_years=2,
        summary="Backend and full-stack software engineer.",
    )
    with (
        patch("api.server.parse_resume", return_value="Sample resume text for Aarav Kumar"),
        patch("api.server.build_candidate_profile", return_value=mock_profile),
    ):
        response = client.post(
            "/api/resume/parse",
            files={"file": ("aarav_resume.pdf", b"%PDF-1.4 fake pdf content", "application/pdf")},
        )

    assert response.status_code == 200
    data = response.json()
    assert data["filename"] == "aarav_resume.pdf"
    assert data["resume_text_length"] > 0
    assert data["profile"]["name"] == "Aarav Kumar"
    assert "Python" in data["profile"]["skills"]


def test_jobs_search_sync_pipeline() -> None:
    sample_job = JobPosting(
        title="Backend Software Engineer",
        company="Stripe",
        location="Bengaluru, India",
        url="https://stripe.com/jobs/123",
        apply_url="https://stripe.com/jobs/123/apply",
        source="greenhouse",
        description="Python FastAPI backend engineering role.",
    )
    filtered_entry = FilteredJob(**sample_job.model_dump(), is_eligible=True)
    match_entry = MatchResult(
        job=sample_job,
        score=86.5,
        eligibility=AIEligibility.ELIGIBLE,
        matching_skills=["Python", "FastAPI"],
        missing_or_unverified_skills=["Go"],
        explanation="Strong Python backend match.",
    )
    validated_entry = ValidatedJobResult(
        job=sample_job,
        match=match_entry,
        listing_status=ListingStatus.OPEN,
        status_verification_method="greenhouse_api",
        status_reason="Confirmed open via Greenhouse board API",
        is_valid_https=True,
        score=86.5,
        eligibility="eligible",
        uncertainty_notes=["Missing explicit confirmation of Go experience."],
    )
    report = ValidationReport(
        active_results=[validated_entry],
        excluded_results=[],
        total_evaluated=1,
        open_count=1,
    )

    with (
        patch("api.server.scan_all_providers", new=AsyncMock(return_value=([sample_job], []))),
        patch("api.server.filter_jobs", return_value=[filtered_entry]),
        patch("api.server.balance_jobs_by_company", return_value=[filtered_entry]),
        patch("api.server.enrich_jobs_with_descriptions", new=AsyncMock(return_value=[filtered_entry])),
        patch("api.server.rank_jobs", new=AsyncMock(return_value=[match_entry])),
        patch("api.server.validate_and_rank_results", new=AsyncMock(return_value=report)),
    ):
        response = client.post(
            "/api/jobs/search",
            json={
                "roles": ["Software Engineer", "Python"],
                "locations": ["India", "Bengaluru"],
                "remote_only": False,
                "min_salary": 800000,
                "experience_level": "Entry",
                "experience_years": 1,
                "max_eval_jobs": 21,
                "excluded_keywords": ["unpaid", "apprenticeship"],
            },
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["stats"]["discovered"] == 1
    assert payload["stats"]["filtered"] == 1
    assert payload["stats"]["active_matches"] == 1
    assert len(payload["report"]["active_results"]) == 1
    assert payload["report"]["active_results"][0]["job"]["company"] == "Stripe"
    assert payload["report"]["active_results"][0]["score"] == 86.5


def test_alumni_search_requires_configured_key(monkeypatch) -> None:
    monkeypatch.setenv("SERPER_API_KEY", "")
    monkeypatch.setenv("BRAVE_API_KEY", "")
    monkeypatch.setenv("TAVILY_API_KEY", "")
    monkeypatch.setenv("ALUMNI_SEARCH_PROVIDER", "serper")

    response = client.post(
        "/api/alumni/search",
        json={"jobs": [{"job": {"company": "Stripe", "url": "https://stripe.com/jobs/1"}}]},
    )
    assert response.status_code == 503


def test_alumni_search_and_csv_export(monkeypatch) -> None:
    monkeypatch.setenv("SERPER_API_KEY", "test-serper-key")
    monkeypatch.setenv("ALUMNI_SEARCH_PROVIDER", "serper")

    verified_candidate = AlumniCandidate(
        full_name="Priya Nair",
        designation="Senior Backend Engineer",
        current_employer="Stripe",
        profile_url="https://www.linkedin.com/in/priya-nair-gct",
        education=EducationRecord(
            institution="Government College of Technology, Coimbatore",
            degree="B.E. Computer Science",
        ),
        education_evidence=EvidenceItem(
            source_url="https://www.linkedin.com/in/priya-nair-gct",
            quote="B.E. Computer Science at Government College of Technology, Coimbatore",
            source_type="public_profile",
        ),
        employment_evidence=EvidenceItem(
            source_url="https://www.linkedin.com/in/priya-nair-gct",
            quote="Senior Backend Engineer at Stripe (Present)",
            source_type="public_profile",
        ),
        status=VerificationStatus.VERIFIED,
    )
    alumni_report = AlumniPipelineReport(
        companies_evaluated=1,
        total_verified=1,
        companies_no_match=0,
        api_calls_used=2,
        company_results=[
            CompanyAlumniResult(
                company_group=CompanyGroup(
                    canonical_name="Stripe",
                    normalized_key="stripe",
                    aliases=["Stripe"],
                ),
                status="verified_alumni_found",
                verified_alumni=[verified_candidate],
            )
        ],
    )

    with patch("api.server.run_alumni_pipeline", new=AsyncMock(return_value=alumni_report)):
        resp = client.post(
            "/api/alumni/search",
            json={"jobs": [{"job": {"company": "Stripe", "url": "https://stripe.com/jobs/1"}}]},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["total_verified"] == 1
    assert body["company_results"][0]["verified_alumni"][0]["full_name"] == "Priya Nair"

    csv_resp = client.post("/api/alumni/csv", json=body)
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.headers["content-type"]
    assert "Priya Nair" in csv_resp.text
    assert "Stripe" in csv_resp.text


def test_company_extractor_unwraps_serialized_validated_job_dicts() -> None:
    from services.alumni.company_extractor import extract_companies

    extracted = extract_companies(
        [
            {
                "job": {
                    "title": "Software Engineer",
                    "company": "Stripe",
                    "url": "https://stripe.com/jobs/123",
                    "source": "greenhouse",
                },
                "score": 88.0,
            },
            {
                "job": {
                    "title": "AI Engineer",
                    "company": "Anthropic",
                    "url": "https://job-boards.greenhouse.io/anthropic/jobs/456",
                    "source": "greenhouse",
                },
                "score": 92.0,
            },
        ]
    )
    names = {c.original_name for c in extracted}
    assert names == {"Stripe", "Anthropic"}


def test_jobs_search_streams_in_batches_of_three_preserving_order() -> None:
    import asyncio
    from api.server import SearchPreferencesRequest, _run_pipeline

    jobs = [
        JobPosting(
            title=f"Engineer {i}",
            company=f"Company{i}",
            location="Chennai",
            url=f"https://example.com/jobs/{i}",
            apply_url=f"https://example.com/jobs/{i}/apply",
            source="greenhouse",
            description="Python SQL Docker role",
        )
        for i in range(7)
    ]
    filtered = [FilteredJob(**j.model_dump(), is_eligible=True) for j in jobs]
    batch_sizes: list[int] = []
    emitted_batches: list[list[str]] = []

    async def fake_rank_jobs(profile, chunk, max_concurrency=2, model=None):
        batch_sizes.append(len(chunk))
        # Give later jobs higher scores to prove arrival order is preserved across chunks
        return [
            MatchResult(job=j, score=50.0 + int(j.title.split()[-1]), eligibility=AIEligibility.ELIGIBLE)
            for j in chunk
        ]

    async def fake_validate(items, max_concurrency=6):
        validated = [
            ValidatedJobResult(
                job=m.job,
                match=m,
                listing_status=ListingStatus.OPEN,
                is_valid_https=True,
                score=m.score,
                eligibility="eligible",
            )
            for m in items
        ]
        return ValidationReport(active_results=validated, total_evaluated=len(validated), open_count=len(validated))

    def on_progress(payload: dict) -> None:
        if "partial_results" in payload:
            emitted_batches.append([r["job"]["title"] for r in payload["partial_results"]])

    with (
        patch("api.server.scan_all_providers", new=AsyncMock(return_value=(jobs, []))),
        patch("api.server.filter_jobs", return_value=filtered),
        patch("api.server.balance_jobs_by_company", return_value=filtered),
        patch("api.server.enrich_jobs_with_descriptions", new=AsyncMock(return_value=filtered)),
        patch("api.server.rank_jobs", side_effect=fake_rank_jobs),
        patch("api.server.validate_and_rank_results", side_effect=fake_validate),
    ):
        result = asyncio.run(_run_pipeline(SearchPreferencesRequest(max_eval_jobs=21), progress_cb=on_progress))

    assert batch_sizes == [3, 3, 1]
    assert len(emitted_batches) == 3
    assert len(emitted_batches[0]) == 3
    assert len(emitted_batches[1]) == 6
    assert len(emitted_batches[2]) == 7
    # Arrival order across chunks: chunk 1 items come before chunk 2, before chunk 3
    final_titles = [r["job"]["title"] for r in result["report"]["active_results"]]
    assert len(final_titles) == 7
    assert final_titles[:3] == emitted_batches[0]
    assert final_titles[3:6] == emitted_batches[1][3:6]


def test_cancel_running_search_task() -> None:
    import asyncio

    async def slow_pipeline(req, progress_cb=None, cancel_check=None):
        await asyncio.sleep(5)
        return {"report": ValidationReport().model_dump(mode="json"), "stats": {}, "scan_errors": [], "model": "test"}

    with patch("api.server._run_pipeline", side_effect=slow_pipeline):
        start_resp = client.post(
            "/api/jobs/search/start",
            json={"roles": ["Python"], "locations": ["Chennai"]},
        )
        assert start_resp.status_code == 200
        task_id = start_resp.json()["task_id"]

        cancel_resp = client.post(f"/api/jobs/search/{task_id}/cancel")
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["status"] == "cancelled"

        status_resp = client.get(f"/api/jobs/search/{task_id}")
        assert status_resp.status_code == 200
        assert status_resp.json()["status"] == "cancelled"

    missing_cancel = client.post("/api/jobs/search/does-not-exist/cancel")
    assert missing_cancel.status_code == 404
