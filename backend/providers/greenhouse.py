"""Greenhouse job board provider.

Fetches job listings from company Greenhouse boards
via their public JSON API (boards-api.greenhouse.io).
No authentication required for public GET requests.
"""

from __future__ import annotations

import logging

import httpx

from providers.base import JobPosting, ProviderError, strip_html
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_BASE_URL = "https://boards-api.greenhouse.io/v1/boards"
_TIMEOUT = 25.0


def _strip_html(raw_html: str) -> str:
    """Convert HTML content to clean plain text."""
    return strip_html(raw_html)


async def fetch_jobs(
    board_token: str,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> list[JobPosting]:
    """Fetch open job postings from a Greenhouse board.

    Uses the public boards API with ``content=true`` to include
    the job description content in the response.

    Args:
        board_token: The company's Greenhouse board token
            (e.g. ``"gitlab"`` for ``boards.greenhouse.io/gitlab``).

    Returns:
        A list of standardized ``JobPosting`` Pydantic models.

    Raises:
        httpx.HTTPStatusError: On 4xx / 5xx HTTP responses.
        httpx.TimeoutException: On connection or read timeouts.
        ProviderError: On malformed or unreadable responses.
    """
    _, token, _ = parse_portal_input(board_token, "greenhouse")
    if not token:
        return []

    company_name = resolve_company_display_name("greenhouse", token)
    url = f"{_BASE_URL}/{token}/jobs"
    headers = {"User-Agent": "JobSearchAgent/1.0 (Public Board Reader)"}

    async def _get_board(http_client: httpx.AsyncClient) -> httpx.Response:
        if not include_content:
            r = await http_client.get(
                url,
                params={"content": "false"},
                headers=headers,
                timeout=12.0,
            )
            r.raise_for_status()
            return r

        try:
            r = await http_client.get(
                url,
                params={"content": "true"},
                headers=headers,
                timeout=18.0,
            )
            r.raise_for_status()
            return r
        except httpx.TimeoutException:
            logger.info(
                "Greenhouse [%s]: content=true timed out; retrying lightweight listing (content=false).",
                token,
            )
            r = await http_client.get(
                url,
                params={"content": "false"},
                headers=headers,
                timeout=12.0,
            )
            r.raise_for_status()
            return r

    if client is not None:
        resp = await _get_board(client)
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            resp = await _get_board(owned_client)

    try:
        data = resp.json()
    except Exception as exc:
        raise ProviderError(f"Malformed JSON response from Greenhouse [{token}]: {exc}") from exc

    raw_jobs: list[dict] = data.get("jobs", [])

    results: list[JobPosting] = []
    for job in raw_jobs:
        location_obj = job.get("location") or {}
        location_name = location_obj.get("name", "") if isinstance(location_obj, dict) else str(location_obj)

        canonical_url = job.get("absolute_url", "")
        # Greenhouse provides the application form on the job page or direct apply URL
        apply_url = canonical_url

        results.append(
            JobPosting(
                title=str(job.get("title", "")).strip(),
                company=company_name,
                location=location_name.strip(),
                url=canonical_url.strip(),
                apply_url=apply_url.strip(),
                description=_strip_html(job.get("content", "")),
                posted_at=str(job.get("updated_at", "")).strip(),
                source="greenhouse",
            )
        )

    logger.info("Greenhouse [%s]: fetched %d job(s).", token, len(results))
    return results
