"""Lever job board provider.

Fetches job listings from company Lever posting pages
via the public v0 Postings API (api.lever.co).
No authentication required for public GET requests.
"""

from __future__ import annotations

import logging

import httpx

from providers.base import JobPosting, ProviderError, strip_html
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_US_BASE_URL = "https://api.lever.co/v0/postings"
_EU_BASE_URL = "https://api.eu.lever.co/v0/postings"
_TIMEOUT = 25.0


def _strip_html(raw_html: str) -> str:
    """Convert HTML snippet to plain text."""
    return strip_html(raw_html)


async def fetch_jobs(
    company_slug: str,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> list[JobPosting]:
    """Fetch open job postings from a Lever board.

    Paginates through all results using ``skip`` / ``limit``.

    Args:
        company_slug: The company's Lever URL slug
            (e.g. ``"spotify"`` for ``jobs.lever.co/spotify``).

    Returns:
        A list of standardized ``JobPosting`` Pydantic models.

    Raises:
        httpx.HTTPStatusError: On 4xx / 5xx HTTP responses.
        httpx.TimeoutException: On connection or read timeouts.
        ProviderError: On malformed or unreadable responses.
    """
    _, slug, region = parse_portal_input(company_slug, "lever")
    if not slug:
        return []

    company_name = resolve_company_display_name("lever", slug)
    base_url = _EU_BASE_URL if region == "eu" else _US_BASE_URL

    all_postings: list[dict] = []
    skip = 0
    limit = 100
    headers = {"User-Agent": "JobSearchAgent/1.0 (Public Board Reader)"}

    async def _paginate(http_client: httpx.AsyncClient) -> None:
        nonlocal base_url, skip
        while True:
            resp = await http_client.get(
                f"{base_url}/{slug}",
                params={"mode": "json", "skip": skip, "limit": limit},
                headers=headers,
            )
            # If default US endpoint returns 404 on first page and region wasn't forced, try EU endpoint
            if resp.status_code == 404 and skip == 0 and region != "eu" and base_url == _US_BASE_URL:
                eu_resp = await http_client.get(
                    f"{_EU_BASE_URL}/{slug}",
                    params={"mode": "json", "skip": skip, "limit": limit},
                    headers=headers,
                )
                if eu_resp.status_code == 200:
                    base_url = _EU_BASE_URL
                    resp = eu_resp
            resp.raise_for_status()

            try:
                page: list[dict] = resp.json()
            except Exception as exc:
                raise ProviderError(f"Malformed JSON response from Lever [{slug}]: {exc}") from exc

            if not page:
                break
            all_postings.extend(page)
            if len(page) < limit:
                break
            skip += limit

    if client is not None:
        await _paginate(client)
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            await _paginate(owned_client)

    results: list[JobPosting] = []
    for post in all_postings:
        categories = post.get("categories") or {}
        title = post.get("text") or post.get("title", "")
        location = categories.get("location", "")

        # Compose description cleanly; skip heavy HTML lists during broad lightweight scans
        desc_parts: list[str] = []
        for field in ("descriptionPlain", "additionalPlain"):
            part = post.get(field, "")
            if part and part.strip():
                desc_parts.append(part.strip())

        if include_content:
            for lst in post.get("lists", []):
                header = lst.get("text", "")
                content = lst.get("content", "")
                if header:
                    desc_parts.append(header)
                if content:
                    desc_parts.append(_strip_html(content))

        description_text = "\n\n".join(desc_parts)
        if not include_content and len(description_text) > 1600:
            description_text = description_text[:1600]

        canonical_url = post.get("hostedUrl", "")
        apply_url = post.get("applyUrl") or canonical_url

        # Lever createdAt is in milliseconds epoch
        created_at_val = post.get("createdAt")
        posted_at_str = str(created_at_val) if created_at_val else ""

        results.append(
            JobPosting(
                title=str(title).strip(),
                company=company_name,
                location=str(location).strip(),
                url=str(canonical_url).strip(),
                apply_url=str(apply_url).strip(),
                description=description_text,
                posted_at=posted_at_str,
                source="lever",
            )
        )

    logger.info("Lever [%s]: fetched %d job(s).", slug, len(results))
    return results
