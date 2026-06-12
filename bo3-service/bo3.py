"""
Thin wrapper around cs2api / bo3.gg for the data this backend needs.

cs2api 0.1.3 ships get_team_stats() and get_team_matches() with bugs
(`module 'datetime' has no attribute 'now'`, and a `self._make_request`
that doesn't exist on CS2). We bypass both and call cs2._api._make_request
directly with corrected params.
"""

import asyncio
import re
import datetime
from typing import Optional

from cs2api import CS2

# event_type ("lan" | "online") never changes for a finished/ongoing
# tournament, so cache it for the life of the process.
_TOURNAMENT_EVENT_TYPE: dict[str, Optional[str]] = {}


def _normalize(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


async def resolve_team(cs2: CS2, name: str) -> Optional[dict]:
    """Resolve a free-text team name to a bo3 team {id, slug, name, rank, ...}.

    Returns None if there's no exact match and the remaining candidates are
    ambiguous (better to 404 than guess the wrong team).
    """
    data = await cs2.search_teams(name, limit=4)
    results = data.get("results") or []
    if not results:
        return None

    query = _normalize(name)

    for r in results:
        if _normalize(r["name"]) == query or _normalize(r["slug"]) == query:
            return r

    candidates = [
        r for r in results
        if query in _normalize(r["name"]) or _normalize(r["name"]) in query
    ]
    if len(candidates) == 1:
        return candidates[0]

    # Common abbreviations (e.g. "Navi" for "Natus Vincere") don't match on
    # name/slug at all - search results don't include the acronym, so check
    # it directly. Still exact-match only, so "NAVI" can't accidentally
    # resolve to "NAVI Junior" etc.
    for r in results:
        try:
            team_data = await cs2.get_team_data(r["slug"])
        except Exception:
            continue
        acronym = team_data.get("acronym")
        if acronym and _normalize(acronym) == query:
            return r

    return None


async def get_event_type(cs2: CS2, tournament_slug: Optional[str]) -> Optional[str]:
    """'lan' | 'online' | None, cached per tournament slug."""
    if not tournament_slug:
        return None
    if tournament_slug in _TOURNAMENT_EVENT_TYPE:
        return _TOURNAMENT_EVENT_TYPE[tournament_slug]
    try:
        data = await cs2._api._make_request(
            f"/tournaments/{tournament_slug}", {"prefer_locale": "en"}
        )
        event_type = data.get("event_type")
    except Exception:
        event_type = None
    _TOURNAMENT_EVENT_TYPE[tournament_slug] = event_type
    return event_type


async def fetch_team_matches(cs2: CS2, team_id: int, days: int, limit: int = 100) -> list[dict]:
    """Finished matches for a team within `days`, most recent first.

    Each result includes team1/team2 ids+scores, winner_team_id, bo_type,
    start_date and a `tournament` stub ({id, slug, name, ...} - no event_type).

    The bo3 API paginates at 100 results/page. Active teams play 200+
    matches in a 3-year window, so a single page would silently truncate
    older matches - which breaks head-to-head counts (the older meeting
    might be missing from one team's page but present on the other's).
    We page through up to `limit` results total.
    """
    today = datetime.datetime.now(datetime.timezone.utc).date()
    start = today - datetime.timedelta(days=days)
    page_size = 100
    results: list[dict] = []
    offset = 0
    while len(results) < limit:
        params = {
            "scope": "widget-matches",
            "page[offset]": str(offset),
            "page[limit]": str(page_size),
            "sort": "-start_date",
            "filter[matches.status][in]": "finished",
            "filter[matches.team_ids][overlap]": str(team_id),
            "filter[matches.start_date][lt]": today.isoformat(),
            "filter[matches.start_date][gt]": start.isoformat(),
            "filter[matches.discipline_id][eq]": "1",
            "with": "teams,tournament,games",
        }
        data = await cs2._api._make_request("/matches", params)
        page = data.get("results") or []
        results.extend(page)
        if len(page) < page_size:
            break
        offset += page_size
    return results[:limit]


async def tag_event_types(cs2: CS2, matches: list[dict]) -> dict[int, Optional[str]]:
    """Resolve event_type for every unique tournament referenced by `matches`."""
    slugs = {
        (m.get("tournament") or {}).get("slug")
        for m in matches
        if (m.get("tournament") or {}).get("slug")
    }
    results = await asyncio.gather(*(get_event_type(cs2, slug) for slug in slugs))
    by_slug = dict(zip(slugs, results))
    return {m["id"]: by_slug.get((m.get("tournament") or {}).get("slug")) for m in matches}


async def get_starters(cs2: CS2, team_slug: str) -> list[dict]:
    """Active, non-coach roster entries. Empty/short list means 'unknown roster shape'."""
    team_data = await cs2.get_team_data(team_slug)
    players = team_data.get("players") or []
    return [p for p in players if not p.get("is_coach") and p.get("status") == 1]


async def get_avg_starter_rating(cs2: CS2, team_slug: str) -> Optional[float]:
    """Average bo3 six_month_avg_rating across exactly 5 active non-coach players.

    Returns None if the roster doesn't resolve to exactly 5 starters, or if
    any starter's rating is unavailable - a partial average would be a wrong
    value, not a missing one.
    """
    starters = await get_starters(cs2, team_slug)
    if len(starters) != 5:
        return None

    ratings = []
    for p in starters:
        try:
            details = await cs2.get_player_details(p["slug"])
            rating = details.get("six_month_avg_rating")
            if isinstance(rating, (int, float)):
                ratings.append(rating)
        except Exception:
            pass
        await asyncio.sleep(0.35)

    if len(ratings) != 5:
        return None
    return round(sum(ratings) / 5, 2)
