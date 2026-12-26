"""Ashby job board provider.

Fetches job listings from company Ashby-hosted boards
via the public Posting API (api.ashbyhq.com/posting-api).
No authentication required for public GET requests.
"""

from __future__ import annotations

import logging

import httpx

from providers.base import JobPosting, ProviderError
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_BASE_URL = "https://api.ashbyhq.com/posting-api/job-board"
_TIMEOUT = 25.0


async def fetch_jobs(
    board_slug: str,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> list[JobPosting]:
    """Fetch open job postings from an Ashby board.

    Args:
        board_slug: The company's Ashby board identifier
            (e.g. ``"Ashby"`` for ``jobs.ashbyhq.com/Ashby``).

    Returns:
        A list of standardized ``JobPosting`` Pydantic models.

    Raises:
        httpx.HTTPStatusError: On 4xx / 5xx HTTP responses.
        httpx.TimeoutException: On connection or read timeouts.
        ProviderError: On malformed or unreadable responses.
    """
    _, slug, _ = parse_portal_input(board_slug, "ashby")
    if not slug:
        return []

    company_name = resolve_company_display_name("ashby", slug)
    url = f"{_BASE_URL}/{slug}"
    headers = {"User-Agent": "JobSearchAgent/1.0 (Public Board Reader)"}

    if client is not None:
        resp = await client.get(url, headers=headers)
        resp.raise_for_status()
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            resp = await owned_client.get(url)
            resp.raise_for_status()

    try:
        data = resp.json()
    except Exception as exc:
        raise ProviderError(f"Malformed JSON response from Ashby [{slug}]: {exc}") from exc

    raw_jobs: list[dict] = data.get("jobs", [])

    results: list[JobPosting] = []
    for job in raw_jobs:
        # Only include publicly listed roles
        if not job.get("isListed", True):
            continue

        # Build location string from primary + secondary locations
        primary_loc = job.get("location", "")
        secondary = job.get("secondaryLocations") or []
        # secondaryLocations can be strings or dicts with a location key
        sec_names: list[str] = []
        for s in secondary:
            if isinstance(s, str):
                sec_names.append(s)
            elif isinstance(s, dict):
                sec_names.append(s.get("location", s.get("name", "")))
        all_locs = ([str(primary_loc)] if primary_loc else []) + [str(n) for n in sec_names if n]
        location = ", ".join(all_locs) if all_locs else ""

        raw_desc = (job.get("descriptionPlain", "") or "").strip()
        description = raw_desc if include_content else raw_desc[:1600]
        canonical_url = job.get("jobUrl", "")
        apply_url = job.get("applyUrl") or canonical_url

        results.append(
            JobPosting(
                title=str(job.get("title", "")).strip(),
                company=company_name,
                location=location.strip(),
                url=str(canonical_url).strip(),
                apply_url=str(apply_url).strip(),
                description=description.strip(),
                posted_at=str(job.get("publishedAt", "")).strip(),
                source="ashby",
            )
        )

    logger.info("Ashby [%s]: fetched %d job(s).", slug, len(results))
    return results
