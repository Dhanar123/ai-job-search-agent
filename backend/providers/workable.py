"""Workable job board provider.

Fetches job listings from company Workable boards via their public
Account Widget JSON API (apply.workable.com/api/v1/widget/accounts).
No authentication required for public GET requests.
"""

from __future__ import annotations

import logging

import httpx

from providers.base import JobPosting, ProviderError, strip_html
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_BASE_URL = "https://apply.workable.com/api/v1/widget/accounts"
_TIMEOUT = 25.0


def _strip_html(raw_html: str) -> str:
    """Convert HTML snippet to clean plain text."""
    return strip_html(raw_html)


def _format_location(job: dict) -> str:
    """Format Workable job location fields into a clean string."""
    places: list[str] = []
    for loc in job.get("locations") or []:
        if not isinstance(loc, dict):
            continue
        parts = [
            str(loc.get("city", "") or "").strip(),
            str(loc.get("region", "") or "").strip(),
            str(loc.get("country", "") or "").strip(),
        ]
        joined = ", ".join(p for p in parts if p)
        if joined and joined not in places:
            places.append(joined)

    if not places:
        parts = [
            str(job.get("city", "") or "").strip(),
            str(job.get("state", "") or "").strip(),
            str(job.get("country", "") or "").strip(),
        ]
        joined = ", ".join(p for p in parts if p)
        if joined:
            places.append(joined)

    text = " | ".join(places)
    if job.get("telecommuting") and "remote" not in text.lower():
        text = f"{text} (Remote)".strip() if text else "Remote"
    return text


async def fetch_jobs(
    account_slug: str,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> list[JobPosting]:
    """Fetch open job postings from a Workable account board.

    Args:
        account_slug: Workable slug or URL
            (e.g. ``"huggingface"`` or ``"https://apply.workable.com/huggingface/"``).

    Returns:
        A list of standardized ``JobPosting`` models.
    """
    _, slug, _ = parse_portal_input(account_slug, "workable")
    if not slug:
        return []

    default_company = resolve_company_display_name("workable", slug)
    url = f"{_BASE_URL}/{slug}"
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "en-US,en;q=0.9",
        "Origin": "https://apply.workable.com",
    }

    if client is not None:
        resp = await client.get(url, params={"details": "true"}, headers=headers)
        resp.raise_for_status()
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            resp = await owned_client.get(url, params={"details": "true"})
            resp.raise_for_status()

    try:
        data = resp.json()
    except Exception as exc:
        raise ProviderError(f"Malformed JSON response from Workable [{slug}]: {exc}") from exc

    company_name = str(data.get("name", "") or default_company).strip()
    raw_jobs: list[dict] = data.get("jobs", []) or []

    results: list[JobPosting] = []
    for job in raw_jobs:
        title = str(job.get("title", "") or "").strip()
        shortcode = str(job.get("shortcode", "") or "").strip()
        canonical_url = str(job.get("url") or job.get("shortlink") or "").strip()
        if not canonical_url and shortcode:
            canonical_url = f"https://apply.workable.com/j/{shortcode}"
        if not title or not canonical_url:
            continue

        apply_url = str(job.get("application_url") or canonical_url).strip()
        raw_desc = _strip_html(str(job.get("description", "") or ""))
        description = raw_desc if include_content else raw_desc[:1600]
        posted_at = str(job.get("published_on") or job.get("created_at") or "").strip()

        results.append(
            JobPosting(
                title=title,
                company=company_name,
                location=_format_location(job),
                url=canonical_url,
                apply_url=apply_url,
                description=description,
                posted_at=posted_at,
                source="workable",
            )
        )

    logger.info("Workable [%s]: fetched %d job(s).", slug, len(results))
    return results
