"""FastAPI backend exposing resume parsing, job search pipeline, and GCT alumni discovery."""

from __future__ import annotations

import asyncio
import csv
import gc
import io
import json
import logging
import os
import pathlib
import sys
import time
import uuid
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

_ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
_REPO_DIR = _ROOT_DIR.parent
load_dotenv(_REPO_DIR / ".env")
load_dotenv(_ROOT_DIR / ".env")
if str(_ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(_ROOT_DIR))

from services.alumni.config import AlumniConfig
from services.alumni.pipeline import run_alumni_pipeline
from services.alumni.schemas import AlumniPipelineReport
from services.candidate_profile import (
    CandidateProfile,
    Experience,
    Preferences,
    ProfileExtractionError,
    build_candidate_profile,
)
from services.description_extractor import enrich_jobs_with_descriptions
from services.filtering import (
    FilterCriteria,
    balance_jobs_by_company,
    filter_jobs,
)
from services.matching import rank_jobs
from services.portal_catalog import get_portal_abstraction_summary
from services.resume_parser import ResumeParseError, parse_resume
from services.scanner import ScanConfig, get_abstracted_scan_sources, scan_all_providers
from services.validation import (
    ListingStatus,
    ValidationReport,
    get_job_url,
    get_provider_identifier,
    normalize_url,
    validate_and_rank_results,
)

logger = logging.getLogger(__name__)

app = FastAPI(
    title="AI Job Search Agent API",
    version="2.0.0",
    description="Backend API for multi-platform ATS discovery, AI matching, and GCT alumni finder.",
)

_cors_raw = os.getenv("CORS_ALLOW_ORIGINS", "*")
_cors_origins = [origin.strip() for origin in _cors_raw.split(",") if origin.strip()] or ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=_cors_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── In-memory Task Store for Streaming Job Searches ─────────────────

_SEARCH_TASKS: dict[str, dict[str, Any]] = {}
_SEARCH_TASK_HANDLES: dict[str, asyncio.Task[Any]] = {}


# ── Request / Response Models ───────────────────────────────────────


class SearchPreferencesRequest(BaseModel):
    roles: list[str] = Field(default_factory=lambda: ["Software Engineer", "Backend", "Python", "Developer"])
    locations: list[str] = Field(default_factory=lambda: ["India", "Bangalore", "Bengaluru", "Remote"])
    remote_only: bool = False
    min_salary: float = 800000.0
    experience_level: str = "Entry"
    experience_years: int = 1
    max_eval_jobs: int = Field(default=21, ge=5, le=50)
    excluded_keywords: list[str] = Field(default_factory=lambda: ["intern", "internship", "unpaid"])
    profile: CandidateProfile | None = None


class AlumniSearchRequest(BaseModel):
    jobs: list[dict[str, Any]] = Field(default_factory=list)
    company_name: str | None = None


def _resolve_model() -> tuple[str, str]:
    """Return (provider_name, model_name) based on configured environment keys."""
    if os.getenv("GROQ_API_KEY", "").strip():
        return "Groq", os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b")
    if os.getenv("OPENAI_API_KEY", "").strip():
        return "OpenAI", os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    return "None", os.getenv("GROQ_MODEL", "qwen/qwen3.8-27b")


def _create_fallback_profile(req: SearchPreferencesRequest) -> CandidateProfile:
    exp_years = max(0, req.experience_years)
    salary_str = f"₹{req.min_salary:,.0f}/yr" if req.min_salary > 0 else "Competitive"
    return CandidateProfile(
        name="Candidate (Manual Criteria)",
        summary=f"Targeted roles: {', '.join(req.roles[:5])}. Preferred locations: {', '.join(req.locations[:5])}.",
        skills=list(req.roles),
        total_experience_years=exp_years,
        experience=[
            Experience(
                title=req.roles[0] if req.roles else "Software Engineer",
                company="Previous Role",
                location=req.locations[0] if req.locations else "India",
                start_date="2022",
                end_date="Present",
            )
        ]
        if exp_years > 0
        else [],
        preferences=Preferences(
            preferred_roles=req.roles,
            preferred_locations=req.locations,
            salary_expectation=salary_str,
            experience_level=req.experience_level,
        ),
    )


async def _run_pipeline(
    req: SearchPreferencesRequest,
    progress_cb: Any | None = None,
    cancel_check: Any | None = None,
) -> dict[str, Any]:
    """Execute the full 5-stage pipeline and return serializable results."""
    stats: dict[str, Any] = {
        "discovered": 0,
        "filtered": 0,
        "shortlisted": 0,
        "enriched": 0,
        "scored": 0,
        "active_matches": 0,
        "excluded": 0,
    }

    def _check_cancelled() -> None:
        if cancel_check and cancel_check():
            raise asyncio.CancelledError("Search cancelled by user.")

    def _emit(
        step: int,
        message: str,
        fraction: float,
        partial_results: list[dict[str, Any]] | None = None,
    ) -> None:
        if progress_cb:
            payload: dict[str, Any] = {
                "step": step,
                "message": message,
                "progress": fraction,
                "stats": dict(stats),
            }
            if partial_results is not None:
                payload["partial_results"] = partial_results
            progress_cb(payload)

    _check_cancelled()
    sources = get_abstracted_scan_sources(include_rss=True)
    if not sources:
        raise HTTPException(status_code=500, detail="No company portals are configured in backend catalog.")

    _, selected_model = _resolve_model()
    active_profile = req.profile or _create_fallback_profile(req)

    criteria = FilterCriteria(
        preferred_roles=[r.strip() for r in req.roles if r.strip()],
        keywords=[r.strip() for r in req.roles if r.strip()],
        excluded_keywords=[k.strip() for k in req.excluded_keywords if k.strip()],
        locations=[loc.strip() for loc in req.locations if loc.strip()],
        remote_only=req.remote_only,
        min_salary=float(req.min_salary) if req.min_salary > 0 else None,
        salary_currency="INR",
        experience_level="" if req.experience_level.lower() == "any" else req.experience_level.lower(),
        max_experience_years=req.experience_years + 4,
        min_experience_years=max(0, req.experience_years - 2),
    )

    _emit(1, f"Scanning {len(sources)} company portals across ATS platforms & RSS feeds…", 0.12)
    scan_cfg = ScanConfig(sources=sources, include_content=False)
    if progress_cb is not None:
        def _on_scan_tick(done: int, total: int) -> None:
            frac = 0.12 + 0.21 * (done / max(total, 1))
            _emit(1, f"Scanning company portals ({done}/{total} completed)…", min(0.33, frac))

        discovered_jobs, scan_errors = await scan_all_providers(scan_cfg, progress_cb=_on_scan_tick)
    else:
        discovered_jobs, scan_errors = await scan_all_providers(scan_cfg)

    _check_cancelled()
    stats["discovered"] = len(discovered_jobs)

    if not discovered_jobs:
        empty_report = ValidationReport()
        return {
            "report": empty_report.model_dump(mode="json"),
            "stats": stats,
            "scan_errors": scan_errors,
            "model": selected_model,
        }

    _emit(2, f"Filtering {len(discovered_jobs):,} postings by role, location, salary & experience…", 0.35)
    filtered_jobs = await asyncio.to_thread(filter_jobs, discovered_jobs, criteria)
    del discovered_jobs
    eligible_filtered = [j for j in filtered_jobs if j.is_eligible]
    del filtered_jobs
    stats["filtered"] = len(eligible_filtered)
    _check_cancelled()

    if not eligible_filtered:
        gc.collect()
        empty_report = ValidationReport()
        return {
            "report": empty_report.model_dump(mode="json"),
            "stats": stats,
            "scan_errors": scan_errors,
            "model": selected_model,
        }

    shortlist = await asyncio.to_thread(balance_jobs_by_company, eligible_filtered, req.max_eval_jobs)
    del eligible_filtered
    gc.collect()
    stats["shortlisted"] = len(shortlist)

    _emit(3, f"Fetching full job descriptions for {len(shortlist)} balanced matches…", 0.50)
    enriched_jobs = await enrich_jobs_with_descriptions(shortlist, max_concurrency=6)
    stats["enriched"] = len(enriched_jobs)
    _check_cancelled()

    if not enriched_jobs:
        empty_report = ValidationReport()
        return {
            "report": empty_report.model_dump(mode="json"),
            "stats": stats,
            "scan_errors": scan_errors,
            "model": selected_model,
        }

    # Stream scored and validated jobs in groups of 3 as they finish (preserving arrival order)
    _emit(4, f"Evaluating resume alignment for {len(enriched_jobs)} roles with AI…", 0.62)
    chunks = [enriched_jobs[i : i + 3] for i in range(0, len(enriched_jobs), 3)]
    accumulated_active = []
    accumulated_excluded = []
    seen_dedup_keys: set[str] = set()
    open_count = 0
    unverified_count = 0
    closed_count = 0
    invalid_url_count = 0
    duplicate_count = 0

    for idx, chunk in enumerate(chunks, start=1):
        _check_cancelled()
        chunk_scored = await rank_jobs(
            active_profile,
            chunk,
            max_concurrency=2,
            model=selected_model,
        )
        stats["scored"] += len(chunk_scored)
        _check_cancelled()

        chunk_report = await validate_and_rank_results(chunk_scored, max_concurrency=6)
        _check_cancelled()

        for res in chunk_report.active_results:
            dup_key = get_provider_identifier(res.job) or normalize_url(get_job_url(res.job))
            if dup_key and dup_key in seen_dedup_keys:
                res.is_duplicate = True
                res.exclusion_reason = "Duplicate listing across streamed batches"
                accumulated_excluded.append(res)
                duplicate_count += 1
                continue
            if dup_key:
                seen_dedup_keys.add(dup_key)
            accumulated_active.append(res)
            if res.listing_status == ListingStatus.OPEN:
                open_count += 1
            elif res.listing_status == ListingStatus.UNVERIFIED:
                unverified_count += 1

        for ex in chunk_report.excluded_results:
            accumulated_excluded.append(ex)
            if ex.is_duplicate:
                duplicate_count += 1
            elif ex.listing_status == ListingStatus.CLOSED:
                closed_count += 1
            elif ex.listing_status == ListingStatus.INVALID_URL:
                invalid_url_count += 1

        stats["active_matches"] = len(accumulated_active)
        stats["excluded"] = len(accumulated_excluded)

        frac = 0.62 + 0.34 * (idx / max(len(chunks), 1))
        _emit(
            5 if idx == len(chunks) else 4,
            "Validating HTTPS application links and live vacancy status…",
            min(0.96, frac),
            partial_results=[r.model_dump(mode="json") for r in accumulated_active],
        )

    report = ValidationReport(
        active_results=accumulated_active,
        excluded_results=accumulated_excluded,
        total_evaluated=len(enriched_jobs),
        open_count=open_count,
        unverified_count=unverified_count,
        closed_count=closed_count,
        invalid_url_count=invalid_url_count,
        duplicate_count=duplicate_count,
    )

    return {
        "report": report.model_dump(mode="json"),
        "stats": stats,
        "scan_errors": scan_errors,
        "model": selected_model,
    }


# ── API Routes ──────────────────────────────────────────────────────


@app.get("/health", tags=["Health"])
@app.get("/api/health", tags=["Health"])
def health_check() -> dict[str, Any]:
    """Return backend readiness, configured providers, and portal counts."""
    ai_provider, model_name = _resolve_model()
    summary = get_portal_abstraction_summary()
    sources = get_abstracted_scan_sources(include_rss=True)
    alumni_cfg = AlumniConfig()
    search_key = (
        alumni_cfg.brave_api_key
        if alumni_cfg.search_provider == "brave"
        else (alumni_cfg.tavily_api_key if alumni_cfg.search_provider == "tavily" else alumni_cfg.serper_api_key)
    )
    return {
        "status": "ok",
        "service": "ai-job-search-agent-backend",
        "version": app.version,
        "ai_provider": ai_provider,
        "ai_model": model_name,
        "ai_configured": ai_provider != "None",
        "search_provider": alumni_cfg.search_provider,
        "alumni_configured": bool(search_key and search_key.strip()),
        "portals_active": len(sources),
        "portal_summary": summary,
    }


@app.post("/api/resume/parse")
async def parse_resume_endpoint(file: UploadFile = File(...)) -> dict[str, Any]:
    """Parse an uploaded PDF resume and extract a structured CandidateProfile."""
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Please upload a valid .pdf file.")

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded PDF file is empty.")

    try:
        resume_text = parse_resume(file_bytes, file.filename)
        _, model_name = _resolve_model()
        profile = await asyncio.to_thread(build_candidate_profile, resume_text, model=model_name)
        return {
            "filename": file.filename,
            "resume_text_length": len(resume_text),
            "profile": profile.model_dump(mode="json"),
        }
    except ResumeParseError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ProfileExtractionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Unexpected error parsing resume: %s", exc)
        raise HTTPException(status_code=500, detail=f"Failed to parse resume: {exc}") from exc


@app.post("/api/jobs/search")
async def search_jobs_sync(req: SearchPreferencesRequest) -> dict[str, Any]:
    """Run the full job search pipeline synchronously and return the report."""
    return await _run_pipeline(req)


@app.post("/api/jobs/search/start")
async def start_search_task(req: SearchPreferencesRequest) -> dict[str, str]:
    """Start an asynchronous job search task and return its task_id for streaming/polling."""
    if len(_SEARCH_TASKS) > 6:
        finished = [
            tid
            for tid, st in _SEARCH_TASKS.items()
            if st.get("status") in ("completed", "failed", "cancelled")
        ]
        for tid in finished[:-2]:
            _SEARCH_TASKS.pop(tid, None)
            _SEARCH_TASK_HANDLES.pop(tid, None)
    task_id = uuid.uuid4().hex
    task_state: dict[str, Any] = {
        "status": "running",
        "step": 0,
        "message": "Initializing multi-platform discovery engine…",
        "progress": 0.04,
        "stats": {},
        "partial_results": [],
        "cancel_requested": False,
        "result": None,
        "error": None,
    }
    _SEARCH_TASKS[task_id] = task_state

    def _on_progress(payload: dict[str, Any]) -> None:
        if task_state.get("cancel_requested"):
            return
        task_state.update(payload)

    async def _runner() -> None:
        try:
            res = await _run_pipeline(
                req,
                progress_cb=_on_progress,
                cancel_check=lambda: bool(task_state.get("cancel_requested")),
            )
            if task_state.get("cancel_requested"):
                task_state["status"] = "cancelled"
                task_state["message"] = "Search cancelled."
                return
            task_state["result"] = res
            task_state["stats"] = res.get("stats", {})
            task_state["progress"] = 1.0
            task_state["step"] = 6
            task_state["message"] = (
                f"Ready: {res['stats'].get('active_matches', 0)} active matches evaluated."
            )
            task_state["status"] = "completed"
        except asyncio.CancelledError:
            logger.info("Async search task %s cancelled.", task_id)
            task_state["status"] = "cancelled"
            task_state["message"] = "Search cancelled."
        except Exception as exc:
            logger.exception("Async search task %s failed: %s", task_id, exc)
            task_state["status"] = "failed"
            task_state["error"] = str(exc)
            task_state["message"] = f"Pipeline failed: {exc}"
        finally:
            _SEARCH_TASK_HANDLES.pop(task_id, None)

    _SEARCH_TASK_HANDLES[task_id] = asyncio.create_task(_runner())
    return {"task_id": task_id}


@app.post("/api/jobs/search/{task_id}/cancel")
async def cancel_search_task(task_id: str) -> dict[str, str]:
    """Cancel a running job search task on the backend."""
    state = _SEARCH_TASKS.get(task_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Search task not found.")

    if state.get("status") in ("completed", "failed", "cancelled"):
        return {"task_id": task_id, "status": str(state["status"])}

    state["cancel_requested"] = True
    state["status"] = "cancelled"
    state["message"] = "Search cancelled."
    handle = _SEARCH_TASK_HANDLES.get(task_id)
    if handle and not handle.done():
        handle.cancel()
    return {"task_id": task_id, "status": "cancelled"}


@app.get("/api/jobs/search/{task_id}")
def get_search_task_status(task_id: str) -> dict[str, Any]:
    """Poll status and results of a running or completed search task."""
    state = _SEARCH_TASKS.get(task_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Search task not found.")
    return {k: v for k, v in state.items() if k != "cancel_requested"}


@app.get("/api/jobs/search/{task_id}/stream")
async def stream_search_task(task_id: str) -> StreamingResponse:
    """Stream real-time Server-Sent Events (SSE) updates for a running search task."""
    if task_id not in _SEARCH_TASKS:
        raise HTTPException(status_code=404, detail="Search task not found.")

    async def _event_generator():
        last_sent = ""
        last_heartbeat = time.monotonic()
        while True:
            state = _SEARCH_TASKS.get(task_id)
            if state is None:
                break
            payload = {
                "status": state["status"],
                "step": state["step"],
                "message": state["message"],
                "progress": state["progress"],
                "stats": state["stats"],
                "partial_results": state.get("partial_results", []) if state["status"] != "completed" else [],
                "error": state["error"],
                "result": state["result"] if state["status"] == "completed" else None,
            }
            encoded = json.dumps(payload)
            now = time.monotonic()
            if encoded != last_sent:
                yield f"data: {encoded}\n\n"
                last_sent = encoded
                last_heartbeat = now
            elif now - last_heartbeat >= 3.5:
                yield ": keepalive\n\n"
                last_heartbeat = now
            if state["status"] in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.35)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/alumni/search")
async def search_alumni_endpoint(req: AlumniSearchRequest) -> dict[str, Any]:
    """Run the evidence-verified GCT alumni finder pipeline for matched companies or a specific company."""
    cfg = AlumniConfig()
    search_key = (
        cfg.brave_api_key
        if cfg.search_provider == "brave"
        else (cfg.tavily_api_key if cfg.search_provider == "tavily" else cfg.serper_api_key)
    )
    if not (search_key and search_key.strip()):
        raise HTTPException(
            status_code=503,
            detail=f"{cfg.search_provider.upper()}_API_KEY is not configured in .env or environment.",
        )

    jobs_input = req.jobs
    if req.company_name:
        target_low = req.company_name.strip().lower()
        filtered = [
            j
            for j in jobs_input
            if str((j.get("job") if isinstance(j.get("job"), dict) else j).get("company", "")).strip().lower()
            == target_low
        ]
        jobs_input = filtered or [{"company": req.company_name.strip(), "url": "", "source": "manual"}]

    if not jobs_input:
        return AlumniPipelineReport().model_dump(mode="json")

    _, model_name = _resolve_model()
    report = await run_alumni_pipeline(
        job_results=jobs_input,
        config=cfg,
        llm_model=model_name,
    )
    return report.model_dump(mode="json")


@app.post("/api/alumni/csv")
def export_alumni_csv(report_data: dict[str, Any]) -> Response:
    """Export verified GCT alumni results to downloadable CSV."""
    report = AlumniPipelineReport.model_validate(report_data)
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "Full Name",
        "Company",
        "Designation",
        "Profile URL",
        "Education Institution",
        "Education Degree",
        "Education Quote",
        "Education Source URL",
        "Employment Quote",
        "Employment Source URL",
        "Date Checked",
        "Status",
    ])
    for cr in report.company_results:
        for c in cr.verified_alumni:
            edu_inst = c.education.institution if c.education else ""
            edu_deg = (c.education.degree or "") if c.education else ""
            edu_quote = c.education_evidence.quote if c.education_evidence else ""
            edu_url = str(c.education_evidence.source_url) if c.education_evidence else ""
            emp_quote = c.employment_evidence.quote if c.employment_evidence else ""
            emp_url = str(c.employment_evidence.source_url) if c.employment_evidence else ""
            dt_checked = str(c.education_evidence.date_checked) if c.education_evidence else ""
            writer.writerow([
                c.full_name,
                cr.company_group.canonical_name,
                c.designation or "",
                str(c.profile_url) if c.profile_url else "",
                edu_inst,
                edu_deg,
                edu_quote,
                edu_url,
                emp_quote,
                emp_url,
                dt_checked,
                "VERIFIED",
            ])

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="verified_gct_alumni.csv"'},
    )


# ── Optional Built React Frontend Serving ───────────────────────────

_env_dist = os.getenv("FRONTEND_DIST_DIR", "").strip()
_FRONTEND_DIST = (
    pathlib.Path(_env_dist)
    if _env_dist
    else (
        (_REPO_DIR / "frontend" / "dist")
        if (_REPO_DIR / "frontend" / "dist").exists()
        else (_ROOT_DIR / "frontend" / "dist")
    )
)
if _FRONTEND_DIST.exists():
    assets_dir = _FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        if full_path in ("health", "api/health") or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        dist_root = _FRONTEND_DIST.resolve()
        target = (_FRONTEND_DIST / full_path).resolve()
        if full_path and target.is_relative_to(dist_root) and target.is_file():
            return FileResponse(str(target))
        return FileResponse(str(dist_root / "index.html"))
