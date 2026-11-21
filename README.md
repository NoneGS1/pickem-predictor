> **v2 for PGL Major Singapore 2026 lives in [`v2/`](v2/README.md)**: full-Major simulation, a backtested Elo model and a Pick'em optimizer. The code below is the original v1.

# CS2 Major Pick'em — Swiss Predictor (Backend + Frontend)

## Structure
```
bo3-service/  Python FastAPI sidecar — wraps `cs2api` around bo3.gg's JSON API
backend/      Node.js + Express API — thin proxy/cache in front of bo3-service
frontend/     Single-page React app (no build step — Babel standalone)
```

## 1. Run the bo3-service sidecar (Python)
```bash
cd bo3-service
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt     # Windows
# source .venv/bin/activate && pip install -r requirements.txt   # macOS/Linux
.venv\Scripts\python -m uvicorn main:app --port 8000
```
Exposes `/team/:name/stats`, `/team/:name/recent`, `/h2h/:team1/:team2`, `/health` — already
in the exact shapes the Express backend forwards.

## 2. Run the backend (Node)
```bash
cd backend
npm install
npm start          # → http://localhost:3001
```
By default it talks to the sidecar at `http://localhost:8000`. Override with the
`BO3_SERVICE_URL` env var if you run the sidecar elsewhere:
```bash
set BO3_SERVICE_URL=http://localhost:8000    # Windows (cmd)
$env:BO3_SERVICE_URL="http://localhost:8000" # PowerShell
```

Endpoints:
- `GET /api/team/:name/stats` → `{ team, winRateLan, mapsLan, avgRating, streak }`
- `GET /api/h2h/:team1/:team2` → `{ teamAWins, teamBWins, totalMatches, last5[] }`
  - Defaults to the last 3 months. Pass `?days=N` to widen/narrow the window
    (e.g. `?days=365` for the last year).
- `GET /api/team/:name/recent` → last 10 results with opponent, score, W/L, LAN/Online, date
- `GET /api/health` → cache status

All responses cached in memory for 30 minutes. Failures (including an unreachable sidecar)
return `{ "error": "not found" }` with 404. CORS is open.

## 3. Run the frontend
The frontend must be served over HTTP (Babel standalone can't load `app.jsx` from `file://`):
```bash
cd frontend
python3 -m http.server 8080      # or: npx serve -p 8080
# open http://localhost:8080
```

## Data source — bo3.gg via cs2api
- Team/player/match data comes from bo3.gg's JSON API (via the `cs2api` Python package),
  not HLTV's HTML — the old `hltv` npm package was unmaintained since 2023 and
  Cloudflare-blocked most of the time.
- `winRateLan`/`mapsLan` are computed from the team's finished matches in the last 12
  months where the tournament's `event_type == "lan"`. `streak` comes from the same
  match list (any setting), most recent first.
- `avgRating` averages bo3's `six_month_avg_rating` (its own rating scale, not HLTV
  Rating 2.0) across exactly 5 active, non-coach roster players. If a team's roster
  doesn't resolve to exactly 5 such players, or any of their ratings is missing,
  `avgRating` is `null` rather than an average over a different number of players.
- This is exactly why the frontend has a **manual fallback**: any team whose fetch fails
  (red ✗) or returns a null stat gets an inline form to enter that value by hand, and
  the H2H strip is always editable. The app is fully usable even with both backends down.
- The `avgRating` lookup makes one request per starter (5 per team), so a cold fetch of a
  team takes a few seconds by design (polite delays between requests). Cached responses
  (30 min) are instant.

## Notes on the model
- H2H factor only applies to **opening matches** (the H2H you enter is vs. that specific opponent). Later rounds use a neutral 0.5 for H2H, and the CI is flagged unavailable (n=0).
- "New roster" flag heuristic: fewer than 10 maps in the last 3 months, or the typed name resolves to a different official team name.
- Non-8-row brackets are supported; odd record-groups give the top seed a bye (counted as a win, shown in the bracket).
