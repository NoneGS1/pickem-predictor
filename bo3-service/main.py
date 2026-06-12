"""
FastAPI sidecar that wraps cs2api/bo3.gg and exposes exactly the shapes
the existing Express backend (and frontend) expect:

  GET /team/{name}/stats   -> { team, id, rank, winRateLan, mapsLan, avgRating, streak, fetchedAt }
  GET /h2h/{team1}/{team2} -> { teamA, teamB, teamAWins, teamBWins, totalMatches, last5[], fetchedAt }
  GET /team/{name}/recent  -> { team, matches[], fetchedAt }

Any field that can't be sourced to match the original definition is
returned as null (never approximated) so the frontend's manual-entry
fallback handles it.
"""

import datetime
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from cs2api import CS2

import bo3

cs2_client: CS2 | None = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global cs2_client
    cs2_client = CS2()
    await cs2_client._api._ensure_session()
    yield
    await cs2_client.close()


app = FastAPI(lifespan=lifespan)


@app.exception_handler(HTTPException)
async def not_found_handler(_request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"error": "not found"})


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def pct_of(wins: int, losses: int) -> float | None:
    total = wins + losses
    return round(wins / total * 100, 1) if total > 0 else None


def fmt_score(team_id: int, m: dict) -> str:
    is_t1 = m["team1_id"] == team_id
    own = m["team1_score"] if is_t1 else m["team2_score"]
    opp = m["team2_score"] if is_t1 else m["team1_score"]
    return f"{own}:{opp}"


def opponent_of(team_id: int, m: dict) -> dict:
    return m["team2"] if m["team1_id"] == team_id else m["team1"]


def bo_format(m: dict) -> str | None:
    bo_type = m.get("bo_type")
    return f"Bo{bo_type}" if bo_type else None


@app.get("/team/{name}/stats")
async def team_stats(name: str):
    cs2 = cs2_client
    team = await bo3.resolve_team(cs2, name.strip())
    if not team:
        raise HTTPException(404, "not found")

    matches = await bo3.fetch_team_matches(cs2, team["id"], days=365, limit=100)
    event_types = await bo3.tag_event_types(cs2, matches)

    lan_wins = lan_losses = 0
    lan_maps = 0
    for m in matches:
        if event_types.get(m["id"]) != "lan":
            continue
        if m.get("winner_team_id") == team["id"]:
            lan_wins += 1
        else:
            lan_losses += 1
        lan_maps += (m.get("team1_score") or 0) + (m.get("team2_score") or 0)

    win_rate_lan = pct_of(lan_wins, lan_losses)
    maps_lan = lan_maps if (lan_wins + lan_losses) > 0 else None

    streak = None
    if matches:
        first_win = matches[0]["winner_team_id"] == team["id"]
        n = 0
        for m in matches:
            if (m["winner_team_id"] == team["id"]) == first_win:
                n += 1
            else:
                break
        streak = n if first_win else -n

    avg_rating = await bo3.get_avg_starter_rating(cs2, team["slug"])

    return {
        "team": team["name"],
        "id": team["id"],
        "rank": team.get("rank"),
        "winRateLan": win_rate_lan,
        "mapsLan": maps_lan,
        "avgRating": avg_rating,
        "streak": streak,
        "fetchedAt": now_iso(),
    }


@app.get("/team/{name}/recent")
async def team_recent(name: str):
    cs2 = cs2_client
    team = await bo3.resolve_team(cs2, name.strip())
    if not team:
        raise HTTPException(404, "not found")

    matches = await bo3.fetch_team_matches(cs2, team["id"], days=365, limit=20)
    matches = matches[:10]
    event_types = await bo3.tag_event_types(cs2, matches)

    out = []
    for m in matches:
        et = event_types.get(m["id"])
        setting = "LAN" if et == "lan" else ("Online" if et == "online" else None)
        out.append({
            "date": m["start_date"][:10],
            "opponent": opponent_of(team["id"], m).get("name"),
            "score": fmt_score(team["id"], m),
            "outcome": "W" if m.get("winner_team_id") == team["id"] else "L",
            "setting": setting,
            "format": bo_format(m),
        })

    return {
        "team": team["name"],
        "matches": out,
        "fetchedAt": now_iso(),
    }


@app.get("/h2h/{team1}/{team2}")
async def h2h(team1: str, team2: str, days: int = 90):
    cs2 = cs2_client
    t1 = await bo3.resolve_team(cs2, team1.strip())
    t2 = await bo3.resolve_team(cs2, team2.strip())
    if not t1 or not t2:
        raise HTTPException(404, "not found")

    # limit=300: a single 100-result page can drop older h2h meetings for
    # very active teams, making totalMatches/last5 depend on which team is
    # t1 (see fetch_team_matches). 300 covers even a multi-year window.
    matches = await bo3.fetch_team_matches(cs2, t1["id"], days=days, limit=300)
    h2h_matches = [
        m for m in matches
        if t2["id"] in (m["team1_id"], m["team2_id"])
    ]

    t1_wins = sum(1 for m in h2h_matches if m.get("winner_team_id") == t1["id"])
    t2_wins = len(h2h_matches) - t1_wins

    last5 = []
    for m in h2h_matches[:5]:
        winner = m["team1"] if m.get("winner_team_id") == m["team1_id"] else m["team2"]
        last5.append({
            "date": m["start_date"][:10],
            "winner": winner.get("name"),
            "score": f"{m['team1_score']}:{m['team2_score']}",
            "teams": f"{m['team1']['name']} vs {m['team2']['name']}",
            "format": bo_format(m),
        })

    return {
        "teamA": t1["name"],
        "teamB": t2["name"],
        "teamAWins": t1_wins,
        "teamBWins": t2_wins,
        "totalMatches": len(h2h_matches),
        "last5": last5,
        "fetchedAt": now_iso(),
    }


@app.get("/health")
async def health():
    return {"ok": True}
