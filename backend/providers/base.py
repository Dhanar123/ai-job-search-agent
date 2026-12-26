"""Common base models and exceptions for job board providers."""

from __future__ import annotations

import html
import re
from typing import Any
from pydantic import BaseModel, Field

_SCRIPT_STYLE_RE = re.compile(r"<(script|style)[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL)
_BLOCK_TAG_RE = re.compile(r"</?(?:p|div|br|li|tr|h[1-6]|ul|ol|blockquote|section|article)[^>]*>", re.IGNORECASE)
_ANY_TAG_RE = re.compile(r"<[^>]+>")
_MULTI_NL_RE = re.compile(r"\n{3,}")
_MULTI_SPACE_RE = re.compile(r"[ \t]{2,}")


def strip_html(raw_html: str) -> str:
    """Fast plain-text conversion from raw or entity-encoded HTML."""
    if not raw_html:
        return ""
    text = html.unescape(raw_html)
    text = _SCRIPT_STYLE_RE.sub(" ", text)
    text = _BLOCK_TAG_RE.sub("\n", text)
    text = _ANY_TAG_RE.sub(" ", text)
    text = _MULTI_SPACE_RE.sub(" ", text)
    lines = [line.strip() for line in text.splitlines()]
    cleaned = "\n".join(line for line in lines if line)
    return _MULTI_NL_RE.sub("\n\n", cleaned).strip()


class JobPosting(BaseModel):
    """Standardised job posting model shared across all providers."""

    title: str = Field(description="Job title")
    company: str = Field(description="Company or organisation name")
    location: str = Field(default="", description="Location or remote status")
    url: str = Field(description="Canonical URL to the job posting")
    apply_url: str = Field(default="", description="Direct application URL if available")
    source: str = Field(description="Provider name (e.g. greenhouse, lever, ashby, rss)")
    description: str = Field(default="", description="Clean plain-text job description")
    posted_at: str = Field(default="", description="Publication or update date")

    def __getitem__(self, item: str) -> Any:
        """Allow dict-style indexing for backwards compatibility."""
        return getattr(self, item)

    def get(self, item: str, default: Any = None) -> Any:
        """Allow dict-style .get() for backwards compatibility."""
        return getattr(self, item, default)


class ProviderError(Exception):
    """Base exception for provider fetching errors."""
