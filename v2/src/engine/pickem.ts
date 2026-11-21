/**
 * Pick'em optimizer.
 *
 * Swiss stage Pick'em: 2 teams to go 3-0, 2 teams to go 0-3, 6 teams to
 * advance 3-1 or 3-2. Categories are exclusive (a 3-0 pick that finishes 3-1
 * scores nothing). 5+ correct passes the stage.
 *
 * Because outcomes inside a stage are correlated (if one favourite goes 3-0,
 * another can't take the same slot), picking each team's most likely record
 * independently is not optimal. We search directly over pick sets, scoring
 * each against every simulated run, and maximise P(correct >= threshold),
 * tie-breaking on expected correct picks.
 */
import type { SimSamples } from "./tournament";
import type { TeamId } from "./swiss";

export type Category = "3-0" | "adv" | "0-3";
export const SLOTS: Record<Category, number> = { "3-0": 2, adv: 6, "0-3": 2 };
const CATS: Category[] = ["3-0", "adv", "0-3"];

export type SwissPicks = Record<Category, TeamId[]>;
export type SwissPickResult = {
  picks: SwissPicks;
  pPass: number;            // P(correct >= threshold)
  expected: number;         // expected number of correct picks
  dist: number[];           // P(exactly k correct), k = 0..10
  perPick: { team: TeamId; cat: Category; p: number }[];
};

const hitOf = (cat: Category, code: number) =>
  cat === "3-0" ? code === 0 : cat === "0-3" ? code === 5 : code === 1 || code === 2;

export function optimizeSwiss(
  s: SimSamples, stage: number, opts: { threshold?: number; locked?: Partial<SwissPicks>; restarts?: number; seed?: number } = {},
): SwissPickResult {
  const threshold = opts.threshold ?? 5;
  const { runs, nTeams: n } = s;
  const arr = s.stage[stage];
  const teams = Array.from({ length: n }, (_, i) => i).filter(t => {
    for (let r = 0; r < runs; r++) if (arr[r * n + t] >= 0) return true;
    return false;
  });
  if (teams.length < 10) throw new Error("not enough teams in stage");

  // hit[cat][team] -> Uint8Array(runs)
  const hit = new Map<string, Uint8Array>();
  const marg = new Map<string, number>();
  for (const cat of CATS) for (const t of teams) {
    const h = new Uint8Array(runs); let c = 0;
    for (let r = 0; r < runs; r++) if (hitOf(cat, arr[r * n + t])) { h[r] = 1; c++; }
    hit.set(cat + t, h); marg.set(cat + t, c / runs);
  }
  const H = (cat: Category, t: TeamId) => hit.get(cat + t)!;

  type State = { cat: Category; team: TeamId }[];
  const locked = opts.locked ?? {};
  const isLocked = (p: { cat: Category; team: TeamId }) => (locked[p.cat] ?? []).includes(p.team);

  const counts = new Uint8Array(runs);
  const evalState = (st: State) => {
    counts.fill(0);
    for (const p of st) { const h = H(p.cat, p.team); for (let r = 0; r < runs; r++) counts[r] += h[r]; }
    let pass = 0, sum = 0;
    for (let r = 0; r < runs; r++) { sum += counts[r]; if (counts[r] >= threshold) pass++; }
    return pass / runs + 1e-6 * (sum / runs); // lexicographic: pass prob, then expected
  };

  // Greedy start: fill locked picks, then categories by marginal probability.
  const greedy = (): State => {
    const st: State = [], used = new Set<TeamId>();
    for (const cat of CATS) for (const t of locked[cat] ?? []) { st.push({ cat, team: t }); used.add(t); }
    const cand = CATS.flatMap(cat => teams.map(t => ({ cat, team: t, p: marg.get(cat + t)! }))).sort((a, b) => b.p - a.p);
    for (const c of cand) {
      if (used.has(c.team) || st.filter(x => x.cat === c.cat).length >= SLOTS[c.cat]) continue;
      st.push({ cat: c.cat, team: c.team }); used.add(c.team);
    }
    return st;
  };

  const climb = (start: State) => {
    let st = start.map(x => ({ ...x })), best = evalState(st);
    for (let improved = true; improved;) {
      improved = false;
      const used = new Set(st.map(x => x.team));
      // replace a pick with an unused team (same category)
      for (let i = 0; i < st.length; i++) {
        if (isLocked(st[i])) continue;
        for (const t of teams) {
          if (used.has(t)) continue;
          const cand = st.map((x, j) => (j === i ? { cat: x.cat, team: t } : x));
          const v = evalState(cand);
          if (v > best + 1e-12) { used.delete(st[i].team); used.add(t); best = v; st = cand; improved = true; }
        }
      }
      // swap categories of two picks
      for (let i = 0; i < st.length; i++) for (let j = i + 1; j < st.length; j++) {
        if (st[i].cat === st[j].cat || isLocked(st[i]) || isLocked(st[j])) continue;
        const cand = st.map(x => ({ ...x }));
        [cand[i].team, cand[j].team] = [cand[j].team, cand[i].team];
        const v = evalState(cand);
        if (v > best + 1e-12) { best = v; st = cand; improved = true; }
      }
    }
    return { st, best };
  };

  let rnd = opts.seed ?? 99;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let { st: bestSt, best } = climb(greedy());
  for (let k = 0; k < (opts.restarts ?? 6); k++) {
    // perturb: shuffle unlocked team assignments randomly among all teams
    const pool = teams.slice().sort(() => rand() - 0.5);
    const st: State = []; const used = new Set<TeamId>();
    for (const cat of CATS) for (const t of locked[cat] ?? []) { st.push({ cat, team: t }); used.add(t); }
    for (const cat of CATS) while (st.filter(x => x.cat === cat).length < SLOTS[cat]) {
      const t = pool.find(x => !used.has(x))!; used.add(t); st.push({ cat, team: t });
    }
    const r = climb(st);
    if (r.best > best) { best = r.best; bestSt = r.st; }
  }

  evalState(bestSt);
  const dist = new Array(11).fill(0); let sum = 0, pass = 0;
  for (let r = 0; r < runs; r++) { dist[counts[r]]++; sum += counts[r]; if (counts[r] >= threshold) pass++; }
  const picks: SwissPicks = { "3-0": [], adv: [], "0-3": [] };
  for (const p of bestSt) picks[p.cat].push(p.team);
  for (const c of CATS) picks[c].sort((a, b) => marg.get(c + b)! - marg.get(c + a)!);
  return {
    picks, pPass: pass / runs, expected: sum / runs, dist: dist.map(x => x / runs),
    perPick: CATS.flatMap(cat => picks[cat].map(team => ({ team, cat, p: marg.get(cat + team)! }))),
  };
}

/** Score a fixed set of picks (e.g. the user's own) against the samples. */
export function scoreSwiss(s: SimSamples, stage: number, picks: SwissPicks, threshold = 5) {
  const { runs, nTeams: n } = s; const arr = s.stage[stage];
  let pass = 0, sum = 0;
  for (let r = 0; r < runs; r++) {
    let c = 0;
    for (const cat of CATS) for (const t of picks[cat]) if (hitOf(cat, arr[r * n + t])) c++;
    sum += c; if (c >= threshold) pass++;
  }
  return { pPass: pass / runs, expected: sum / runs };
}

/* ---------------- Playoffs ----------------
 * Bracket picks: QF1..QF4, SF1 (QF1 v QF2 winners), SF2 (QF3 v QF4), Final.
 * Only valid once the 8 playoff teams and seeds are fixed. All 2^7 = 128
 * consistent brackets are scored exactly against the samples.
 */
export type BracketPick = { slots: TeamId[]; expected: number; pPerfect: number; pSlot: number[] };

export function optimizeBracket(s: SimSamples): BracketPick | null {
  const { runs } = s;
  const seeds = Array.from(s.playoffSeeds.slice(0, 8));
  for (let r = 1; r < runs; r++) for (let i = 0; i < 8; i++) if (s.playoffSeeds[r * 8 + i] !== seeds[i]) return null;
  const qf: [TeamId, TeamId][] = [[seeds[0], seeds[7]], [seeds[3], seeds[4]], [seeds[1], seeds[6]], [seeds[2], seeds[5]]];
  let best: BracketPick | null = null;
  for (let mask = 0; mask < 128; mask++) {
    const q = qf.map(([a, b], i) => ((mask >> i) & 1 ? b : a));
    const s1 = (mask >> 4) & 1 ? q[1] : q[0], s2 = (mask >> 5) & 1 ? q[3] : q[2];
    const f = (mask >> 6) & 1 ? s2 : s1;
    const slots = [...q, s1, s2, f];
    const pSlot = new Array(7).fill(0); let sum = 0, perfect = 0;
    for (let r = 0; r < runs; r++) {
      let c = 0;
      for (let k = 0; k < 7; k++) if (s.bracket[r * 7 + k] === slots[k]) { c++; pSlot[k]++; }
      sum += c; if (c === 7) perfect++;
    }
    const cand = { slots, expected: sum / runs, pPerfect: perfect / runs, pSlot: pSlot.map(x => x / runs) };
    if (!best || cand.expected > best.expected) best = cand;
  }
  return best;
}
