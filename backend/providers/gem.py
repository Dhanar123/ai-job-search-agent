"""Gem job board provider.

Fetches job listings from company Gem boards (jobs.gem.com/<board>)
via Gem's public unauthenticated GraphQL batch endpoint.
"""

from __future__ import annotations

import logging

import httpx

from providers.base import JobPosting, ProviderError, strip_html
from services.portal_catalog import parse_portal_input, resolve_company_display_name

logger = logging.getLogger(__name__)

_GEM_GRAPHQL_URL = "https://jobs.gem.com/api/public/graphql/batch"
_TIMEOUT = 25.0

_LIST_QUERY = """query JobBoardList($boardId: String!) {
  oatsExternalJobPostings(boardId: $boardId) {
    jobPostings {
      id
      extId
      title
      locations {
        name
        city
        isoCountry
        isRemote
      }
      job {
        locationType
        employmentType
      }
    }
  }
}"""

_DETAIL_QUERY = """query ExternalJobPostingQuery($boardId: String!, $extId: String!) {
  oatsExternalJobPosting(boardId: $boardId, extId: $extId) {
    extId
    firstPublishedTsSec
    descriptionHtml
    jobPostSectionHtml {
      introHtml
      outroHtml
    }
    compensationHtml
  }
}"""


def _strip_html(raw_html: str) -> str:
    """Convert HTML snippet to clean plain text."""
    return strip_html(raw_html)


def _format_location(posting: dict) -> str:
    """Format Gem location list and locationType."""
    locs = posting.get("locations") or []
    parts: list[str] = []
    has_remote = False
    for loc in locs:
        if not isinstance(loc, dict):
            continue
        if loc.get("isRemote"):
            has_remote = True
        name = str(loc.get("name") or loc.get("city") or "").strip()
        if name and name not in parts:
            parts.append(name)

    loc_type = str((posting.get("job") or {}).get("locationType", "") or "").upper()
    text = " | ".join(parts)
    if (has_remote or loc_type == "REMOTE") and "remote" not in text.lower():
        text = f"{text} (Remote)".strip() if text else "Remote"
    elif loc_type == "HYBRID" and "hybrid" not in text.lower():
        text = f"{text} (Hybrid)".strip() if text else "Hybrid"
    return text


async def fetch_jobs(
    board_slug: str,
    client: httpx.AsyncClient | None = None,
) -> list[JobPosting]:
    """Fetch open job postings from a Gem public job board.

    Args:
        board_slug: Board slug or URL
            (e.g. ``"retool"``, ``"gem"``, or ``"https://jobs.gem.com/retool"``).

    Returns:
        A list of standardized ``JobPosting`` models.
    """
    _, slug, _ = parse_portal_input(board_slug, "gem")
    if not slug:
        return []

    company_name = resolve_company_display_name("gem", slug)
    headers = {
        "User-Agent": "JobSearchAgent/1.0 (Public Board Reader)",
        "Content-Type": "application/json",
    }

    list_payload = [
        {
            "operationName": "JobBoardList",
            "variables": {"boardId": slug},
            "query": _LIST_QUERY,
        }
    ]

    async def _run_batch(http_client: httpx.AsyncClient) -> tuple[list[dict], dict[str, dict]]:
        resp = await http_client.post(_GEM_GRAPHQL_URL, json=list_payload, headers=headers)
        resp.raise_for_status()

        try:
            batch_res = resp.json()
            board_data = (batch_res[0].get("data") or {}).get("oatsExternalJobPostings")
            found_postings: list[dict] = (board_data or {}).get("jobPostings") or []
        except Exception as exc:
            raise ProviderError(f"Malformed JSON response from Gem [{slug}]: {exc}") from exc

        if not found_postings:
            return [], {}

        d_map: dict[str, dict] = {}
        detail_ops = [
            {
                "operationName": "ExternalJobPostingQuery",
                "variables": {"boardId": slug, "extId": str(p["extId"])},
                "query": _DETAIL_QUERY,
            }
            for p in found_postings[:40]
            if p.get("extId")
        ]
        if detail_ops:
            try:
                d_resp = await http_client.post(_GEM_GRAPHQL_URL, json=detail_ops, headers=headers)
                if d_resp.status_code == 200:
                    for op_res in d_resp.json():
                        item = (op_res.get("data") or {}).get("oatsExternalJobPosting")
                        if item and item.get("extId"):
                            d_map[str(item["extId"])] = item
            except Exception as exc:
                logger.debug("Gem detail batch failed for [%s]: %s", slug, exc)

        return found_postings, d_map

    if client is not None:
        postings, detail_map = await _run_batch(client)
    else:
        async with httpx.AsyncClient(timeout=_TIMEOUT, headers=headers) as owned_client:
            postings, detail_map = await _run_batch(owned_client)

    if not postings:
        return []

    results: list[JobPosting] = []
    for p in postings:
        ext_id = str(p.get("extId", "") or "").strip()
        title = str(p.get("title", "") or "").strip()
        if not ext_id or not title:
            continue

        canonical_url = f"https://jobs.gem.com/{slug}/{ext_id}"
        detail = detail_map.get(ext_id, {})

        sec_html = detail.get("jobPostSectionHtml") or {}
        desc_parts = [
            _strip_html(str(sec_html.get("introHtml", "") or "")),
            _strip_html(str(detail.get("descriptionHtml", "") or "")),
            _strip_html(str(sec_html.get("outroHtml", "") or "")),
        ]
        comp_html = _strip_html(str(detail.get("compensationHtml", "") or ""))
        if comp_html:
            desc_parts.append(f"Compensation: {comp_html}")
        description = "\n\n".join(part for part in desc_parts if part)

        ts_sec = detail.get("firstPublishedTsSec")
        posted_at = str(int(ts_sec) * 1000) if ts_sec else ""

        results.append(
            JobPosting(
                title=title,
                company=company_name,
                location=_format_location(p),
                url=canonical_url,
                apply_url=canonical_url,
                description=description,
                posted_at=posted_at,
                source="gem",
            )
        )

    logger.info("Gem [%s]: fetched %d job(s).", slug, len(results))
    return results
