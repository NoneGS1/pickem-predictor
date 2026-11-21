import { describe, expect, it } from "vitest";
import { optimizeSwiss, optimizeBracket, scoreSwiss, SLOTS } from "./pickem";
import { emptyResults, simulate, summarize, type EventConfig, type Results } from "./tournament";
import { runTournament } from "./tournament";

const ev: EventConfig = {
  name: "test",
  teams: Array.from({ length: 32 }, (_, i) => ({ id: i, name: `T${i}`, rating: 2000 - i * 12 })),
  stage1: Array.from({ length: 16 }, (_, i) => 16 + i),
  stage2Invites: Array.from({ length: 8 }, (_, i) => 8 + i),
  stage3Invites: Array.from({ length: 8 }, (_, i) => i),
  playoffs: { qf: 3, sf: 3, final: 5 }, calibration: 1,
};

describe("Swiss Pick'em optimizer", () => {
  const s = simulate(ev, emptyResults(), { runs: 4000, sigma: 30, seed: 3 });
  const res = optimizeSwiss(s, 0);

  it("fills every slot with distinct stage teams", () => {
    expect(res.picks["3-0"].length).toBe(SLOTS["3-0"]);
    expect(res.picks.adv.length).toBe(SLOTS.adv);
    expect(res.picks["0-3"].length).toBe(SLOTS["0-3"]);
    const all = [...res.picks["3-0"], ...res.picks.adv, ...res.picks["0-3"]];
    expect(new Set(all).size).toBe(10);
    for (const t of all) expect(ev.stage1).toContain(t);
  });

  it("is at least as good as naive most-likely-record picks", () => {
    const sum = summarize(s).filter(t => ev.stage1.includes(t.id));
    const by = (f: (t: typeof sum[0]) => number) => sum.slice().sort((a, b) => f(b) - f(a)).map(t => t.id);
    const p30 = by(t => t.stage[0].rec[0]).slice(0, 2);
    const p03 = by(t => t.stage[0].rec[5]).filter(t => !p30.includes(t)).slice(0, 2);
    const adv = by(t => t.stage[0].rec[1] + t.stage[0].rec[2]).filter(t => !p30.includes(t) && !p03.includes(t)).slice(0, 6);
    const naive = scoreSwiss(s, 0, { "3-0": p30, adv, "0-3": p03 });
    expect(res.pPass).toBeGreaterThanOrEqual(naive.pPass - 1e-9);
    expect(scoreSwiss(s, 0, res.picks).pPass).toBeCloseTo(res.pPass, 9);
  });

  it("respects locked picks", () => {
    const r = optimizeSwiss(s, 0, { locked: { "3-0": [31] } });
    expect(r.picks["3-0"]).toContain(31);
  });

  it("distribution sums to 1", () => {
    expect(res.dist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });
});

describe("Playoff bracket optimizer", () => {
  it("returns null until the field is settled, then a consistent bracket", () => {
    const s = simulate(ev, emptyResults(), { runs: 500, sigma: 30, seed: 1 });
    expect(optimizeBracket(s)).toBeNull();

    // lock all Swiss stages to one deterministic outcome -> field is fixed
    const chalk = runTournament(ev, emptyResults(), (a, b) => Math.min(a, b));
    const res: Results = {
      stage1: chalk.stages[0].matches.map(m => ({ a: m.a, b: m.b, winner: m.winner })),
      stage2: chalk.stages[1].matches.map(m => ({ a: m.a, b: m.b, winner: m.winner })),
      stage3: chalk.stages[2].matches.map(m => ({ a: m.a, b: m.b, winner: m.winner })),
      playoffs: [],
    };
    const s2 = simulate(ev, res, { runs: 3000, sigma: 30, seed: 2 });
    const b = optimizeBracket(s2)!;
    expect(b).not.toBeNull();
    const [q1, q2, q3, q4, f1, f2, f] = b.slots;
    expect([q1, q2]).toContain(f1);
    expect([q3, q4]).toContain(f2);
    expect([f1, f2]).toContain(f);
    expect(f).toBe(0); // strongest team
  });
});
