/**
 * Turns Valve's VRS repo (.cache/vrs) into two compact datasets:
 *
 *   data/matches.json  - every series result found in any snapshot's per-roster
 *                        tables, de-duplicated across snapshots, with both rosters
 *                        when both sides are ranked.
 *   data/vrs.json      - every global standings snapshot: date -> teams with
 *                        points, rank, roster, region.
 *
 * Valve's tables only show series W/L (no maps, no Bo-type), which is what the
 * rating model is fit on.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = ".cache/vrs/live";

type Side = { team: string; roster: string[] };
export type MatchRec = {
  date: string;
  a: Side;          // winner
  b: Side;          // loser (roster may be [] if the loser was unranked)
};
type Standing = { rank: number; points: number; team: string; roster: string[]; region: string };

const splitRow = (line: string) => line.split("|").slice(1, -1).map(s => s.trim());
const parseRoster = (s: string) => s.split(",").map(x => x.trim()).filter(Boolean).sort((x, y) => x.localeCompare(y));

function parseDetails(text: string) {
  const team = /Team Name:\s*(.+?)<br/.exec(text)?.[1].trim() ?? "";
  const roster = parseRoster(/Roster:\s*(.+?)<br/.exec(text)?.[1] ?? "");
  const rank = Number(/Global Rank:\s*\[(\d+)\]/.exec(text)?.[1] ?? NaN);
  const region = /Region:\s*\[([^\]]+)\]/.exec(text)?.[1].trim() ?? "";
  const points = Number(/Final Rank Value:\s*([\d.]+)/.exec(text)?.[1] ?? NaN);
  const rows: { id: string; date: string; opp: string; won: boolean; roster: string[] }[] = [];
  const lines = text.split("\n");
  const start = lines.findIndex(l => l.startsWith("| Match Played"));
  if (start >= 0) {
    for (let i = start + 2; i < lines.length && lines[i].startsWith("|"); i++) {
      const c = splitRow(lines[i]);
      if (c.length < 12) continue;
      rows.push({ id: c[1], date: c[2], opp: c[3], won: c[4] === "W", roster: parseRoster(c[11]) });
    }
  }
  return { team, roster, rank, region, points, rows };
}

const matches = new Map<string, { rec: MatchRec; count: number }>();
const vrs: Record<string, Standing[]> = {};
let snapshots = 0, oneSided = 0, twoSided = 0;

for (const year of readdirSync(ROOT).filter(y => /^\d{4}$/.test(y)).sort()) {
  const detailsRoot = join(ROOT, year, "details");
  if (!existsSync(detailsRoot)) continue;
  for (const snap of readdirSync(detailsRoot).sort()) {
    snapshots++;
    const dir = join(detailsRoot, snap);
    const standings: Standing[] = [];
    // matchId -> rows seen from each side
    const byId = new Map<string, { date: string; team: string; opp: string; won: boolean; roster: string[] }[]>();
    for (const f of readdirSync(dir)) {
      const d = parseDetails(readFileSync(join(dir, f), "utf8"));
      if (!d.team) continue;
      standings.push({ rank: d.rank, points: d.points, team: d.team, roster: d.roster, region: d.region });
      for (const r of d.rows) {
        const list = byId.get(r.id) ?? [];
        list.push({ date: r.date, team: d.team, opp: r.opp, won: r.won, roster: r.roster });
        byId.set(r.id, list);
      }
    }
    standings.sort((x, y) => x.rank - y.rank);
    vrs[snap.replace(/_/g, "-")] = standings;

    // Build this snapshot's matches, then merge (keeping max multiplicity per key).
    const local = new Map<string, { rec: MatchRec; count: number }>();
    for (const sides of byId.values()) {
      const w = sides.find(s => s.won), l = sides.find(s => !s.won);
      let rec: MatchRec;
      if (w && l) { rec = { date: w.date, a: { team: w.team, roster: w.roster }, b: { team: l.team, roster: l.roster } }; twoSided++; }
      else {
        const s = sides[0]; oneSided++;
        rec = s.won
          ? { date: s.date, a: { team: s.team, roster: s.roster }, b: { team: s.opp, roster: [] } }
          : { date: s.date, a: { team: s.opp, roster: [] }, b: { team: s.team, roster: s.roster } };
      }
      const key = `${rec.date}|${rec.a.team}|${rec.b.team}`;
      const cur = local.get(key);
      if (cur) cur.count++; else local.set(key, { rec, count: 1 });
    }
    for (const [key, v] of local) {
      const cur = matches.get(key);
      if (!cur) matches.set(key, v);
      else {
        cur.count = Math.max(cur.count, v.count);
        // prefer the version that knows both rosters
        if (!cur.rec.a.roster.length && v.rec.a.roster.length) cur.rec.a = v.rec.a;
        if (!cur.rec.b.roster.length && v.rec.b.roster.length) cur.rec.b = v.rec.b;
      }
    }
  }
}

const out: MatchRec[] = [];
for (const { rec, count } of matches.values()) for (let i = 0; i < count; i++) out.push(rec);
out.sort((x, y) => x.date.localeCompare(y.date));

writeFileSync("data/matches.json", JSON.stringify(out));
writeFileSync("data/vrs.json", JSON.stringify(vrs));
const both = out.filter(m => m.a.roster.length && m.b.roster.length).length;
console.log(`snapshots=${snapshots} matches=${out.length} bothRosters=${both} (${(100 * both / out.length).toFixed(1)}%)`);
console.log(`range ${out[0]?.date} .. ${out[out.length - 1]?.date}`);
