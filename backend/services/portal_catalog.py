"""Company Portal Catalog and Directory service.

Loads curated company packs (derived from career-ops tracked_companies)
and the 20,000+ community employer board directory across Greenhouse,
Ashby, Lever, SmartRecruiters, Workable, and Gem.
"""

from __future__ import annotations

import gzip
import json
import logging
import pathlib
import re
from functools import lru_cache
from urllib.parse import urlparse

from pydantic import BaseModel

logger = logging.getLogger(__name__)

_DATA_DIR = pathlib.Path(__file__).resolve().parent.parent / "data"
_CURATED_PATH = _DATA_DIR / "career_ops_portals.json"
_DIRECTORY_PATH = _DATA_DIR / "employers_directory.json.gz"


class CompanyPortal(BaseModel):
    """Represents a company's public ATS job portal."""

    name: str
    ats: str          # "greenhouse" | "ashby" | "lever" | "smartrecruiters" | "workable" | "gem"
    board: str        # board token / slug
    region: str = ""  # "us" | "eu" | ""
    careers_url: str = ""
    pack: str = ""
    source: str = "career-ops"

    @property
    def identifier(self) -> str:
        """Canonical scanner identifier (prefixes eu: for EU Lever boards)."""
        if self.ats == "lever" and self.region == "eu":
            return f"eu:{self.board}"
        return self.board

    @property
    def label(self) -> str:
        """Human-readable label for UI selection."""
        reg = f" ({self.region.upper()})" if self.region == "eu" else ""
        return f"{self.name} [{self.ats}{reg}: {self.board}]"


@lru_cache(maxsize=1)
def load_curated_portals() -> tuple[CompanyPortal, ...]:
    """Load the verified curated company portal packs."""
    if not _CURATED_PATH.exists():
        logger.warning("Curated portals file not found at %s", _CURATED_PATH)
        return ()
    try:
        raw = json.loads(_CURATED_PATH.read_text(encoding="utf-8"))
        items = [CompanyPortal.model_validate(c) for c in raw.get("companies", [])]
        return tuple(items)
    except Exception as exc:
        logger.error("Failed to load curated portals: %s", exc)
        return ()


@lru_cache(maxsize=1)
def load_employer_directory() -> tuple[CompanyPortal, ...]:
    """Load the full community employer board directory (compressed JSON)."""
    if not _DIRECTORY_PATH.exists():
        logger.warning("Employer directory file not found at %s", _DIRECTORY_PATH)
        return ()
    try:
        with gzip.open(_DIRECTORY_PATH, "rt", encoding="utf-8") as gz:
            rows = json.load(gz)
        items = [
            CompanyPortal(
                name=row["n"],
                ats=row["a"],
                board=row["b"],
                region=row.get("r", ""),
                source="career-ops-directory",
            )
            for row in rows
        ]
        return tuple(items)
    except Exception as exc:
        logger.error("Failed to load employer directory: %s", exc)
        return ()


@lru_cache(maxsize=1)
def _build_curated_name_lookup() -> dict[tuple[str, str], str]:
    """Build lightweight (ats, board_lower) -> display name map for curated portals."""
    lookup: dict[tuple[str, str], str] = {}
    for p in load_curated_portals():
        lookup[(p.ats.lower(), p.board.lower())] = p.name
    return lookup


@lru_cache(maxsize=1)
def _build_name_lookup() -> dict[tuple[str, str], str]:
    """Build (ats, board_lower) -> friendly display name lookup map."""
    lookup: dict[tuple[str, str], str] = {}
    if _DIRECTORY_PATH.exists():
        try:
            with gzip.open(_DIRECTORY_PATH, "rt", encoding="utf-8") as gz:
                rows = json.load(gz)
            for row in rows:
                lookup[(str(row["a"]).lower(), str(row["b"]).lower())] = str(row["n"])
        except Exception as exc:
            logger.error("Failed to build directory name lookup: %s", exc)
    lookup.update(_build_curated_name_lookup())
    return lookup


def resolve_company_display_name(ats: str, board: str) -> str:
    """Resolve friendly company name from ATS and board slug, falling back to board."""
    clean_board = board.strip()
    if clean_board.lower().startswith("eu:"):
        clean_board = clean_board[3:].strip()
    key = (ats.strip().lower(), clean_board.lower())
    curated_lookup = _build_curated_name_lookup()
    if key in curated_lookup:
        return curated_lookup[key]
    lookup = _build_name_lookup()
    return lookup.get(key, clean_board)


def get_pack_names() -> list[str]:
    """Return sorted distinct curated pack names."""
    packs = sorted({p.pack for p in load_curated_portals() if p.pack})
    return packs


def get_portals_by_pack(pack_names: list[str] | None = None) -> list[CompanyPortal]:
    """Return curated portals belonging to the given packs (or all if None)."""
    curated = load_curated_portals()
    if not pack_names:
        return list(curated)
    allowed = set(pack_names)
    return [p for p in curated if p.pack in allowed]


def get_default_tokens_by_ats(ats: str) -> str:
    """Return comma-separated curated tokens for an ATS."""
    tokens = [p.identifier for p in load_curated_portals() if p.ats == ats]
    return ", ".join(tokens)


def get_abstracted_portal_entries() -> list[CompanyPortal]:
    """Return deduplicated curated portals across all supported platforms.

    Abstracts company selection and ATS platform routing from callers.
    """
    seen: set[tuple[str, str]] = set()
    entries: list[CompanyPortal] = []
    for portal in load_curated_portals():
        key = (portal.ats.strip().lower(), portal.identifier.strip().lower())
        if key not in seen:
            seen.add(key)
            entries.append(portal)
    return entries


@lru_cache(maxsize=1)
def _get_directory_stats() -> tuple[int, frozenset[str]]:
    """Return directory company count and platform set without retaining Pydantic models."""
    if not _DIRECTORY_PATH.exists():
        return 0, frozenset()
    try:
        with gzip.open(_DIRECTORY_PATH, "rt", encoding="utf-8") as gz:
            rows = json.load(gz)
        platforms = frozenset(str(row.get("a", "")).strip() for row in rows if row.get("a"))
        return len(rows), platforms
    except Exception as exc:
        logger.error("Failed to count employer directory entries: %s", exc)
        return 0, frozenset()


def get_portal_abstraction_summary() -> dict[str, int]:
    """Return counts of curated companies, total directory companies, and platforms."""
    curated = load_curated_portals()
    dir_count, dir_platforms = _get_directory_stats()
    platforms = {p.ats for p in curated} | set(dir_platforms)
    return {
        "curated_companies": len(curated),
        "directory_companies": dir_count,
        "platforms": len(platforms),
    }


def search_employer_directory(
    query: str,
    ats_filter: list[str] | None = None,
    limit: int = 50,
) -> list[CompanyPortal]:
    """Search curated portals and the 20k+ employer directory by company name or slug."""
    q = query.strip().lower()
    if not q:
        return list(load_curated_portals()[:limit])

    allowed_ats = {a.lower() for a in ats_filter} if ats_filter else None

    prefix_matches: list[CompanyPortal] = []
    substring_matches: list[CompanyPortal] = []
    seen: set[tuple[str, str]] = set()

    # Search curated first, then full directory
    for source_list in (load_curated_portals(), load_employer_directory()):
        for portal in source_list:
            if allowed_ats and portal.ats.lower() not in allowed_ats:
                continue
            key = (portal.ats.lower(), portal.board.lower())
            if key in seen:
                continue
            name_low = portal.name.lower()
            board_low = portal.board.lower()
            if name_low.startswith(q) or board_low.startswith(q):
                seen.add(key)
                prefix_matches.append(portal)
            elif q in name_low or q in board_low:
                seen.add(key)
                substring_matches.append(portal)

    combined = prefix_matches + substring_matches
    return combined[:limit]


def parse_portal_input(token_or_url: str, default_ats: str = "") -> tuple[str, str, str]:
    """Parse a board token, 'eu:slug', or full ATS URL into (ats, board, region).

    Examples:
        "anthropic" -> (default_ats, "anthropic", "")
        "eu:diabolocom" -> ("lever", "diabolocom", "eu")
        "https://job-boards.greenhouse.io/anthropic" -> ("greenhouse", "anthropic", "us")
        "https://jobs.eu.lever.co/diabolocom" -> ("lever", "diabolocom", "eu")
        "https://jobs.ashbyhq.com/elevenlabs" -> ("ashby", "elevenlabs", "")
        "https://careers.smartrecruiters.com/freshworks" -> ("smartrecruiters", "freshworks", "")
        "https://apply.workable.com/huggingface/" -> ("workable", "huggingface", "")
        "https://jobs.gem.com/retool" -> ("gem", "retool", "")
    """
    raw = token_or_url.strip()
    if not raw:
        return default_ats, "", ""

    if raw.lower().startswith("eu:"):
        return default_ats or "lever", raw[3:].strip(), "eu"

    if "://" in raw:
        parsed = urlparse(raw)
        host = parsed.netloc.lower()
        parts = [p for p in parsed.path.split("/") if p]

        if "greenhouse.io" in host:
            region = "eu" if ".eu." in host else "us"
            if "boards-api.greenhouse.io" in host and len(parts) >= 3 and parts[1] == "boards":
                return "greenhouse", parts[2], region
            if parts:
                return "greenhouse", parts[0], region

        if "ashbyhq.com" in host:
            if "api.ashbyhq.com" in host and len(parts) >= 3:
                return "ashby", parts[2], ""
            if parts:
                return "ashby", parts[0], ""

        if "lever.co" in host:
            region = "eu" if ".eu." in host else "us"
            if "api." in host and len(parts) >= 3 and parts[1] == "postings":
                return "lever", parts[2], region
            if parts:
                return "lever", parts[0], region

        if "smartrecruiters.com" in host:
            if "api.smartrecruiters.com" in host and len(parts) >= 3 and parts[1] == "companies":
                return "smartrecruiters", parts[2], ""
            if parts:
                return "smartrecruiters", parts[0], ""

        if "workable.com" in host:
            if "widget/accounts" in parsed.path and parts:
                idx = parts.index("accounts")
                if idx + 1 < len(parts):
                    return "workable", parts[idx + 1], ""
            if parts:
                return "workable", parts[0], ""

        if "gem.com" in host:
            if "api.gem.com" in host and len(parts) >= 3:
                return "gem", parts[2], ""
            if parts:
                return "gem", parts[0], ""

    # Clean trailing slashes if user pasted partial path
    clean = re.sub(r"^/+|/+$", "", raw)
    return default_ats, clean, ""
