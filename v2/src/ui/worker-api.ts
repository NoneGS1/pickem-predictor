/** Shared request/response types and the compute function used by the worker (or the main thread as fallback). */
import { simulate, summarize, type EventConfig, type Results, type TeamSummary } from "../engine/tournament";
import { optimizeBracket, optimizeSwiss, type BracketPick, type SwissPickResult, type SwissPicks } from "../engine/pickem";

export type SimRequest = {
  id: number; ev: EventConfig; results: Results; runs: number; sigma: number;
  locked: Partial<SwissPicks>[]; // per Swiss stage
};
export type SimResponse = {
  id: number; ms: number; runs: number;
  summary: TeamSummary[];
  picks: (SwissPickResult | null)[];   // per Swiss stage
  bracket: BracketPick | null;
  error?: string;
};

export function compute(req: SimRequest): SimResponse {
  const t0 = performance.now();
  const s = simulate(req.ev, req.results, { runs: req.runs, sigma: req.sigma, seed: 2026 });
  const summary = summarize(s);
  const picks = [0, 1, 2].map(st => {
    try { return optimizeSwiss(s, st, { locked: req.locked[st] ?? {} }); } catch { return null; }
  });
  return { id: req.id, ms: performance.now() - t0, runs: req.runs, summary, picks, bracket: optimizeBracket(s) };
}
