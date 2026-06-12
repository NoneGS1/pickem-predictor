"use strict";
/**
 * CS2 Pick'em backend
 * Endpoints:
 *   GET /api/team/:name/stats
 *   GET /api/h2h/:team1/:team2
 *   GET /api/team/:name/recent
 *
 * Notes:
 *  - Data comes from a local Python sidecar (bo3-service) that wraps the
 *    `cs2api` package around bo3.gg's JSON API. See ../bo3-service.
 *  - The sidecar already returns these exact response shapes, so this
 *    server is just a thin proxy with an in-memory cache.
 *  - Every endpoint degrades gracefully: a 404/error from the sidecar
 *    becomes { error: "not found" } with 404 so the frontend falls back
 *    to manual input.
 *  - All successful responses are cached in memory for 30 minutes.
 */

const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors()); // open CORS so the frontend can call freely
const PORT = process.env.PORT || 3001;
const BO3_SERVICE_URL = process.env.BO3_SERVICE_URL || "http://localhost:8000";

/* ---------------- cache (30 min TTL) ---------------- */
const CACHE_TTL = 30 * 60 * 1000;
const cache = new Map();
const cacheGet = (k) => {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.t < CACHE_TTL) return hit.v;
  cache.delete(k);
  return undefined;
};
const cacheSet = (k, v) => cache.set(k, { t: Date.now(), v });

// fetch JSON from the sidecar; throws on non-2xx so callers can 404
async function sidecarGet(path) {
  const res = await fetch(`${BO3_SERVICE_URL}${path}`);
  if (!res.ok) throw new Error(`sidecar ${path} -> ${res.status}`);
  return res.json();
}

/* ================================================================
 * GET /api/team/:name/stats
 * ============================================================== */
app.get("/api/team/:name/stats", async (req, res) => {
  const name = req.params.name.trim();
  const key = "stats:" + name.toLowerCase();
  const hit = cacheGet(key);
  if (hit) return res.json(hit);

  try {
    const payload = await sidecarGet(`/team/${encodeURIComponent(name)}/stats`);
    cacheSet(key, payload);
    res.json(payload);
  } catch (err) {
    res.status(404).json({ error: "not found" });
  }
});

/* ================================================================
 * GET /api/h2h/:team1/:team2
 * ============================================================== */
app.get("/api/h2h/:team1/:team2", async (req, res) => {
  const n1 = req.params.team1.trim();
  const n2 = req.params.team2.trim();
  // days: how far back to look for h2h meetings (sidecar defaults to 90 =
  // last 3 months). Part of the cache key since it changes the response.
  const days = req.query.days;
  // not sorted: the sidecar response is order-dependent (teamA == :team1),
  // so h2h(A,B) and h2h(B,A) must be cached separately
  const key = "h2h:" + n1.toLowerCase() + "|" + n2.toLowerCase() + "|" + (days || "");
  const hit = cacheGet(key);
  if (hit) return res.json(hit);

  try {
    const qs = days ? `?days=${encodeURIComponent(days)}` : "";
    const payload = await sidecarGet(
      `/h2h/${encodeURIComponent(n1)}/${encodeURIComponent(n2)}${qs}`
    );
    cacheSet(key, payload);
    res.json(payload);
  } catch (err) {
    res.status(404).json({ error: "not found" });
  }
});

/* ================================================================
 * GET /api/team/:name/recent  — last 10 results
 * ============================================================== */
app.get("/api/team/:name/recent", async (req, res) => {
  const name = req.params.name.trim();
  const key = "recent:" + name.toLowerCase();
  const hit = cacheGet(key);
  if (hit) return res.json(hit);

  try {
    const payload = await sidecarGet(`/team/${encodeURIComponent(name)}/recent`);
    cacheSet(key, payload);
    res.json(payload);
  } catch (err) {
    res.status(404).json({ error: "not found" });
  }
});

/* ---------------- misc ---------------- */
app.get("/api/health", (_q, res) => res.json({ ok: true, cached: cache.size }));
app.use((_q, res) => res.status(404).json({ error: "not found" }));

app.listen(PORT, () =>
  console.log(`CS2 pick'em backend listening on http://localhost:${PORT}`)
);
