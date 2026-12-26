"""Job board scanner service.

Orchestrates scanning across all configured job board providers,
running them concurrently and aggregating results into a single
list of standardized ``JobPosting`` objects.

Each provider is isolated — a failure in one provider does not
block or cancel other providers.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import os
from typing import Any, Callable, Coroutine

import httpx
from pydantic import BaseModel, Field

from providers.base import JobPosting
from providers import ashby, gem, google_jobs, greenhouse, lever, rss, smartrecruiters, workable
from services.portal_catalog import get_abstracted_portal_entries

logger = logging.getLogger(__name__)

# Re-export JobPosting so external consumers can import from scanner or providers
__all__ = [
    "DEFAULT_RSS_FEEDS",
    "JobPosting",
    "ProviderConfig",
    "ScanConfig",
    "get_abstracted_scan_sources",
    "get_default_scan_config",
    "scan_all_providers",
]

DEFAULT_RSS_FEEDS: tuple[str, ...] = (
    "https://weworkremotely.com/categories/remote-programming-jobs.rss",
    "https://www.python.org/jobs/feed/rss/",
)


# ── Data models ─────────────────────────────────────────────────────


class ProviderConfig(BaseModel):
    """Configuration for a single provider source."""

    provider: str               # "greenhouse" | "lever" | "ashby" | "rss" | "google_jobs"
    identifier: str             # board token, slug, feed URL, or query string


class ScanConfig(BaseModel):
    """Top-level scan configuration."""

    sources: list[ProviderConfig] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    location: str = ""
    remote_only: bool = False
    include_content: bool = True


# ── Provider dispatch ───────────────────────────────────────────────

_PROVIDER_MAP: dict[
    str,
    Callable[..., Coroutine[Any, Any, list[JobPosting]]],
] = {
    "greenhouse": greenhouse.fetch_jobs,
    "lever": lever.fetch_jobs,
    "ashby": ashby.fetch_jobs,
    "smartrecruiters": smartrecruiters.fetch_jobs,
    "workable": workable.fetch_jobs,
    "gem": gem.fetch_jobs,
    "rss": rss.fetch_jobs,
    "google_jobs": google_jobs.fetch_jobs,
}

_MAX_CONCURRENT_SCANS = max(4, int(os.getenv("SCAN_CONCURRENCY", "10")))
_PROVIDER_CALL_TIMEOUT = 15.0


def get_abstracted_scan_sources(include_rss: bool = True) -> list[ProviderConfig]:
    """Build the full deduplicated list of abstracted portal and feed sources.

    Interleaves portals round-robin across platforms so fast ATS providers
    (Lever, SmartRecruiters, Workable, Gem, RSS) execute immediately rather
    than waiting behind larger Greenhouse/Ashby batches.
    """
    by_platform: dict[str, list[ProviderConfig]] = {}
    seen: set[tuple[str, str]] = set()

    for portal in get_abstracted_portal_entries():
        prov = portal.ats.strip().lower()
        ident = portal.identifier.strip()
        if not prov or not ident:
            continue
        key = (prov, ident.lower())
        if key not in seen:
            seen.add(key)
            by_platform.setdefault(prov, []).append(ProviderConfig(provider=prov, identifier=ident))

    if include_rss:
        for feed_url in DEFAULT_RSS_FEEDS:
            key = ("rss", feed_url.lower())
            if key not in seen:
                seen.add(key)
                by_platform.setdefault("rss", []).append(ProviderConfig(provider="rss", identifier=feed_url))

    # Interleave across platforms so every platform starts concurrently in batch 1
    preferred_order = ["smartrecruiters", "workable", "lever", "gem", "rss", "ashby", "greenhouse"]
    ordered_keys = [k for k in preferred_order if k in by_platform] + [
        k for k in by_platform if k not in preferred_order
    ]

    interleaved: list[ProviderConfig] = []
    while any(by_platform.get(k) for k in ordered_keys):
        for k in ordered_keys:
            bucket = by_platform.get(k)
            if bucket:
                interleaved.append(bucket.pop(0))

    return interleaved


def get_default_scan_config(include_rss: bool = True) -> ScanConfig:
    """Return a ready-to-run ScanConfig backed by all abstracted company portals."""
    return ScanConfig(sources=get_abstracted_scan_sources(include_rss=include_rss))


async def _invoke_provider(
    fetch_fn: Callable[..., Coroutine[Any, Any, list[JobPosting]]],
    identifier: str,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> list[JobPosting]:
    """Call fetch_fn with shared HTTP client / include_content if accepted."""
    kwargs: dict[str, Any] = {}
    try:
        params = inspect.signature(fetch_fn).parameters
        if client is not None and "client" in params:
            kwargs["client"] = client
        if "include_content" in params:
            kwargs["include_content"] = include_content
    except Exception:
        pass
    return await fetch_fn(identifier, **kwargs)


async def _run_provider(
    provider_name: str,
    identifier: str,
    semaphore: asyncio.Semaphore | None = None,
    client: httpx.AsyncClient | None = None,
    include_content: bool = True,
) -> tuple[str, str, list[JobPosting], str | None]:
    """Run a single provider safely and return (provider, identifier, results, error).

    Never raises — failures are caught and captured as an error string.
    """
    prov_key = provider_name.strip().lower()
    fetch_fn = _PROVIDER_MAP.get(prov_key)
    if fetch_fn is None:
        return provider_name, identifier, [], f"Unknown provider: '{provider_name}'"

    try:
        if semaphore is not None:
            async with semaphore:
                results = await asyncio.wait_for(
                    _invoke_provider(
                        fetch_fn,
                        identifier,
                        client=client,
                        include_content=include_content,
                    ),
                    timeout=_PROVIDER_CALL_TIMEOUT,
                )
        else:
            results = await asyncio.wait_for(
                _invoke_provider(
                    fetch_fn,
                    identifier,
                    client=client,
                    include_content=include_content,
                ),
                timeout=_PROVIDER_CALL_TIMEOUT,
            )
        return provider_name, identifier, results, None
    except Exception as exc:
        logger.warning("Provider %s [%s] failed: %s", provider_name, identifier, exc)
        return provider_name, identifier, [], f"{type(exc).__name__}: {exc}"


# ── Public API ──────────────────────────────────────────────────────


async def scan_all_providers(
    config: ScanConfig,
    progress_cb: Callable[[int, int], None] | None = None,
) -> tuple[list[JobPosting], list[dict[str, str]]]:
    """Run job scans across all configured providers and aggregate results.

    Providers execute concurrently via ``asyncio.gather``.
    Individual provider failures are isolated, logged, and returned in the
    error list — they never cancel or prevent other providers from completing.

    Args:
        config: A ``ScanConfig`` containing the list of sources to scan.
        progress_cb: Optional ``(completed, total)`` progress callback.

    Returns:
        A 2-tuple of:
        - List of standardized ``JobPosting`` objects from all successful providers.
        - List of error dicts ``{"provider": ..., "identifier": ..., "error": ...}``
          for any providers that failed.
    """
    if not config.sources:
        return [], []

    semaphore = asyncio.Semaphore(_MAX_CONCURRENT_SCANS)
    limits = httpx.Limits(max_connections=16, max_keepalive_connections=10)
    timeout = httpx.Timeout(12.0, connect=8.0)
    try:
        transport = httpx.AsyncHTTPTransport(
            local_address="0.0.0.0",
            limits=limits,
            retries=1,
        )
        client_ctx = httpx.AsyncClient(
            transport=transport,
            timeout=timeout,
            trust_env=False,
        )
    except Exception:
        client_ctx = httpx.AsyncClient(
            timeout=timeout,
            limits=limits,
            trust_env=False,
        )

    total_sources = len(config.sources)
    completed = 0

    async def _run_with_progress(src: ProviderConfig, shared_client: httpx.AsyncClient):
        nonlocal completed
        outcome = await _run_provider(
            src.provider,
            src.identifier,
            semaphore=semaphore,
            client=shared_client,
            include_content=config.include_content,
        )
        completed += 1
        if progress_cb and (completed % 15 == 0 or completed == total_sources):
            try:
                progress_cb(completed, total_sources)
            except Exception:
                pass
        return outcome

    async with client_ctx as shared_client:
        tasks = [_run_with_progress(src, shared_client) for src in config.sources]
        outcomes = await asyncio.gather(*tasks)

    jobs: list[JobPosting] = []
    errors: list[dict[str, str]] = []

    for idx in range(len(outcomes)):
        prov, ident, post_list, err = outcomes[idx]
        outcomes[idx] = None
        if err:
            errors.append({"provider": prov, "identifier": ident, "error": err})
            continue

        for item in post_list:
            if isinstance(item, JobPosting):
                jobs.append(item)
            elif isinstance(item, dict):
                # Backwards-compatibility in case of raw dictionary results
                try:
                    jobs.append(JobPosting.model_validate(item))
                except Exception as exc:
                    logger.warning("Skipping invalid job from %s [%s]: %s", prov, ident, exc)

    del outcomes

    logger.info(
        "Scan complete: %d job(s) from %d source(s), %d error(s).",
        len(jobs),
        len(config.sources),
        len(errors),
    )
    return jobs, errors
