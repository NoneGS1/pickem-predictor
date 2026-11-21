/**
 * Builds the event file the app loads (src/data/event.json) from
 *   data/<event>.input.json  - teams, stages, stand-ins, manual adjustments
 *   data/model.json          - fitted params + calibration
 *   data/matches.json, vrs.json
 *
 * Team rating = 0.5 * player Elo of the lineup that will actually play
 *               (a stand-in counts at min(own rating, replaced player's rating), or
 *                replaced - 100 with no history:
 *                inactive players keep stale ratings, so we never let a
 *                stand-in look like an upgrade)
 *             + 0.5 * team Elo
 *             - standInPenalty per stand-in
 *             + sum of manual adjustments (each with a written reason).
 * Seeds come from the global VRS rank (rulebook pre-event seeding).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { EloModel, MatchRec } from "../src/model/ratings";
import type { EventConfig } from "../src/engine/tournament";

const eventFile = process.argv[2] ?? "data/singapore-2026.input.json";
const input = JSON.parse(readFileSync(eventFile, "utf8"));
const model = JSON.parse(readFileSync("data/model.json", "utf8"));
const matches: MatchRec[] = JSON.parse(readFileSync("data/matches.json", "utf8"));
const vrs = JSON.parse(readFileSync("data/vrs.json", "utf8"));
const snap: { rank: number; points: number; team: string; roster: string[] }[] = vrs[model.vrsSnapshot];

const fp = new EloModel(model.params.player, "player"), ft = new EloModel(model.params.team, "team");
for (const m of matches) { fp.update(m.a, m.b, m.date); ft.update(m.a, m.b, m.date); }
const day = Math.floor(Date.parse(model.trainedThrough) / 86400000);
const playerRating = (p: string) => fp.rating({ team: "", roster: [p, p, p, p, p] }, day);

type In = { vrs: string; vrsRank?: number; name?: string; stage: 1 | 2 | 3; out?: string; in?: string };
const rows = (input.teams as In[]).map(t => {
  const v = snap.find(s => s.team === t.vrs && (t.vrsRank === undefined || s.rank === t.vrsRank));
  if (!v) throw new Error(`team not in VRS snapshot: ${t.vrs}`);
  let roster = v.roster.slice();
  const notes: string[] = [];
  let standIns = 0;
  if (t.out && t.in) {
    if (!roster.includes(t.out)) throw new Error(`${t.vrs}: ${t.out} not in roster ${roster}`);
    roster = roster.map(p => (p === t.out ? t.in! : p));
    standIns++;
    const known = fp.ents.has("p:" + t.in.toLowerCase());
    const eff = known ? Math.min(playerRating(t.in), playerRating(t.out)) : playerRating(t.out) - 100;
    notes.push(`Stand-in ${t.in} for ${t.out}: counted at ${eff.toFixed(0)}` +
      (known ? ` (own ${playerRating(t.in).toFixed(0)}, ${t.out} ${playerRating(t.out).toFixed(0)})` : " (no match history)"));
  }
  const side = { team: v.team, roster };
  let player = fp.rating(side, day);
  if (t.out && t.in) {
    // stand-in with no history: replaced player's rating - 100
    const known = fp.ents.has("p:" + t.in.toLowerCase());
    const eff = known ? Math.min(playerRating(t.in), playerRating(t.out)) : playerRating(t.out) - 100;
    player += (eff - playerRating(t.in)) / 5; // swap the stand-in's term in the 5-player mean
  }
  const team = ft.rating(side, day);
  const adj = (input.adjustments as { team: string; delta: number; reason: string }[]).filter(a => a.team === t.vrs);
  for (const a of adj) notes.push(`${a.delta > 0 ? "+" : ""}${a.delta}: ${a.reason}`);
  if (standIns) notes.push(`-${input.standInPenalty * standIns} stand-in cohesion penalty`);
  const rating = (player + team) / 2 - input.standInPenalty * standIns + adj.reduce((s, a) => s + a.delta, 0);
  return { ...t, v, roster, player, team, rating, notes };
});

const byRank = (a: { v: { rank: number } }, b: { v: { rank: number } }) => a.v.rank - b.v.rank;
const ordered = rows.slice().sort(byRank);
const teams = ordered.map((r, id) => ({
  id, name: r.name ?? r.v.team, rating: +r.rating.toFixed(1), vrsRank: r.v.rank,
  vrsPoints: r.v.points, roster: r.roster, playerElo: +r.player.toFixed(1), teamElo: +r.team.toFixed(1),
  note: r.notes.join("; ") || undefined,
}));
const idsOf = (stage: number) => ordered.map((r, i) => ({ r, i })).filter(x => x.r.stage === stage).map(x => x.i);
const ev: EventConfig & Record<string, unknown> = {
  name: input.name,
  teams,
  stage1: idsOf(1), stage2Invites: idsOf(2), stage3Invites: idsOf(3),
  playoffs: input.playoffs,
  calibration: model.calibration,
  meta: {
    vrsSnapshot: model.vrsSnapshot, trainedThrough: model.trainedThrough,
    model: model.model, backtest: model.backtest, sources: input.sources,
    standInPenalty: input.standInPenalty,
  },
};
if (ev.stage1.length !== 16 || ev.stage2Invites.length !== 8 || ev.stage3Invites.length !== 8) throw new Error("bad stage sizes");
mkdirSync("src/data", { recursive: true });
writeFileSync("src/data/event.json", JSON.stringify(ev, null, 1));
for (const t of teams) console.log(String(t.vrsRank).padStart(3), t.name.padEnd(18), t.rating.toFixed(0), t.note ?? "");
console.log("stage1 R1:", ev.stage1.slice(0, 8).map((a, i) => `${teams[a].name} v ${teams[ev.stage1[i + 8]].name}`).join(", "));
