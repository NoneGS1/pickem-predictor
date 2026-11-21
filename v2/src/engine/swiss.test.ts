import { describe, expect, it } from "vitest";
import { pairHighLow, pairKey, pairSix, runSwiss, type Decide } from "./swiss";
import { emptyResults, runTournament, simulate, summarize, type EventConfig } from "./tournament";
import { mulberry32 } from "./tournament";

const seeds = Array.from({ length: 16 }, (_, i) => i);
const higherSeed: Decide = (a, b) => Math.min(a, b);
const randomDecide = (seed: number): Decide => { const r = mulberry32(seed); return (a, b) => (r() < 0.5 ? a : b); };

describe("Swiss stage", () => {
  it("round 1 is 1v9 ... 8v16", () => {
    const o = runSwiss(seeds, [], higherSeed);
    expect(o.matches.filter(m => m.round === 1).map(m => [m.a, m.b])).toEqual(
      Array.from({ length: 8 }, (_, i) => [i, i + 8]));
  });

  it("invariants hold over many random brackets", () => {
    for (let s = 0; s < 500; s++) {
      const o = runSwiss(seeds, [], randomDecide(s));
      expect(o.matches.length).toBe(33);                // 8+8+8+6+3
      expect(o.advanced.length).toBe(8);
      expect(o.eliminated.length).toBe(8);
      const keys = o.matches.map(m => pairKey(m.a, m.b));
      expect(new Set(keys).size).toBe(keys.length);     // no rematches
      for (const m of o.matches) {
        const decisive = m.group.startsWith("2") || m.group.endsWith("2");
        expect(m.bestOf).toBe(decisive ? 3 : 1);
      }
      // record counts per stage: 2x 3-0, 3x 3-1, 3x 3-2, 3x 2-3, 3x 1-3, 2x 0-3
      const recs = [...o.record.values()].map(r => `${r.w}-${r.l}`);
      const count = (x: string) => recs.filter(r => r === x).length;
      expect([count("3-0"), count("3-1"), count("3-2"), count("2-3"), count("1-3"), count("0-3")]).toEqual([2, 3, 3, 3, 3, 2]);
    }
  });

  it("higher seed always winning gives the expected chalk result", () => {
    const o = runSwiss(seeds, [], higherSeed);
    // Round 2 in the 1-0 group: seed 1 (best difficulty ties -> initial seed) plays the lowest.
    const r2 = o.matches.filter(m => m.round === 2 && m.group === "1-0").map(m => [m.a, m.b]);
    expect(r2[0][0]).toBe(0);
    expect(o.advanced.slice(0, 2).sort()).toEqual([0, 1]);
  });

  it("known results override the decider and unknown pairings are reported", () => {
    const o = runSwiss(seeds, [{ a: 0, b: 8, winner: 8 }, { a: 0, b: 1, winner: 0 }], higherSeed);
    const m = o.matches.find(x => x.round === 1 && x.a === 0)!;
    expect(m.winner).toBe(8);
    expect(m.known).toBe(true);
    expect(o.record.get(0)!.l).toBeGreaterThanOrEqual(1);
  });

  it("difficulty score matches the rulebook definition", () => {
    const o = runSwiss(seeds, [], randomDecide(7));
    for (const t of seeds) {
      const opps = o.matches.filter(m => m.a === t || m.b === t).map(m => (m.a === t ? m.b : m.a));
      const d = opps.reduce((s, x) => s + o.record.get(x)!.w - o.record.get(x)!.l, 0);
      expect(o.difficulty.get(t)).toBe(d);
    }
  });

  it("six-team table picks the first row without a rematch", () => {
    const g = [10, 11, 12, 13, 14, 15];
    expect(pairSix(g, new Set())).toEqual([[10, 15], [11, 14], [12, 13]]);
    // block 1v6 and 1v5 -> row 5 (1v4, 2v6, 3v5)
    expect(pairSix(g, new Set([pairKey(10, 15), pairKey(10, 14)]))).toEqual([[10, 13], [11, 15], [12, 14]]);
  });

  it("high-low pairing avoids rematches by backtracking", () => {
    const g = [0, 1, 2, 3];
    expect(pairHighLow(g, new Set())).toEqual([[0, 3], [1, 2]]);
    expect(pairHighLow(g, new Set([pairKey(0, 3)]))).toEqual([[0, 2], [1, 3]]);
  });
});

describe("Tournament", () => {
  const ev: EventConfig = {
    name: "test",
    teams: Array.from({ length: 32 }, (_, i) => ({ id: i, name: `T${i}`, rating: 2000 - i * 10 })),
    stage1: Array.from({ length: 16 }, (_, i) => 16 + i),
    stage2Invites: Array.from({ length: 8 }, (_, i) => 8 + i),
    stage3Invites: Array.from({ length: 8 }, (_, i) => i),
    playoffs: { qf: 3, sf: 3, final: 5 }, calibration: 1,
  };

  it("chains stages: invites are seeds 1-8, advancers 9-16 in final seed order", () => {
    const t = runTournament(ev, emptyResults(), (a, b) => Math.min(a, b));
    expect(t.stages[1].seeds.slice(0, 8)).toEqual(ev.stage2Invites);
    expect(t.stages[1].seeds.slice(8)).toEqual(t.stages[0].advanced);
    expect(t.stages[2].seeds.slice(8)).toEqual(t.stages[1].advanced);
    expect(t.playoffs.seeds).toEqual(t.stages[2].advanced);
    expect(t.playoffs.champion).toBe(0);
  });

  it("Monte Carlo probabilities are coherent", () => {
    const s = simulate(ev, emptyResults(), { runs: 2000, sigma: 30, seed: 1 });
    const sum = summarize(s);
    const champ = sum.reduce((x, t) => x + t.champion, 0);
    expect(champ).toBeCloseTo(1, 5);
    const po = sum.reduce((x, t) => x + t.playoffs, 0);
    expect(po).toBeCloseTo(8, 5);
    // stage 1 teams always play stage 1; stage 3 invites never do
    expect(sum[16].stage[0].play).toBe(1);
    expect(sum[0].stage[0].play).toBe(0);
    // better team more likely to win it all
    expect(sum[0].champion).toBeGreaterThan(sum[7].champion);
  });
});
