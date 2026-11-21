/**
 * One 16-team Swiss stage, following Valve's Major Supplemental Rulebook:
 *
 * - Teams play opponents with the same W-L record. 3 wins advance, 3 losses eliminate.
 * - Elimination and advancement matches are Bo3; all others Bo1.
 * - Round 1: seed 1v9, 2v10, ... 8v16.
 * - Rounds 2-3: highest seed vs lowest seed available that is not a rematch.
 * - Rounds 4-5: the 6-team priority table, top-most row with no rematch.
 * - Seed after round 1 = W-L record, then Difficulty Score (Buchholz: sum of
 *   current wins minus current losses of every opponent faced), then initial seed.
 */
import type { BestOf } from "./prob";

export type TeamId = number;
export type Result = { a: TeamId; b: TeamId; winner: TeamId };
export type Decide = (a: TeamId, b: TeamId, bestOf: BestOf) => TeamId;

export type StageMatch = {
  round: number; group: string; a: TeamId; b: TeamId; bestOf: BestOf;
  winner: TeamId; known: boolean; // known = taken from entered results
};
export type StageOutcome = {
  seeds: TeamId[];
  matches: StageMatch[];
  record: Map<TeamId, { w: number; l: number }>;
  difficulty: Map<TeamId, number>;
  /** all 16 teams by final seed (record, difficulty, initial seed) */
  standings: TeamId[];
  advanced: TeamId[];   // in final seed order
  eliminated: TeamId[];
  /** entered results whose pairing never came up (likely a typo / rule mismatch) */
  unused: Result[];
};

export const pairKey = (a: TeamId, b: TeamId) => (a < b ? `${a}-${b}` : `${b}-${a}`);

export const SIX_TEAM_PRIORITY: [number, number][][] = [
  [[1, 6], [2, 5], [3, 4]], [[1, 6], [2, 4], [3, 5]], [[1, 5], [2, 6], [3, 4]],
  [[1, 5], [2, 4], [3, 6]], [[1, 4], [2, 6], [3, 5]], [[1, 4], [2, 5], [3, 6]],
  [[1, 6], [2, 3], [4, 5]], [[1, 5], [2, 3], [4, 6]], [[1, 3], [2, 6], [4, 5]],
  [[1, 3], [2, 5], [4, 6]], [[1, 4], [2, 3], [5, 6]], [[1, 3], [2, 4], [5, 6]],
  [[1, 2], [3, 6], [4, 5]], [[1, 2], [3, 5], [4, 6]], [[1, 2], [3, 4], [5, 6]],
];

/** Highest seed vs lowest available non-rematch; backtracks so an early pick never forces a later rematch. */
export function pairHighLow(sorted: TeamId[], played: Set<string>): [TeamId, TeamId][] {
  const search = (rem: TeamId[], allowRematch: boolean): [TeamId, TeamId][] | null => {
    if (!rem.length) return [];
    const [a, ...rest] = rem;
    for (let i = rest.length - 1; i >= 0; i--) {
      const b = rest[i];
      if (!allowRematch && played.has(pairKey(a, b))) continue;
      const sub = search(rest.slice(0, i).concat(rest.slice(i + 1)), allowRematch);
      if (sub) return [[a, b], ...sub];
    }
    return null;
  };
  return search(sorted, false) ?? search(sorted, true)!;
}

export function pairSix(sorted: TeamId[], played: Set<string>): [TeamId, TeamId][] {
  for (const row of SIX_TEAM_PRIORITY) {
    const ps = row.map(([i, j]) => [sorted[i - 1], sorted[j - 1]] as [TeamId, TeamId]);
    if (ps.every(([a, b]) => !played.has(pairKey(a, b)))) return ps;
  }
  return SIX_TEAM_PRIORITY[0].map(([i, j]) => [sorted[i - 1], sorted[j - 1]] as [TeamId, TeamId]);
}

/** Record ordering: 3-0 > 2-0 > ... ; more wins first, then fewer losses. */
const recordCmp = (x: { w: number; l: number }, y: { w: number; l: number }) => (y.w - x.w) || (x.l - y.l);

export function runSwiss(seeds: TeamId[], known: Result[], decide: Decide): StageOutcome {
  if (seeds.length !== 16) throw new Error("Swiss stage needs 16 seeded teams");
  const seedOf = new Map(seeds.map((t, i) => [t, i]));
  const record = new Map(seeds.map(t => [t, { w: 0, l: 0 }]));
  const opponents = new Map<TeamId, TeamId[]>(seeds.map(t => [t, []]));
  const played = new Set<string>();
  const knownBy = new Map(known.map(r => [pairKey(r.a, r.b), r]));
  const usedKnown = new Set<string>();
  const matches: StageMatch[] = [];

  const difficulty = (t: TeamId) =>
    opponents.get(t)!.reduce((s, o) => s + record.get(o)!.w - record.get(o)!.l, 0);
  const seedCmp = (dif: Map<TeamId, number>) => (a: TeamId, b: TeamId) =>
    recordCmp(record.get(a)!, record.get(b)!) || (dif.get(b)! - dif.get(a)!) || (seedOf.get(a)! - seedOf.get(b)!);

  const play = (round: number, a: TeamId, b: TeamId) => {
    const ra = record.get(a)!, rb = record.get(b)!;
    const decisive = ra.w === 2 || ra.l === 2; // same record for both teams
    const bestOf: BestOf = decisive ? 3 : 1;
    const k = pairKey(a, b);
    const kr = knownBy.get(k);
    const winner = kr ? kr.winner : decide(a, b, bestOf);
    if (kr) usedKnown.add(k);
    const loser = winner === a ? b : a;
    matches.push({ round, group: `${ra.w}-${ra.l}`, a, b, bestOf, winner, known: !!kr });
    record.get(winner)!.w++; record.get(loser)!.l++;
    played.add(k);
    opponents.get(a)!.push(b); opponents.get(b)!.push(a);
  };

  for (let i = 0; i < 8; i++) play(1, seeds[i], seeds[i + 8]);

  for (let round = 2; round <= 5; round++) {
    const active = seeds.filter(t => record.get(t)!.w < 3 && record.get(t)!.l < 3);
    // Seeds for the whole round are fixed from standings before any of its matches.
    const dif = new Map(active.map(t => [t, difficulty(t)]));
    const groups = new Map<string, TeamId[]>();
    for (const t of active.slice().sort(seedCmp(dif))) {
      const r = record.get(t)!, g = `${r.w}-${r.l}`;
      (groups.get(g) ?? groups.set(g, []).get(g)!).push(t);
    }
    const pairings: [TeamId, TeamId][] = [];
    for (const ids of groups.values())
      pairings.push(...(round >= 4 && ids.length === 6 ? pairSix(ids, played) : pairHighLow(ids, played)));
    for (const [a, b] of pairings) play(round, a, b);
  }

  const finalDif = new Map(seeds.map(t => [t, difficulty(t)]));
  const standings = seeds.slice().sort(seedCmp(finalDif));
  return {
    seeds, matches, record, difficulty: finalDif, standings,
    advanced: standings.filter(t => record.get(t)!.w === 3),
    eliminated: standings.filter(t => record.get(t)!.l === 3),
    unused: known.filter(r => !usedKnown.has(pairKey(r.a, r.b))),
  };
}

/** Record code used for Pick'em: "3-0" | "3-1" | ... */
export const recordLabel = (r: { w: number; l: number }) => `${r.w}-${r.l}`;
