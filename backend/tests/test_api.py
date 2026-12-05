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
