/**
 * Full Major: Stage 1 -> Stage 2 -> Stage 3 (16-team Swiss each) -> 8-team playoffs.
 *
 * Seeding (Valve Major Supplemental Rulebook):
 * - Stage 1: pre-event seed (global VRS).
 * - Stage 2/3: invited teams are seeds 1-8 by pre-event seed; the 8 advancing
 *   teams are seeds 9-16 in their final seed order from the previous stage.
 * - Playoffs: final seed from Stage 3. QF 1v8, 4v5 (bracket A), 2v7, 3v6 (bracket B).
 */
import { pairKey, runSwiss, type Decide, type Result, type StageOutcome, type TeamId } from "./swiss";
import { seriesProb, type BestOf } from "./prob";

export type Team = { id: TeamId; name: string; rating: number; vrsRank?: number; note?: string };

export type EventConfig = {
  name: string;
  teams: Team[];                 // id == index
  stage1: TeamId[];              // 16, pre-event seed order
  stage2Invites: TeamId[];       // 8, pre-event seed order
  stage3Invites: TeamId[];       // 8, pre-event seed order
  playoffs: { qf: BestOf; sf: BestOf; final: BestOf };
  calibration: number;           // c in P = 1/(1+10^(-c*diff/400))
};

export type Results = { stage1: Result[]; stage2: Result[]; stage3: Result[]; playoffs: Result[] };
export const emptyResults = (): Results => ({ stage1: [], stage2: [], stage3: [], playoffs: [] });

export type PlayoffMatch = { slot: "QF1" | "QF2" | "QF3" | "QF4" | "SF1" | "SF2" | "F"; a: TeamId; b: TeamId; bestOf: BestOf; winner: TeamId; known: boolean };
export type PlayoffOutcome = { seeds: TeamId[]; matches: PlayoffMatch[]; champion: TeamId };
export type TournamentOutcome = { stages: StageOutcome[]; playoffs: PlayoffOutcome };

export function runPlayoffs(seeds: TeamId[], known: Result[], decide: Decide, fmt: EventConfig["playoffs"]): PlayoffOutcome {
  const knownBy = new Map(known.map(r => [pairKey(r.a, r.b), r.winner]));
  const matches: PlayoffMatch[] = [];
  const play = (slot: PlayoffMatch["slot"], a: TeamId, b: TeamId, bestOf: BestOf) => {
    const k = knownBy.get(pairKey(a, b));
    const winner = k ?? decide(a, b, bestOf);
    matches.push({ slot, a, b, bestOf, winner, known: k !== undefined });
    return winner;
  };
  const s = seeds;
  const q1 = play("QF1", s[0], s[7], fmt.qf), q2 = play("QF2", s[3], s[4], fmt.qf);
  const q3 = play("QF3", s[1], s[6], fmt.qf), q4 = play("QF4", s[2], s[5], fmt.qf);
  const f1 = play("SF1", q1, q2, fmt.sf), f2 = play("SF2", q3, q4, fmt.sf);
  const champion = play("F", f1, f2, fmt.final);
  return { seeds, matches, champion };
}

export function runTournament(ev: EventConfig, res: Results, decide: Decide): TournamentOutcome {
  const s1 = runSwiss(ev.stage1, res.stage1, decide);
  const s2 = runSwiss([...ev.stage2Invites, ...s1.advanced], res.stage2, decide);
  const s3 = runSwiss([...ev.stage3Invites, ...s2.advanced], res.stage3, decide);
  const po = runPlayoffs(s3.advanced, res.playoffs, decide, ev.playoffs);
  return { stages: [s1, s2, s3], playoffs: po };
}

/** Favourite always wins (ties -> higher seed, i.e. `a`). Optional what-if overrides by pair key. */
export const favouriteDecider = (ev: EventConfig, overrides: Map<string, TeamId> = new Map()): Decide =>
  (a, b) => overrides.get(pairKey(a, b)) ?? (ev.teams[a].rating >= ev.teams[b].rating ? a : b);

export const winProb = (ev: EventConfig, a: TeamId, b: TeamId, bestOf: BestOf, ratings?: ArrayLike<number>) =>
  seriesProb((ratings ?? ev.teams.map(t => t.rating))[a] - (ratings ?? ev.teams.map(t => t.rating))[b], ev.calibration, bestOf);

/* ---------------- Monte Carlo ---------------- */

export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rng: () => number) {
  const u = Math.max(1e-12, rng()), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Swiss record codes stored per run. -1 = team not in that stage. */
export const RECORDS = ["3-0", "3-1", "3-2", "2-3", "1-3", "0-3"] as const;
export type RecordCode = 0 | 1 | 2 | 3 | 4 | 5;
const recordCode = (w: number, l: number): RecordCode =>
  (w === 3 ? l : 3 + (2 - w)) as RecordCode; // 3-0:0 3-1:1 3-2:2 2-3:3 1-3:4 0-3:5

/** Playoff finish codes: 0 = not in playoffs, 1 = QF loss, 2 = SF loss, 3 = runner-up, 4 = champion. */
export type SimSamples = {
  runs: number; nTeams: number;
  /** stage s (0..2): Int8Array(runs * nTeams), record code or -1 */
  stage: Int8Array[];
  playoff: Int8Array;             // runs * nTeams, finish code
  /** playoff bracket winners per run: 7 slots (QF1..QF4, SF1, SF2, F) */
  bracket: Int16Array;            // runs * 7
  playoffSeeds: Int16Array;       // runs * 8
};

export type SimOptions = { runs: number; sigma: number; seed?: number; overrides?: Map<string, TeamId> };

/**
 * Plays the remaining tournament `runs` times. Each run draws a strength
 * offset per team ~ N(0, sigma) that persists for the whole run, so a team
 * that is better than its rating shows it in every match (correlated
 * uncertainty, not independent coin flips).
 */
export function simulate(ev: EventConfig, res: Results, opt: SimOptions): SimSamples {
  const sim = createSimulation(ev, res, opt);
  sim.step(opt.runs);
  return sim.samples;
}

/**
 * Incremental version of `simulate`: call `step(n)` repeatedly (e.g. between
 * animation frames) to play n more runs. Same results as `simulate` for the same seed.
 */
export function createSimulation(ev: EventConfig, res: Results, opt: SimOptions) {
  const n = ev.teams.length, rng = mulberry32(opt.seed ?? 12345);
  const out: SimSamples = {
    runs: opt.runs, nTeams: n,
    stage: [0, 1, 2].map(() => new Int8Array(opt.runs * n).fill(-1)),
    playoff: new Int8Array(opt.runs * n),
    bracket: new Int16Array(opt.runs * 7),
    playoffSeeds: new Int16Array(opt.runs * 8),
  };
  const base = ev.teams.map(t => t.rating);
  const r = new Float64Array(n);
  const overrides = opt.overrides ?? new Map();
  const decide: Decide = (a, b, bestOf) => {
    const o = overrides.get(pairKey(a, b));
    if (o !== undefined) return o;
    return rng() < seriesProb(r[a] - r[b], ev.calibration, bestOf) ? a : b;
  };
  let run = 0;
  const step = (count: number) => {
    const stop = Math.min(opt.runs, run + count);
    for (; run < stop; run++) {
      for (let i = 0; i < n; i++) r[i] = base[i] + (opt.sigma ? opt.sigma * gaussian(rng) : 0);
      const t = runTournament(ev, res, decide);
      t.stages.forEach((st, s) => {
        for (const [id, rec] of st.record) out.stage[s][run * n + id] = recordCode(rec.w, rec.l);
      });
      const po = t.playoffs;
      po.seeds.forEach((id, i) => { out.playoffSeeds[run * 8 + i] = id; out.playoff[run * n + id] = 1; });
      po.matches.forEach((m, i) => {
        out.bracket[run * 7 + i] = m.winner;
        if (m.slot.startsWith("QF")) out.playoff[run * n + m.winner] = 2; // reached semis
      });
      const fin = po.matches[6];
      out.playoff[run * n + fin.a] = 3; out.playoff[run * n + fin.b] = 3;
      out.playoff[run * n + fin.winner] = 4;
    }
    return run >= opt.runs;
  };
  return { samples: out, step, done: () => run >= opt.runs, progress: () => run / opt.runs };
}

export type TeamSummary = {
  id: TeamId;
  /** per stage: probability of playing it, and of each record given the team plays it */
  stage: { play: number; adv: number; rec: number[] }[];
  playoffs: number; semis: number; final: number; champion: number;
};

export function summarize(s: SimSamples): TeamSummary[] {
  const { runs, nTeams: n } = s;
  return Array.from({ length: n }, (_, id) => {
    const stage = s.stage.map(arr => {
      const rec = [0, 0, 0, 0, 0, 0]; let play = 0;
      for (let run = 0; run < runs; run++) { const c = arr[run * n + id]; if (c >= 0) { rec[c]++; play++; } }
      return { play: play / runs, adv: (rec[0] + rec[1] + rec[2]) / runs, rec: rec.map(x => x / runs) };
    });
    let po = 0, sf = 0, f = 0, ch = 0;
    for (let run = 0; run < runs; run++) {
      const c = s.playoff[run * n + id];
      if (c >= 1) po++; if (c >= 2) sf++; if (c >= 3) f++; if (c >= 4) ch++;
    }
    return { id, stage, playoffs: po / runs, semis: sf / runs, final: f / runs, champion: ch / runs };
  });
}
