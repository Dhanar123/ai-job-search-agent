"""Alumni finder pipeline orchestrating all stages from job results to verified alumni."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable

import httpx
from openai import OpenAI

from services.alumni.alumni_extractor import extract_alumni_from_search_results
from services.alumni.alumni_selector import select_verified_alumni
from services.alumni.alumni_verifier import verify_alumni_candidate
from services.alumni.company_extractor import extract_companies
from services.alumni.config import AlumniConfig
from services.alumni.duplicate_remover import group_and_deduplicate_companies
from services.alumni.query_generator import generate_company_queries
from services.alumni.schemas import (
    AlumniCandidate,
    AlumniPipelineReport,
    CompanyAlumniResult,
    SearchResult,
)
from services.alumni.search_client import AlumniSearchClient

logger = logging.getLogger(__name__)


async def run_alumni_pipeline(
    job_results: Any,
    config: AlumniConfig | None = None,
    search_client: AlumniSearchClient | None = None,
    llm_client: OpenAI | None = None,
    llm_model: str | None = None,
    http_client: httpx.AsyncClient | None = None,
    status_callback: Callable[[str, float], None] | None = None,
) -> AlumniPipelineReport:
    """Run the complete alumni discovery and verification pipeline."""
    cfg = config or AlumniConfig()
    client_search = search_client or AlumniSearchClient(config=cfg)

    def _notify(msg: str, progress: float) -> None:
        logger.info("Pipeline progress: [%.0f%%] %s", progress * 100, msg)
        if status_callback:
            try:
                status_callback(msg, progress)
            except Exception:
                pass

    # ── Stage 1: Extract companies ──────────────────────────────────
    _notify("Extracting unique companies from job results...", 0.05)
    company_records = extract_companies(job_results)
    if not company_records:
        _notify("No companies found in job results.", 1.0)
        return AlumniPipelineReport(
            companies_evaluated=0,
            total_verified=0,
            companies_no_match=0,
            api_calls_used=client_search.api_calls_used,
            company_results=[],
        )

    # ── Stage 2: Normalization & Duplicate Removal ──────────────────
    _notify("Normalizing company names and clustering duplicates...", 0.15)
    company_groups = group_and_deduplicate_companies(company_records, config=cfg)
    total_groups = len(company_groups)

    created_client = False
    active_http_client = http_client
    if active_http_client is None:
        active_http_client = httpx.AsyncClient(trust_env=False)
        created_client = True

    company_sem = asyncio.Semaphore(4)
    completed_count = 0

    async def _process_company(group) -> CompanyAlumniResult:
        nonlocal completed_count
        async with company_sem:
            queries = generate_company_queries(group, config=cfg)
            aggregated_search_results: list[SearchResult] = []
            seen_urls: set[str] = set()
            queries_executed: list[str] = []
            company_search_failed = False
            search_error_msg = ""

            async def _run_query(q: str):
                res = await client_search.search(q, client=active_http_client)
                return q, res

            query_outcomes = await asyncio.gather(
                *[_run_query(q) for q in queries],
                return_exceptions=True,
            )

            for q, outcome in zip(queries, query_outcomes):
                if isinstance(outcome, Exception):
                    logger.error(
                        "Search API failed for company '%s', query '%s': %s",
                        group.canonical_name,
                        q,
                        outcome,
                    )
                    company_search_failed = True
                    search_error_msg = str(outcome)
                    continue
                _, res = outcome
                queries_executed.append(q)
                for r in res:
                    if r.url not in seen_urls:
                        seen_urls.add(r.url)
                        aggregated_search_results.append(r)

            if company_search_failed and not aggregated_search_results:
                res_obj = CompanyAlumniResult(
                    company_group=group,
                    status="search_failed",
                    verified_alumni=[],
                    rejected_candidates=[],
                    message=f"Search failed: {search_error_msg}",
                    queries_executed=queries_executed,
                )
            else:
                raw_candidates = await asyncio.to_thread(
                    extract_alumni_from_search_results,
                    search_results=aggregated_search_results,
                    company_name=group.canonical_name,
                    college_name=cfg.college_name,
                    client=llm_client,
                    model=llm_model,
                )

                evaluated_candidates: list[AlumniCandidate] = [
                    verify_alumni_candidate(
                        candidate=raw_c,
                        company_group=group,
                        config=cfg,
                    )
                    for raw_c in raw_candidates
                ]

                res_obj = select_verified_alumni(
                    candidates=evaluated_candidates,
                    company_group=group,
                    queries_executed=queries_executed,
                )

            completed_count += 1
            base_prog = 0.15 + (0.80 * (completed_count / max(total_groups, 1)))
            _notify(
                f"Evaluated {completed_count}/{total_groups}: '{group.canonical_name}'",
                base_prog,
            )
            return res_obj

    try:
        # ── Stages 3 to 8: Concurrent per-company search, extraction, verification ──
        results = list(await asyncio.gather(*[_process_company(g) for g in company_groups]))
    finally:
        if created_client:
            await active_http_client.aclose()

    # ── Final Report Assembly ───────────────────────────────────────
    _notify("Compiling verified alumni report...", 0.98)
    total_verified = sum(len(r.verified_alumni) for r in results)
    no_match_count = sum(1 for r in results if r.status == "no_verified_alumni")

    report = AlumniPipelineReport(
        companies_evaluated=total_groups,
        total_verified=total_verified,
        companies_no_match=no_match_count,
        api_calls_used=client_search.api_calls_used,
        company_results=results,
    )

    _notify(
        f"Alumni search complete: {total_verified} verified alumni found across {total_groups} companies.",
        1.0,
    )
    return report
