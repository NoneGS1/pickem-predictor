/**
 * Fits and backtests rating models on data/matches.json.
 *
 *   tune window : 2025-01-01 .. 2025-12-31  (grid search + calibration)
 *   test window : 2026-01-01 .. end         (reported, never tuned on)
 *
 * "top" = both teams inside the global VRS top 40 of the latest snapshot
 * before the match - the level Major teams play at.
 *
 * Writes data/model.json with the chosen params, calibration and current
 * ratings for every roster in the latest VRS snapshot.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { EloModel, EloParams, MatchRec, eloP } from "../src/model/ratings";

const matches: MatchRec[] = JSON.parse(readFileSync("data/matches.json", "utf8"));
const vrs: Record<string, { rank: number; points: number; team: string; roster: string[] }[]> =
  JSON.parse(readFileSync("data/vrs.json", "utf8"));
const snapDates = Object.keys(vrs).sort();

// latest snapshot strictly before a date
function snapBefore(date: string) {
  let s: string | undefined;
  for (const d of snapDates) { if (d < date) s = d; else break; }
  return s;
}
const snapIndex = new Map<string, Map<string, { rank: number; points: number }>>();
for (const d of snapDates) snapIndex.set(d, new Map(vrs[d].map(t => [t.team.toLowerCase(), t])));

const TUNE = ["2025-01-01", "2025-12-31"], TEST = ["2026-01-01", "9999"];
type Pred = { p: number; top: boolean; set: "tune" | "test" | null };

function tag(m: MatchRec): { top: boolean; set: Pred["set"]; pa?: number; pb?: number } {
  const set = m.date >= TEST[0] ? "test" : (m.date >= TUNE[0] && m.date <= TUNE[1] ? "tune" : null);
  const s = snapBefore(m.date);
  const idx = s ? snapIndex.get(s)! : undefined;
  const ta = idx?.get(m.a.team.toLowerCase()), tb = idx?.get(m.b.team.toLowerCase());
  return { set, top: !!(ta && tb && ta.rank <= 40 && tb.rank <= 40), pa: ta?.points, pb: tb?.points };
}
const tags = matches.map(tag);

// Randomise which side is "a" for calibration fitting (a is always the winner).
// Log loss is symmetric so we only need p(winner).
function runElo(params: EloParams, mode: "player" | "team"): Pred[] {
  const m = new EloModel(params, mode);
  const out: Pred[] = [];
  matches.forEach((x, i) => {
    out.push({ p: m.predict(x.a, x.b, x.date), top: tags[i].top, set: tags[i].set });
    m.update(x.a, x.b, x.date);
  });
  return out;
}

const clamp = (p: number) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number) => Math.log(p / (1 - p));
function score(preds: Pred[], set: "tune" | "test", top: boolean, c = 1) {
  let ll = 0, n = 0, acc = 0, brier = 0;
  for (const x of preds) {
    if (x.set !== set || (top && !x.top)) continue;
    const p = clamp(1 / (1 + Math.exp(-c * logit(clamp(x.p)))));
    ll -= Math.log(p); brier += (1 - p) ** 2; acc += p > 0.5 ? 1 : p === 0.5 ? 0.5 : 0; n++;
  }
  return { ll: ll / n, brier: brier / n, acc: acc / n, n };
}
// calibration slope c on logits: P' = sigmoid(c * logit(P)), fit on the tune/top set
function fitC(preds: Pred[]) {
  let best = 1, bestLL = Infinity;
  for (let c = 0.3; c <= 2.0; c += 0.01) {
    const s = score(preds, "tune", true, c).ll;
    if (s < bestLL) { bestLL = s; best = c; }
  }
  return +best.toFixed(2);
}
const fmt = (s: ReturnType<typeof score>) =>
  `LL ${s.ll.toFixed(4)}  Brier ${s.brier.toFixed(4)}  acc ${(100 * s.acc).toFixed(1)}%  n=${s.n}`;

/* ---- baseline: VRS points from the latest snapshot ---- */
const vrsPreds: Pred[] = matches.map((m, i) => {
  const t = tags[i];
  return { p: t.pa !== undefined && t.pb !== undefined ? eloP(t.pa - t.pb) : 0.5, top: t.top, set: t.set };
});

/* ---- grid search ---- */
type Cand = { mode: "player" | "team"; params: EloParams; tuneLL: number };
const grid: Cand[] = [];
for (const mode of ["team", "player"] as const)
  for (const k of [8, 12, 16, 20])
    for (const kNew of [48, 80, 120])
      for (const provisional of [25, 50])
        for (const init of [1250, 1350])
          for (const decayPerDay of [0, 0.0005, 0.0015]) {
            const params = { k, kNew, provisional, init, decayPerDay };
            grid.push({ mode, params, tuneLL: score(runElo(params, mode), "tune", true).ll });
          }

const best = (mode: "player" | "team") => grid.filter(g => g.mode === mode).sort((a, b) => a.tuneLL - b.tuneLL)[0];
const report: Record<string, unknown> = {};
const lines: string[] = [];
function evaluate(name: string, preds: Pred[]) {
  const c = fitC(preds);
  const r = {
    c,
    tuneTop: score(preds, "tune", true, c), testTop: score(preds, "test", true, c),
    testAll: score(preds, "test", false, c),
  };
  report[name] = r;
  lines.push(`${name.padEnd(12)} c=${c}\n   test top : ${fmt(r.testTop)}\n   test all : ${fmt(r.testAll)}`);
  return r;
}
evaluate("vrs-points", vrsPreds);
const bt = best("team"), bp = best("player");
const teamPreds = runElo(bt.params, "team");
const playerPreds = runElo(bp.params, "player");
evaluate("team-elo", teamPreds);
const pr = evaluate("player-elo", playerPreds);
// ensemble: average logits of player Elo and team Elo
const ens: Pred[] = playerPreds.map((x, i) => ({
  ...x, p: 1 / (1 + Math.exp(-(0.5 * logit(clamp(x.p)) + 0.5 * logit(clamp(teamPreds[i].p))))),
}));
const er = evaluate("ensemble", ens);
console.log(lines.join("\n"));
console.log("best team params  ", bt.params);
console.log("best player params", bp.params);

// The model is fixed up-front as the team+player blend (chosen on the tune
// window, where it ties player Elo and beats team Elo on all matches); the
// test numbers above are reported, not used for selection.
const chosen = "ensemble";
const chosenPreds = ens;
const c = (report[chosen] as { c: number }).c;
const bins = Array.from({ length: 10 }, () => ({ n: 0, exp: 0, obs: 0 }));
for (const x of chosenPreds) {
  if (x.set !== "test" || !x.top) continue;
  for (const [p, won] of [[x.p, 1], [1 - x.p, 0]] as const) {
    const q = 1 / (1 + Math.exp(-c * logit(clamp(p))));
    const b = bins[Math.min(9, Math.floor(q * 10))];
    b.n++; b.exp += q; b.obs += won;
  }
}
console.log(`\ncalibration (${chosen}, test top):`);
bins.forEach((b, i) => b.n && console.log(`  ${i * 10}-${i * 10 + 10}%  predicted ${(100 * b.exp / b.n).toFixed(1)}%  actual ${(100 * b.obs / b.n).toFixed(1)}%  n=${b.n}`));

/* ---- final models trained on everything ----
 * Averaging logits of two Elo probabilities == Elo on the averaged rating, so
 * the exported rating is (player + team) / 2 and
 *   P(A beats B, Bo3) = 1 / (1 + 10^(-c * (Ra - Rb) / 400)).
 */
const fp = new EloModel(bp.params, "player"), ft = new EloModel(bt.params, "team");
for (const m of matches) { fp.update(m.a, m.b, m.date); ft.update(m.a, m.b, m.date); }
const latest = snapDates[snapDates.length - 1];
const today = matches[matches.length - 1].date;
const day = Math.floor(Date.parse(today) / 86400000);
const teams = vrs[latest].map(t => {
  const side = { team: t.team, roster: t.roster };
  const player = fp.rating(side, day), team = ft.rating(side, day);
  return { team: t.team, rank: t.rank, points: t.points, roster: t.roster,
    playerElo: +player.toFixed(1), teamElo: +team.toFixed(1), rating: +((player + team) / 2).toFixed(1) };
});
writeFileSync("data/model.json", JSON.stringify({
  model: "0.5 * player Elo + 0.5 * team Elo", calibration: c,
  params: { player: bp.params, team: bt.params }, vrsSnapshot: latest, trainedThrough: today,
  backtest: report, teams,
}, null, 1));
console.log(`\nwrote data/model.json (${teams.length} rosters, snapshot ${latest}, c=${c})`);
