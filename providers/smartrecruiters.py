"""SmartRecruiters job board provider.

Fetches job listings from company SmartRecruiters boards
via their public Postings API (api.smartrecruiters.com).
No authentication required for public GET requests.
"""

from __future__ import annotations

import logging
import re

import httpx

from providers.base import JobPosting, ProviderError
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_BASE_URL = "https://api.smartrecruiters.com/v1/companies"
_TIMEOUT = 15.0
_PAGE_SIZE = 100
_MAX_PAGES = 5


def _format_location(loc: dict) -> str:
    """Format SmartRecruiters location object into a clean string."""
    if not isinstance(loc, dict):
        return ""
    full = str(loc.get("fullLocation", "") or "").strip()
    if full:
        # Clean empty segments such as "London, , United Kingdom"
        parts = [p.strip() for p in full.split(",") if p.strip()]
        text = ", ".join(parts)
    else:
        parts = [
            str(loc.get("city", "") or "").strip(),
            str(loc.get("region", "") or "").strip(),
            str(loc.get("country", "") or "").strip(),
        ]
        text = ", ".join(p for p in parts if p)

    if loc.get("remote") and "remote" not in text.lower():
        text = f"{text} (Remote)".strip() if text else "Remote"
    elif loc.get("hybrid") and "hybrid" not in text.lower():
        text = f"{text} (Hybrid)".strip() if text else "Hybrid"

    return re.sub(r"\s+", " ", text).strip()


async def fetch_jobs(
    company_id: str,
    client: httpx.AsyncClient | None = None,
) -> list[JobPosting]:
    """Fetch open job postings from a SmartRecruiters board.

    Args:
        company_id: Company identifier or SmartRecruiters URL
            (e.g. ``"freshworks"`` or ``"https://careers.smartrecruiters.com/freshworks"``).

    Returns:
        A list of standardized ``JobPosting`` models.
    """
    _, slug, _ = parse_portal_input(company_id, "smartrecruiters")
    if not slug:
        return []

    default_company = resolve_company_display_name("smartrecruiters", slug)
    headers = {"User-Agent": "JobSearchAgent/1.0 (Public Board Reader)"}
    all_items: list[dict] = []

    async def _paginate(http_client: httpx.AsyncClient) -> None:
        for page in range(_MAX_PAGES):
            offset = page * _PAGE_SIZE
            resp = await http_client.get(
                f"{_BASE_URL}/{slug}/postings",
                params={"limit": _PAGE_SIZE, "offset": offset},
                headers=headers,
            )
            resp.raise_for_status()

            try:
                data = resp.json()
            except Exception as exc:
                raise ProviderError(
                    f"Malformed JSON response from SmartRecruiters [{slug}]: {exc}"
                ) from exc

            content = data.get("content", [])
            if not content:
                break
            all_items.extend(content)
            total_found = int(data.get("totalFound", 0) or 0)
            if len(all_items) >= total_found or len(content) < _PAGE_SIZE:
                break

    if client is not None:
        await _paginate(client)
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            await _paginate(owned_client)

    results: list[JobPosting] = []
    for item in all_items:
        posting_id = str(item.get("id", "") or "").strip()
        title = str(item.get("name", "") or "").strip()
        if not posting_id or not title:
            continue

        comp_obj = item.get("company") or {}
        comp_ident = str(comp_obj.get("identifier", "") or slug).strip()
        comp_name = str(comp_obj.get("name", "") or default_company).strip()

        canonical_url = f"https://jobs.smartrecruiters.com/{comp_ident}/{posting_id}"
        location = _format_location(item.get("location") or {})
        released_at = str(item.get("releasedDate", "") or "").strip()

        # Compose summary snippet from metadata until detail enrichment runs
        meta_parts: list[str] = []
        emp_label = (item.get("typeOfEmployment") or {}).get("label")
        exp_label = (item.get("experienceLevel") or {}).get("label")
        fn_label = (item.get("function") or {}).get("label")
        if emp_label:
            meta_parts.append(f"Employment Type: {emp_label}")
        if exp_label:
            meta_parts.append(f"Experience Level: {exp_label}")
        if fn_label and fn_label.lower() != "other":
            meta_parts.append(f"Department: {fn_label}")

        results.append(
            JobPosting(
                title=title,
                company=comp_name,
                location=location,
                url=canonical_url,
                apply_url=canonical_url,
                description=" | ".join(meta_parts),
                posted_at=released_at,
                source="smartrecruiters",
            )
        )

    logger.info("SmartRecruiters [%s]: fetched %d job(s).", slug, len(results))
    return results
